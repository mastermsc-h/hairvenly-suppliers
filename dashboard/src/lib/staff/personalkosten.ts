// Personalkosten aus den echten Bankabgängen (nicht geschätzt):
//   • Targobank (Gehaltskonto): Netto-Gehälter (aus_personal) + Krankenkassen/SV (aus_sozialversicherung)
//   • Sparkasse: Lohnsteuer ans Finanzamt (st_lohnsteuer)
// Summe = Brutto + Arbeitgeberanteil (Netto + AN-/AG-SV + Umlagen + Lohnsteuer).
//
// Zuordnung je Lohnmonat (nicht Buchungsmonat): Gehalt "NOVEMBER GEHALT" am 01.12. gehört
// zum November, "LOHNST NOV.26" am 15.12. ebenso, Krankenkasse "BEITRAG 1126" auch.
// Netto wird per Name dem Mitarbeiter → Abteilung zugeordnet; Krankenkassen + Lohnsteuer
// sind Sammelbeträge und werden nach Anteil an den Netto-Auszahlungen verteilt.

import type { StaffMember } from "@/lib/types";
import type { SteuerSplit } from "@/lib/bank/kategorien";

export interface PersonalTx {
  booking_date: string;
  amount: number;
  kategorie: string;
  counterparty_name: string | null;
  purpose: string | null;
  account_iban: string | null;
  steuer_split: SteuerSplit[] | null;
}

export interface AbteilungKosten {
  team: string; // StaffTeam oder "ohne"
  netto: number;
  abgaben: number; // anteilige Krankenkassen + Lohnsteuer
  gesamt: number;
  personen: string[];
}

export interface MonatKosten {
  monat: string; // YYYY-MM
  netto: number;
  sv: number;
  lohnsteuer: number;
  gesamt: number;
  targobank: number; // Netto + SV
  sparkasse: number; // Lohnsteuer
  vollstaendig: boolean; // Lohnsteuer für den Monat schon abgebucht
  abteilungen: AbteilungKosten[];
  ohneZuordnung: Array<{ text: string; betrag: number }>;
}

const MONATSWORT: Record<string, number> = {
  JANUAR: 1, FEBRUAR: 2, MAERZ: 3, MARZ: 3, APRIL: 4, MAI: 5, JUNI: 6, JULI: 7,
  AUGUST: 8, SEPTEMBER: 9, OKTOBER: 10, NOVEMBER: 11, DEZEMBER: 12,
};

function norm(s: string): string {
  return s
    .toUpperCase()
    .replace(/Ä/g, "AE").replace(/Ö/g, "OE").replace(/Ü/g, "UE").replace(/ß/g, "SS")
    .normalize("NFD").replace(/[̀-ͯ]/g, "")
    .replace(/[^A-Z0-9]+/g, " ")
    .trim();
}

const ym = (y: number, m: number) => `${y}-${String(m).padStart(2, "0")}`;

function minusMonat(monat: string, n = 1): string {
  const [y, m] = monat.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 - n, 1));
  return ym(d.getUTCFullYear(), d.getUTCMonth() + 1);
}

/** Lohnmonat einer Gehaltsüberweisung. */
export function gehaltsMonat(tx: Pick<PersonalTx, "booking_date" | "purpose">): string {
  const b = tx.booking_date.slice(0, 10);
  const by = Number(b.slice(0, 4));
  const bm = Number(b.slice(5, 7));
  const words = norm(tx.purpose ?? "").split(" ");
  for (const w of words) {
    const m = MONATSWORT[w];
    if (m) {
      // "DEZEMBER GEHALT" im Januar gebucht → Vorjahr
      const y = m > bm + 1 ? by - 1 : by;
      return ym(y, m);
    }
  }
  // Ohne Monatswort: ab dem 20. gilt der laufende Monat, davor der Vormonat
  return Number(b.slice(8, 10)) >= 20 ? ym(by, bm) : minusMonat(ym(by, bm));
}

/** Beitragsmonat einer Krankenkassen-Buchung (Beitrag, Korrektur, AAG-Erstattung). */
export function svMonat(tx: Pick<PersonalTx, "booking_date" | "purpose">): string {
  const p = tx.purpose ?? "";
  const bmon = tx.booking_date.slice(0, 7);
  let m = p.match(/BEITRAG\s+(\d{2})(\d{2})\b/i); // "BEITRAG 1126"
  if (m) return ym(2000 + Number(m[2]), Number(m[1]));
  m = p.match(/Beitr(?:ae|ä)ge\s+(\d{2})\/(\d{2})\b/i); // "Beitraege 11/26"
  if (m) return ym(2000 + Number(m[2]), Number(m[1]));
  m = p.match(/(?:Beitr(?:ae|ä)ge|faellig am|fällig am)\s+\d{2}\.(\d{2})\.(20\d{2})/i); // "Beitraege 01.11.2026 - …"
  if (m) return ym(Number(m[2]), Number(m[1]));
  m = p.match(/AAG\s+\d{1,2}\.?\s*BIS\s+\d{1,2}\.\s*(\d{2})\.(20\d{2})/i); // "AAG 13. bis 20.11.2026"
  if (m) return ym(Number(m[2]), Number(m[1]));
  return bmon;
}

