// DATEV-Übermittlungsprotokoll einer Umsatzsteuer-Voranmeldung lesen und gegen unsere Zahlen prüfen.
// Bewusst ohne Imports (reine Funktionen) → Smoke-Test scripts/smoke/ustva-protokoll.spec.mjs.

export interface Kennzahl {
  /** Bemessungsgrundlage in vollen Euro (z. B. Kz. 81: Umsatz netto). */
  bemessung?: number;
  /** Steuerbetrag in Euro mit Cent. */
  steuer?: number;
}

export interface UstvaProtokoll {
  /** YYYY-MM für Monate, "Q1 2026" für Quartale. */
  zeitraum: string;
  jahr: number;
  /** YYYY-MM-DD */
  uebermitteltAm: string | null;
  steuernummer: string | null;
  kennzahlen: Record<string, Kennzahl>;
  /** Kz. 83: + Vorauszahlung, − Überschuss (Erstattung). */
  ergebnis: number;
  /** Summe Umsatzsteuer − Vorsteuer − Sondervorauszahlung = Kz. 83 (auf 5 Cent). Nein → Protokoll nicht vollständig gelesen. */
  rechenprobeOk: boolean;
}

const MONATE = ["januar", "februar", "märz", "april", "mai", "juni", "juli", "august", "september", "oktober", "november", "dezember"];

/** Kennzahlen mit Umsatzsteuer (+) bzw. abziehbarer Vorsteuer (−) — für die Rechenprobe. */
const UST_KZ = ["81", "86", "87", "88", "35", "36", "89", "93", "90", "95", "98", "46", "47", "52", "53", "73", "74", "78", "79", "84", "85", "65", "69"];
const VORSTEUER_KZ = ["66", "61", "62", "67", "63", "64", "59"];

const zahl = (s: string) => Number(s.replace(/\./g, "").replace(",", "."));
const r2 = (n: number) => Math.round(n * 100) / 100;

/** Liest den Text eines DATEV-Protokolls (aus pdftotext oder unpdf). null = kein USt-VA-Protokoll. */
export function parseUstvaProtokoll(text: string): UstvaProtokoll | null {
  const t = text.replace(/\s+/g, " ");
  if (!/Umsatzsteuer-Voranmeldung/i.test(t)) return null;

  let zeitraum: string | null = null;
  let jahr = 0;
  const mz = t.match(/Voranmeldungszeitraum\s+([A-Za-zÄÖÜäöü]+)\s+(\d{4})/);
  if (mz) {
    const idx = MONATE.indexOf(mz[1].toLowerCase());
    if (idx >= 0) {
      jahr = Number(mz[2]);
      zeitraum = `${jahr}-${String(idx + 1).padStart(2, "0")}`;
    }
  }
  if (!zeitraum) {
    const q = t.match(/Voranmeldungszeitraum\s+(?:([1-4])\.|(I{1,3}|IV)\.?)\s*(?:Kalendervierteljahr|Vierteljahr|Quartal)\s+(\d{4})/i);
    if (q) {
      const nr = q[1] ? Number(q[1]) : ({ I: 1, II: 2, III: 3, IV: 4 } as Record<string, number>)[q[2].toUpperCase()];
      jahr = Number(q[3]);
      zeitraum = `Q${nr} ${jahr}`;
    }
  }
  if (!zeitraum) return null;

  const md = t.match(/Übermittlung der Daten erfolgte? am:?\s*(\d{2})\.(\d{2})\.(\d{4})/);
  const uebermitteltAm = md ? `${md[3]}-${md[2]}-${md[1]}` : null;
  const ms = t.match(/Steuernummer\s+([\d/ ]{8,20}\d)/);
  const steuernummer = ms ? ms[1].replace(/\s/g, "") : null;

  // Nur die Werte-Seite lesen (ab "Werte zur Datenübermittlung"), sonst zählt das "Kz. 83" der Titelseite doppelt
  const werteAb = t.search(/Werte zur Datenübermittlung/i);
  const werte = werteAb >= 0 ? t.slice(werteAb) : t;
  const kennzahlen: Record<string, Kennzahl> = {};
  const re = /Kz\.\s*(\d{2})\s*:?\s*(-?\d{1,3}(?:\.\d{3})*(?:,\d{2})?)(?:\s+(-?\d{1,3}(?:\.\d{3})*(?:,\d{2})?))?/g;
  for (const m of werte.matchAll(re)) {
    const kz: Kennzahl = kennzahlen[m[1]] ?? {};
    for (const roh of [m[2], m[3]]) {
      if (!roh) continue;
      if (roh.includes(",")) kz.steuer = zahl(roh);
      else kz.bemessung = zahl(roh);
    }
    kennzahlen[m[1]] = kz;
  }
  const ergebnis = kennzahlen["83"]?.steuer;
  if (ergebnis === undefined) return null;

  const ust = UST_KZ.reduce((s, k) => s + (kennzahlen[k]?.steuer ?? 0), 0);
  const vst = VORSTEUER_KZ.reduce((s, k) => s + (kennzahlen[k]?.steuer ?? 0), 0);
  const sondervz = kennzahlen["39"]?.steuer ?? 0;
  const rechenprobeOk = Math.abs(r2(ust - vst - sondervz) - ergebnis) <= 0.05;

  return { zeitraum, jahr, uebermitteltAm, steuernummer, kennzahlen, ergebnis, rechenprobeOk };
}

