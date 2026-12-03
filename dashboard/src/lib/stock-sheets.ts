import { google } from "googleapis";
import { readFileSync } from "fs";
import path from "path";
import type { StockAssessment } from "./stock-criticality";
import { LAST_COLLECTION, MIN_INVENTORY_ROWS_PER_SHEET } from "@/lib/reservations/stock-match";

// ── Auth (shared with google-sheets.ts) ────────────────────────

function getAuth() {
  let key: Record<string, unknown>;
  if (process.env.GOOGLE_SERVICE_ACCOUNT_JSON) {
    key = JSON.parse(process.env.GOOGLE_SERVICE_ACCOUNT_JSON);
  } else if (process.env.GOOGLE_SERVICE_ACCOUNT_PATH) {
    const fullPath = path.resolve(process.cwd(), process.env.GOOGLE_SERVICE_ACCOUNT_PATH);
    key = JSON.parse(readFileSync(fullPath, "utf-8"));
  } else {
    throw new Error("GOOGLE_SERVICE_ACCOUNT_JSON or GOOGLE_SERVICE_ACCOUNT_PATH must be set");
  }
  return new google.auth.GoogleAuth({
    credentials: key,
    scopes: ["https://www.googleapis.com/auth/spreadsheets.readonly"],
  });
}

function getStockSheetId(): string {
  const id = process.env.GOOGLE_SHEET_STOCK;
  if (!id) throw new Error("GOOGLE_SHEET_STOCK nicht konfiguriert");
  return id;
}

// ── Types ──────────────────────────────────────────────────────

export interface InventoryRow {
  collection: string;
  product: string;
  unitWeight: number;
  quantity: number;
  totalWeight: number;
  url?: string | null;     // Shopify-URL aus Sheet-Spalte
  barcode?: string | null; // EAN aus Shopify, optional ergänzt für Etiketten-Druck
}

export interface TopsSellerSection {
  quality: "Usbekisch Wellig" | "Russisch Glatt";
  sections: TopsSellerGroup[];
  totalGrams: number;
  totalGrams30: number;
  orderHeaders: string[]; // Names of active orders (e.g. "China 07.04.2026\nca. Ankunft: ...")
  forecastDays: number; // e.g. 45 or 60 — from "45 Tage Verbrauch" column header
}

export interface TopsSellerGroup {
  label: string; // e.g. "Standard Tapes (Russisch Glatt)"
  items: TopsSellerItem[];
}

export interface TopsSellerItem {
  rang: number;
  farbe: string;
  laenge: string;
  verkauftG: number;
  verkauft30d: number;
  verkauftStk: number;
  prognose: number;
  tier: string;
  ziel: number;
  lagerG: number;
  rangKlasse: string;
  unterwegsG: number;
  perOrder: number[]; // grams per order (aligned with section.orderHeaders)
}

export interface AlertProduct {
  collection: string;
  product: string;
  variant: string | null;
  lagerG: number;
  stufe?: "kritisch" | "niedrig";
  sheetKey: "wellig" | "glatt";
  unterwegsG: number;
  // etaConfirmed: true  → ankunft stammt aus der DB (orders/order_items/shipment, gepflegt)
  //               false → ankunft ist die Sheet-Schätzung (Bestelldatum + Fixfrist), UNBESTÄTIGT
  //               undefined → nicht ausgewertet (Alt-Verhalten, neutral)
  perOrder: { name: string; ankunft: string; menge: number; etaConfirmed?: boolean }[];
  tier?: "TOP7" | "MID" | "REST" | "KAUM";
  verkauft30d?: number;
  verkauft90d?: number;
  ziel?: number;
  /** Reichweiten-Bewertung (nur Kritisch-Ansicht), siehe stock-criticality.ts */
  crit?: StockAssessment;
}

export interface VerkaufsanalyseRow {
  collection: string;
  quality: string;
  gPerUnit: string;
  avg12mKg: number;
  avg12mEur: number;
  avg3mKg: number;
  avg3mEur: number;
  d30Kg: number;
  d30Eur: number;
  curMonthKg: number;
  curMonthEur: number;
  trend: string;
  isSummary: boolean;
}

