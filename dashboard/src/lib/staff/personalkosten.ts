// Personalkosten aus den echten Bankabgängen (nicht geschätzt):
//   • Targobank (Gehaltskonto): Netto-Gehälter (aus_personal) + Krankenkassen/SV (aus_sozialversicherung)
//   • Sparkasse: Lohnsteuer ans Finanzamt (st_lohnsteuer)
// Summe = Brutto + Arbeitgeberanteil (Netto + AN-/AG-SV + Umlagen + Lohnsteuer).
//
// Zuordnung je Lohnmonat (nicht Buchungsmonat): Gehalt "NOVEMBER GEHALT" am 01.12. gehört
// zum November, "LOHNST NOV.26" am 15.12. ebenso, Krankenkasse "BEITRAG 1126" auch.
// Netto wird per Name dem Mitarbeiter → Abteilung zugeordnet; Krankenkassen + Lohnsteuer
// sind Sammelbeträge und werden nach Anteil an den Netto-Auszahlungen verteilt.
//
// Erstattungen der Bundesagentur für Arbeit (ein_erstattung_personal, z. B. Eingliederungs-
// zuschuss) kommen später aufs Gehaltskonto zurück. Sie ändern die Gesamtkosten NICHT, sondern
// stehen daneben ("kommt zurück") + "nach Erstattung". Zahlung bis zum 19. gilt für den
// Vormonat (Gutschrift 01.12. = November), ab dem 20. für den laufenden Monat.

import type { StaffMember } from "@/lib/types";
import type { SteuerSplit } from "@/lib/bank/kategorien";
import { namePasst, type Lohnabrechnung } from "@/lib/lohn/datev";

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
  /** Netto je Person/Posten (für die Prognose). key = Mitarbeitername oder Text. */
  posten: Array<{ key: string; team: string; aktiv: boolean; betrag: number }>;
  /** Gutschriften der Bundesagentur für diesen Lohnmonat (positiv). Nicht in `gesamt` enthalten. */
  erstattung: number;
  erstattungen: Array<{ datum: string; betrag: number }>;
  /** gesamt − erstattung */
  nachErstattung: number;
}

export interface Prognose extends MonatKosten {
  /** true = exakte Zahlen aus der importierten Lohnabrechnung statt Median-Schätzung. */
  ausLohnabrechnung?: boolean;
  /** Basis-Monate (vollständig), aus denen der Median gebildet wurde. */
  basis: string[];
  /** Im Prognosemonat schon abgebucht (Netto + SV + LSt, nach Lohnmonat). */
  bereitsGebucht: number;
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

/** Lohnmonat einer Erstattung (Bundesagentur): bis zum 19. der Vormonat, ab dem 20. der laufende. */
export function erstattungsMonat(booking_date: string): string {
  const b = booking_date.slice(0, 10);
  const monat = b.slice(0, 7);
  return Number(b.slice(8, 10)) >= 20 ? monat : minusMonat(monat);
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
  // Monatswörter/"GEHALT" raus, damit derselbe Empfänger über Monate denselben Schlüssel hat
  const t = (m ? m[1] : p)
    .split(" ")
    .filter((w) => !MONATSWORT[norm(w)] && !/^(GEHALT|FUER|FÜR|LOHN)$/i.test(w))
    .join(" ");
  return (t || p).slice(0, 60);
}

const r2 = (n: number) => Math.round(n * 100) / 100;

export function berechnePersonalkosten(txs: PersonalTx[], members: StaffMember[]): MonatKosten[] {
  type Acc = {
    netto: number; sv: number; lst: number; lstGebucht: boolean;
    erst: Array<{ datum: string; betrag: number }>;
    team: Map<string, { netto: number; personen: Set<string> }>;
    ohne: Map<string, number>;
    posten: Map<string, { team: string; aktiv: boolean; betrag: number }>;
  };
  const monate = new Map<string, Acc>();
  const get = (k: string) => {
    let a = monate.get(k);
    if (!a) { a = { netto: 0, sv: 0, lst: 0, lstGebucht: false, erst: [], team: new Map(), ohne: new Map(), posten: new Map() }; monate.set(k, a); }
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
      const pk = m ? m.name : kurzText(tx);
      const p = a.posten.get(pk) ?? { team: key, aktiv: m ? m.active : true, betrag: 0 };
      p.betrag += betrag;
      a.posten.set(pk, p);
    } else if (tx.kategorie === "aus_sozialversicherung") {
      get(svMonat(tx)).sv += betrag;
    } else if (tx.kategorie === "ein_erstattung_personal") {
      get(erstattungsMonat(tx.booking_date)).erst.push({ datum: tx.booking_date.slice(0, 10), betrag: Number(tx.amount) });
    } else if (tx.kategorie === "st_lohnsteuer") {
      const a = get(lstMonat(tx));
      a.lst += betrag;
      a.lstGebucht = true;
    } else {
      // Sammel-Abbuchung des Finanzamts (z. B. LSt + USt + GewSt in einer Buchung, Kategorie st_ust):
      // nur der Lohnsteuer-Anteil laut Aufteilung zählt zum Personal.
      for (const x of tx.steuer_split ?? []) {
        if (x.art !== "lst_anmeldung" || !/^\d{4}-\d{2}$/.test(x.zeitraum)) continue;
        const a = get(x.zeitraum);
        a.lst += Number(x.betrag) * (Number(tx.amount) < 0 ? 1 : -1);
        a.lstGebucht = true;
      }
    }
  }