// ─────────────────────────────────────────────────────────────────────────────
// Prüfung gegen unsere Zahlen
// ─────────────────────────────────────────────────────────────────────────────

/** Unsere Zahlen für den Monat des Protokolls (alle Beträge in Euro). */
export interface UnsereZahlen {
  /** Shopify-Bestellungen Deutschland, brutto (inkl. Salon-Ware über Shopify POS). */
  shopDeBrutto: number;
  /** Eingänge auf dem Salon-Konto (Treatwell/Nexi/Bar), brutto = Salon-Dienstleistungen. */
  salonBrutto: number;
  /** Verkäufe ins Nicht-EU-Ausland, brutto. */
  shopDrittBrutto: number;
  /** EUSt laut Zoll-Abbuchungen im Monat der Zollrechnung (geschätzter EUSt-Anteil). */
  eustKonto: number;
  /** Fehlende EUSt kumuliert bis zum Vormonat (aus der Prüfung der Vormonate), für den Jahres-Saldo. */
  eustFehltVorher: number;
  /** Zahlung (+) / Erstattung (−) des Finanzamts laut Konto/Ledger für diesen Zeitraum; null = noch nichts. */
  konto: number | null;
  /** Abgabefrist (YYYY-MM-DD). */
  frist: string;
  /** Heute (YYYY-MM-DD). */
  heute: string;
}

export type BefundArt =
  | "salon_fehlt"
  | "umsatz_abweichung"
  | "eust_fehlt"
  | "eust_mehr"
  | "kz61_ohne_erwerb"
  | "kz73_grundstueck"
  | "verspaetet"
  | "konto_abweichung"
  | "konto_fehlt"
  | "ausfuhr_fehlt"
  | "rechenprobe";

export interface Befund {
  art: BefundArt;
  /** fehler = kostet/bringt Geld oder ist klar falsch · hinweis = prüfen/formal · info = zur Einordnung. */
  schwere: "fehler" | "hinweis" | "info";
  titel: string;
  text: string;
  /** Steuerbetrag: + müssen wir nachzahlen, − bekommen wir zurück, 0 = keine Geldwirkung. */
  betrag: number;
}

export interface Pruefung {
  befunde: Befund[];
  /** Umsatz netto laut uns (Shop DE + Salon) vs. gemeldet (Kz. 81). */
  umsatzUns: number;
  umsatzGemeldet: number;
  /** Nicht gemeldeter Umsatz netto (≥ 0) und USt darauf. */
  umsatzFehlt: number;
  ustFehlt: number;
  /** Fehlende EUSt kumuliert bis einschließlich dieses Monats (für den nächsten Monat). */
  eustFehltKumuliert: number;
}

const eur = (n: number) => `${Math.round(n).toLocaleString("de-DE")} €`;
const tageZwischen = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 864e5);