// ── Timestamp Extraction ───────────────────────────────────────

/** Extract a German timestamp like "DD.MM.YYYY HH:MM" from a string */
function extractTimestamp(text: string): string | null {
  // Match patterns like "13.04.2026 16:07" or "14.4.2026, 22:02:33" (1 or 2 digit day/month)
  const m = text.match(/(\d{1,2}\.\d{1,2}\.\d{4})[,\s]+(\d{1,2}:\d{2})/);
  if (m) return `${m[1]} ${m[2]}`;
  // Match just date
  const d = text.match(/(\d{1,2}\.\d{1,2}\.\d{4})/);
  if (d) return d[1];
  return null;
}

// ── Read Inventory (Russisch-GLATT / Usbekisch-WELLIG) ─────────

export async function readInventorySheet(
  tabName: "Russisch - GLATT" | "Usbekisch - WELLIG",
): Promise<{ rows: InventoryRow[]; lastUpdated: string | null; completedCollections: string[] }> {
  const auth = getAuth();
  const sheets = google.sheets({ version: "v4", auth });

  const { data } = await sheets.spreadsheets.values.get({
    spreadsheetId: getStockSheetId(),
    range: `'${tabName}'!A1:H2000`,
    valueRenderOption: "UNFORMATTED_VALUE",
  });

  const rawRows = data.values ?? [];
  const rows: InventoryRow[] = [];
  let currentCollection = "";
  let lastUpdated: string | null = null;
  // Apps Script schreibt "Total Weight for <Collection>" erst, wenn die
  // Collection fertig ist (Refresh läuft in Batches) → Vollständigkeits-Signal.
  const completedCollections: string[] = [];

  for (const row of rawRows) {
    const col0 = String(row[0] ?? "").trim();
    const col1 = String(row[1] ?? "").trim();
    const col2 = parseFloat(row[2]) || 0;
    const col3 = parseFloat(row[3]) || 0;
    const col4 = parseFloat(row[4]) || 0;

    // Extract timestamp from "Zuletzt aktualisiert: DD.MM.YYYY HH:MM Uhr"
    if (col0.startsWith("Zuletzt") && !lastUpdated) {
      lastUpdated = extractTimestamp(col0);
      continue;
    }
    if (col0 === "Collection Name") continue;
    if (col0.startsWith("Total Weight for ")) completedCollections.push(col0.slice("Total Weight for ".length).trim());
    if (col0.startsWith("Total") || col0.startsWith("GRAND")) continue;
    if (col0) currentCollection = col0;
    if (!col1) continue;

    // Erkenne URL in beliebiger Spalte F/G/H (Sheet-Layouts können variieren)
    let url: string | null = null;
    for (let i = 5; i <= 7; i++) {
      const cell = String(row[i] ?? "").trim();
      if (cell.startsWith("http")) { url = cell; break; }
    }

    rows.push({
      collection: currentCollection,
      product: col1,
      unitWeight: col2,
      quantity: col3,
      totalWeight: col4,
      url,
    });
  }

  return { rows, lastUpdated, completedCollections };
}

// ── Gesamt-Lagerbestand in kg (für Firmen-Gesundheits-Kennzahl) ──

export interface TotalStockKg {
  russianKg: number;
  uzbekKg: number;
  totalKg: number;
  lastUpdated: string | null;
  /** true wenn mindestens ein Tab nicht gelesen werden konnte oder unvollständig ist (Refresh läuft/abgebrochen) */
  partial: boolean;
  /** Warum unvollständig (je Tab), leer wenn alles da ist. */
  probleme?: string[];
}

/**
 * Summiert den physischen Lagerbestand (totalWeight aller Produkte) über
 * beide Inventar-Tabs. Fehler pro Tab werden abgefangen (z.B. Tab existiert
 * noch nicht nach Sheet-Neuaufbau) → partial=true statt Gesamtausfall.
 */
