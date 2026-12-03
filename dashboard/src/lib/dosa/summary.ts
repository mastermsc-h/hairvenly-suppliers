/**
 * Auswertung + Import-Format für DoSA-Ergebnisse (rein, ohne Abhängigkeiten außer Typen).
 * Genutzt von der Live-Vorschau im Wizard und vom Smoke-Test.
 */
import type { DosaCandidate, DosaResult } from "./allocator";

export interface DosaSummary {
  totalG: number;
  produkte: number;
  /** TOP7+MID mit echtem Bedarf (Gesamtvorrat < Ziel-Reichweite) */
  bedarfN: number;
  /** kürzeste Reichweite nach Ankunft (Tage) unter TOP7+MID mit Bedarf */
  minReichweite: number | null;
  unter14: number;
  unter21: number;
  proMethode: Array<{ method: string; g: number; n: number }>;
}

const stockArrOf = (c: DosaCandidate) =>
  c.stockArr != null && !isNaN(c.stockArr) ? c.stockArr : (c.lager || 0) + (c.unterwegs || 0) - (c.rueckstand || 0);

export function summarizeDoSA(candidates: DosaCandidate[], res: DosaResult): DosaSummary {
  let produkte = 0, bedarfN = 0, unter14 = 0, unter21 = 0;
  let minR = Infinity;
  const pm = new Map<string, { g: number; n: number }>();
  candidates.forEach((c, i) => {
    const z = res.rows[i]?.zugeteilt || 0;
    if (z > 0) {
      produkte++;
      const k = c.method || "?";
      const e = pm.get(k) ?? { g: 0, n: 0 };
      e.g += z; e.n++;
      pm.set(k, e);
    }
    if ((c.tagesrate || 0) > 0 && (res.rows[i]?.bedarf42d || 0) > 0 && (c.tier === "TOP7" || c.tier === "MID")) {
      bedarfN++;
      const r = (stockArrOf(c) + z) / (c.tagesrate as number);
      if (r < minR) minR = r;
      if (r < 14) unter14++;
      if (r < 21) unter21++;
    }
  });
  return {
    totalG: res.total,
    produkte,
    bedarfN,
    minReichweite: Number.isFinite(minR) ? minR : null,
    unter14,
    unter21,
    proMethode: [...pm.entries()].map(([method, v]) => ({ method, ...v })).sort((a, b) => b.g - a.g),
  };
}

export interface DosaSuggestionRow {
  method: string;
  length: string;
  colorCode: string;
  stock: number;
  inTransit: number;
  target: number;
  orderQty: number;
}

/**
 * Wandelt ein DoSA-Ergebnis in dasselbe Zeilenformat, das importSuggestions() aus dem
 * Vorschlag-Tab liest (Farbcode = Produkttitel ab "#"). Damit läuft die Live-Verteilung
 * durch exakt denselben Katalog-Abgleich wie der normale Import.
 */
export function toSuggestionRows(candidates: DosaCandidate[], res: DosaResult): DosaSuggestionRow[] {
  const out: DosaSuggestionRow[] = [];
  candidates.forEach((c, i) => {
    const r = res.rows[i];
    if (!r || r.zugeteilt <= 0) return;
    let colorCode = String(c.product || "").trim();
    if (!colorCode) return;
    // Ab "#" wie importSuggestions. Titel OHNE "#" (z.B. "Soft Blond Balayage | …") NICHT
    // verwerfen — sonst verschwindet die Menge still; der Katalog-Abgleich meldet sie notfalls.
    const h = colorCode.indexOf("#");
    if (h > 0) colorCode = colorCode.substring(h);
    out.push({
      method: String(c.method || "").trim(),
      length: String(c.länge || "").trim(),
      colorCode,
      stock: c.lager || 0,
      inTransit: c.unterwegs || 0,
      target: r.bedarf42d ?? 0,
      orderQty: r.zugeteilt,
    });
  });
  return out;
}