  const out: MonatKosten[] = [];
  for (const [monat, a] of monate) {
    const abgaben = a.sv + a.lst;
    const erst = a.erst.reduce((s, e) => s + e.betrag, 0);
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
      posten: [...a.posten.entries()].map(([key, p]) => ({ key, ...p, betrag: r2(p.betrag) })),
      erstattung: r2(erst),
      erstattungen: a.erst.map((e) => ({ ...e, betrag: r2(e.betrag) })),
      nachErstattung: r2(a.netto + abgaben - erst),
    });
  }
  return out.sort((x, y) => y.monat.localeCompare(x.monat));
}

function median(xs: number[]): number {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const h = Math.floor(s.length / 2);
  return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2;
}

/**
 * Voraussichtliche Kosten für `monat` OHNE Einmalzahlungen (Bonus, Nachzahlungen):
 * je Person der Median ihrer Netto-Zahlungen der letzten 3 vollständigen Monate,
 * Krankenkassen und Lohnsteuer ebenfalls als Median. Ein Bonus in einem der drei
 * Monate fällt dadurch heraus (Median statt Durchschnitt).
 * Berücksichtigt werden aktive Mitarbeiter, die im letzten vollständigen Monat bezahlt wurden.
 */
export function prognose(
  monate: MonatKosten[], monat: string,
  lohn?: { abrechnung: Lohnabrechnung | null; mitglieder: Array<Pick<StaffMember, "name" | "team" | "active">> },
): Prognose | null {
  const basisMonate = monate.filter((m) => m.vollstaendig && m.monat < monat).slice(0, 3);
  if (basisMonate.length === 0) return null;
  const letzter = basisMonate[0];
  const abr = lohn?.abrechnung && lohn.abrechnung.monat === monat ? lohn.abrechnung : null;

  const nettoJePosten = new Map<string, { team: string; aktiv: boolean; werte: number[] }>();
  for (const m of basisMonate) {
    for (const p of m.posten) {
      const x = nettoJePosten.get(p.key) ?? { team: p.team, aktiv: p.aktiv, werte: [] };
      x.werte.push(p.betrag);
      nettoJePosten.set(p.key, x);
    }
  }
  const imLetzten = new Set(letzter.posten.map((p) => p.key));
  let posten = [...nettoJePosten.entries()]
    .filter(([key, x]) => imLetzten.has(key) && x.aktiv)
    .map(([key, x]) => ({ key, team: x.team, aktiv: true, betrag: r2(median(x.werte)) }));
  let sv = median(basisMonate.map((m) => m.sv));
  let lst = median(basisMonate.map((m) => m.lohnsteuer));

  // Lohnabrechnung des Monats importiert → exakte Auszahlungen je Person, Beitragsnachweise, Lohnsteuer-Anmeldung.
  // Weitere Abgänge ohne Lohnabrechnung (z. B. Firmenfitness-Rechnung) bleiben als Schätzung dabei.
  if (abr) {
    const mitglieder = lohn!.mitglieder;
    const ausAbr = abr.personen.map((p) => {
      const m = mitglieder.filter((x) => namePasst(x.name, p.name));
      const mg = m.length === 1 ? m[0] : null;
      return { key: mg ? mg.name : p.name, team: mg ? mg.team : "ohne", aktiv: true, betrag: r2(p.auszahlung) };
    });
    const weitere = posten.filter((p) => !abr.personen.some((x) => namePasst(p.key, x.name)) && !mitglieder.some((m) => m.name === p.key));
    posten = [...ausAbr, ...weitere];
    sv = abr.kk_summe;
    if (abr.lohnsteuer !== null) lst = abr.lohnsteuer;
  }

  const netto = posten.reduce((s, p) => s + p.betrag, 0);
  const abgaben = sv + lst;
  const erstattung = median(basisMonate.map((m) => m.erstattung));

  const team = new Map<string, { netto: number; personen: string[] }>();
  for (const p of posten) {
    const t = team.get(p.team) ?? { netto: 0, personen: [] };
    t.netto += p.betrag;
    if (p.team !== "ohne") t.personen.push(p.key);
    team.set(p.team, t);
  }
  const abteilungen: AbteilungKosten[] = [...team.entries()]
    .map(([t, x]) => {
      const ab = netto > 0 ? abgaben * (x.netto / netto) : 0;
      return { team: t, netto: r2(x.netto), abgaben: r2(ab), gesamt: r2(x.netto + ab), personen: x.personen.sort() };
    })
    .sort((x, y) => (x.team === "ohne" ? 1 : 0) - (y.team === "ohne" ? 1 : 0) || y.gesamt - x.gesamt);

  const gebucht = monate.find((m) => m.monat === monat);
  return {
    monat,
    netto: r2(netto),
    sv: r2(sv),
    lohnsteuer: r2(lst),
    gesamt: r2(netto + abgaben),
    targobank: r2(netto + sv),
    sparkasse: r2(lst),
    vollstaendig: false,
    abteilungen,
    ohneZuordnung: posten.filter((p) => p.team === "ohne").map((p) => ({ text: p.key, betrag: p.betrag })),
    posten,
    erstattung: r2(erstattung),
    erstattungen: gebucht?.erstattungen ?? [],
    nachErstattung: r2(netto + abgaben - erstattung),
    basis: basisMonate.map((m) => m.monat),
    bereitsGebucht: gebucht ? gebucht.gesamt : 0,
    ausLohnabrechnung: !!abr,
  };
}