export async function getTotalStockKg(): Promise<TotalStockKg> {
  const result: TotalStockKg = { russianKg: 0, uzbekKg: 0, totalKg: 0, lastUpdated: null, partial: false };

  const read = async (tab: "Russisch - GLATT" | "Usbekisch - WELLIG"): Promise<number> => {
    try {
      const { rows, lastUpdated, completedCollections } = await readInventorySheet(tab);
      if (lastUpdated && !result.lastUpdated) result.lastUpdated = lastUpdated;
      // Halbe Tabelle (Refresh läuft oder ist abgebrochen, z.B. 02.12.2026: GLATT nur 100 Zeilen/62 kg statt ~300 kg)
      // → wie beim Lager-Check der Warteliste: letzte Collection muss fertig sein, genug Zeilen da sein.
      const letzte = LAST_COLLECTION[tab === "Russisch - GLATT" ? "ru" : "uz"].toLowerCase();
      const fertig = completedCollections.some((c) => c.trim().toLowerCase() === letzte);
      if (!fertig || rows.length <= MIN_INVENTORY_ROWS_PER_SHEET) {
        result.partial = true;
        result.probleme = [...(result.probleme ?? []), `${tab} unvollständig (${rows.length} Zeilen, ${fertig ? "" : "letzte Collection fehlt, "}Stand ${lastUpdated ?? "?"})`];
      }
      return rows.reduce((sum, r) => sum + (r.totalWeight || 0), 0) / 1000;
    } catch (e) {
      console.warn(`[getTotalStockKg] ${tab} nicht lesbar:`, e instanceof Error ? e.message : e);
      result.partial = true;
      return 0;
    }
  };

  const [ru, uz] = await Promise.all([read("Russisch - GLATT"), read("Usbekisch - WELLIG")]);
  result.russianKg = Math.round(ru * 10) / 10;
  result.uzbekKg = Math.round(uz * 10) / 10;
  result.totalKg = Math.round((ru + uz) * 10) / 10;
  return result;
}

// ── Read Topseller ─────────────────────────────────────────────