/** Lohnmonat einer Lohnsteuer-Abbuchung ("LOHNST NOV.26"), sonst Buchungsmonat − 1. */
export function lstMonat(tx: Pick<PersonalTx, "booking_date" | "steuer_split">): string {
  const s = (tx.steuer_split ?? []).find((x) => x.art === "lst_anmeldung" && /^\d{4}-\d{2}$/.test(x.zeitraum));
  return s ? s.zeitraum : minusMonat(tx.booking_date.slice(0, 7));
}

/** Mitarbeiter zu einer Gehaltsbuchung: alle Namensteile müssen vorkommen, die meisten Treffer gewinnen. */
function findeMitarbeiter(tx: PersonalTx, members: StaffMember[]): StaffMember | null {
  const text = ` ${norm(`${tx.counterparty_name ?? ""} ${tx.purpose ?? ""}`)} `;
  let best: StaffMember | null = null;
  let bestScore = 0;
  for (const m of members) {
    const teile = norm(m.name).split(" ").filter((t) => t.length >= 2);
    if (teile.length === 0) continue;
    if (!teile.every((t) => text.includes(` ${t} `))) continue;
    if (teile.length > bestScore) { best = m; bestScore = teile.length; }
  }
  return best;
}

function kurzText(tx: PersonalTx): string {
  if (tx.counterparty_name) return tx.counterparty_name;
  const p = (tx.purpose ?? "").replace(/\s+/g, " ");
  const m = p.match(/TBOL\s+(.+?)\s+(?:IBAN|BIC)\b/i);
  return (m ? m[1] : p).slice(0, 60);
}

const r2 = (n: number) => Math.round(n * 100) / 100;

export function berechnePersonalkosten(txs: PersonalTx[], members: StaffMember[]): MonatKosten[] {
  type Acc = {
    netto: number; sv: number; lst: number; lstGebucht: boolean;
    team: Map<string, { netto: number; personen: Set<string> }>;
    ohne: Map<string, number>;
  };
  const monate = new Map<string, Acc>();
  const get = (k: string) => {
    let a = monate.get(k);
    if (!a) { a = { netto: 0, sv: 0, lst: 0, lstGebucht: false, team: new Map(), ohne: new Map() }; monate.set(k, a); }
    return a;
  };

  for (const tx of txs) {
    const betrag = -Number(tx.amount); // Abgang positiv, Erstattung negativ
    if (tx.kategorie === "aus_personal") {
      const a = get(gehaltsMonat(tx));
      a.netto += betrag;
      const m = findeMitarbeiter(tx, members);
      const key = m ? m.team : "ohne";
      const t = a.team.get(key) ?? { netto: 0, personen: new Set<string>() };
      t.netto += betrag;
      if (m) t.personen.add(m.name);
      a.team.set(key, t);
      if (!m) { const k = kurzText(tx); a.ohne.set(k, (a.ohne.get(k) ?? 0) + betrag); }
    } else if (tx.kategorie === "aus_sozialversicherung") {
      get(svMonat(tx)).sv += betrag;
    } else if (tx.kategorie === "st_lohnsteuer") {
      const a = get(lstMonat(tx));
      a.lst += betrag;
      a.lstGebucht = true;
    }
  }

  const out: MonatKosten[] = [];
  for (const [monat, a] of monate) {
    const abgaben = a.sv + a.lst;
    const abteilungen: AbteilungKosten[] = [...a.team.entries()].map(([team, t]) => {
      const anteil = a.netto > 0 ? t.netto / a.netto : 0;
      const ab = abgaben * anteil;
      return { team, netto: r2(t.netto), abgaben: r2(ab), gesamt: r2(t.netto + ab), personen: [...t.personen].sort() };
    });
    // Monat ohne Netto (nur SV/LSt) → als "ohne Zuordnung" ausweisen, damit die Summe stimmt
    if (a.netto <= 0 && abgaben !== 0) abteilungen.push({ team: "ohne", netto: 0, abgaben: r2(abgaben), gesamt: r2(abgaben), personen: [] });
    abteilungen.sort((x, y) => (x.team === "ohne" ? 1 : 0) - (y.team === "ohne" ? 1 : 0) || y.gesamt - x.gesamt);
    out.push({
      monat,
      netto: r2(a.netto),
      sv: r2(a.sv),
      lohnsteuer: r2(a.lst),
      gesamt: r2(a.netto + abgaben),
      targobank: r2(a.netto + a.sv),
      sparkasse: r2(a.lst),
      vollstaendig: a.lstGebucht,
      abteilungen,
      ohneZuordnung: [...a.ohne.entries()].map(([text, betrag]) => ({ text, betrag: r2(betrag) })).sort((x, y) => y.betrag - x.betrag),
    });
  }
  return out.sort((x, y) => y.monat.localeCompare(x.monat));
}
