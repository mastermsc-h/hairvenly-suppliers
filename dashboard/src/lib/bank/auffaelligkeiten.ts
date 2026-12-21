/**
 * Auffälligkeiten auf den Geschäftskonten (Kontoumsätze-Seite, Warnbanner ganz oben).
 * Rein funktional (keine Imports zur Laufzeit) — Smoke-Test: scripts/smoke/bank-auffaelligkeiten.spec.mjs.
 * Ergänzt die Lieferanten-Prüfung (zahlungs-pruefung.ts), die Rechnungsnummern bei Amanda/Ebru prüft.
 *
 * Stufen: "rot" = sofort handeln (Geld weg / Zahlung geplatzt), "gelb" = bitte anschauen.
 * Umsatz-bezogene Warnungen haben einen Schlüssel "<regel>:<bank_transaction_id>" und lassen sich
 * abhaken (Tabelle zahlungs_warnungen_quittiert). Zustands-Warnungen (Kontostand, Abruf) verschwinden
 * von selbst, sobald der Zustand wieder passt.
 */

import { namePasst, type Lohnabrechnung } from "../lohn/datev";

export type AuffTx = {
  id: string;
  account_iban: string | null;
  booking_date: string; // YYYY-MM-DD
  amount: number;
  counterparty_name: string | null;
  purpose: string | null;
  posting_text: string | null;
  kategorie: string | null;
};

export type AuffRegel =
  | "rueckbuchung"
  | "mahnung"
  | "zinsen"
  | "doppelt"
  | "ungewoehnlich_hoch"
  | "neuer_empfaenger"
  | "saldo_negativ"
  | "gehaltskonto_knapp"
  | "shopify_fehlt"
  | "abruf_alt"
  | "unklar_alt";

export type Auffaelligkeit = {
  schluessel: string | null; // null = nicht abhakbar (Zustand)
  regel: AuffRegel;
  stufe: "rot" | "gelb";
  titel: string;
  text: string;
  datum?: string;
  betrag?: number;
  konto?: string | null;
  txId?: string;
  /** Nur gehaltskonto_knapp: vorausgerechnete Abbuchungstage mit Kontostand danach. */
  termine?: PrognoseTag[];
};

export type PrognoseTag = { datum: string; posten: { label: string; betrag: number }[]; summe: number; saldo: number };

export type AuffOptionen = {
  heute: string; // YYYY-MM-DD (Berlin)
  berlinStunde: number;
  jetztMs: number;
  letzterAbruf: string | null; // ISO
  salden: { iban: string; saldo: number }[];
  fensterTage?: number; // Umsätze der letzten n Tage prüfen (Standard 14)
  /** Geplante Einzelzahlungen fürs Gehaltskonto (aus der Liquiditätsvorschau): betrag < 0 = Abgang. */
  geplantGehaltskonto?: GeplanteZahlung[];
  /** Einmalig verschobene Gehaltstermine (Tabelle gehalt_termin_aenderungen). */
  terminAenderungen?: TerminAenderung[];
  /** Bruttogehälter aus dem Mitarbeiterbereich (staff_salary_changes) — für Gehaltserhöhungen. */
  gehaelter?: GehaltVerlauf[];
  /** Importierte Lohnabrechnungen: für ihren Monat gelten exakte Auszahlungen und Krankenkassen. */
  lohnabrechnungen?: Lohnabrechnung[];
};

export type TerminAenderung = { person: string; fuer_monat: string; neues_datum: string };
export type GehaltVerlauf = { name: string; aenderungen: { ab: string; brutto: number }[] };
/** Netto steigt bei Gehaltserhöhung nur um gut die Hälfte des Bruttos (Lohnsteuer + Sozialabgaben);
 *  geeicht an Mustafa 2.600 → 1.778 € und Mehmet 4.800 → 3.016 € netto. */
const NETTO_ANTEIL_ERHOEHUNG = 0.56;

export type GeplanteZahlung = { datum: string; betrag: number; label: string };

/** Planposten der Liquiditätsvorschau, die übers Gehaltskonto laufen (Bonus, Löhne, Krankenkassen) —
 *  Steuern (Lohnsteuer …) gehen vom Sparkassen-Konto ab und zählen nicht. */
export function geplanteFuersGehaltskonto(
  liste: Array<{ datum?: string; betrag?: number; notiz?: string; einnahme?: boolean }> | null | undefined,
): GeplanteZahlung[] {
  const out: GeplanteZahlung[] = [];
  for (const z of liste ?? []) {
    const notiz = String(z.notiz ?? "");
    const betrag = Number(z.betrag);
    if (!z.datum || !/^\d{4}-\d{2}-\d{2}$/.test(z.datum) || !Number.isFinite(betrag) || betrag === 0) continue;
    if (!/(bonus|pr(ä|ae)mie|lohn|l(ö|oe)hne|gehalt|krankenkass|sozialvers|personal|mitarbeiter|weihnachtsgeld|urlaubsgeld)/i.test(notiz)) continue;
    if (/(steuer|finanzamt)/i.test(notiz)) continue;
    const label = "Geplant: " + notiz.replace(/\s*\([^)]*\)\s*/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);
    out.push({ datum: z.datum, betrag: z.einnahme ? Math.abs(betrag) : -Math.abs(betrag), label });
  }
  return out;
}