export async function readTopseller(): Promise<{ sections: TopsSellerSection[]; lastUpdated: string | null }> {
  const auth = getAuth();
  const sheets = google.sheets({ version: "v4", auth });

  // Read wider range to capture detail order columns (start at col 15 = O)
  const { data } = await sheets.spreadsheets.values.get({
    spreadsheetId: getStockSheetId(),
    range: "'Topseller'!A1:Z1500",
    valueRenderOption: "UNFORMATTED_VALUE",
  });

  const rawRows = data.values ?? [];
  const sections: TopsSellerSection[] = [];
  const DETAIL_START = 14; // 0-indexed col O (15th col)
  let lastUpdated: string | null = null;

  let currentSection: TopsSellerSection | null = null;
  let currentGroup: TopsSellerGroup | null = null;
  let inHeader = false;
  let detailColCount = 0;

  for (const row of rawRows) {
    const col0 = String(row[0] ?? "").trim();
    const col1 = String(row[1] ?? "").trim();
    const merged = row.slice(0, 13).map((c: unknown) => String(c ?? "")).join(" ");

    // Detect main section headers: "USBEKISCH WELLIG" or "RUSSISCH GLATT"
    if (merged.toUpperCase().includes("USBEKISCH WELLIG") && merged.includes("Topseller")) {
      currentSection = { quality: "Usbekisch Wellig", sections: [], totalGrams: 0, totalGrams30: 0, orderHeaders: [], forecastDays: 60 };
      sections.push(currentSection);
      if (!lastUpdated) lastUpdated = extractTimestamp(merged);
      inHeader = false;
      continue;
    }
    if (merged.toUpperCase().includes("RUSSISCH GLATT") && merged.includes("Topseller")) {
      currentSection = { quality: "Russisch Glatt", sections: [], totalGrams: 0, totalGrams30: 0, orderHeaders: [], forecastDays: 45 };
      sections.push(currentSection);
      inHeader = false;
      continue;
    }

    if (!currentSection) continue;

    // Detect group headers: "── Standard Tapes (Russisch Glatt) ──"
    // Also read order headers from detail columns in this row
    if (merged.includes("──") && merged.includes("(")) {
      const label = merged.replace(/──/g, "").trim();
      currentGroup = { label, items: [] };
      currentSection.sections.push(currentGroup);
      // Parse order headers from detail columns (col O onwards)
      if (currentSection.orderHeaders.length === 0) {
        const headers: string[] = [];
        for (let i = DETAIL_START; i < (row.length ?? 0); i++) {
          const h = String(row[i] ?? "").trim();
          if (h) headers.push(h);
          else break;
        }
        if (headers.length > 0) {
          currentSection.orderHeaders = headers;
          detailColCount = headers.length;
        }
      }
      inHeader = true;
      continue;
    }

    // Skip column header row (V1 "Farbcode", V2 "Produkt")
    if (inHeader && (col0 === "Rang" || col1 === "Farbcode" || col1 === "Produkt")) {
      // Extract forecast days from column header (e.g. "45 Tage Verbrauch" or "60 Tage Verbrauch")
      if (currentSection) {
        const forecastHeader = String(row[6] ?? "");
        const match = forecastHeader.match(/(\d+)\s*Tage/i);
        if (match) currentSection.forecastDays = parseInt(match[1]);
      }
      inHeader = false;
      continue;
    }

    if (!currentGroup) continue;

    // Parse data rows: Rang(0), Farbcode(1), Länge(2), Verkauft(3), 30T(4), Stk(5), Prognose(6), Tier(7), Ziel(8), Lager(9), Rang-Klasse(10), sep(11), Unterwegs(12)
    const rang = parseInt(col0);
    if (isNaN(rang) || rang <= 0) continue;

    // Parse per-order detail columns
    const perOrder: number[] = [];
    for (let i = 0; i < detailColCount; i++) {
      perOrder.push(parseFloat(row[DETAIL_START + i]) || 0);
    }

    // Prognose: bewusst NICHT die Spalte aus dem Sheet (die ist 30T × 2 und damit
    // anfällig für Sale-/Kampagnen-Verzerrungen im 30-Tage-Zeitraum). Stattdessen
    // aus dem stabileren 90T-Wert hochrechnen: prognose = 90T × (forecastDays / 90)
    const verkauft90T = parseFloat(row[3]) || 0;
    const prognose = Math.round(verkauft90T * (currentSection.forecastDays / 90));

    const item: TopsSellerItem = {
      rang,
      farbe: col1,
      laenge: String(row[2] ?? "").trim(),
      verkauftG: verkauft90T,
      verkauft30d: parseFloat(row[4]) || 0,
      verkauftStk: parseFloat(row[5]) || 0,
      prognose,
      tier: String(row[7] ?? "").trim(),
      ziel: parseFloat(row[8]) || 0,
      lagerG: parseFloat(row[9]) || 0,
      rangKlasse: String(row[10] ?? "").trim(),
      unterwegsG: parseFloat(row[12]) || 0,
      perOrder,
    };

    currentGroup.items.push(item);
    currentSection.totalGrams += item.verkauftG;
    currentSection.totalGrams30 += item.verkauft30d;
  }

  return { sections, lastUpdated };
}

// ── Read Dashboard Alerts (Nullbestand, Kritisch, Unterwegs) ───
// Single source: Google Sheet "📊 Dashboard" tab.

