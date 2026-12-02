import { createServiceClient } from "@/lib/supabase/server";
import type { SteuerSplit } from "@/lib/bank/kategorien";
import type { EustMonat } from "@/lib/types";

type Sb = ReturnType<typeof createServiceClient>;

/** EU-Länder außer DE — Verkäufe dorthin laufen über OSS (ausländische USt), nicht über die deutsche Voranmeldung. */
const EU = new Set(["AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "GR", "HU", "IE", "IT", "LV", "LT", "LU", "MT", "NL", "PL", "PT", "RO", "SK", "SI", "ES", "SE"]);
/** Ausgaben, auf denen deutsche Vorsteuer (19 %) steckt. Ohne Versicherungen/Beiträge (steuerfrei) und
 *  ohne Software/Werbung aus dem Ausland (Reverse-Charge: USt und Vorsteuer heben sich auf). */
const VST_KATEGORIEN = new Set(["aus_versand", "aus_material", "aus_buero", "aus_steuerberater", "aus_telefon", "aus_energie", "aus_miete"]);
/** Salon-Einnahmen kommen aufs Treatwell-Konto (User 12.11.2026). */
export const SALON_KONTO = "DE56290501010084626001";
/**
 * Monate, deren Voranmeldung OHNE die Salon-Umsätze (Treatwell-Konto) abgegeben wurde.
 * Festgestellt an den DATEV-Übermittlungsprotokollen 01–10/2026 (Analyse 02.12.2026): Kz. 81 entspricht
 * in JEDEM Monat dem Shopify-Umsatz Deutschland netto (inkl. Salon-Ware über Shopify POS); die
 * Salon-Dienstleistungen (Treatwell bis Juni, Nexi ab Juli, Bareinzahlungen) fehlen ganzjährig.
 * Neue Monate NUR ergänzen, wenn sie nachweislich wieder ohne Salon gemeldet wurden. Die USt darauf
 * ist eine offene Nachzahlung (Steuer-Ledger: art ust_nachzahlung, zeitraum SALON_NACHMELDUNG_ZEITRAUM).
 */
export const SALON_NICHT_GEMELDET = ["2026-01", "2026-02", "2026-03", "2026-04", "2026-05", "2026-06", "2026-07", "2026-08", "2026-09", "2026-10"];
/** Ursprünglich gemeldete Zahllast dieser Monate (Kz. 83: + Zahlung, − Erstattung). Liegt das Finanzamt-Ist
 *  später um mindestens die halbe Salon-USt darüber, ist die Berichtigung durch → Monat gilt als nachgemeldet. */
const GEMELDET_OHNE_SALON: Record<string, number> = {
  "2026-01": 25027.91, "2026-02": 17026.72, "2026-03": 32121.85, "2026-04": 18438.33, "2026-05": 31590.61,
  "2026-06": -18114.12, "2026-07": 14091.52, "2026-08": 27454.56, "2026-09": -10815, "2026-10": -14321.17,
};
export const SALON_NACHMELDUNG_ZEITRAUM = "Salon Jan–Okt 2026";
/** Zoll-Abbuchungen 2026, deren EUSt in keiner Voranmeldung (Kz. 62) steckt → erwartete Erstattung
 *  (Steuer-Ledger: art ust_nachzahlung, richtung erstattung, zeitraum EUST_NACHHOLUNG_ZEITRAUM). */
export const EUST_NACHHOLUNG_ZEITRAUM = "EUSt nicht abgezogen 2026";
/** Anteil der EUSt an einer Zoll-Abbuchung (Rest = Zoll 2,2 % auf den Warenwert, nicht abziehbar). */
export const EUST_ANTEIL = (0.19 * 1.022) / (0.022 + 0.19 * 1.022);

export interface UstMonat {
  monat: string; // YYYY-MM
  /** Umsätze brutto: Shop Deutschland, Shop EU-Ausland (OSS), Shop Drittland, Salon. */
  shopDe: number;
  shopEu: number;
  shopDritt: number;
  salon: number;
  /** USt, die in Deutschland abzuführen ist: 19/119 von Shop DE + Salon. */
  ust: number;
  /** Abziehbar: Vorsteuer aus Inlandsrechnungen (geschätzt aus den Kontoumsätzen) + EUSt laut Abbuchungen. */
  vorsteuer: number;
  eust: number;
  /** USt allein auf die Salon-Umsätze (Teil von ust). */
  salonUst: number;
  /** Voranmeldung wurde ohne Salon abgegeben (SALON_NICHT_GEMELDET) — die salonUst fehlt beim Finanzamt. */
  salonFehlt: boolean;
  /** Die Nachmeldung der Salon-USt ist bezahlt (Ledger-Posten hat ein Ist). */
  salonNachgemeldet: boolean;
  /** ust − vorsteuer − eust (+ = Zahlung, − = Erstattung). */
  berechnet: number;
  /** Laut Finanzamt (+ Zahlung, − Erstattung); null = noch nicht bekannt. */
  finanzamt: number | null;
  /** Herkunft des Finanzamt-Werts. */
  quelle: "konto" | "eingetragen" | "schaetzung" | null;
  laufend: boolean;
  /** EINHEITLICHER Stand dieses Monats — alle Seiten zeigen diesen Wert (siehe ustStand). */
  stand: UstStand;
}

/**
 * Einheitliche Rangfolge für die USt-Voranmeldung eines Monats (Startseite, Vorauszahlungen,
 * Liquidität, Einnahmen & Ausgaben, Hi):
 *   1. bezahlt/erstattet — Finanzamt-Ist laut Konto oder eingetragen
 *   2. gemeldet          — Soll vom Steuerberater (keine Schätzung)
 *   3. berechnet         — abgeschlossener Monat: echte Bestellungen + Vorsteuer + EUSt laut Konto
 *   4. laufend           — Monat läuft noch: bisheriger Stand (Startseite/Liquidität setzen die Prognose ein)
 * + Zahlung, − Erstattung.
 */
export interface UstStand {
  betrag: number;
  status: "bezahlt" | "erstattet" | "gemeldet" | "berechnet" | "laufend";
  /** Fälligkeit: eingetragen, sonst 10. des übernächsten Monats (Dauerfristverlängerung), Wochenende → Montag. */
  faellig: string;
  /** Zahl-/Erstattungsdatum laut Ledger (nur bezahlt/erstattet). */
  datum: string | null;
  /** Nur laufend: bisheriger Stand, wenn betrag die Prognose der Liquiditätsvorschau ist (ladeUstEinheitlich). */
  bisher?: number;
}

/** 10. des übernächsten Monats (Dauerfristverlängerung); fällt er aufs Wochenende → Montag. */
export function ustFaelligkeit(monat: string): string {
  const [y, m] = monat.split("-").map(Number);
  const d = new Date(Date.UTC(y, m + 1, 10));
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

/** Kurztext zum Status, gleich auf allen Seiten. */
export const UST_STATUS_TEXT: Record<UstStand["status"], string> = {
  bezahlt: "bezahlt",
  erstattet: "erstattet",
  gemeldet: "gemeldet (Steuerberater)",
  berechnet: "berechnet — noch nicht gemeldet",
  laufend: "Monat läuft noch",
};

async function alle<T>(q: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; from < 100_000; from += 1000) {
    const { data, error } = await q(from, from + 999);
    if (error) throw new Error(error.message);
    out.push(...(data ?? []));
    if (!data || data.length < 1000) break;
  }
  return out;
}

const r0 = (n: number) => Math.round(n);
/** USt-Monat einer EUSt-Abbuchung: gespeicherter Steuer-Zeitraum, sonst Buchungsmonat. */
export function eustZeitraum(t: { booking_date: string; steuer_split: SteuerSplit[] | null }): string {
  const z = (t.steuer_split ?? []).find((s) => s.art === "eust")?.zeitraum;
  return z && /^\d{4}-\d{2}$/.test(z) ? z : String(t.booking_date).slice(0, 7);
}
const monatBerlin = (iso: string) => new Date(iso).toLocaleDateString("sv-SE", { timeZone: "Europe/Berlin" }).slice(0, 7);

/** Umsatzsteuer-Rechnung je Monat eines Jahres (bis zum laufenden Monat). */
export async function ladeUstMonate(jahr: number, sb: Sb = createServiceClient()): Promise<UstMonat[]> {
  const heute = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Berlin" });
  const bisMonat = String(jahr) === heute.slice(0, 4) ? heute.slice(0, 7) : `${jahr}-12`;
  const monate = Array.from({ length: 12 }, (_, i) => `${jahr}-${String(i + 1).padStart(2, "0")}`).filter((m) => m <= bisMonat);
  if (!monate.length) return [];

  const [bestellungen, buchungen, posten, nachmeldung] = await Promise.all([
    alle<{ created_at: string; land: string | null; umsatz_eur: number; storniert: boolean }>((from, to) =>
      sb.from("kunden_bestellungen").select("created_at, land, umsatz_eur, storniert")
        .gte("created_at", `${jahr - 1}-12-31T00:00:00Z`).lt("created_at", `${jahr + 1}-01-01T23:00:00Z`).order("created_at").range(from, to),
    ),
    // Bis Mitte Januar laden: DHL-Express-EUSt für Dezember wird erst im Januar abgebucht
    alle<{ booking_date: string; amount: number; kategorie: string | null; account_iban: string | null; steuer_split: SteuerSplit[] | null }>((from, to) =>
      sb.from("bank_transactions").select("booking_date, amount, kategorie, account_iban, steuer_split")
        .gte("booking_date", `${jahr}-01-01`).lte("booking_date", `${jahr + 1}-01-31`).order("booking_date").order("id").range(from, to),
    ),
    alle<{ zeitraum: string; richtung: string; ist_betrag: number; soll_betrag: number; soll_schaetzung: boolean | null; ist_quelle: string | null; faellig_am: string | null; bezahlt_am: string | null }>((from, to) =>
      sb.from("steuer_posten").select("zeitraum, richtung, ist_betrag, soll_betrag, soll_schaetzung, ist_quelle, faellig_am, bezahlt_am").eq("art", "ust_va").eq("jahr", jahr).range(from, to),
    ),
    sb.from("steuer_posten").select("ist_betrag").eq("art", "ust_nachzahlung").eq("zeitraum", SALON_NACHMELDUNG_ZEITRAUM).maybeSingle()
      .then((r) => (r.data ?? null) as { ist_betrag: number } | null),
  ]);
  const salonNachgemeldet = Number(nachmeldung?.ist_betrag ?? 0) > 0;

  const leer = () => ({ shopDe: 0, shopEu: 0, shopDritt: 0, salon: 0, vstBasis: 0, eustAbb: 0 });
  const acc = new Map(monate.map((m) => [m, leer()]));
  for (const b of bestellungen) {
    if (b.storniert) continue;
    const a = acc.get(monatBerlin(b.created_at));
    if (!a) continue;
    const land = b.land ?? "DE";
    const wert = Number(b.umsatz_eur) || 0;
    if (land === "DE") a.shopDe += wert;
    else if (EU.has(land)) a.shopEu += wert;
    else a.shopDritt += wert;
  }
  for (const t of buchungen) {
    const betrag = Number(t.amount);
    const k = t.kategorie ?? "";
    // EUSt zählt im Monat der Zollrechnung (steuer_split.zeitraum, siehe eustMonat), nicht der Abbuchung
    if (k === "st_eust") {
      if (betrag >= 0) continue;
      const a = acc.get(eustZeitraum(t));
      if (a) a.eustAbb -= betrag;
      continue;
    }
    const a = acc.get(String(t.booking_date).slice(0, 7));
    if (!a) continue;
    if (t.account_iban === SALON_KONTO && k.startsWith("ein_")) a.salon += betrag;
    else if (betrag < 0 && VST_KATEGORIEN.has(k)) a.vstBasis -= betrag;
  }
  const fa = new Map(posten.map((p) => [p.zeitraum, p]));

  return monate.map((m) => {
    const a = acc.get(m)!;
    const ust = ((a.shopDe + a.salon) * 19) / 119;
    const vorsteuer = (a.vstBasis * 19) / 119;
    const eust = a.eustAbb * EUST_ANTEIL;
    const p = fa.get(m);
    const vz = p?.richtung === "erstattung" ? -1 : 1;
    let finanzamt: number | null = null;
    let quelle: UstMonat["quelle"] = null;
    if (p && Number(p.ist_betrag) !== 0) {
      finanzamt = vz * Number(p.ist_betrag);
      quelle = p.ist_quelle === "bank" ? "konto" : "eingetragen";
    } else if (p && Number(p.soll_betrag) !== 0) {
      finanzamt = vz * Number(p.soll_betrag);
      quelle = p.soll_schaetzung ? "schaetzung" : "eingetragen";
    }
    const berechnet = r0(ust - vorsteuer - eust);
    const laufend = m === heute.slice(0, 7);
    const faellig = p?.faellig_am?.slice(0, 10) ?? ustFaelligkeit(m);
    let stand: UstStand;
    if (p && Number(p.ist_betrag) !== 0)
      stand = { betrag: r0(vz * Number(p.ist_betrag)), status: vz < 0 ? "erstattet" : "bezahlt", faellig, datum: p.bezahlt_am?.slice(0, 10) ?? null };
    else if (p && Number(p.soll_betrag) !== 0 && !p.soll_schaetzung)
      stand = { betrag: r0(vz * Number(p.soll_betrag)), status: "gemeldet", faellig, datum: null };
    else stand = { betrag: berechnet, status: laufend ? "laufend" : "berechnet", faellig, datum: null };
    return {
      monat: m,
      shopDe: r0(a.shopDe),
      shopEu: r0(a.shopEu),
      shopDritt: r0(a.shopDritt),
      salon: r0(a.salon),
      ust: r0(ust),
      salonUst: r0((a.salon * 19) / 119),
      salonFehlt: SALON_NICHT_GEMELDET.includes(m),
      salonNachgemeldet:
        SALON_NICHT_GEMELDET.includes(m) &&
        (salonNachgemeldet || (finanzamt !== null && m in GEMELDET_OHNE_SALON && finanzamt - GEMELDET_OHNE_SALON[m] >= (a.salon * 19) / 119 / 2)),
      vorsteuer: r0(vorsteuer),
      eust: r0(eust),
      berechnet,
      finanzamt: finanzamt === null ? null : r0(finanzamt),
      quelle,
      laufend,
      stand,
    };
  });
}

/**
 * Echte Einfuhrumsatzsteuer je Monat eines Jahres (für Einnahmen & Ausgaben): Zoll-Abbuchungen
 * (Kategorie st_eust) im Monat der Zollrechnung (eustZeitraum, wie ladeUstMonate), davon der
 * EUSt-Anteil. Lädt bis Ende Januar des Folgejahres, weil Dezember-EUSt erst im Januar abgebucht wird.
 */
export async function eustJeMonat(jahr: number, sb: Sb = createServiceClient()): Promise<EustMonat[]> {
  const buchungen = await alle<{ booking_date: string; amount: number; steuer_split: SteuerSplit[] | null }>((from, to) =>
    sb.from("bank_transactions").select("booking_date, amount, steuer_split").eq("kategorie", "st_eust")
      .gte("booking_date", `${jahr}-01-01`).lte("booking_date", `${jahr + 1}-01-31`).order("booking_date").order("id").range(from, to),
  );
  const by = new Map<string, EustMonat>();
  for (const t of buchungen) {
    const betrag = Number(t.amount);
    if (!(betrag < 0)) continue;
    const monat = eustZeitraum(t);
    if (monat.slice(0, 4) !== String(jahr)) continue;
    const m = by.get(monat) ?? { monat, abbuchung: 0, eust: 0, anzahl: 0 };
    m.abbuchung -= betrag;
    m.anzahl += 1;
    by.set(monat, m);
  }
  const r2 = (x: number) => Math.round(x * 100) / 100;
  return [...by.values()]
    .map((m) => ({ ...m, abbuchung: r2(m.abbuchung), eust: r2(m.abbuchung * EUST_ANTEIL) }))
    .sort((a, b) => a.monat.localeCompare(b.monat));
}