const TAG_MS = 86_400_000;
const tageZwischen = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / TAG_MS);
const plusTage = (iso: string, n: number) => new Date(Date.parse(iso) + n * TAG_MS).toISOString().slice(0, 10);
const eur0 = (n: number) => Math.round(n).toLocaleString("de-DE") + " €";
const eur = (n: number) => n.toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " €";

const TARGO_BLZ = "30020900";
/** Kategorien ohne echten Aufwand oder mit eigener Prüfung → keine Betrags-/Empfänger-Warnungen. */
const OHNE_BETRAGSPRUEFUNG = new Set(["umbuchung", "umbuchung_gehalt", "investition", "kredit_auszahlung", "aus_kredit", "privat", "aus_wareneinkauf", "aus_versand"]);
const istSteuer = (k: string | null) => !!k && k.startsWith("st_");

const RE_RUECK = /R(Ü|UE)CKLASTSCHRIFT|MANGELS\s+DECKUNG|R(Ü|UE)CKBUCHUNG|RETOURE\s+LASTSCHRIFT|LASTSCHRIFTR(Ü|UE)CKGABE|R(Ü|UE)CKGABE\s+LASTSCHRIFT|NICHT\s+EINGEL(Ö|OE)ST/i;
const RE_MAHNUNG = /\bMAHNUNG|MAHNGEB(Ü|UE)HR|INKASSO|S(Ä|AE)UMNISZUSCHL|VOLLSTRECKUNG|PF(Ä|AE)NDUNG/i;
const RE_ZINSEN = /(SOLL|(Ü|UE)BERZIEHUNGS)\s?ZINS|DISPOZINS|GEDULDETE\s+(Ü|UE)BERZIEHUNG/i;

/** Verwendungszweck ohne BIC-Schreibweise (wie rows.ts normZweck — hier ohne Import, wegen Smoke-Test). */
export function normZweck(p: string | null | undefined): string {
  return (p ?? "").replace(/BIC:?\s*[A-Z0-9]{8,11}/gi, " ").replace(/:[A-Z0-9]{8,11}(?=\s+IBAN)/g, " ").toLowerCase().replace(/[^a-z0-9]/g, "");
}

export function normName(n: string | null): string {
  return (n ?? "").toLowerCase().replace(/\b(gmbh|ag|kg|co|e\.?\s?k\.?|ug|se|ltd|limited)\b/g, "").replace(/[^a-z0-9äöüß]+/g, " ").trim();
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

// ── Kontostand-Vorschau aus wiederkehrenden Buchungen ───────────────────────

const WT = ["So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"];
export const datumKurz = (iso: string) => `${WT[new Date(iso + "T12:00:00Z").getUTCDay()]} ${iso.slice(8, 10)}.${iso.slice(5, 7)}.`;
const plusMonat = (ym: string, n: number) => {
  const d = new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)) - 1 + n, 1));
  return d.toISOString().slice(0, 7);
};
const datumIn = (ym: string, tag: number) => {
  const letzter = new Date(Date.UTC(Number(ym.slice(0, 4)), Number(ym.slice(5, 7)), 0)).getUTCDate();
  return `${ym}-${String(Math.min(tag, letzter)).padStart(2, "0")}`;
};
/** Ostersonntag (Gauß/Meeus). */
function ostersonntag(y: number): string {
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), e = b % 4;
  const f = Math.floor((b + 8) / 25), g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4), k = c % 4, l = (32 + 2 * e + 2 * i - h - k) % 7, m = Math.floor((a + 11 * h + 22 * l) / 451);
  const mon = Math.floor((h + l - 7 * m + 114) / 31), tag = ((h + l - 7 * m + 114) % 31) + 1;
  return `${y}-${String(mon).padStart(2, "0")}-${String(tag).padStart(2, "0")}`;
}
/** Bankarbeitstag (TARGET): Mo–Fr ohne Neujahr, Karfreitag, Ostermontag, 1. Mai, 25./26. Dez. */
export function istBankTag(iso: string): boolean {
  const wd = new Date(iso + "T12:00:00Z").getUTCDay();
  if (wd === 0 || wd === 6) return false;
  if (["01-01", "05-01", "12-25", "12-26"].includes(iso.slice(5))) return false;
  const ostern = ostersonntag(Number(iso.slice(0, 4)));
  return iso !== plusTage(ostern, -2) && iso !== plusTage(ostern, 1);
}
/** Kein Bankarbeitstag → nächster (Banken buchen am nächsten Bankarbeitstag). */
const naechsterBankTag = (iso: string) => {
  let d = iso;
  while (!istBankTag(d)) d = plusTage(d, 1);
  return d;
};
/** Wie viele Bankarbeitstage liegen nach diesem Tag noch im selben Monat? (26.11.2026 → 2 = drittletzter) */
function bankTageDanach(iso: string): number {
  let n = 0;
  for (let d = plusTage(iso, 1); d.slice(0, 7) === iso.slice(0, 7); d = plusTage(d, 1)) if (istBankTag(d)) n++;
  return n;
}
/** Der Bankarbeitstag im Monat ym, nach dem noch n Bankarbeitstage kommen. */
function bankTagVomEnde(ym: string, n: number): string {
  let d = datumIn(ym, 31);
  let rest = n;
  while (true) {
    if (istBankTag(d)) {
      if (rest === 0) return d;
      rest--;
    }
    d = plusTage(d, -1);
  }
}
/** Gleiche „Art“ Buchung: Kategorie + Empfänger; generische Namen (Echtzeitüberweisung …) nur über die Kategorie. */
function gruppeVon(t: AuffTx): string {
  const n = normName(t.counterparty_name);
  const generisch = !n || /(berweisung|echtzeit|lastschrift|gutschrift|dauerauftrag)/.test(n);
  return `${t.kategorie ?? "?"}|${generisch ? "" : n}|${t.amount < 0 ? "-" : "+"}`;
}
/** Person bei Lohnüberweisungen (Empfängername oder „TBOL VORNAME NACHNAME …“ im Zweck). */
function personVon(t: AuffTx): string {
  if (t.kategorie !== "aus_personal") return "";
  const n = normName(t.counterparty_name);
  if (n && !/(berweisung|echtzeit|lastschrift|gutschrift|dauerauftrag)/.test(n)) return n;
  const m = /TBOL\s+([A-ZÄÖÜ-]+(?:\s+[A-ZÄÖÜ-]+)?)/.exec((t.purpose ?? "").toUpperCase());
  return m ? m[1].toLowerCase() : "";
}
/** Feinere Art als gruppeVon: zusätzlich Person und Monatshälfte (Anfang/Ende) — für den Betragsvergleich. */
const feinVon = (t: AuffTx) => `${gruppeVon(t)}|${personVon(t)}|${Number(t.booking_date.slice(8, 10)) >= 22 ? "E" : "A"}`;
const RE_EINMALIG = /BONUS|PR(Ä|AE)MIE|WEIHNACHTSGELD|URLAUBSGELD|ABFINDUNG|NACHZAHLUNG|NACHBERECHNUNG|KORREKTUR/i;