export async function readDashboardAlerts(): Promise<{
  nullbestand: AlertProduct[];
  kritisch: AlertProduct[];
  unterwegs: AlertProduct[];
  lagerKpis: { welligKg: number; glattKg: number };
  lastUpdated: string | null;
}> {
  const auth = getAuth();
  const sheets = google.sheets({ version: "v4", auth });

  // Read the entire dashboard tab
  const { data } = await sheets.spreadsheets.values.get({
    spreadsheetId: getStockSheetId(),
    range: "'📊 Dashboard'!A1:Z1500",
    valueRenderOption: "UNFORMATTED_VALUE",
  });

  const rawRows = data.values ?? [];

  const nullbestand: AlertProduct[] = [];
  const kritisch: AlertProduct[] = [];
  const unterwegs: AlertProduct[] = [];

  let welligKg = 0;
  let glattKg = 0;
  let lastUpdated: string | null = null;

  type ParseMode = "none" | "nullbestand" | "kritisch" | "unterwegs";
  let mode: ParseMode = "none";
  let currentSheetKey: "wellig" | "glatt" = "wellig";
  let orderHeaders: string[] = [];
  let skipNextRow = false;

  for (const row of rawRows) {
    const merged = row.map((c: unknown) => String(c ?? "")).join(" ");
    const col0 = String(row[0] ?? "").trim();

    // Extract timestamp from "Stand: DD.MM.YYYY, HH:MM"
    if (merged.includes("Stand:") && !lastUpdated) {
      lastUpdated = extractTimestamp(merged);
    }

    // Extract KPIs
    if (merged.includes("Usbekisch") && merged.includes("kg") && merged.match(/\d+\.\d+\s*kg/)) {
      const m = merged.match(/([\d.]+)\s*kg/);
      if (m && welligKg === 0) welligKg = parseFloat(m[1]);
    }
    if (merged.includes("Russisch") && merged.includes("kg") && merged.match(/\d+\.\d+\s*kg/)) {
      const m = merged.match(/([\d.]+)\s*kg/);
      if (m && glattKg === 0) glattKg = parseFloat(m[1]);
    }

    // Detect section transitions
    if (merged.includes("NULLBESTAND")) {
      mode = "nullbestand";
      currentSheetKey = merged.toUpperCase().includes("WELLIG") ? "wellig" : "glatt";
      skipNextRow = true; // header row
      orderHeaders = [];
      continue;
    }
    if (merged.includes("KRITISCHER BESTAND")) {
      mode = "kritisch";
      currentSheetKey = merged.toUpperCase().includes("WELLIG") ? "wellig" : "glatt";
      skipNextRow = true;
      orderHeaders = [];
      continue;
    }
    if (merged.includes("UNTERWEGS") && merged.includes("Produkte unterwegs")) {
      mode = "unterwegs";
      currentSheetKey = merged.toUpperCase().includes("WELLIG") ? "wellig" : "glatt";
      skipNextRow = true;
      orderHeaders = [];
      continue;
    }
    if (merged.includes("LAGERBESTAND") && merged.includes("KG PRO KOLLEKTION")) {
      mode = "none";
      continue;
    }

    // Parse header to get order names
    if (skipNextRow && (col0 === "Kollektion" || col0 === "Collection")) {
      for (let i = 4; i < row.length; i++) {
        const h = String(row[i] ?? "").trim();
        if (h) orderHeaders.push(h);
      }
      skipNextRow = false;
      continue;
    }
    if (skipNextRow) {
      skipNextRow = false;
      continue;
    }

    // Skip summary/empty rows
    if (mode === "none") continue;
    if (col0 === "GESAMT" || col0 === "" || !row[1]) continue;

    const product = String(row[1] ?? "").trim();
    if (!product) continue;

    // Extract variant from product name "[225g]"
    let variant: string | null = null;
    const variantMatch = product.match(/\[(\d+)g\]/);
    if (variantMatch) variant = variantMatch[1];

    const lagerG = parseFloat(row[2]) || 0;
    const unterwegsGesamt = parseFloat(row[3]) || 0;

    const perOrder: { name: string; ankunft: string; menge: number }[] = [];
    for (let i = 0; i < orderHeaders.length; i++) {
      const menge = parseFloat(row[4 + i]) || 0;
      if (menge > 0) {
        const parts = orderHeaders[i].split("\n");
        perOrder.push({
          name: parts[0] ?? orderHeaders[i],
          ankunft: parts[1] ?? "",
          menge,
        });
      }
    }

    const item: AlertProduct = {
      collection: col0,
      product: product,
      variant,
      lagerG,
      sheetKey: currentSheetKey,
      unterwegsG: unterwegsGesamt,
      perOrder,
    };

    if (mode === "nullbestand") {
      nullbestand.push(item);
    } else if (mode === "kritisch") {
      item.stufe = lagerG < 300 ? "kritisch" : "niedrig";
      kritisch.push(item);
    } else if (mode === "unterwegs") {
      unterwegs.push(item);
    }
  }

  return { nullbestand, kritisch, unterwegs, lagerKpis: { welligKg, glattKg }, lastUpdated };
}