export function pruefeUstvaProtokoll(p: UstvaProtokoll, u: UnsereZahlen): Pruefung {
  const befunde: Befund[] = [];
  const kz = (k: string) => p.kennzahlen[k];

  if (!p.rechenprobeOk) {
    befunde.push({
      art: "rechenprobe", schwere: "fehler", titel: "Protokoll nicht vollständig gelesen",
      text: "Die gelesenen Kennzahlen ergeben nicht den Betrag aus Kz. 83. Bitte das PDF selbst ansehen; die Prüfung unten ist unsicher.",
      betrag: 0,
    });
  }

  // ── Umsatz: Kz. 81 gegen Shop Deutschland + Salon (netto) ──
  const shopN = u.shopDeBrutto / 1.19;
  const salonN = u.salonBrutto / 1.19;
  const umsatzUns = shopN + salonN;
  const umsatzGemeldet = kz("81")?.bemessung ?? 0;
  const umsatzFehlt = Math.max(0, umsatzUns - umsatzGemeldet);
  const ustFehlt = r2(umsatzFehlt * 0.19);
  // Anteil des Salons, der in Kz. 81 steckt (über den Shop hinaus)
  const salonAnteil = salonN > 0 ? (umsatzGemeldet - shopN) / salonN : 1;
  if (salonN >= 1000 && salonAnteil < 0.5) {
    befunde.push({
      art: "salon_fehlt", schwere: "fehler", titel: "Salon-Umsätze fehlen",
      text: `Gemeldet ${eur(umsatzGemeldet)} netto (Kz. 81). Das passt zum Shop Deutschland (${eur(shopN)}), die Salon-Eingänge auf dem Treatwell-Konto (${eur(salonN)} netto) fehlen. Nicht gemeldet: ${eur(umsatzFehlt)}, USt darauf ${eur(ustFehlt)}.`,
      betrag: ustFehlt,
    });
  } else if (umsatzUns > 0 && Math.abs(umsatzUns - umsatzGemeldet) > Math.max(3000, umsatzUns * 0.05)) {
    const mehr = umsatzGemeldet > umsatzUns;
    befunde.push({
      art: "umsatz_abweichung", schwere: "hinweis", titel: mehr ? "Mehr Umsatz gemeldet als bei uns" : "Weniger Umsatz gemeldet als bei uns",
      text: `Gemeldet ${eur(umsatzGemeldet)} netto, bei uns ${eur(umsatzUns)} (Shop DE ${eur(shopN)} + Salon ${eur(salonN)}). Kann an Erstattungen, Gutscheinen oder Buchungsmonaten liegen.`,
      betrag: mehr ? 0 : ustFehlt,
    });
  }

  // ── EUSt: Kz. 62 gegen Zoll-Abbuchungen des Monats (kumuliert, weil Zollrechnungen oft im Folgemonat gemeldet werden) ──
  const eustGemeldet = kz("62")?.steuer ?? 0;
  const eustFehltKumuliert = r2(Math.max(0, u.eustFehltVorher + u.eustKonto - eustGemeldet));
  const neu = r2(eustFehltKumuliert - u.eustFehltVorher);
  if (u.eustKonto - eustGemeldet > 500 && neu > 500) {
    befunde.push({
      art: "eust_fehlt", schwere: "fehler", titel: eustGemeldet === 0 ? "Keine Einfuhrumsatzsteuer gemeldet" : "Einfuhrumsatzsteuer zu niedrig",
      text: `Zollrechnungen dieses Monats ≈ ${eur(u.eustKonto)} EUSt (geschätzter Anteil der Abbuchungen), gemeldet ${eur(eustGemeldet)} (Kz. 62). Noch nicht abgezogen, über das Jahr gerechnet: ≈ ${eur(eustFehltKumuliert)}. Das ist Geld, das zurückkommt.`,
      betrag: -neu,
    });
  } else if (eustGemeldet - u.eustKonto > 500) {
    befunde.push({
      art: "eust_mehr", schwere: "info", titel: "Mehr EUSt gemeldet als im Monat abgebucht",
      text: `Gemeldet ${eur(eustGemeldet)}, Zollrechnungen dieses Monats ≈ ${eur(u.eustKonto)}. Meist eine Zollrechnung aus dem Vormonat, die hier nachgeholt wurde.${u.eustFehltVorher > 0 ? ` Danach noch offen: ≈ ${eur(eustFehltKumuliert)}.` : ""}`,
      betrag: 0,
    });
  }

  // ── Formale Fehler ──
  if (kz("61")?.steuer && !kz("89") && !kz("93")) {
    befunde.push({
      art: "kz61_ohne_erwerb", schwere: "hinweis", titel: "Vorsteuer in falscher Kennzahl (Kz. 61)",
      text: `${eur(kz("61")!.steuer!)} stehen als Vorsteuer aus innergemeinschaftlichem Erwerb (Kz. 61), aber es gibt keinen Erwerb (Kz. 89/93). In den anderen Monaten steht dieser Posten in Kz. 66. Kein Geldbetrag, aber das Finanzamt kann nachfragen.`,
      betrag: 0,
    });
  }
  if (kz("73")) {
    befunde.push({
      art: "kz73_grundstueck", schwere: "hinweis", titel: "§ 13b in falscher Kennzahl (Kz. 73)",
      text: `${eur(kz("73")!.bemessung ?? 0)} stehen unter § 13b Abs. 2 Nr. 2/3 (Grundstücke, sicherungsübereignete Gegenstände). Das passt nicht zu Hairvenly; sonst steht dieser Posten in Kz. 84. Kein Geldbetrag.`,
      betrag: 0,
    });
  }
  if (p.uebermitteltAm && p.uebermitteltAm > u.frist) {
    const tage = tageZwischen(u.frist, p.uebermitteltAm);
    befunde.push({
      art: "verspaetet", schwere: "hinweis", titel: `${tage} Tag${tage === 1 ? "" : "e"} zu spät übermittelt`,
      text: `Frist ${u.frist.split("-").reverse().join(".")}, übermittelt ${p.uebermitteltAm.split("-").reverse().join(".")}. Das Finanzamt kann einen Verspätungszuschlag festsetzen.`,
      betrag: 0,
    });
  }
  const dritt = u.shopDrittBrutto;
  if (dritt > 1000 && !kz("43") && !kz("41") && !kz("44") && !kz("45")) {
    befunde.push({
      art: "ausfuhr_fehlt", schwere: "info", titel: "Auslandsverkäufe nicht ausgewiesen",
      text: `Verkäufe ins Nicht-EU-Ausland (${eur(dritt)}) stehen nicht als steuerfreie Ausfuhr (Kz. 43) im Protokoll. Keine Steuer, aber eine Pflichtangabe.`,
      betrag: 0,
    });
  }

  // ── Konto: hat das Finanzamt den gemeldeten Betrag abgebucht bzw. erstattet? ──
  if (u.konto !== null) {
    if (Math.abs(u.konto - p.ergebnis) > 1) {
      befunde.push({
        art: "konto_abweichung", schwere: "info", titel: "Konto weicht vom Protokoll ab",
        text: `Gemeldet ${p.ergebnis >= 0 ? "Zahlung" : "Erstattung"} ${eur(Math.abs(p.ergebnis))}, auf dem Konto ${u.konto >= 0 ? "Zahlung" : "Erstattung"} ${eur(Math.abs(u.konto))} (Differenz ${(u.konto - p.ergebnis).toLocaleString("de-DE", { maximumFractionDigits: 2 })} €). Meist mit einem Guthaben oder Zuschlag verrechnet.`,
        betrag: 0,
      });
    }
  } else if (p.uebermitteltAm && tageZwischen(p.uebermitteltAm, u.heute) > 21) {
    befunde.push({
      art: "konto_fehlt", schwere: "hinweis", titel: p.ergebnis >= 0 ? "Zahlung nicht auf dem Konto gefunden" : "Erstattung noch nicht da",
      text: `Übermittelt vor ${tageZwischen(p.uebermitteltAm, u.heute)} Tagen, aber keine ${p.ergebnis >= 0 ? "Abbuchung" : "Erstattung"} über ${eur(Math.abs(p.ergebnis))} im Steuer-Ledger.`,
      betrag: 0,
    });
  }

  return { befunde, umsatzUns: r2(umsatzUns), umsatzGemeldet, umsatzFehlt: r2(umsatzFehlt), ustFehlt, eustFehltKumuliert };
}