function labelVon(t: AuffTx): string {
  if (t.kategorie === "aus_personal") return "Löhne/Personal";
  if (t.kategorie === "aus_sozialversicherung") return t.amount < 0 ? "Krankenkassen" : "Erstattung Krankenkasse";
  if (t.kategorie === "ein_erstattung_personal") return "Erstattung Lohnfortzahlung";
  if (t.kategorie === "aus_miete") return "Miete";
  const n = t.counterparty_name?.trim();
  return n && !/(BERWEISUNG|ECHTZEIT)/i.test(n) ? n : "Sonstiges";
}

/**
 * Rechnet den Kontostand eines Kontos Tag für Tag voraus. Vorlage = Buchungen des letzten vollen
 * Monats, die es auch im Monat davor gab (wiederkehrend: Löhne, Krankenkassen, Miete, Strom …),
 * auf denselben Tag im Monat gelegt (Wochenende → Montag). Was diesen Monat schon gebucht ist
 * (gleiche Art, Betrag ±35 %, ±7 Tage), fällt weg. Überträge, Privat und Einmaliges zählen nicht.
 */
export function prognoseKonto(txs: AuffTx[], iban: string, saldo: number, heute: string, tage = 35, geplantExtra: GeplanteZahlung[] = [],
  extra: { terminAenderungen?: TerminAenderung[]; gehaelter?: GehaltVerlauf[]; lohnabrechnungen?: Lohnabrechnung[] } = {}):
  { tage: PrognoseTag[]; ersterMinus: PrognoseTag | null; tiefster: PrognoseTag } | null {
  const eigene = txs.filter((t) => t.account_iban === iban && t.amount !== 0 && !(t.kategorie ?? "").startsWith("umbuchung") && t.kategorie !== "privat" && t.kategorie !== "info");
  const m0 = heute.slice(0, 7), m1 = plusMonat(m0, -1), m2 = plusMonat(m0, -2), m3 = plusMonat(m0, -3);
  const davor = new Set(eigene.filter((t) => t.booking_date.startsWith(m2)).map(gruppeVon));
  const roh1 = eigene.filter((t) => t.booking_date.startsWith(m1) && davor.has(gruppeVon(t)));

  // Vorlage je feiner Art gegen die Monate davor prüfen: liegt die Summe mehr als 35 % ÜBER dem üblichen
  // Wert (Bonus im Gehalt, Krankenkassen-Nachberechnung …), gilt der übliche Wert (Buchungen anteilig
  // gekürzt, Termine bleiben). Weniger als üblich bleibt stehen (z. B. Stunden reduziert).
  // Einmaliges ohne Vorgeschichte (Bonus als eigene Überweisung) fällt ganz raus.
  const summeJeMonat = (fein: string, ym: string) => {
    const xs = eigene.filter((t) => t.booking_date.startsWith(ym) && feinVon(t) === fein);
    return xs.length ? xs.reduce((a, t) => a + t.amount, 0) : null;
  };
  const personMitVorgeschichte = new Set(
    eigene.filter((t) => (t.booking_date.startsWith(m2) || t.booking_date.startsWith(m3)) && personVon(t)).map((t) => `${gruppeVon(t)}|${personVon(t)}`),
  );
  // Neue Mitarbeiterin: Kam im Vormonat zweimal etwas (Anfang: erstes Gehalt nachgezahlt, Ende: Gehalt
  // pünktlich) und im Monat davor noch nichts, gilt nur der spätere Termin. Wer schon vorher bezahlt wurde,
  // behält seinen Termin (eine zusätzliche Überweisung ist dann Bonus o. Ä. und fällt unten raus).
  const haelfte = (t: AuffTx) => (Number(t.booking_date.slice(8, 10)) >= 22 ? "E" : "A");
  const termine = (ym: string, person: string, g: string) =>
    new Set(eigene.filter((t) => t.booking_date.startsWith(ym) && personVon(t) === person && gruppeVon(t) === g).map(haelfte));
  const roh1Einmal = roh1.filter((t) => {
    const person = personVon(t);
    if (!person || haelfte(t) === "E" || termine(m1, person, gruppeVon(t)).size < 2) return true;
    return termine(m2, person, gruppeVon(t)).size > 0;
  });
  const jeFein = new Map<string, AuffTx[]>();
  for (const t of roh1Einmal) jeFein.set(feinVon(t), [...(jeFein.get(feinVon(t)) ?? []), t]);
  const vorlage: AuffTx[] = [];
  for (const [fein, xs] of jeFein) {
    const haupt = xs.reduce((m, t) => (Math.abs(t.amount) > Math.abs(m.amount) ? t : m), xs[0]);
    const summe = xs.reduce((a, t) => a + t.amount, 0);
    const hist = [m2, m3].map((ym) => summeJeMonat(fein, ym)).filter((x): x is number => x !== null);
    let faktor = 1;
    if (hist.length) {
      const ueblich = median(hist);
      if (Math.sign(ueblich) === Math.sign(summe) && Math.abs(summe) > Math.abs(ueblich) * 1.35) faktor = ueblich / summe;
    } else {
      const person = personVon(haupt);
      const einmalig = xs.some((t) => RE_EINMALIG.test(t.purpose ?? "")) ||
        (person !== "" && personMitVorgeschichte.has(`${gruppeVon(haupt)}|${person}`));
      if (einmalig) continue;
    }
    for (const t of xs) vorlage.push(faktor === 1 ? t : { ...t, amount: Math.round(t.amount * faktor * 100) / 100 });
  }
  if (!vorlage.length && !geplantExtra.length) return null;
  // Bruttogehalt je Person aus dem Mitarbeiterbereich (Name muss eindeutig passen, sonst nichts anpassen)
  const verlaufVon = (person: string): GehaltVerlauf | null => {
    if (!person) return null;
    const tokens = person.split(" ");
    const passend = (extra.gehaelter ?? []).filter((g) => {
      const n = g.name.toLowerCase().trim().split(/\s+/).filter(Boolean);
      return n.length > 0 && n.every((x) => tokens.includes(x));
    });
    return passend.length === 1 ? passend[0] : null;
  };
  const bruttoIm = (g: GehaltVerlauf, ym: string) => {
    const stichtag = `${ym}-15`;
    const gueltig = g.aenderungen.filter((a) => a.ab <= stichtag).sort((a, b) => a.ab.localeCompare(b.ab));
    return gueltig.length ? gueltig[gueltig.length - 1].brutto : null;
  };
  // Gehalt für welchen Monat? Anfang des Monats = Gehalt des Vormonats.
  const zeitraum = (datum: string) => (Number(datum.slice(8, 10)) >= 22 ? datum.slice(0, 7) : plusMonat(datum.slice(0, 7), -1));
  const nettoAngepasst = (v: AuffTx, datum: string) => {
    const g = v.kategorie === "aus_personal" ? verlaufVon(personVon(v)) : null;
    if (!g) return v.amount;
    const alt = bruttoIm(g, zeitraum(v.booking_date)), neu = bruttoIm(g, zeitraum(datum));
    if (alt === null || neu === null || alt === neu) return v.amount;
    return Math.round((v.amount - (neu - alt) * NETTO_ANTEIL_ERHOEHUNG) * 100) / 100;
  };
  const diesen = eigene.filter((t) => t.booking_date.startsWith(m0) && t.booking_date <= heute);
  const verbraucht = new Set<string>();
  const ende = plusTage(heute, tage);
  const geplant: { datum: string; label: string; betrag: number }[] = [];

  // Lohnabrechnung (exakt) je Lohnmonat: Auszahlung je Person, Krankenkassen-Summe am drittletzten Bankarbeitstag.
  const abrVon = (lm: string) => (extra.lohnabrechnungen ?? []).find((a) => a.monat === lm) ?? null;
  // Firmen (EGYM Wellpass GmbH …) laufen nicht über die Lohnabrechnung
  const istPerson = (v: AuffTx) => v.kategorie === "aus_personal" && personVon(v) !== "" &&
    !/\b(gmbh|ag|kg|mbh|ug|se|e\.?\s?v|ltd|inc|co)\b/i.test(v.counterparty_name ?? "");
  const lohnPersonVon = (abr: Lohnabrechnung, p: string) => {
    const t = abr.personen.filter((x) => namePasst(p, x.name));
    return t.length === 1 ? t[0] : null;
  };
  const ausgetreten = (p: string, lm: string) => (extra.lohnabrechnungen ?? []).some((a) =>
    a.monat < lm && a.personen.some((x) => x.austritt && x.austritt < `${lm}-01` && namePasst(p, x.name)));
  const kkTag = (lm: string) => bankTagVomEnde(lm, 2);
  const lohnBenutzt = new Map<string, Set<string>>(); // Lohnmonat → Namen
  const benutze = (lm: string, name: string) => lohnBenutzt.set(lm, new Set([...(lohnBenutzt.get(lm) ?? []), name]));
  const kkMonate = new Set<string>();

  for (const offset of [0, 1, 2]) {
    const ym = plusMonat(m0, offset);
    for (const v of vorlage) {
      const tag = Number(v.booking_date.slice(8, 10));
      // Gegen Monatsende (Krankenkassen: drittletzter Bankarbeitstag, Löhne meist am selben Tag)
      // zählt der Abstand zum Monatsende in Bankarbeitstagen, sonst der Kalendertag.
      const roh = tag >= 22 ? bankTagVomEnde(ym, bankTageDanach(v.booking_date)) : datumIn(ym, tag);
      let datum = naechsterBankTag(roh);
      const p0 = personVon(v);
      // Exakte Zahlen aus der Lohnabrechnung (falls für den Lohnmonat importiert)
      let exakt: number | null = null;
      if (istPerson(v)) {
        const lm = zeitraum(datum);
        const abr = abrVon(lm);
        if (abr) {
          const lp = lohnPersonVon(abr, p0);
          if (!lp) continue; // nicht (mehr) in der Lohnabrechnung → keine Zahlung
          benutze(lm, lp.name);
          exakt = -lp.auszahlung;
        } else if (ausgetreten(p0, lm)) continue; // laut Lohnabrechnung ausgetreten
      } else if (v.kategorie === "aus_sozialversicherung" && v.amount < 0 && tag >= 22 && abrVon(datum.slice(0, 7))) {
        kkMonate.add(datum.slice(0, 7)); // Beitragsnachweis-Summe statt Einzel-Lastschriften (unten)
        continue;
      }
      const verschoben = p0 ? (extra.terminAenderungen ?? []).find((a) => a.person === p0 && a.fuer_monat === datum.slice(0, 7)) : undefined;
      if (verschoben) {
        // Einmalig anderer Termin (z. B. Dezember-Gehalt schon im Dezember). Schon bezahlt → steckt im Kontostand.
        const betrag = exakt ?? nettoAngepasst(v, datum);
        const bezahlt = verschoben.neues_datum < heute || eigene.some((c) => personVon(c) === p0 && c.booking_date >= plusTage(verschoben.neues_datum, -10) &&
          c.booking_date <= heute && (/GEHALT/i.test(c.purpose ?? "") || Math.abs(c.amount - betrag) <= Math.abs(betrag) * 0.35));
        if (!bezahlt && verschoben.neues_datum <= ende) geplant.push({ datum: verschoben.neues_datum, label: labelVon(v), betrag });
        continue;
      }
      if (offset === 0) {
        const g = gruppeVon(v), p = personVon(v);
        const treffer = diesen.find(
          (c) => !verbraucht.has(c.id) && gruppeVon(c) === g && (!p || personVon(c) === p) &&
            (p !== "" || Math.abs(c.amount - v.amount) <= Math.abs(v.amount) * 0.35) &&
            Math.abs(Number(c.booking_date.slice(8, 10)) - tag) <= 7,
        );
        if (treffer) { verbraucht.add(treffer.id); continue; }
        if (roh < heute) {
          if (tageZwischen(roh, heute) > 3) continue; // längst fällig und nicht gekommen → einmalig ausgefallen
          datum = naechsterBankTag(plusTage(heute, 1)); // Lastschrift kommt verspätet
        }
      }
      if (datum < heute || datum > ende) continue;
      geplant.push({ datum, label: labelVon(v), betrag: exakt ?? nettoAngepasst(v, datum) });
    }
  }
  // Lohnabrechnung: Krankenkassen-Summe am drittletzten Bankarbeitstag (abzgl. schon abgebuchter Beiträge
  // dieses Termins) und Personen ohne Vorlage (neu, Minijob) am selben Tag — außer schon überwiesen.
  for (const abr of extra.lohnabrechnungen ?? []) {
    const lm = abr.monat;
    const tagKk = kkTag(lm);
    if (tagKk > ende || (tagKk < heute && tageZwischen(tagKk, heute) > 3)) continue;
    const datumKk = tagKk < heute ? naechsterBankTag(plusTage(heute, 1)) : tagKk;
    if (kkMonate.has(lm) || lm >= m0) {
      const schon = eigene.filter((c) => c.kategorie === "aus_sozialversicherung" && c.amount < 0 && c.booking_date.startsWith(lm) && Number(c.booking_date.slice(8, 10)) >= 22)
        .reduce((a, c) => a - c.amount, 0);
      const rest = Math.round((abr.kk_summe - schon) * 100) / 100;
      if (rest > 0) geplant.push({ datum: datumKk, label: "Krankenkassen", betrag: -rest });
    }
    for (const lp of abr.personen) {
      if (lohnBenutzt.get(lm)?.has(lp.name)) continue;
      const bezahlt = eigene.some((c) => c.kategorie === "aus_personal" && namePasst(personVon(c) || "-", lp.name) &&
        c.booking_date >= `${lm}-15` && c.booking_date <= heute);
      if (!bezahlt) geplant.push({ datum: datumKk, label: "Löhne/Personal", betrag: -lp.auszahlung });
    }
  }
  // Geplante Einzelzahlungen (Liquiditätsvorschau): vergangene Tage stecken schon im Kontostand.
  for (const z of geplantExtra) {
    if (z.datum < heute || z.datum > ende) continue;
    // Bonus/Nachberechnung eines Monats mit Lohnabrechnung steckt dort schon drin (Anfang des Monats = Vormonat)
    const lm = Number(z.datum.slice(8, 10)) <= 15 ? plusMonat(z.datum.slice(0, 7), -1) : z.datum.slice(0, 7);
    if (abrVon(lm)) continue;
    geplant.push({ datum: naechsterBankTag(z.datum), label: z.label, betrag: z.betrag });
  }

  const proTag = new Map<string, Map<string, number>>();
  for (const g of geplant) {
    const m = proTag.get(g.datum) ?? new Map<string, number>();
    m.set(g.label, (m.get(g.label) ?? 0) + g.betrag);
    proTag.set(g.datum, m);
  }
  let stand = saldo;
  const liste: PrognoseTag[] = [...proTag.keys()].sort().map((datum) => {
    const posten = [...proTag.get(datum)!.entries()].map(([label, betrag]) => ({ label, betrag: Math.round(betrag * 100) / 100 }));
    const summe = posten.reduce((s, x) => s + x.betrag, 0);
    stand += summe;
    return { datum, posten, summe, saldo: Math.round(stand * 100) / 100 };
  });
  if (!liste.length) return null;
  const ersterMinus = liste.find((t) => t.saldo < 0) ?? null;
  const tiefster = liste.reduce((m, t) => (t.saldo < m.saldo ? t : m), liste[0]);
  return { tage: liste, ersterMinus, tiefster };
}