// ── Enrich Alerts with Topseller Tier ──────────────────────────
// Match-Key: sheetKey|methode|farbToken|länge.
//
// Warum alle vier Teile:
// - farbToken allein kollidiert über Methoden ("#LILA" gibt es als Tape UND
//   Bonding) und über Längen (45/55/65/85cm).
// - Das Farb-Token steckt im PRODUKT-Namen ("#3T Pearl White 45CM TAPE…"),
//   NICHT in der Collection ("Tapes Wellig 45cm") — deshalb wird der
//   Produktname zuerst geprüft.
// - Die Länge steht bei Alerts oft nur im Collection-/Produktnamen
//   ("…45CM…"), variant ist meist null → mehrere Quellen abklappern.

function extractColorToken_(s: string): string {
  // "#" gefolgt von Alphanumerik, optional "/"-Gruppen ("#4/27T24")
  const m = s.match(/#[A-ZÄÖÜ0-9]+(?:\/[A-ZÄÖÜ0-9]+)*/i);
  if (m) return m[0].toUpperCase().replace(/\s+/g, "");
  // Fallback: erste 16 Zeichen uppercased, ohne Spaces
  return s.trim().toUpperCase().replace(/\s+/g, "").slice(0, 16);
}

/** Methoden-Klasse aus beliebigem Text (Produkt, Collection, Gruppen-Label). */
// Reihenfolge ist Teil der Logik: die spezifischen Namen ("Invisible Tapes",
// "Invisible Clip") müssen vor den allgemeinen Wörtern TAPE/INVISIBLE greifen,
// sonst teilen sich zwei Linien gleicher Farbe+Länge einen Schlüssel und die
// Verkaufszahlen der einen überschreiben die der anderen.
function extractMethodClass_(s: string): string {
  const u = s.toUpperCase();
  if (/MINI\s*TAPE/.test(u)) return "MTAP";
  if (/INVISIBLE\s*TAPE/.test(u)) return "ITAP";
  if (/TAPE/.test(u)) return "TAPE";
  if (/BONDING/.test(u)) return "BOND";
  if (/CLIP/.test(u)) return "CLIP";
  if (/CLASSIC/.test(u)) return "CWFT";
  if (/INVISIBLE|BUTTERFLY/.test(u)) return "IWFT";
  if (/GENIUS/.test(u)) return "GWFT";
  if (/PONYTAIL/.test(u)) return "PNTL";
  return "";
}

/** Länge (cm) aus beliebigem Text: "45cm", "…45CM TAPE…". Clip-Gewichte (100g) ignorieren. */
function extractLengthCm_(s: string | null | undefined): string {
  if (!s) return "";
  const m = String(s).match(/(\d{2,3})\s*CM/i);
  return m ? m[1] : "";
}

/** Zweiwort-Farbname ("#LATTEBALAYAGE" vs "#LATTEBROWN") zur Auflösung von Kollisionen
 *  des Ein-Wort-Tokens. Numerische Codes (#2E, #4/27T24) sind bereits eindeutig. */
function extractColorName2_(s: string): string {
  const tok1 = extractColorToken_(s);
  if (/^#\d/.test(tok1)) return tok1;
  const m = s.match(/#([^|]*)/);
  if (!m) return tok1;
  const head = m[1].split(/\s+I\s+/)[0];
  const words = head.trim().toUpperCase().split(/\s+/).filter(Boolean).slice(0, 2);
  return words.length ? "#" + words.join("") : tok1;
}

/** Größe: Länge in cm, sonst Gramm-Variante (Clip-ins 100/150/225 g). */
function extractSize_(...parts: (string | null | undefined)[]): string {
  for (const p of parts) {
    const cm = extractLengthCm_(p);
    if (cm) return cm;
  }
  for (const p of parts) {
    if (!p) continue;
    const m = String(p).match(/^\s*(\d{2,3})\s*$/) || String(p).match(/(\d{2,3})\s*G\b/i);
    if (m) return m[1] + "g";
  }
  return "";
}

export function enrichAlertsWithTier(
  alerts: AlertProduct[],
  topseller: TopsSellerSection[],
): AlertProduct[] {
  type Meta = {
    tier: AlertProduct["tier"]; verkauft30d: number; verkauft90d: number; ziel: number;
    tok1: string; tok2: string;
  };
  // Schlüssel → ALLE Kandidaten (nie überschreiben: bei Kollision wird unten
  // über den Zweiwort-Farbnamen aufgelöst, sonst lieber kein Treffer als ein falscher).
  const map = new Map<string, Meta[]>();
  // Zweitindex ohne Größe — fängt Fälle, wo eine Seite keine Länge trägt
  // (z.B. Russisch Standard Tapes: eine Länge pro Methode, Topseller-Spalte leer).
  const noLenCandidates = new Map<string, Meta[]>();
  const push = (m: Map<string, Meta[]>, k: string, v: Meta) => {
    const arr = m.get(k);
    if (arr) arr.push(v);
    else m.set(k, [v]);
  };

  for (const sec of topseller) {
    const sheetKey: "wellig" | "glatt" = sec.quality === "Usbekisch Wellig" ? "wellig" : "glatt";
    for (const group of sec.sections) {
      // Methode/Größe aus Gruppen-Label ("Bondings 65cm (Usbekisch Wellig)",
      // "Clip-ins 100G (Russisch Glatt)") als Fallback
      const groupMethod = extractMethodClass_(group.label);
      for (const it of group.items) {
        const tok1 = extractColorToken_(it.farbe);
        const method = extractMethodClass_(it.farbe) || groupMethod;
        const size = extractSize_(it.laenge, it.farbe, group.label);
        const tier = (["TOP7", "MID", "REST", "KAUM"] as const).find((t) => t === it.tier);
        const meta: Meta = {
          tier,
          verkauft30d: it.verkauft30d || 0,
          verkauft90d: it.verkauftG || 0,
          ziel: it.ziel || 0,
          tok1,
          tok2: extractColorName2_(it.farbe),
        };
        push(map, `${sheetKey}|${method}|${tok1}|${size}`, meta);
        push(noLenCandidates, `${sheetKey}|${method}|${tok1}`, meta);
      }
    }
  }

  const pick = (cands: Meta[] | undefined, tok2: string, allowSingle: boolean): Meta | undefined => {
    if (!cands || cands.length === 0) return undefined;
    if (cands.length === 1) return allowSingle || cands[0].tok2 === tok2 ? cands[0] : undefined;
    const exact = cands.filter((c) => c.tok2 === tok2);
    if (exact.length === 1) return exact[0];
    if (exact.length > 1) return undefined;
    // Kandidaten mit eigenem, abweichendem Zweiwort-Namen sind sicher eine andere Farbe
    const rest = cands.filter((c) => c.tok2 === c.tok1);
    return rest.length === 1 ? rest[0] : undefined;
  };

  return alerts.map((a) => {
    // Farb-Token aus dem PRODUKT (dort steht "#…"), Collection nur als Fallback
    const src = a.product || a.collection;
    const colorTok = extractColorToken_(src);
    const tok2 = extractColorName2_(src);
    const method = extractMethodClass_(`${a.product} ${a.collection}`);
    const size = extractSize_(a.variant, a.product, a.collection);

    let meta = pick(map.get(`${a.sheetKey}|${method}|${colorTok}|${size}`), tok2, true);
    if (!meta) {
      // Ohne Größe — mehrere Längen derselben Farbe bleiben mehrdeutig → kein Treffer
      meta = pick(noLenCandidates.get(`${a.sheetKey}|${method}|${colorTok}`), tok2, true);
    }
    if (!meta) return a;
    return {
      ...a,
      tier: meta.tier,
      verkauft30d: meta.verkauft30d,
      verkauft90d: meta.verkauft90d,
      ziel: meta.ziel,
    };
  });
}

// ── Read Verkaufsanalyse ───────────────────────────────────────

export async function readVerkaufsanalyse(): Promise<{ rows: VerkaufsanalyseRow[]; lastUpdated: string | null }> {
  const auth = getAuth();
  const sheets = google.sheets({ version: "v4", auth });

  const { data } = await sheets.spreadsheets.values.get({
    spreadsheetId: getStockSheetId(),
    range: "'Verkaufsanalyse'!A1:L200",
    valueRenderOption: "UNFORMATTED_VALUE",
  });

  const rawRows = data.values ?? [];
  const rows: VerkaufsanalyseRow[] = [];
  let lastUpdated: string | null = null;

  // Sheet format (from Code.js):
  // Row 1: Title (merged A1:L1) - "VERKAUFSANALYSE – Letzte 12 Monate | ..."
  // Row 2: Weights note (merged)
  // Row 3: empty
  // Row 4: "USBEKISCH WELLIG" (merged A:L, section header)
  // Row 5: Column headers: A="", B="Collection", C="g/Stk", D="Ø 12M (kg)", ...
  // Row 6+: Data: A="", B=collection name, C=g/Stk, D-K=values, L=trend
  // SUMME row, empty row, then "RUSSISCH GLATT" section, then GESAMT

  let currentQuality = "";

  for (const row of rawRows) {
    // Build the full text of the row to detect section headers (merged cells put text in col A)
    const colA = String(row[0] ?? "").trim();
    const colB = String(row[1] ?? "").trim();
    const fullText = row.map((c: unknown) => String(c ?? "")).join(" ").toUpperCase();

    // Skip title, notes, empty rows — but extract timestamp first
    if (fullText.includes("VERKAUFSANALYSE") && fullText.includes("LETZTE")) {
      if (!lastUpdated) lastUpdated = extractTimestamp(colA || row.map((c: unknown) => String(c ?? "")).join(" "));
      continue;
    }
    if (fullText.includes("GEWICHTE:")) continue;

    // Detect section headers (merged into col A): "USBEKISCH WELLIG" / "RUSSISCH GLATT"
    // These are single-cell merged rows with just the quality name
    if (colA.toUpperCase() === "USBEKISCH WELLIG" || fullText === "USBEKISCH WELLIG") {
      currentQuality = "Usbekisch Wellig";
      continue;
    }
    if (colA.toUpperCase() === "RUSSISCH GLATT" || fullText === "RUSSISCH GLATT") {
      currentQuality = "Russisch Glatt";
      continue;
    }

    // Skip column header rows
    if (colB === "Collection") continue;

    // Skip empty rows
    if (!colB) continue;

    if (!currentQuality) continue;

    // Detect summary rows
    const isSummary = colB.toUpperCase().includes("SUMME") || colB.toUpperCase().includes("GESAMT");

    // Parse values: C=g/Stk, D=Ø12M(kg), E=Ø12M(€), F=Ø3M(kg), G=Ø3M(€), H=30T(kg), I=30T(€), J=AktM(kg), K=AktM(€), L=Trend
    rows.push({
      collection: colB,
      quality: currentQuality,
      gPerUnit: String(row[2] ?? "").trim(),
      avg12mKg: parseFloat(row[3]) || 0,
      avg12mEur: parseFloat(row[4]) || 0,
      avg3mKg: parseFloat(row[5]) || 0,
      avg3mEur: parseFloat(row[6]) || 0,
      d30Kg: parseFloat(row[7]) || 0,
      d30Eur: parseFloat(row[8]) || 0,
      curMonthKg: parseFloat(row[9]) || 0,
      curMonthEur: parseFloat(row[10]) || 0,
      trend: String(row[11] ?? "").trim(),
      isSummary,
    });
  }

  return { rows, lastUpdated };
}