const kontoLabel = (iban: string | null) => (iban ? `…${iban.slice(-4)}` : "");

export function pruefeKonten(txs: AuffTx[], o: AuffOptionen): Auffaelligkeit[] {
  const fenster = o.fensterTage ?? 14;
  const ab = plusTage(o.heute, -fenster);
  const sortiert = [...txs].sort((a, b) => a.booking_date.localeCompare(b.booking_date) || a.id.localeCompare(b.id));
  const imFenster = sortiert.filter((t) => t.booking_date >= ab && t.booking_date <= o.heute);
  const out: Auffaelligkeit[] = [];
  const text = (t: AuffTx) => `${t.purpose ?? ""} ${t.posting_text ?? ""}`;
  const wer = (t: AuffTx) => t.counterparty_name?.trim() || "Unbekannt";

  // 1–3: Schlüsselwörter im Verwendungszweck
  for (const t of imFenster) {
    const s = text(t);
    if (RE_RUECK.test(s)) {
      out.push({
        schluessel: `bank_rueckbuchung:${t.id}`, regel: "rueckbuchung", stufe: "rot",
        titel: `Lastschrift geplatzt / zurückgebucht: ${wer(t)}`,
        text: "Eine Lastschrift wurde zurückgegeben (z. B. mangels Deckung). Die Zahlung ist dann NICHT erfolgt — Empfänger informieren und neu überweisen, sonst drohen Mahnung und Gebühren.",
        datum: t.booking_date, betrag: t.amount, konto: t.account_iban, txId: t.id,
      });
    } else if (RE_MAHNUNG.test(s)) {
      out.push({
        schluessel: `bank_mahnung:${t.id}`, regel: "mahnung", stufe: "rot",
        titel: `Mahnung / Säumnis / Inkasso: ${wer(t)}`,
        text: "Im Verwendungszweck steht eine Mahnung, ein Säumniszuschlag, Inkasso oder Pfändung. Prüfen, welche Zahlung zu spät oder nicht kam.",
        datum: t.booking_date, betrag: t.amount, konto: t.account_iban, txId: t.id,
      });
    } else if (t.amount < 0 && RE_ZINSEN.test(s)) {
      out.push({
        schluessel: `bank_zinsen:${t.id}`, regel: "zinsen", stufe: "gelb",
        titel: `Überziehungszinsen auf Konto ${kontoLabel(t.account_iban)}`,
        text: "Das Konto war im Minus — dafür berechnet die Bank Zinsen. Rechtzeitig Geld umbuchen.",
        datum: t.booking_date, betrag: t.amount, konto: t.account_iban, txId: t.id,
      });
    }
  }

  // 4: doppelte Abbuchung (gleicher Empfänger + Betrag auf demselben Konto, ≤ 7 Tage, ab 100 €).
  // Gleicher Zweck (ohne BIC-Schreibweise) = derselbe Vorgang zweimal → immer melden.
  // Anderer Zweck (z. B. andere Kartenzeit) = eigene Zahlungen → nur melden, wenn der Betrag
  // bei diesem Empfänger NICHT ohnehin regelmäßig vorkommt (z. B. 500-€-Kartenaufladungen).
  for (const t of imFenster) {
    if (t.amount > -100 || (t.kategorie ?? "").startsWith("umbuchung")) continue;
    const name = normName(t.counterparty_name);
    if (!name) continue;
    const gleiche = sortiert.filter(
      (v) => v.id !== t.id && v.amount === t.amount && normName(v.counterparty_name) === name && v.account_iban === t.account_iban,
    );
    const vorher = gleiche.find(
      (v) => (v.booking_date < t.booking_date || (v.booking_date === t.booking_date && v.id < t.id)) &&
        tageZwischen(v.booking_date, t.booking_date) <= 7,
    );
    if (!vorher) continue;
    const gleicherZweck = normZweck(vorher.purpose) === normZweck(t.purpose);
    const routine = gleiche.filter((v) => v.booking_date < t.booking_date && tageZwischen(v.booking_date, t.booking_date) <= 60).length >= 3;
    if (!gleicherZweck && routine) continue;
    out.push({
      schluessel: `bank_doppelt:${t.id}`, regel: "doppelt", stufe: "rot",
      titel: `Doppelt? ${wer(t)} · ${eur(-t.amount)}`,
      text: gleicherZweck
        ? `Derselbe Umsatz (gleicher Betrag, gleicher Verwendungszweck) steht am ${vorher.booking_date.split("-").reverse().join(".")} schon einmal da. Im Kontoauszug prüfen, ob wirklich zweimal abgebucht wurde.`
        : `Derselbe Betrag ging am ${vorher.booking_date.split("-").reverse().join(".")} schon einmal an diesen Empfänger. Prüfen, ob versehentlich zweimal gezahlt wurde.`,
      datum: t.booking_date, betrag: t.amount, konto: t.account_iban, txId: t.id,
    });
  }

  // 5 + 6: ungewöhnlich hohe Zahlung / neuer Empfänger mit großem Betrag
  for (const t of imFenster) {
    if (t.amount >= 0 || OHNE_BETRAGSPRUEFUNG.has(t.kategorie ?? "") || istSteuer(t.kategorie)) continue;
    if (out.some((w) => w.txId === t.id)) continue; // schon gewarnt
    const name = normName(t.counterparty_name);
    if (!name) continue;
    const frueher = sortiert.filter(
      (v) => v.amount < 0 && normName(v.counterparty_name) === name && v.booking_date < t.booking_date &&
        tageZwischen(v.booking_date, t.booking_date) <= 365,
    );
    const betrag = -t.amount;
    if (frueher.length >= 3) {
      const med = median(frueher.map((v) => -v.amount));
      if (betrag >= 1000 && betrag > med * 3) {
        out.push({
          schluessel: `bank_hoch:${t.id}`, regel: "ungewoehnlich_hoch", stufe: "gelb",
          titel: `Ungewöhnlich hohe Zahlung: ${wer(t)} · ${eur(betrag)}`,
          text: `Sonst zahlt ihr an diesen Empfänger meist um die ${eur(med)} (${frueher.length} Zahlungen im letzten Jahr) — diesmal ${Math.round(betrag / med * 10) / 10}× so viel.`,
          datum: t.booking_date, betrag: t.amount, konto: t.account_iban, txId: t.id,
        });
      }
    } else if (frueher.length === 0 && betrag >= 3000 && t.kategorie !== "aus_personal") {
      out.push({
        schluessel: `bank_neu:${t.id}`, regel: "neuer_empfaenger", stufe: "gelb",
        titel: `Neuer Empfänger mit großem Betrag: ${wer(t)} · ${eur(betrag)}`,
        text: "An diesen Empfänger ging im letzten Jahr noch nie Geld. Kurz prüfen, ob die Zahlung gewollt ist (Betrugsmaschen nutzen oft neue Kontodaten).",
        datum: t.booking_date, betrag: t.amount, konto: t.account_iban, txId: t.id,
      });
    }
  }

  // 7: Konto im Minus
  for (const s of o.salden) {
    if (s.iban !== "PAYPAL" && s.saldo < 0) {
      out.push({
        schluessel: null, regel: "saldo_negativ", stufe: "rot",
        titel: `Konto ${kontoLabel(s.iban)} im Minus: ${eur(s.saldo)}`,
        text: "Lastschriften können platzen und die Bank berechnet Überziehungszinsen. Geld von einem anderen Konto umbuchen.",
        konto: s.iban, betrag: s.saldo,
      });
    }
  }

  // 8: Gehaltskonto — Kontostand aus den regelmäßigen Abbuchungen Tag für Tag vorausrechnen
  // und den ungefähren Tag nennen, an dem es ins Minus rutscht.
  const targo = o.salden.find((s) => s.iban.startsWith("DE") && s.iban.slice(4, 12) === TARGO_BLZ);
  if (targo) {
    const p = prognoseKonto(sortiert, targo.iban, targo.saldo, o.heute, 35, o.geplantGehaltskonto ?? [], { terminAenderungen: o.terminAenderungen, gehaelter: o.gehaelter, lohnabrechnungen: o.lohnabrechnungen });
    const tage = p?.ersterMinus ? tageZwischen(o.heute, p.ersterMinus.datum) : 99;
    // Nur warnen, wenn das Minus in den nächsten 14 Tagen droht — sonst stünde fast immer schon die
    // nächste Lohnrunde in der Vorschau (es wird üblicherweise erst kurz vorher umgebucht).
    if (p?.ersterMinus && tage <= 14) {
      const grosse = [...p.ersterMinus.posten].filter((x) => x.betrag < 0).sort((a, b) => a.betrag - b.betrag).slice(0, 3)
        .map((x) => `${x.label} ~${eur0(-x.betrag)}`).join(", ");
      // spätester Umbuchungstag = Bankarbeitstag vor dem Minus-Tag
      let bis = plusTage(p.ersterMinus.datum, -1);
      while (!istBankTag(bis)) bis = plusTage(bis, -1);
      const amTiefsten = p.tiefster.datum !== p.ersterMinus.datum
        ? ` Mit den Abbuchungen bis ${datumKurz(p.tiefster.datum)} fehlen insgesamt rund ${eur0(-p.tiefster.saldo)}.` : "";
      out.push({
        schluessel: null, regel: "gehaltskonto_knapp", stufe: tage <= 5 ? "rot" : "gelb",
        titel: `Gehaltskonto voraussichtlich ab ${datumKurz(p.ersterMinus.datum)} im Minus${tage <= 0 ? " (heute)" : tage === 1 ? " (morgen)" : ` (in ${tage} Tagen)`}`,
        text: `Spätestens bis ${bis < o.heute ? "heute" : datumKurz(bis)} rund ${eur0(-p.ersterMinus.saldo)} aufs Gehaltskonto umbuchen. Heute sind ${eur0(targo.saldo)} drauf, am ${datumKurz(p.ersterMinus.datum)} kommen voraussichtlich ${grosse || "weitere Abbuchungen"}.${amTiefsten} (${(o.lohnabrechnungen ?? []).some((a) => a.monat >= o.heute.slice(0, 7)) ? `Löhne und Krankenkassen für ${(o.lohnabrechnungen ?? []).filter((a) => a.monat >= o.heute.slice(0, 7)).map((a) => `${a.monat.slice(5, 7)}/${a.monat.slice(0, 4)}`).join(", ")} exakt laut Lohnabrechnung, sonst aus` : "Termine und Beträge aus"} den regelmäßigen Abbuchungen der letzten Monate${(o.geplantGehaltskonto ?? []).some((z) => z.datum >= o.heute) ? " plus geplante Zahlungen aus der Liquiditätsvorschau" : ""}; künftige Umbuchungen sind nicht eingerechnet.)`,
        datum: p.ersterMinus.datum, konto: targo.iban, betrag: targo.saldo,
        termine: p.tage.filter((t) => Math.abs(t.summe) >= 300).slice(0, 10),
      });
    }
  }

  // 9: Shopify-Auszahlungen bleiben aus
  const shop = sortiert.filter((t) => t.kategorie === "ein_shop" && t.amount > 0);
  if (shop.length >= 5) {
    const letzte = shop[shop.length - 1].booking_date;
    const tage = tageZwischen(letzte, o.heute);
    if (tage >= 4) {
      out.push({
        schluessel: null, regel: "shopify_fehlt", stufe: tage >= 7 ? "rot" : "gelb",
        titel: `Seit ${tage} Tagen keine Shop-Auszahlung`,
        text: `Die letzte Auszahlung von Shopify/PayPal kam am ${letzte.split("-").reverse().join(".")}. Sonst kommt fast täglich Geld. In Shopify unter „Auszahlungen“ prüfen, ob etwas gesperrt oder zurückgehalten ist.`,
        datum: letzte,
      });
    }
  }

  // 10: Bank-Abruf hängt
  if (o.letzterAbruf) {
    const stunden = (o.jetztMs - Date.parse(o.letzterAbruf)) / 3_600_000;
    const tagsueber = o.berlinStunde >= 10 && o.berlinStunde <= 21;
    if (stunden > 26 || (tagsueber && stunden > 2)) {
      out.push({
        schluessel: null, regel: "abruf_alt", stufe: stunden > 26 ? "rot" : "gelb",
        titel: `Bank-Abruf seit ${Math.floor(stunden)} Std. ohne neue Daten`,
        text: "Kontostände und Umsätze hier sind nicht aktuell. Unten im Kasten „Bank-Abruf“ nachsehen — oft braucht die Bank nur eine neue Freigabe.",
      });
    }
  }

  // 11: lange nicht zugeordnete Umsätze (älter als 14 Tage, aus den letzten 90 Tagen)
  const unklar = sortiert.filter(
    (t) => (t.kategorie ?? "unklar") === "unklar" && t.amount !== 0 &&
      tageZwischen(t.booking_date, o.heute) > 14 && tageZwischen(t.booking_date, o.heute) <= 90,
  );
  if (unklar.length >= 3) {
    out.push({
      schluessel: null, regel: "unklar_alt", stufe: "gelb",
      titel: `${unklar.length} Umsätze seit über 2 Wochen nicht zugeordnet`,
      text: `Zusammen ${eur(unklar.reduce((s, t) => s + t.amount, 0))}. Ohne Kategorie fehlen sie in der Steuer- und Kostenrechnung — Kachel „Nicht zugeordnet“ anklicken und einordnen.`,
    });
  }

  // Rot zuerst; innerhalb der Stufe Kontostand-Warnungen (Handlungsbedarf mit Termin) oben, dann neueste zuerst
  const prio = (w: Auffaelligkeit) => (w.regel === "saldo_negativ" ? 0 : w.regel === "gehaltskonto_knapp" ? 1 : 2);
  return out.sort((a, b) =>
    a.stufe !== b.stufe ? (a.stufe === "rot" ? -1 : 1)
      : prio(a) !== prio(b) ? prio(a) - prio(b)
      : (b.datum ?? "9").localeCompare(a.datum ?? "9"));
}
