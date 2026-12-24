/**
 * Liquiditätsvorschau — REINE FUNKTIONEN ohne Abhängigkeiten (Server + Client).
 * Getestet in scripts/smoke/liquiditaet.spec.mjs.
 *
 * Idee: Kontostand heute + Ø Einnahmen/Tag − Ø laufende Abgänge/Tag, dazu die
 * datierten Einzelzahlungen (Lieferanten bei "versandbereit", Einfuhrabgaben bei
 * Ankunft, Steuertermine). Für jede Amanda-Bestellung: reicht das Geld am Zahltag?
 */
import { faelligkeit } from "@/lib/bank/kategorien";

// ── Kontoauszug-Texte ───────────────────────────────────────────────────────

/**
 * Kontostand aus dem Sparkassen-Monatsabschluss ("Information zur Abrechnung
 * Kontostand am 30.09.2026 98.449,21 +"). Bewusst NICHT der "Rechnungsabschluss"-
 * Wert: der enthält schon die Entgelte, die erst am Folgetag gebucht werden.
 * Nachgeprüft 18.10.2026: Abschluss + Buchungen bis zum nächsten Abschluss = cent-genau.
 */
export function parseKontostand(purpose: string | null): { am: string; betrag: number } | null {
  if (!purpose) return null;
  const m = purpose
    .replace(/\s+/g, " ")
    .match(/Information zur Abrechnung\s*Kontostand am (\d{2})\.(\d{2})\.(\d{4})\s*([\d.]+,\d{2})\s*([+-])/);
  if (!m) return null;
  const betrag = Number(m[4].replace(/\./g, "").replace(",", "."));
  return { am: `${m[3]}-${m[2]}-${m[1]}`, betrag: m[5] === "-" ? -betrag : betrag };
}

/** Wechselkurs aus einer Sparkassen-Auslandsüberweisung: "USD30000,00 1,15950" → 1.1595 USD pro EUR. */
export function parseFxKurs(purpose: string | null): number | null {
  if (!purpose) return null;
  const m = purpose.match(/USD\s?[\d.]+,\d{2}\s+(\d,\d{3,5})/);
  if (!m) return null;
  const kurs = Number(m[1].replace(",", "."));
  return kurs > 0.5 && kurs < 2 ? kurs : null;
}

// ── Datum ───────────────────────────────────────────────────────────────────

export function plusTage(iso: string, n: number): string {
  const d = new Date(`${iso}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
/** n Werktage (Mo–Fr) nach iso — Wochenende zählt nicht (Stripe-Auszahlungen). */
export function plusWerktage(iso: string, n: number): string {
  let d = iso;
  for (let k = 0; k < Math.max(0, Math.round(n)); ) {
    d = plusTage(d, 1);
    const wt = new Date(`${d}T12:00:00Z`).getUTCDay();
    if (wt !== 0 && wt !== 6) k++;
  }
  return d;
}
export function tageZwischen(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86_400_000);
}
const monatVon = (iso: string) => iso.slice(0, 7);
function vorMonat(m: string): string {
  const [y, mo] = m.split("-").map(Number);
  return mo === 1 ? `${y - 1}-12` : `${y}-${String(mo - 1).padStart(2, "0")}`;
}
function naechsterMonat(m: string): string {
  const [y, mo] = m.split("-").map(Number);
  return mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, "0")}`;
}

// ── Einstellungen ───────────────────────────────────────────────────────────

export interface LiqEinstellungen {
  /** Zahlung an Amanda so viele Tage vor dem Ankunftsdatum (= wenn versandbereit). */
  zahlungVorAnkunftTage: number;
  eustSatz: number; // %
  zollSatz: number; // % (Haar-Extensions HS 6704: 2,2 %)
  frachtProzent: number; // % Aufschlag auf den Warenwert für den Zollwert
  /** USD pro EUR; null = letzter Kurs aus den Kontoumsätzen. */
  fxUsdProEur: number | null;
  /** Sicherheitsreserve: darunter gilt eine Zahlung als "knapp". */
  puffer: number;
  horizontTage: number;
  /** USt-Zahllast pro Monat VOR Verrechnung der EUSt; null = aus den letzten Monaten. */
  ustBasisMonat: number | null;
  /** Ebru/andere Lieferanten als Ø der Kontoumsätze einrechnen (Ebru-Liste noch nicht gepflegt). */
  andereLieferantenEinrechnen: boolean;
  /** Künftige Amanda-Nachbestellungen (wöchentlich) als Schätzung einrechnen. */
  nachbestellungenEinrechnen: boolean;
  nachbestellKgMonat: number | null; // null = Verbrauch laut Verkaufsanalyse (sonst Ø Bestellungen)
  usdProKg: number | null; // null = Ø der letzten Bestellungen
  /** Laufende Abgänge, die ab jetzt wegfallen (z.B. "aus_kredit" — Shopify Capital abbezahlt 19.10.2026). */
  ausgeblendeteKategorien: string[];
  /** Verkaufsaktion mit Mehrumsatz (Black Friday) — null = keine. */
  aktion: LiqAktion | null;
  /** Manuelle Positionen (Sammelrechnungen): sofort fällig, bezahlt in festen Raten. */
  manuellRateUsd: number;
  /** Zahlungsfrist ab Datum der Position (Tage) — erste Rate frühestens dann. */
  manuellFristTage: number;
  /** Abstand zwischen zwei Raten an denselben Lieferanten (Tage). */
  manuellAbstandTage: number;
  /** Lieferanten, deren GESAMTE offene Rechnungen in Raten bezahlt werden (Ebru). */
  ratenLieferanten: LiqRatenRegel[];
  /** PayPal-Guthaben (noch nicht aufs Konto überwiesen) als verfügbares Geld mitzählen. */
  paypalEinrechnen: boolean;
  /** Amanda-Anzahlung: Rest so viele Tage nach der Anzahlung (Vorschlag im Terminfeld). */
  restNachAnzahlungTage: number;
  /** Künftige Ebru-Nachbestellungen (wöchentlich) als Schätzung: Rechnung bei Versand → hinten in die Raten, Einfuhrabgaben bei Ankunft. */
  ebruNachbestellungenEinrechnen: boolean;
  /** Abbuchungen von DHL (ZIT) / Ungewitter ohne zugeordnete Bestellung gegen die Einfuhr-Schätzung verschickter Ware verrechnen. */
  zollAbbuchungenVerrechnen: boolean;
  /** Bestellrhythmus der Nachbestellungen (Amanda + Ebru), gerechnet ab der letzten echten Bestellung. */
  nachbestellAbstandTage: number;
  ebruNachbestellKgMonat: number | null; // null = Ø Bestellungen der letzten 6 Monate
  ebruUsdProKg: number | null; // null = Ø der letzten Bestellungen
  /** Weitere geplante Aktionen (z.B. Ladenhüter-Sale), gleiche Rechnung wie `aktion`. */
  weitereAktionen: LiqAktion[];
  /** Erwartete ESt-/GewSt-Nachzahlungen je Steuerjahr (z.B. 2025 im März 2027, 2026 im März 2028). */
  steuerNachzahlungen: LiqSteuerNachzahlung[];
  /** Einmalige Kosten im Basiszeitraum, die nicht wiederkehren (z.B. Bonus Mitarbeiter Nov. 2026) — aus dem Ø laufender Abgänge raus. */
  einmaligeKosten: Array<{ monat: string; betrag: number; notiz: string }>;
  /** Gehaltsänderungen ab einem Tag (Brutto/Monat, + Erhöhung/Neueinstellung, − Kündigung) — ändern Gehälter und
   *  Krankenkassen um zusammen Brutto × AG_FAKTOR. Was schon in den Vergleichsmonaten steckt, zählt nicht doppelt. */
  personalAenderungen: Array<{ ab: string; bruttoMonat: number; notiz: string }>;
  /** Geplante Einzelzahlungen an einem Tag (Bonus, Anschaffung, Jahresabschluss …) — betrag > 0 = Ausgabe,
   *  einnahme = true → Eingang. Zusätzlich zum Ø, eigener Posten im Chart. Vergangene Tage zählen nicht mehr
   *  (dann schon im Kontostand). */
  geplanteZahlungen: Array<{ datum: string; betrag: number; notiz: string; einnahme?: boolean }>;
  /** Von Hand verschobene Termine der Festkosten: "gehalt|2026-12" / "kk|2026-12" / "miete|2027-01" → YYYY-MM-DD. */
  fixTermine: Record<string, string>;
  /** @deprecated alte Einzel-Einstellung (bis 19.11.2026) → steuerNachzahlungen */
  steuerNachzahlung?: LiqSteuerNachzahlung | null;
}

/** Erwartete Nachzahlung Einkommen-/Gewerbesteuer laut Bescheid. */
export interface LiqSteuerNachzahlung {
  aktiv: boolean;
  /** Steuerjahr, z.B. 2026. */
  jahr: number;
  /** Erwarteter Zahltag (Bescheid + ca. 1 Monat). */
  datum: string;
  /** null = Hochrechnung (Finanzübersicht) minus Vorauszahlungen. */
  estEur: number | null;
  gewstEur: number | null;
  /** Mit dem Bescheid steigen die Vorauszahlungen des Folgejahres auf Jahressteuer/4 — schon fällige Quartale werden nachgefordert. */
  vzAnpassen: boolean;
}

/** Was-wäre-wenn (nur Anzeige, nicht gespeichert, nicht in der Ampel an den Bestellungen). */
export interface LiqSzenario {
  /** Lieferanten (Amanda, Ebru-Raten, Nachbestellungen) erst zahlen, wenn das Konto dabei über der Reserve bleibt. */
  glaetten: boolean;
  /** Kleinste Teilzahlung (€). */
  minTeilEur: number;
  /** Nachbestellungen nur noch im Mindestbedarf (kg/Monat statt Verbrauch). */
  nurNoetigstes: boolean;
  /** Mindestbedarf kg/Monat, solange der verkaufbare Bestand über der Ziel-Reichweite liegt. */
  amandaKgMonat: number;
  ebruKgMonat: number;
  /** Ziel-Reichweite des verkaufbaren Bestands (Monate) — darunter wird wieder nach Verbrauch bestellt. */
  zielMonate: number;
  /** Ladenhüter (kein Verkauf in 90 Tagen), kg — zählen nicht als verkaufbarer Bestand. */
  ladenhueterGlattKg: number;
  ladenhueterWelligKg: number;
}

/**
 * Startwerte der Was-wäre-wenn-Optionen (Seite + Hi). Mindestbedarf aus der Bedarfsanalyse 14.11.2026
 * (Lager + Unterwegs je Produkt, vorsichtig: glatt ~2–6 kg, wellig ~6–17 kg je 14-Tage-Bestellung);
 * Ladenhüter = kein Verkauf in 90 Tagen (glatt 65 Produkte/56 kg, wellig 44/52 kg).
 */
export const SZENARIO_STANDARD: LiqSzenario = { glaetten: false, minTeilEur: 5000, nurNoetigstes: false, amandaKgMonat: 9, ebruKgMonat: 24, zielMonate: 3, ladenhueterGlattKg: 56, ladenhueterWelligKg: 52 };

/** Lagerbestand je Qualität über die Zeit — mit den Nachbestellungen der Vorschau (kg/Monat laut Einstellung). */
export interface LagerProjektion {
  lagerKg: number;
  unterwegsKg: number;
  ladenhueterKg: number;
  /** Lager + unterwegs − Ladenhüter (Ladenhüter verkaufen sich nicht und zählen nicht als Vorrat). */
  verkaufbarKg: number;
  verbrauchKgMonat: number;
  /** Im Schnitt bestellte kg/Monat in der Vorschau. */
  bestellKgMonat: number;
  /** Lieferzeit + Bestellabstand in Verbrauch: fällt der Bestand darunter, kommt Nachschub zu spät. */
  mindestKg: number;
  leadTage: number;
  /** Erster Tag unter dem Mindestbestand bzw. unter 0 (null = nicht im Zeitraum). */
  engpassAb: string | null;
  leerAb: string | null;
  endeKg: number;
  /** Wöchentliche Punkte (für Anzeige/Hi). */
  punkte: Array<{ datum: string; kg: number }>;
}

/**
 * Bestand Tag für Tag: verkaufbar − Verbrauch + Ankünfte. Unterwegs-Ware zählt ab heute (kommt vor neuen
 * Bestellungen an). Summe über alle Produkte einer Qualität — einzelne Topseller können früher ausgehen.
 */
export function lagerProjektion(p: { start: string; ende: string; verkaufbarKg: number; verbrauchKgMonat: number; ankuenfte: Array<{ datum: string; kg: number }>; mindestKg: number }): Pick<LagerProjektion, "engpassAb" | "leerAb" | "endeKg" | "punkte"> {
  const vTag = (Math.max(0, p.verbrauchKgMonat) * 12) / 365;
  const proTag = new Map<string, number>();
  for (const a of p.ankuenfte) proTag.set(a.datum, (proTag.get(a.datum) ?? 0) + a.kg);
  let kg = p.verkaufbarKg;
  let engpassAb: string | null = null;
  let leerAb: string | null = null;
  const punkte: Array<{ datum: string; kg: number }> = [];
  let i = 0;
  for (let d = p.start; d <= p.ende; d = plusTage(d, 1), i++) {
    kg += (proTag.get(d) ?? 0) - vTag;
    if (!engpassAb && kg < p.mindestKg) engpassAb = d;
    if (!leerAb && kg < 0) leerAb = d;
    if (i % 7 === 0) punkte.push({ datum: d, kg: Math.round(kg * 10) / 10 });
  }
  return { engpassAb, leerAb, endeKg: Math.round(kg * 10) / 10, punkte };
}

/** Bestellmengen nach Lagerbestand (Szenario „nur das Nötigste“), je Qualität. */
export interface BedarfsPlan {
  lagerKg: number;
  unterwegsKg: number;
  ladenhueterKg: number;
  verkaufbarKg: number;
  verbrauchKgMonat: number;
  mindestKgMonat: number;
  zielKg: number;
  /** Erste Bestellung, die wieder über dem Mindestbedarf liegt (Bestand nähert sich dem Ziel). */
  umstieg: string | null;
  /** Bestelltag → kg. */
  mengen: Array<{ datum: string; kg: number }>;
}

/**
 * Bestellmengen „nur das Nötigste“: Solange der verkaufbare Bestand bei Ankunft einer Bestellung über
 * Ziel-Reichweite + einem Bestellabstand liegt, nur der Mindestbedarf (Topseller, die ausgehen). Danach
 * Bestell-bis-Logik: Verbrauch im Abstand + Lücke zum Ziel, höchstens doppelter Verbrauch je Bestellung.
 * Unterwegs-Ware zählt als vorhanden (kommt vor den neuen Bestellungen an).
 */
export function bedarfsMengen(p: {
  bestellTage: string[];
  start: string;
  leadTage: number;
  abstandTage: number;
  verkaufbarKg: number;
  verbrauchKgMonat: number;
  mindestKgMonat: number;
  zielMonate: number;
}): { kg: number[]; umstieg: string | null } {
  const vTag = (Math.max(0, p.verbrauchKgMonat) * 12) / 365;
  const proBestellung = vTag * p.abstandTage;
  const mindest = Math.min(proBestellung, (Math.max(0, p.mindestKgMonat) * 12 * p.abstandTage) / 365);
  const ziel = Math.max(0, p.zielMonate) * Math.max(0, p.verbrauchKgMonat);
  const kg: number[] = [];
  let bestellt = 0;
  let umstieg: string | null = null;
  for (const d of p.bestellTage) {
    const bestandBeiAnkunft = p.verkaufbarKg - vTag * tageZwischen(p.start, plusTage(d, p.leadTage)) + bestellt;
    const menge = Math.round(Math.max(mindest, Math.min(2 * proBestellung, ziel + proBestellung - bestandBeiAnkunft)) * 10) / 10;
    if (!umstieg && menge > mindest + 0.05) umstieg = d;
    kg.push(menge);
    bestellt += menge;
  }
  return { kg, umstieg };
}

export interface LiqRatenRegel {
  /** Teil des Lieferantennamens, z.B. "Ebru". */
  name: string;
  rateUsd: number;
  /** Erste Rate frühestens so viele Tage nach Rechnungseingang (= Datum der Position). */
  fristTage: number;
  /** Abstand zwischen zwei Raten (Tage), gerechnet ab der letzten tatsächlichen Zahlung. */
  abstandTage: number;
  /** Empfängername in den Kontoumsätzen (für "letzte Zahlung"). */
  bankMuster: string;
  /** Rhythmuswechsel: ab diesem Tag gilt `abstandTageAb` (erste Rate im neuen Rhythmus spätestens an diesem Tag). */
  wechselAb?: string | null;
  abstandTageAb?: number | null;
}

/** Regel für einen Lieferanten: eigene Ratenregel oder die allgemeine für manuelle Positionen. */
export function ratenRegelFuer(lieferant: string, e: LiqEinstellungen): LiqRatenRegel {
  const l = lieferant.toLowerCase();
  return (
    e.ratenLieferanten.find((r) => r.name && l.includes(r.name.toLowerCase())) ?? {
      name: lieferant,
      rateUsd: e.manuellRateUsd,
      fristTage: e.manuellFristTage,
      abstandTage: e.manuellAbstandTage,
      bankMuster: "",
    }
  );
}

export interface LiqAktion {
  aktiv: boolean;
  label: string;
  von: string; // YYYY-MM-DD
  bis: string;
  /** Mehrumsatz brutto inkl. USt über den ganzen Zeitraum (über dem normalen Niveau). */
  mehrumsatzBrutto: number;
  /** Verteilung auf die Tage (Anteile, Summe beliebig) — z.B. Tagesprofil des Vorjahres. */
  profil: number[];
  /** Werktage (Mo–Fr) bis das Geld auf dem Konto ist (Stripe zahlt werktags aus; PayPal steckt im Guthaben). */
  verzugTage: number;
  /** Anteil, der nach Zahlungsgebühren ankommt (%). */
  auszahlungProzent: number;
  quelle: string;
  /** Flaute nach der Aktion (vorgezogene Käufe): Zeiträume mit Anteil der normalen Einnahmen. */
  nachlauf?: LiqNachlauf | null;
}

export interface LiqNachlauf {
  aktiv: boolean;
  /** faktor = Anteil der normalen Tageseinnahmen (0,57 = 57 %). */
  abschnitte: Array<{ von: string; bis: string; faktor: number }>;
  quelle: string;
}

export const LIQ_DEFAULTS: LiqEinstellungen = {
  zahlungVorAnkunftTage: 7,
  eustSatz: 19,
  zollSatz: 2.2,
  frachtProzent: 0,
  fxUsdProEur: null,
  puffer: 20_000,
  horizontTage: 90,
  ustBasisMonat: null,
  andereLieferantenEinrechnen: false,
  nachbestellungenEinrechnen: false,
  nachbestellKgMonat: null,
  usdProKg: null,
  ausgeblendeteKategorien: [],
  aktion: null,
  manuellRateUsd: 40_000,
  manuellFristTage: 14,
  manuellAbstandTage: 14,
  // User 20.10.2026: Ebru — 2 Wochen nach Rechnungseingang erste Rate à 40k $, dann alle 2 Wochen
  ratenLieferanten: [{ name: "Ebru", rateUsd: 40_000, fristTage: 14, abstandTage: 14, bankMuster: "JUANCHENG" }],
  paypalEinrechnen: true,
  // User 03.11.2026: nach einer Anzahlung bleiben 4 Wochen für den Rest
  restNachAnzahlungTage: 28,
  ebruNachbestellungenEinrechnen: false,
  // User 06.11.2026: schon abgebuchte, aber nicht zugeordnete ZIT-Rechnungen nicht doppelt rechnen
  zollAbbuchungenVerrechnen: true,
  // User 14.11.2026: "wir bestellen alle zwei Wochen, was benötigt wird"
  nachbestellAbstandTage: 14,
  ebruNachbestellKgMonat: null,
  ebruUsdProKg: null,
  weitereAktionen: [],
  steuerNachzahlungen: [],
  einmaligeKosten: [],
  personalAenderungen: [],
  geplanteZahlungen: [],
  fixTermine: {},
};

export function mitDefaults(e: Partial<LiqEinstellungen> | null | undefined): LiqEinstellungen {
  const { steuerNachzahlung: alt, ...rest } = e ?? {};
  const out: LiqEinstellungen = { ...LIQ_DEFAULTS, ...rest };
  // Alte Einzel-Einstellung übernehmen, solange es noch keine Liste gibt
  if (!rest.steuerNachzahlungen && alt) out.steuerNachzahlungen = [alt];
  return out;
}

// ── Rohdaten (vom Server gesammelt) ─────────────────────────────────────────

export interface LiqBestellung {
  id: string;
  label: string;
  status: string;
  eta: string | null;
  invoiceUsd: number | null;
  restUsd: number;
  importVatEur: number | null;
  kg: number | null;
  /** Eingetragene DHL-/Zoll-Rechnungsnummer(n) — Rohtext wie im Feld. */
  einfuhrRechnung?: string | null;
  /** Abgleich der Rechnungsnummern mit den Kontoumsätzen (nur wenn welche eingetragen sind). */
  einfuhrZahlung?: EinfuhrZahlung | null;
  /** Tag, an dem der Status auf "versendet"/"beim Zoll" gesetzt wurde (Statusverlauf). */
  versandAm?: string | null;
  /** Tag, an dem der Status auf "In Verzollung" (in_customs) gesetzt wurde — dann sind die
   *  Einfuhrabgaben real fällig und erscheinen ab diesem Tag im Diagramm (statt ETA-Schätzung). */
  zollAm?: string | null;
}

/** Lieferung eines Ratenlieferanten (Ebru): Einfuhrabgaben bei Ankunft, bezahlt wird über die Raten. */
export interface LiqEinfuhrPosten {
  id: string;
  label: string;
  lieferant: string;
  status: string;
  eta: string | null;
  /** Rechnungs- bzw. geschätzter Warenwert (USD). */
  warenUsd: number;
  importVatEur: number | null;
  /** Noch keine Rechnung (in Produktion) — Warenwert geschätzt. */
  geschaetzt: boolean;
  einfuhrRechnung?: string | null;
  einfuhrZahlung?: EinfuhrZahlung | null;
  versandAm?: string | null;
  zollAm?: string | null;
}

// ── Einfuhrabgaben ↔ Kontoumsatz ────────────────────────────────────────────

/** Abbuchungen, in deren Verwendungszweck die Rechnungsnummer(n) einer Bestellung stehen. */
export interface EinfuhrZahlung {
  /** Eingetragene Nummern (normalisiert). */
  rechnungen: string[];
  /** Davon auf dem Konto gefunden. */
  gefunden: string[];
  /** Summe der gefundenen Abbuchungen (positiv). */
  betragEur: number;
  /** Letzte gefundene Abbuchung. */
  datum: string | null;
  /** Eine Abbuchung enthält auch fremde Rechnungen (DHL-Sammelzahlung) → Betrag nicht nur diese Bestellung. */
  sammel: boolean;
}

const nurZeichen = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");

/**
 * "ZIT8150777, zit 8150778" → ["ZIT8150777", "ZIT8150778"]. Getrennt wird an Komma, Semikolon,
 * Schrägstrich und Zeilenumbruch — Leerzeichen bleiben Teil der Nummer ("26 33474" = Ungewitter-Rechnung).
 */
export function rechnungsNummern(text: string | null | undefined): string[] {
  if (!text) return [];
  const out = text.split(/[,;\/\n]+/).map(nurZeichen).filter((x) => x.length >= 5);
  return [...new Set(out)];
}

/**
 * Sucht jede eingetragene Rechnungsnummer im Verwendungszweck der Abbuchungen (Satzzeichen und
 * Leerzeichen egal). Gutschriften zählen nicht. Bestellungen ohne Nummer fehlen in der Map.
 */
export function einfuhrZahlungen(
  bestellungen: Array<{ id: string; rechnung: string | null | undefined }>,
  buchungen: Array<{ datum: string; betrag: number; zweck: string | null }>,
): Map<string, EinfuhrZahlung> {
  const abb = buchungen.filter((t) => t.betrag < 0 && t.zweck).map((t) => ({ ...t, n: nurZeichen(t.zweck as string) }));
  const nummern = bestellungen.map((b) => ({ id: b.id, nr: rechnungsNummern(b.rechnung) })).filter((b) => b.nr.length);
  const out = new Map<string, EinfuhrZahlung>();
  for (const b of nummern) {
    const treffer = new Set<(typeof abb)[number]>();
    const gefunden: string[] = [];
    for (const nr of b.nr) {
      const hits = abb.filter((t) => t.n.includes(nr));
      if (hits.length) gefunden.push(nr);
      hits.forEach((t) => treffer.add(t));
    }
    const fremd = (t: (typeof abb)[number]) =>
      nummern.some((o) => o.id !== b.id && o.nr.some((nr) => t.n.includes(nr))) ||
      (t.n.match(/ZIT\d{5,}/g) ?? []).some((z) => !b.nr.some((nr) => nr === z || nr.includes(z) || z.includes(nr)));
    const liste = [...treffer];
    out.set(b.id, {
      rechnungen: b.nr,
      gefunden,
      betragEur: r2(liste.reduce((s, t) => s - t.betrag, 0)),
      datum: liste.length ? liste.map((t) => t.datum).sort().at(-1)! : null,
      sammel: liste.some(fremd),
    });
  }
  return out;
}

/** Vorgemerkter (noch nicht gebuchter) Umsatz eines Geschäftskontos (FinTS), schon kategorisiert. */
export interface LiqVorgemerkt {
  datum: string;
  betrag: number; // + Eingang, − Ausgang
  name: string;
  zweck: string | null;
  kategorie: string;
}

/** Wie ein vorgemerkter Umsatz in der Vorschau zählt (Anzeige). */
export interface VorgemerktInfo extends LiqVorgemerkt {
  behandlung: "ersetzt" | "eingerechnet" | "im_schnitt";
  /** Klartext: was ersetzt wurde bzw. warum er nicht extra zählt. */
  text: string;
}

/** Abbuchung eines Verzollers (DHL Express: ZIT-Rechnung, Carl Ungewitter: RG.-Nr.), noch keiner Bestellung zugeordnet. */
export interface ZollBuchung {
  datum: string;
  betragEur: number;
  /** Rechnungsnummern wie im Verwendungszweck ("ZIT8150777", "26 33474"). */
  nummern: string[];
  art: "dhl" | "ungewitter";
}

/** Vermutlich schon bezahlte Einfuhrabgaben: nicht zugeordnete Abbuchungen nach dem Versand. */
export interface EinfuhrVermutung {
  nummern: string[];
  /** Letzte der verrechneten Abbuchungen. */
  datum: string;
  /** Summe der verrechneten Abbuchungen (ganz). */
  betragEur: number;
  /** Davon gegen diese Bestellung verrechnet. */
  anteilEur: number;
  /** Deckt die ganze Schätzung. */
  vollstaendig: boolean;
  /** Je verrechneter Abbuchung: Tag, Betrag der ganzen Abbuchung, davon für diese Bestellung. */
  teile?: Array<{ datum: string; betragEur: number; anteilEur: number }>;
}

/**
 * Verzoller-Abbuchungen, deren Rechnungsnummer an keiner Bestellung eingetragen ist. Eine Abbuchung,
 * in der irgendeine eingetragene Nummer vorkommt, fällt ganz raus (Anteil bei Sammelzahlungen unbekannt).
 */
export function offeneZollBuchungen(
  buchungen: Array<{ datum: string; betrag: number; zweck: string | null; gegenpartei: string | null; kategorie: string | null }>,
  eingetragen: Array<string | null | undefined>,
): ZollBuchung[] {
  const nummern = eingetragen.flatMap((t) => rechnungsNummern(t));
  const out: ZollBuchung[] = [];
  for (const t of buchungen) {
    if (t.betrag >= 0 || t.kategorie !== "st_eust" || !t.zweck) continue;
    const n = nurZeichen(t.zweck);
    if (nummern.some((nr) => n.includes(nr))) continue;
    const zit = [...new Set(n.match(/ZIT\d{5,}/g) ?? [])];
    if (zit.length) {
      out.push({ datum: t.datum, betragEur: r2(-t.betrag), nummern: zit, art: "dhl" });
      continue;
    }
    if (/ungewitter/i.test(t.gegenpartei ?? "")) {
      const rg = t.zweck.match(/RG\.?-?\s*NR\.*\s*([\d][\d ]{3,}\d)/i)?.[1]?.trim();
      out.push({ datum: t.datum, betragEur: r2(-t.betrag), nummern: rg ? [rg] : [], art: "ungewitter" });
    }
  }
  return out.sort((a, b) => a.datum.localeCompare(b.datum));
}

/**
 * Ordnet nicht zugeordnete Verzoller-Abbuchungen verschickter Ware zu: älteste Sendung zuerst, nur
 * Abbuchungen nach dem Versandtag (bis `fensterTage` danach) und vom passenden Verzoller. Eine
 * Abbuchung kann mehrere Sendungen decken (DHL fasst zusammen), jeder Euro wird nur einmal verrechnet.
 */
export function zollVermutungen(
  kandidaten: Array<{ id: string; art: ZollBuchung["art"]; versandAm: string; eur: number }>,
  buchungen: ZollBuchung[],
  fensterTage = 30,
): Map<string, EinfuhrVermutung> {
  const rest = buchungen.map((b) => b.betragEur);
  const out = new Map<string, EinfuhrVermutung>();
  const sortiert = [...kandidaten].sort((a, b) => a.versandAm.localeCompare(b.versandAm) || a.id.localeCompare(b.id));
  for (const k of sortiert) {
    let offen = k.eur;
    const genutzt: number[] = [];
    let anteil = 0;
    const teile: NonNullable<EinfuhrVermutung["teile"]> = [];
    buchungen.forEach((b, i) => {
      if (offen <= 0.005 || rest[i] <= 0.005 || b.art !== k.art) return;
      // versandAm = Tag, an dem der Status gesetzt wurde — oft erst, wenn die Zoll-Rechnung schon da ist
      // (User 24.11.2026: drei Ebru-Sendungen auf „Verzollung“ gesetzt, Ungewitter am selben Tag abgebucht).
      // Deshalb zählt auch der Markier-Tag und STATUS_NACHTRAG_TAGE davor; ältere Abbuchungen nicht.
      if (b.datum < plusTage(k.versandAm, -STATUS_NACHTRAG_TAGE) || b.datum > plusTage(k.versandAm, fensterTage)) return;
      const nimm = Math.min(rest[i], offen);
      rest[i] = r2(rest[i] - nimm);
      offen = r2(offen - nimm);
      anteil = r2(anteil + nimm);
      genutzt.push(i);
      teile.push({ datum: b.datum, betragEur: b.betragEur, anteilEur: r2(nimm) });
    });
    if (!genutzt.length) continue;
    out.set(k.id, {
      nummern: [...new Set(genutzt.flatMap((i) => buchungen[i].nummern))],
      datum: genutzt.map((i) => buchungen[i].datum).sort().at(-1)!,
      betragEur: r2(genutzt.reduce((s, i) => s + buchungen[i].betragEur, 0)),
      anteilEur: anteil,
      vollstaendig: offen <= 0.005,
      teile,
    });
  }
  return out;
}

/** Lieferanten-Zahlung, an der Bestellung eingetragen, deren Abbuchung (noch) fehlt. */
export interface ZahlungUnterwegs {
  id: string;
  orderId: string;
  label: string;
  lieferant: string;
  /** Zahldatum laut Eintrag. */
  datum: string;
  usd: number;
  art: "amanda" | "raten";
}

/** USD-Beträge aus dem Verwendungszweck einer Auslandsüberweisung ("USD29646,07", "USD  -6.142,00"). */
export function usdImZweck(zweck: string | null): number[] {
  return [...(zweck ?? "").matchAll(/USD\s*-?\s*(\d{1,3}(?:\.\d{3})*,\d{2}|\d+,\d{2})/gi)].map((m) => Number(m[1].replace(/\./g, "").replace(",", ".")));
}

/**
 * Eingetragene Zahlungen der letzten `tage` Tage ohne passende Abbuchung: Wareneinkauf-Abbuchung mit
 * demselben USD-Betrag ab 5 Tage vor dem Zahldatum. Jede Abbuchung deckt nur eine Zahlung. Die Bank
 * zeigt Auslandsüberweisungen erst nach 1–3 Tagen — bis dahin zählt die Zahlung als "unterwegs".
 */
export function zahlungenOhneAbbuchung<T extends { datum: string; usd: number }>(
  zahlungen: T[],
  buchungen: Array<{ datum: string; betrag: number; zweck: string | null; kategorie: string | null }>,
  heute: string,
  tage = 10,
): T[] {
  const abb = buchungen.filter((t) => t.betrag < 0 && t.kategorie === "aus_wareneinkauf").map((t) => ({ datum: t.datum, usd: usdImZweck(t.zweck) }));
  const benutzt = new Set<number>();
  return [...zahlungen]
    .filter((z) => z.datum >= plusTage(heute, -tage) && z.usd > 0)
    .sort((a, b) => a.datum.localeCompare(b.datum))
    .filter((z) => {
      const i = abb.findIndex((t, j) => !benutzt.has(j) && t.datum >= plusTage(z.datum, -5) && t.usd.some((u) => Math.abs(u - z.usd) < 0.01));
      if (i < 0) return true;
      benutzt.add(i);
      return false;
    });
}

/** Manuelle Position (Status "manual"): Rechnung ohne Warenbewegung, z.B. Sammelrechnung. */
export interface LiqManuellePosition {
  id: string;
  label: string;
  lieferant: string;
  /** Datum der Position (Bestell-/Rechnungsdatum) — Frist läuft ab hier. */
  datum: string;
  restUsd: number;
  /** Noch keine Rechnung (Ware in Produktion / Nachbestellung): Betrag und Datum geschätzt. */
  geschaetzt?: boolean;
}

/** Von Hand verschobener Zahltermin — nur Planung, Rechnung und Saldo bleiben unberührt. */
export interface LiqVerschiebung {
  datum: string;
  notiz: string | null;
  /** Nur Raten: letzte Bankzahlung beim Verschieben. Eine neuere = Rate bezahlt → erledigt. */
  basisZahlung?: string | null;
  /** Nur Bestellungen: geplante Anzahlung (USD) am `datum`, der Rest am `restDatum`. */
  anzahlungUsd?: number | null;
  restDatum?: string | null;
  /** Offener Betrag beim Planen. Ist der Rest heute kleiner, gilt die Anzahlung als bezahlt. */
  restBasisUsd?: number | null;
}

export interface LiqVerschiebungen {
  /** order id → Termin */
  bestellungen: Record<string, LiqVerschiebung>;
  /** Raten-Schlüssel (rateSchluessel: "Lieferant" = Rate 1, "Lieferant#3" = Rate 3 beim Planen) → Termin; Folgeraten rutschen mit */
  raten: Record<string, LiqVerschiebung>;
}

/** Wie ein Zahltermin zustande kam. */
export interface TerminStand {
  /** Termin laut Regel, ohne Verschiebung. */
  regelDatum: string;
  verschoben: boolean;
  notiz: string | null;
  /** Verschobener Termin ist verstrichen, ohne dass bezahlt wurde. */
  abgelaufenAm: string | null;
}

export interface LiqRohdaten {
  heute: string;
  /** Importierte Lohnabrechnungen (Summen) ab dem Vormonat — exakte Personalkosten statt geplanter Bonus-Posten. */
  lohnabrechnungen?: Array<{ monat: string; netto_summe: number; kk_summe: number }>;
  /** Saldo aller eigenen Konten (Sparkasse + Targobank-Gehaltskonto, inkl. Überträge dazwischen) zum Stand `saldoStand`. */
  startSaldo: number;
  saldoStand: string;
  konten: Array<{ iban: string; saldo: number; anker: string; /** Stand direkt von der Bank statt Monatsabschluss + Buchungen */ vonBank?: boolean }>;
  /** Kontostände direkt von der Bank (FinTS) — Sparkasse als Gegenprobe, Targobank = Stand in `konten`. */
  bankSalden: Array<{ iban: string; saldo: number; stand: string; abgerufenAm: string }>;
  /** Buchungen ab heute, die schon im Startstand stecken → für diese Tage nicht nochmal schätzen (heuteAbgleich). */
  tagGebucht?: TagGebucht[];
  /** Gehälter, Krankenkassen, Miete: eigene Posten an ihrem Termin (festkostenPlan). Fehlt bei alten Rohdaten. */
  festkosten?: Festkosten | null;
  basis: {
    monate: string[];
    tage: number;
    einnahmen: number; // Summe im Basiszeitraum (positiv)
    laufend: Array<{ kategorie: string; summe: number }>; // Summen (negativ)
    andereLieferanten: number; // Summe Wareneinkauf ohne Amanda (negativ)
    monatsWerte: Array<{ monat: string; einnahmen: number; tage: number }>;
    /** Basiszeitraum (YYYY-MM-DD) — fehlt bei alten Rohdaten. */
    von?: string;
    bis?: string;
    /** Einnahmen / laufende Abgänge je Kategorie und Konto (nur zur Erklärung). */
    einnahmenDetail?: Array<{ kategorie: string; iban: string; summe: number }>;
    laufendDetail?: Array<{ kategorie: string; iban: string; summe: number }>;
    /** Einnahmen je Wochentag (0 = So) — am Wochenende bucht die Bank nichts, montags mehr. */
    tagesMuster?: { einnahmenWochentag: Array<{ summe: number; tage: number }> };
  };
  fxAuto: { kurs: number; datum: string } | null;
  bestellungen: LiqBestellung[];
  /** @deprecated → ratenPositionen */
  manuellePositionen?: LiqManuellePosition[];
  /** Offene Rechnungen, die in Raten bezahlt werden (Ebru komplett + manuelle Positionen aller Lieferanten). */
  ratenPositionen?: LiqManuellePosition[];
  /** Letzte tatsächliche Zahlung je Lieferant (aus den Kontoumsätzen), YYYY-MM-DD. */
  letzteZahlung?: Record<string, string>;
  /** Ratenlieferanten: Ware in Produktion ohne Rechnung und ohne Ankunftsdatum (USD) — nicht im Plan. */
  ratenKommendUsd?: Record<string, number>;
  /** Lieferungen der Ratenlieferanten (Ebru), deren Einfuhrabgaben noch kommen. Fehlt das Feld,
   *  zählt deren EUSt wie früher nur als Ø in der USt (alte Rohdaten). */
  einfuhrAndere?: LiqEinfuhrPosten[];
  /** Bestellrhythmus Ebru (für die Nachbestell-Schätzung). */
  ebruNachbestellung?: { lieferant: string; kgProMonatAuto: number; usdProKgAuto: number; leadWochen: number; kgVerbrauchMonat?: number | null; letzteBestellung?: string | null } | null;
  /** Abbuchungen von DHL (ZIT) / Ungewitter, deren Nummer an keiner Bestellung steht (inkl. vorgemerkter). */
  zollBuchungen?: ZollBuchung[];
  /** Vorgemerkte, noch nicht gebuchte Umsätze der Geschäftskonten (FinTS) — ersetzen passende Schätzungen. */
  vorgemerkt?: LiqVorgemerkt[];
  /** An Bestellungen eingetragene Lieferanten-Zahlungen, die noch nicht auf dem Konto stehen. */
  zahlungenUnterwegs?: ZahlungUnterwegs[];
  verschiebungen?: LiqVerschiebungen;
  /** Tage mit Bankzahlungen je Ratenlieferant (neueste zuerst) — verschobene Raten rücken danach vor. */
  ratenZahlTage?: Record<string, string[]>;
  steuern: {
    /** Vergangene Monate: gezahlte USt-VA (+) bzw. Erstattung (−) und im Monat gezahlte EUSt. */
    ustHistorie: Array<{ monat: string; ust: number; eust: number }>;
    /** Letzter Monat, dessen USt-VA bezahlt/erstattet ist. */
    ustErledigtBis: string | null;
    /** Im jeweiligen Monat bereits gezahlte EUSt (aus den Kontoumsätzen). */
    eustBezahlt: Record<string, number>;
    lstLetzte: number[];
    lstErledigtBis: string | null;
    estLetzte: number | null;
    gewstLetzte: number | null;
    /** Bereits bezahlte Quartale, z.B. "est_vz|Q3 2026". */
    quartaleErledigt: string[];
    /** Rechnungsbeträge (USD) der Amanda-Lieferungen je Ankunftsmonat (Vergangenheit) — um die
     *  EUSt der übrigen Lieferanten (Ebru …) aus der Historie herauszurechnen. */
    amandaImportUsd?: Record<string, number>;
    /** Im Steuer-Ledger eingetragenes Soll noch offener Posten, "art|zeitraum" → Betrag
     *  (+ Zahlung, − Erstattung). Hat Vorrang vor der Schätzung (z.B. USt-VA vom Steuerberater). */
    sollOffen?: Record<string, number>;
    /** Schlüssel aus sollOffen, deren Soll nur eine Schätzung ist. */
    sollGeschaetzt?: string[];
    /** Einheitlicher USt-Stand je Monat (ladeUstMonate → stand): abgeschlossene, noch nicht gemeldete
     *  Monate rechnen mit diesem Wert statt mit dem Ø-Modell. */
    ustStand?: Record<string, { betrag: number; status: string }>;
    /** Datum aus dem Steuer-Ledger je offenem Soll, "art|zeitraum" → YYYY-MM-DD. */
    sollFaellig?: Record<string, string>;
  };
  /** Physischer Lagerbestand je Qualität (Inventar-Tabs) — nur auf der Liquiditätsseite geladen. */
  lagerKg?: { glatt: number; wellig: number; stand: string | null; /** gesetzt, wenn ein Ersatzwert gilt (Sheet unvollständig) */ ersatz?: string | null } | null;
  /** Hochrechnung ESt/GewSt des laufenden Jahres (Finanzübersicht) — nur auf der Liquiditätsseite geladen. */
  steuerPrognose?: { jahr: number; est: number; gewst: number; vzEst: number; vzGewst: number; nachEst: number; nachGewst: number; gewinnJahr: number; monate: number; vorjahr?: string | null } | null;
  nachbestellung: {
    /** Ø bestellte kg/Monat (letzte 3 Monate) — war zuletzt Black-Friday-Vorrat, nicht Verbrauch. */
    kgProMonatAuto: number;
    /** Verkauf Russisch glatt laut Verkaufsanalyse (Ø 3 Monate, mit Aktion darin Ø 12 Monate); null = Sheet nicht erreichbar. */
    kgVerbrauchMonat: number | null;
    /** Woher der Verbrauch kommt (Anzeige). */
    verbrauchQuelle?: string;
    usdProKgAuto: number;
    leadWochen: number;
    /** Datum der letzten echten Amanda-Bestellung (Rhythmus der Nachbestellungen läuft ab hier). */
    letzteBestellung?: string | null;
  };
}

// ── Echter Verlauf (Vergangenheit) ──────────────────────────────────────────

/** Zahlungsarten, die sich im Diagramm einzeln einblenden lassen (Vergangenheit + Vorschau). */
export type ZahlGruppe = "amanda" | "ebru" | "einfuhr" | "steuern" | "fix";

/** Gruppe eines geplanten Termins; null = nicht einzeln darstellbar (z.B. Aktions-Eingänge). */
export function zahlGruppe(ev: Pick<Ereignis, "art">): ZahlGruppe | null {
  if (ev.art === "lieferant" || ev.art === "nachbestellung") return "amanda";
  if (ev.art === "manuell") return "ebru";
  if (ev.art === "einfuhr") return "einfuhr";
  if (ev.art === "steuer") return "steuern";
  if (ev.art === "fix") return "fix";
  return null;
}

export interface VerlaufBuchung {
  iban: string;
  datum: string;
  betrag: number;
  name: string;
  /** Übertrag zwischen den eigenen Konten: ändert die Summe nicht, gehört nicht in die Tagesliste. */
  intern?: boolean;
  gruppe?: ZahlGruppe | null;
}

export interface VerlaufTag {
  datum: string;
  saldo: number;
  /** Größte Buchungen des Tages. */
  buchungen: Array<{ name: string; betrag: number }>;
  weitere: number;
  /** Alle Buchungen des Tages, die zu einer Zahlungsgruppe gehören (fehlt, wenn keine). */
  zahlungen?: Array<{ gruppe: ZahlGruppe; name: string; betrag: number }>;
}

/**
 * Kontostand am Tagesende, rückwärts aus dem heutigen Stand und den Buchungen danach.
 * Beginnt erst, wenn für jedes Konto Buchungen vorliegen — davor wäre die Summe unvollständig.
 */
export function kontoVerlauf(buchungen: VerlaufBuchung[], konten: Array<{ iban: string; saldo: number }>, bis: string, maxProTag = 5): VerlaufTag[] {
  const ersteBuchung = new Map<string, string>();
  const proTag = new Map<string, VerlaufBuchung[]>();
  for (const b of buchungen) {
    if (!ersteBuchung.has(b.iban) || b.datum < (ersteBuchung.get(b.iban) as string)) ersteBuchung.set(b.iban, b.datum);
    proTag.set(b.datum, [...(proTag.get(b.datum) ?? []), b]);
  }
  if (!konten.length || konten.some((k) => !ersteBuchung.has(k.iban))) return [];
  const von = konten.map((k) => ersteBuchung.get(k.iban) as string).sort().at(-1) as string;

  let saldo = konten.reduce((s, k) => s + k.saldo, 0);
  for (const b of buchungen) if (b.datum > von) saldo -= b.betrag;
  const out: VerlaufTag[] = [];
  for (let d = von; d <= bis; d = plusTage(d, 1)) {
    const amTag = proTag.get(d) ?? [];
    if (d > von) saldo += amTag.reduce((s, b) => s + b.betrag, 0);
    const sichtbar = amTag.filter((b) => !b.intern && b.betrag !== 0).sort((a, b) => Math.abs(b.betrag) - Math.abs(a.betrag));
    const zahlungen = amTag.filter((b) => b.gruppe && b.betrag !== 0).map((b) => ({ gruppe: b.gruppe as ZahlGruppe, name: b.name, betrag: b.betrag }));
    out.push({
      datum: d,
      saldo: r2(saldo),
      buchungen: sichtbar.slice(0, maxProTag).map((b) => ({ name: b.name, betrag: b.betrag })),
      weitere: Math.max(0, sichtbar.length - maxProTag),
      ...(zahlungen.length ? { zahlungen } : {}),
    });
  }
  return out;
}

// ── Ereignisse + Prognose ───────────────────────────────────────────────────

export type EreignisArt = "lieferant" | "manuell" | "einfuhr" | "steuer" | "nachbestellung" | "aktion" | "einzel" | "fix";

export interface Ereignis {
  datum: string;
  betrag: number; // + Eingang, − Ausgang
  art: EreignisArt;
  label: string;
  orderId?: string;
  /** Steuerart für Symbole/Filter (nur art "steuer"). */
  steuer?: "ust" | "lst" | "est" | "gewst";
  /** USt-VA: Monat, für den sie gilt (YYYY-MM). */
  ustMonat?: string;
  /** Betrag beruht auf einer Schätzung (Soll als Schätzung markiert bzw. Modell). */
  schaetzung?: boolean;
  /** Steuern: Rechenweg des Betrags (Teilbeträge, + erhöht die Zahlung, − mindert sie). Nur zur Anzeige. */
  rechnung?: Array<{ text: string; betrag: number }>;
  /** Ratenzahlung: welche Rechnungen diese Rate (anteilig) bezahlt. */
  orderIds?: string[];
  sofort?: boolean; // eigentlich schon fällig
  /** Termin wurde von Hand verschoben. */
  verschoben?: boolean;
  /** Amanda noch nicht versandbereit, Ankunftsdatum vorbei/zu knapp/fehlt → Zahlung frühestens in 7 Tagen angenommen;
   *  Wert = eingetragenes Ankunftsdatum ("" = keins). Oberfläche: „Ankunft prüfen“. */
  etaPruefen?: string;
  /** Geplante Einzelzahlung: Position in e.geplanteZahlungen (Datum im Diagramm änderbar). */
  einzelIndex?: number;
  /** Festkosten (art "fix"): was, und Schlüssel zum Verschieben (e.fixTermine). */
  fix?: FixArt;
  fixKey?: string;
  /** Echter Betrag aus einer Vormerkung der Bank (noch nicht gebucht). */
  vorgemerkt?: boolean;
  /** Ratenzahlung: an welchen Lieferanten. */
  ratenLieferant?: string;
  /** Rate eines Lieferanten: Termin + Schlüssel zum Verschieben. */
  rateTermin?: TerminStand & { lieferant: string; schluessel: string };
  /** Bestellung in Anzahlung + Rest geteilt. */
  teil?: "anzahlung" | "rest";
  /** An der Bestellung als bezahlt eingetragen, aber noch nicht auf dem Konto — keine offene Schuld mehr. */
  unterwegs?: boolean;
  /** Szenario "Lieferanten glätten": ursprünglicher Termin (Zahlung verschoben bzw. geteilt). */
  glattVon?: string;
}

export type Ampel = "ok" | "knapp" | "luecke";

export interface BestellPrognose {
  orderId: string;
  label: string;
  status: string;
  eta: string | null;
  zahlDatum: string;
  sofort: boolean;
  termin: TerminStand;
  /** Restbetrag 0 → an den Lieferanten nichts mehr zu zahlen (nur noch Einfuhrabgaben). */
  bezahlt: boolean;
  betragUsd: number;
  betragEur: number;
  saldoNachZahlung: number;
  ampel: Ampel;
  fehlbetrag: number; // > 0 bei Lücke/unter Puffer
  einfuhr: { datum: string; eust: number; zoll: number; saldoDanach: number; ampel: Ampel } | null;
  /** Eingetragene DHL-/Zoll-Rechnungsnummer(n) (Rohtext) und ihr Abgleich mit dem Konto. */
  einfuhrRechnung: string | null;
  einfuhrZahlung: EinfuhrZahlung | null;
  /** Ohne eingetragene Nummer: vermutlich passende Abbuchung nach dem Versand (verrechnet). */
  einfuhrVermutung: EinfuhrVermutung | null;
  /** Geplante Anzahlung + Rest; null = ganzer Betrag auf einmal. */
  teilung: Teilung | null;
}

export interface Teilung {
  anzahlungUsd: number;
  anzahlungEur: number;
  anzahlungDatum: string;
  /** Seit dem Planen ist eine Zahlung eingegangen → nur noch der Rest offen. */
  anzahlungBezahlt: boolean;
  restUsd: number;
  restEur: number;
  restDatum: string;
  restAbgelaufenAm: string | null;
}

/** Was an einem Tag schon auf den Geschäftskonten gebucht ist (heute; selten auch der nächste Buchungstag). */
export interface TagGebucht {
  datum: string;
  einnahmen: number;
  /** Laufende Abgänge je Kategorie (negativ). */
  laufend: Array<{ kategorie: string; betrag: number }>;
  /** Die Eingänge des Tages sind durch: Stripe-Auszahlung gebucht (eine pro Tag) oder Bankabruf nach 12 Uhr. */
  eingaengeDurch: boolean;
}

/** Abgleich eines Tages: Schätzung gegen schon Gebuchtes; `korrektur` nimmt den doppelten Teil aus der Kurve. */
export interface HeuteAbgleich {
  datum: string;
  einnahmenGebucht: number;
  /** Geschätzte Einnahmen, die an dem Tag noch dazukommen. */
  einnahmenRest: number;
  eingaengeDurch: boolean;
  /** Geschätzte laufende Abgänge, die noch nicht gebucht sind (negativ). */
  abgaengeRest: Array<{ kategorie: string; betrag: number }>;
  korrektur: number;
}

/** Festkosten mit festem Termin: Nettogehälter, Krankenkassen, Miete. */
export type FixArt = "gehalt" | "kk" | "miete";

export interface Festkosten {
  /** Gebucht je LOHNmonat (nicht Buchungsmonat), positiv: Nettogehälter, Krankenkassen netto (nach AAG-Erstattungen), nur Abbuchungen. */
  monate: Array<{ monat: string; gehalt: number; kk: number; kkAbgang: number }>;
  /** Exakte Beträge importierter Lohnabrechnungen (Krankenkassen brutto laut Beitragsnachweisen). */
  lohn: Array<{ monat: string; gehalt: number; kk: number }>;
  /** Übliche Miete pro Monat und was je Mietmonat schon abgebucht ist. */
  mieteMonat: number;
  mieteGebucht: Array<{ monat: string; betrag: number }>;
  /** Übertrag Sparkasse → Targobank, der dort noch nicht angekommen ist (steckt in startSaldo). */
  unterwegs: number;
}

export interface FixMonat {
  monat: string;
  gehalt: number;
  kk: number;
  miete: number;
  /** Beträge aus der Lohnabrechnung statt aus den letzten Monaten. */
  exakt: boolean;
  /** Üblicher Monat ohne Einmaliges (Gehälter + Krankenkassen + Miete) — für „pro Monat“/„pro Tag“. */
  normal: number;
}

/** Was auf dem Gehaltskonto für die nächsten Termine fehlt. */
export interface GehaltskontoBedarf {
  saldo: number;
  termine: Array<{ datum: string; betrag: number; /** zusätzlich bis zu diesem Tag zu überweisen */ fehlt: number }>;
}

export interface PrognoseErgebnis {
  start: string;
  /** Tage, an denen Gebuchtes die Schätzung ersetzt (normalerweise nur heute). */
  heuteAbgleich?: HeuteAbgleich[];
  /** Vorgemerkte Umsätze der Bank und wie sie zählen (ersetzt Schätzung / eingerechnet / steckt im Ø). */
  vorgemerkt?: VorgemerktInfo[];
  /** Gehälter, Krankenkassen, Miete je Monat im Zeitraum (leer = keine Daten). */
  fixMonate: FixMonat[];
  /** Festkosten eines üblichen Monats auf den Tag umgelegt (negativ) — für „Frei pro Tag“, NICHT in der Kurve verteilt. */
  fixProTag: number;
  gehaltskonto: GehaltskontoBedarf | null;
  fx: number;
  fxQuelle: "auto" | "manuell" | "standard";
  einnahmenProTag: number;
  /** Aus dem Ø laufender Abgänge herausgerechnete einmalige Kosten im Basiszeitraum (€). */
  laufendEinmalig: number;
  /** Ø Einnahmen vor Bereinigung und was herausgerechnet wurde (Aktionen/Flaute im Basiszeitraum). */
  einnahmenBereinigung: { roh: number; aktionImBasis: number; flauteTageImBasis: number };
  /** Summe der Flaute nach der Aktion im Vorschau-Zeitraum (negativ). */
  nachlaufSumme: number;
  /** Flaute je Tag (negativ) — für die Herleitung des Tiefpunkts. */
  nachlaufTage?: Array<{ datum: string; betrag: number }>;
  /** Einnahmen nach Wochentag und laufende Abgänge je Tag (null = alte Rohdaten ohne Muster → gleichmäßiger Ø). */
  tagesFluss?: TagesFlussTag[] | null;
  /** Laufende Abgänge OHNE Gehälter, Krankenkassen, Miete (die stehen als eigene Posten in der Kurve); negativ. */
  laufendProTag: number;
  andereLieferantenProTag: number; // negativ (nur wenn eingerechnet)
  ustBasis: number;
  /** Ø EUSt pro Monat aus Importen anderer Lieferanten (Ebru …), aus der Historie. */
  eustAndereMonat: number;
  /** Ø tatsächliche USt-Zahllast (nach Vorsteuer und EUSt) der Historienmonate. */
  ustIstSchnitt: number | null;
  /** PayPal-Guthaben laut API; eingerechnet = Teil des Startstands. */
  paypal: { saldo: number; stand: string; abgerufenAm: string; eingerechnet: boolean } | null;
  /** Startstand der Rechnung = Sparkasse + ggf. PayPal. */
  startSaldoGesamt: number;
  /** Für die Nachbestell-Schätzung verwendete kg/Monat. */
  nachbestellKgMonat: number;
  tage: Array<{ datum: string; saldo: number }>;
  ereignisse: Ereignis[];
  bestellungen: BestellPrognose[];
  /** Ebru-Lieferungen mit ihren Einfuhrabgaben (Zahlung an den Lieferanten läuft über die Raten). */
  einfuhrAndere: EinfuhrPrognose[];
  /** Für die Ebru-Nachbestell-Schätzung verwendete kg/Monat. */
  ebruNachbestellKgMonat: number;
  tiefpunkt: { datum: string; saldo: number };
  /** Tiefpunkt, wenn andere Lieferanten (Ø) zusätzlich eingerechnet würden — als Warnung. */
  tiefpunktMitAnderen: { datum: string; saldo: number };
  hinweise: string[];
  /** Szenario "Lieferanten glätten": was verschoben wurde. */
  glaettung: Glaettung | null;
  /** Szenario "nur das Nötigste": Bestellmengen nach Lagerbestand. */
  bedarf: { glatt: BedarfsPlan | null; wellig: BedarfsPlan | null } | null;
  /** Lagerbestand je Qualität mit den Nachbestellungen der Vorschau (null = Lagerbestand nicht geladen). */
  lager: { glatt: LagerProjektion | null; wellig: LagerProjektion | null };
  /** Rechnungen künftiger Ebru-Nachbestellungen (USD, Rechnungstag). */
  ebruNachbestellRechnungen: Array<{ datum: string; usd: number }>;
}

export interface Glaettung {
  verschoben: number;
  geteilt: number;
  /** Ø Tage später als geplant (gewichtet nach Betrag). */
  verzugTageSchnitt: number;
  /** Im Vorschau-Zeitraum nicht mehr bezahlt (€). */
  offenAmEnde: number;
}

export interface EinfuhrPrognose {
  orderId: string;
  label: string;
  lieferant: string;
  status: string;
  eta: string | null;
  warenUsd: number;
  geschaetzt: boolean;
  einfuhr: { datum: string; eust: number; zoll: number; saldoDanach: number; ampel: Ampel } | null;
  einfuhrRechnung: string | null;
  einfuhrZahlung: EinfuhrZahlung | null;
  einfuhrVermutung: EinfuhrVermutung | null;
}

/** Ware ist angekommen: Einfuhrabgaben sind erledigt, ein offener Rest ist sofort fällig. */
export const WARE_DA = ["delivered", "stocked"];
/** Ware ist unterwegs oder da — erst ab hier kommen Zoll-/DHL-Rechnungen. */
const VERSENDET = ["shipped", "in_customs", ...WARE_DA];
/** Noch nicht versendete Ware mit überholtem Datum: Versand frühestens in so vielen Tagen. */
export const VERSAND_FRUEHESTENS_TAGE = 7;
/**
 * Amanda (DHL Express): DHL bucht EUSt/Zoll gesammelt, oft Tage bis Wochen nach der Ankunft (13.06.-Sendung:
 * angekommen 17.09., abgebucht 30.10.). Angekommene Sendungen ohne ZIT-Nummer bleiben so lange offen, bis eine
 * DHL-Abbuchung nach dem Versand sie deckt — längstens so viele Tage nach der Ankunft, danach gelten sie als bezahlt.
 */
export const AMANDA_ZOLL_NACHLAUF_TAGE = 45;
/** Status „versendet/Verzollung“ wird oft nachgetragen: Verzoller-Abbuchungen bis so viele Tage davor gehören noch dazu. */
export const STATUS_NACHTRAG_TAGE = 2;
/** Ebru: Rechnung des Verzollers (Carl Ungewitter) ~2–3 Tage nach Versand. */
export const ZOLL_NACH_VERSAND_TAGE = 3;
/** Vorgemerkte Steuer-Abbuchung ersetzt die Schätzung derselben Steuer, die höchstens so viele Tage entfernt liegt
 *  (Lohnsteuer fällig am 10., Lastschrift mit Schonfrist oft erst am 13.–15.). */
export const VORGEMERKT_FENSTER = 15;
const SOFORT_STATUS = ["ready_to_ship", "shipped", "in_customs", ...WARE_DA];
/** Amanda-Bestellung ist zahlbar (versandbereit, unterwegs oder da) — vorher in Produktion, Zahlung erst bei Versand. */
export const istZahlbar = (status: string) => SOFORT_STATUS.includes(status);
const r2 = (n: number) => Math.round(n * 100) / 100;

/** Label-Zusatz + Schätzungs-Merkmal für einen Steuerposten. */
function sollInfo(roh: LiqRohdaten, key: string): { soll: number | undefined; zusatz: string; schaetzung: boolean } {
  const soll = roh.steuern.sollOffen?.[key];
  // Ohne Soll rechnet das Modell — Schätzung, aber ohne Label-Zusatz (Oberfläche zeigt "≈")
  if (soll === undefined) return { soll, zusatz: "", schaetzung: true };
  const geschaetzt = (roh.steuern.sollGeschaetzt ?? []).includes(key);
  return { soll, zusatz: geschaetzt ? " (Schätzung laut Vorauszahlungen)" : " (Soll laut Vorauszahlungen)", schaetzung: geschaetzt };
}

function ampelFuer(saldo: number, puffer: number): Ampel {
  return saldo < 0 ? "luecke" : saldo < puffer ? "knapp" : "ok";
}

interface Plan {
  start: string;
  ende: string;
  fx: number;
  fxQuelle: PrognoseErgebnis["fxQuelle"];
  ereignisse: Ereignis[];
  ustBasis: number;
  fixMonate: FixMonat[];
  bestellInfo: Map<string, { zahlDatum: string; sofort: boolean; termin: TerminStand; usd: number; eur: number; einfuhr: { datum: string; eust: number; zoll: number } | null; teilung: Teilung | null }>;
  hinweise: string[];
  nachbestellKgMonat: number;
  ebruNachbestellKgMonat: number;
  einfuhrAndere: Map<string, { datum: string; eust: number; zoll: number } | null>;
  vermutungen: Map<string, EinfuhrVermutung>;
  /** Tag → Abweichung der Einnahmen vom Ø (Flaute nach der Aktion, negativ). */
  einnahmenKorrektur: Map<string, number>;
  bedarf: { glatt: BedarfsPlan | null; wellig: BedarfsPlan | null } | null;
  lager: { glatt: LagerProjektion | null; wellig: LagerProjektion | null };
  /** Rechnungen künftiger Ebru-Nachbestellungen (für Schuldenstand über die Zeit). */
  ebruNachbestellRechnungen: Array<{ datum: string; usd: number }>;
  eustAndereMonat: number;
  ustIstSchnitt: number | null;
  vorgemerkt: VorgemerktInfo[];
}

export interface Rate {
  lieferant: string;
  nr: number;
  von: number;
  datum: string;
  usd: number;
  positionen: Array<{ id: string; label: string; usd: number; geschaetzt?: boolean }>;
  termin: TerminStand;
  /** Schlüssel zum Verschieben dieser Rate (rateSchluessel). */
  schluessel: string;
}

/**
 * Verschobener Termin vor Regeltermin. Ist er verstrichen und die Zahlung noch offen, zählt sie
 * wieder als sofort fällig — eine Verschiebung darf nie still aus der Rechnung fallen.
 */
function terminMit(regelDatum: string, v: LiqVerschiebung | undefined, start: string): TerminStand & { datum: string } {
  if (!v) return { datum: regelDatum, regelDatum, verschoben: false, notiz: null, abgelaufenAm: null };
  if (v.datum < start) return { datum: start, regelDatum, verschoben: false, notiz: v.notiz, abgelaufenAm: v.datum };
  return { datum: v.datum, regelDatum, verschoben: true, notiz: v.notiz, abgelaufenAm: null };
}

const deKurz = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(2, 4)}`;

function terminHinweis(name: string, t: TerminStand & { datum: string }, ende: string): string | null {
  if (t.abgelaufenAm) return `${name}: verschobener Termin ${deKurz(t.abgelaufenAm)} ist verstrichen und noch nicht bezahlt — wieder als sofort fällig gerechnet.`;
  if (t.verschoben && t.datum > ende) return `${name}: verschobener Termin ${deKurz(t.datum)} liegt nach dem Vorschau-Zeitraum — die Zahlung fehlt in der Kurve.`;
  return null;
}

/**
 * Ratenplan pro Lieferant, älteste Rechnung zuerst. Rate = rateUsd (letzte = Rest).
 * Termin = max(Rechnungsdatum + Frist, vorige Zahlung + Abstand, start) — "vorige Zahlung" ist
 * zuerst die letzte echte Bankzahlung, danach die jeweils vorige geplante Rate.
 * Eine Rate kann den Rest der einen und den Anfang der nächsten Rechnung abdecken.
 * Jede Rate lässt sich verschieben, die folgenden rechnen ab ihr weiter. Mit jeder echten Bankzahlung
 * seit dem Planen rückt eine Verschiebung eine Rate vor (aus Rate 3 wird Rate 2); die verschobene
 * Rate selbst bezahlt → Verschiebung erledigt.
 */
export function ratenplan(
  positionen: LiqManuellePosition[],
  letzteZahlung: Record<string, string>,
  e: LiqEinstellungen,
  start: string,
  verschiebungen: Record<string, LiqVerschiebung> = {},
  zahlTage: Record<string, string[]> = {},
): Rate[] {
  const out: Rate[] = [];
  const offenAlle = positionen.filter((p) => p.restUsd > 0.01);
  for (const lieferant of [...new Set(offenAlle.map((p) => p.lieferant))]) {
    const cfg = ratenRegelFuer(lieferant, e);
    const offen = offenAlle
      .filter((p) => p.lieferant === lieferant)
      .sort((a, b) => a.datum.localeCompare(b.datum) || a.label.localeCompare(b.label))
      .map((p) => ({ ...p, rest: p.restUsd, faellig: plusTage(p.datum, cfg.fristTage) }));
    const rate = Math.max(1, cfg.rateUsd);
    const raten: Rate[] = [];
    let letzte: string | null = letzteZahlung[lieferant] ?? null;
    // Nächste Rate nach einer Zahlung am Tag l — mit Rhythmuswechsel: ab `wechselAb` neuer Abstand,
    // eine Rate, die nach altem Rhythmus über den Wechseltag hinaus fiele, kommt am Wechseltag.
    const naechste = (l: string) => {
      const w = cfg.wechselAb, a2 = cfg.abstandTageAb;
      if (!w || !a2 || a2 < 1) return plusTage(l, cfg.abstandTage);
      if (l >= w) return plusTage(l, a2);
      const n = plusTage(l, cfg.abstandTage);
      return n > w ? w : n;
    };
    const jetzt = ratenVerschiebungenJetzt(verschiebungen, lieferant, zahlTage[lieferant], letzte);
    for (let kopf = 0; kopf < offen.length && raten.length < 200; ) {
      const frueh: string = letzte ? naechste(letzte) : offen[kopf].faellig;
      let datum: string = frueh > offen[kopf].faellig ? frueh : offen[kopf].faellig;
      if (datum < start) datum = start;
      const t = terminMit(datum, jetzt.get(raten.length + 1), start);
      datum = t.datum;
      const termin: TerminStand = { regelDatum: t.regelDatum, verschoben: t.verschoben, notiz: t.notiz, abgelaufenAm: t.abgelaufenAm };
      let usd = 0;
      const pos: Rate["positionen"] = [];
      while (kopf < offen.length && usd < rate - 0.005) {
        const teil = Math.min(offen[kopf].rest, rate - usd);
        usd += teil;
        offen[kopf].rest -= teil;
        pos.push({ id: offen[kopf].id, label: offen[kopf].label, usd: r2(teil), ...(offen[kopf].geschaetzt ? { geschaetzt: true } : {}) });
        if (offen[kopf].rest <= 0.005) kopf++;
      }
      raten.push({ lieferant, nr: raten.length + 1, von: 0, datum, usd: r2(usd), positionen: pos, termin, schluessel: rateSchluessel(lieferant, raten.length + 1) });
      letzte = datum;
    }
    for (const r of raten) out.push({ ...r, von: raten.length });
  }
  return out;
}

/**
 * Bestelltage künftiger Nachbestellungen: alle `abstand` Tage ab der letzten echten Bestellung.
 * Ist der nächste Termin schon vorbei (Bestellung überfällig), wird ab heute bestellt. Ohne letzte
 * Bestellung: ab dem nächsten Montag.
 */
export function bestellTage(letzte: string | null | undefined, start: string, ende: string, abstand: number): string[] {
  const schritt = Math.max(1, Math.round(abstand));
  let d: string;
  if (letzte) {
    d = plusTage(letzte, schritt);
    if (d < start) d = start;
  } else {
    d = start;
    while (new Date(`${d}T12:00:00Z`).getUTCDay() !== 1) d = plusTage(d, 1);
  }
  const out: string[] = [];
  for (; d <= ende && out.length < 400; d = plusTage(d, schritt)) out.push(d);
  return out;
}

/** Schlüssel einer Rate zum Verschieben: Rate 1 = Lieferantenname (wie früher), sonst "Lieferant#nr". */
export function rateSchluessel(lieferant: string, nr: number): string {
  return nr <= 1 ? lieferant : `${lieferant}#${nr}`;
}

export function zerlegeRateSchluessel(s: string): { lieferant: string; nr: number } {
  const m = s.match(/^(.*)#(\d+)$/);
  return m ? { lieferant: m[1], nr: Number(m[2]) } : { lieferant: s, nr: 1 };
}

/**
 * Verschiebungen eines Lieferanten auf die heutige Ratennummer: jeder Zahltag nach dem Planen rückt
 * eins vor, ≤ 0 = schon bezahlt. Ohne Zahltage-Liste gilt nur "keine neue Zahlung seit dem Planen".
 * Zeigen zwei auf dieselbe Rate, gewinnt die zuletzt geplante.
 */
export function ratenVerschiebungenJetzt(
  verschiebungen: Record<string, LiqVerschiebung>,
  lieferant: string,
  zahlTage: string[] | undefined,
  letzte: string | null,
): Map<number, LiqVerschiebung & { schluessel: string }> {
  const out = new Map<number, LiqVerschiebung & { schluessel: string }>();
  for (const [schluessel, v] of Object.entries(verschiebungen)) {
    const k = zerlegeRateSchluessel(schluessel);
    if (k.lieferant !== lieferant) continue;
    const basis = v.basisZahlung ?? "";
    const n = zahlTage ? new Set(zahlTage.filter((d) => d > basis)).size : (letzte ?? "") > basis ? Infinity : 0;
    const nr = k.nr - n;
    if (nr < 1) continue;
    const alt = out.get(nr);
    if (!alt || (alt.basisZahlung ?? "") < basis) out.set(nr, { ...v, schluessel });
  }
  return out;
}

/**
 * Normale Einnahmen pro Tag aus dem Basiszeitraum (letzte 3 volle Monate), bereinigt um Aktionen: Mehrumsatz-
 * Eingänge einer Aktion (Black Friday) und Flaute-Tage danach würden sonst doppelt zählen — einmal im Ø und
 * einmal als eigener Posten. Ab 01.12.2026 lag der November im Basiszeitraum: Ø sprang 7.483 → 8.950 €/Tag.
 * N = (Einnahmen − Aktionseingänge) / (Tage − Σ Flaute-Abschlag).
 */
export function normaleEinnahmen(roh: Pick<LiqRohdaten, "basis">, e: Pick<LiqEinstellungen, "aktion" | "weitereAktionen">): { proTag: number; roh: number; aktionImBasis: number; flauteTageImBasis: number } {
  const tage = Math.max(1, roh.basis.tage);
  const rohProTag = roh.basis.einnahmen / tage;
  const monate = roh.basis.monate;
  if (!monate.length) return { proTag: r2(rohProTag), roh: r2(rohProTag), aktionImBasis: 0, flauteTageImBasis: 0 };
  const von = `${monate[0]}-01`;
  const bis = plusTage(`${naechsterMonat(monate.at(-1) as string)}-01`, -1);
  let aktion = 0;
  let flaute = 0;
  for (const ak of [e.aktion, ...(e.weitereAktionen ?? [])]) {
    if (!ak || !(ak.mehrumsatzBrutto > 0) || ak.von > ak.bis) continue;
    const n = tageZwischen(ak.von, ak.bis) + 1;
    const profil = ak.profil.length === n && ak.profil.some((x) => x > 0) ? ak.profil.map((x) => Math.max(0, x)) : Array(n).fill(1);
    const summe = profil.reduce((a, x) => a + x, 0);
    for (let i = 0; i < n; i++) {
      const eingang = plusWerktage(plusTage(ak.von, i), ak.verzugTage);
      if (eingang >= von && eingang <= bis) aktion += ((ak.mehrumsatzBrutto * profil[i]) / summe) * (ak.auszahlungProzent / 100);
    }
    if (ak.nachlauf?.aktiv) {
      for (const ab of ak.nachlauf.abschnitte) {
        for (let d = ab.von < von ? von : ab.von; d <= ab.bis && d <= bis; d = plusTage(d, 1)) flaute += 1 - ab.faktor;
      }
    }
  }
  const rest = roh.basis.einnahmen - aktion;
  const tageNormal = tage - flaute;
  // Unplausibel (Aktion größer als alle Einnahmen o.ä.) → unbereinigt
  if (rest <= 0 || tageNormal <= tage / 2) return { proTag: r2(rohProTag), roh: r2(rohProTag), aktionImBasis: 0, flauteTageImBasis: 0 };
  return { proTag: r2(rest / tageNormal), roh: r2(rohProTag), aktionImBasis: r2(aktion), flauteTageImBasis: r2(flaute) };
}

/**
 * Flaute-Abschnitte nach der Aktion (eingestellt bei der Aktion), auf [von, bis] gekürzt — für die Anzeige,
 * wie viel pro Tag in der Kurve landet. Dieselbe Quelle wie 2c) in erstellePlan.
 */
export function flauteAbschnitte(e: Pick<LiqEinstellungen, "aktion">, von: string, bis: string): Array<{ von: string; bis: string; faktor: number }> {
  const nl = e.aktion?.nachlauf;
  if (!nl?.aktiv) return [];
  return nl.abschnitte
    .filter((ab) => ab.faktor >= 0 && ab.von <= ab.bis && ab.bis >= von && ab.von <= bis)
    .map((ab) => ({ von: ab.von < von ? von : ab.von, bis: ab.bis > bis ? bis : ab.bis, faktor: ab.faktor }))
    .sort((a, b) => a.von.localeCompare(b.von));
}

/** Targobank = Gehaltskonto. */
export const GEHALTSKONTO_BLZ = "30020900";

/** Arbeitgeberkosten je Euro Brutto: Brutto + Arbeitgeber-Anteil Sozialversicherung (~21 %). Lohnsteuer steckt im Brutto. */
export const AG_FAKTOR = 1.21;

/** Davon Krankenkassen (Arbeitnehmer + Arbeitgeber, ~42 % vom Brutto); der Rest zählt zum Gehalt. */
export const KK_ANTEIL = 0.42;

/** Bankarbeitstag (TARGET) — wie bank/auffaelligkeiten.ts, hier ohne Import (Smoke-Tests laden die Datei einzeln). */
function istBankTag(iso: string): boolean {
  const wd = new Date(`${iso}T00:00:00Z`).getUTCDay();
  if (wd === 0 || wd === 6 || ["01-01", "05-01", "12-25", "12-26"].includes(iso.slice(5))) return false;
  const y = Number(iso.slice(0, 4));
  const a = y % 19, b = Math.floor(y / 100), c = y % 100, d = Math.floor(b / 4), f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3), h = (19 * a + b - d - g + 15) % 30, l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451), n = h + l - 7 * m + 114;
  const ostern = `${y}-${String(Math.floor(n / 31)).padStart(2, "0")}-${String((n % 31) + 1).padStart(2, "0")}`;
  return iso !== plusTage(ostern, -2) && iso !== plusTage(ostern, 1);
}
const monatsLetzter = (m: string) => plusTage(`${naechsterMonat(m)}-01`, -1);

/** Regeltermin einer Festkosten-Zahlung im Monat. */
export function fixTermin(art: FixArt, monat: string): string {
  if (art === "miete") {
    let d = `${monat}-01`;
    while (!istBankTag(d)) d = plusTage(d, 1);
    return d;
  }
  if (art === "gehalt") {
    // User 24.12.2026: alle Gehälter zwischen dem 27. und dem Monatsende, nicht mehr im Folgemonat
    for (let d = `${monat}-27`; d <= monatsLetzter(monat); d = plusTage(d, 1)) if (istBankTag(d)) return d;
    let d = `${monat}-26`;
    while (!istBankTag(d)) d = plusTage(d, -1);
    return d;
  }
  // Krankenkassen: drittletzter Bankarbeitstag; 24. und 31.12. zählen dafür nicht (Abbuchung Dez. 2025 am 23.12.)
  let d = monatsLetzter(monat);
  for (let n = 0; ; d = plusTage(d, -1)) if (istBankTag(d) && !["12-24", "12-31"].includes(d.slice(5)) && ++n === 3) return d;
}

const medianVon = (xs: number[]) => {
  if (!xs.length) return 0;
  const s = [...xs].sort((a, b) => a - b), h = Math.floor(s.length / 2);
  return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2;
};

/** Personalkosten? (Notiz geplanter/einmaliger Zahlungen) */
export const PERSONAL_PLAN = /(bonus|pr(ä|ae)mie|lohn|l(ö|oe)hne|gehalt|krankenkass|sozialvers|personal|mitarbeiter|weihnachtsgeld|urlaubsgeld)/i;

/**
 * Üblicher Monat für Gehälter + Krankenkassen: Median der letzten 3 abgeschlossenen Lohnmonate, ohne Einmaliges
 * (Bonus) und auf den Stand VOR den eingetragenen Gehaltsänderungen zurückgerechnet; je Zielmonat kommen die dann
 * gültigen Änderungen (Monat des Beginns anteilig) wieder dazu.
 */
export function personalNormal(
  f: Pick<Festkosten, "monate">,
  e: Pick<LiqEinstellungen, "einmaligeKosten" | "personalAenderungen">,
  heute: string,
): (monat: string) => { gehalt: number; kk: number } {
  const vor = vorMonat(heute.slice(0, 7));
  // Nachzügler laufen bis Mitte des Folgemonats → der Vormonat zählt erst ab dem 16.
  const fertig = f.monate
    .filter((m) => (m.monat < vor || (m.monat === vor && Number(heute.slice(8, 10)) >= 16)) && m.gehalt > 0)
    .sort((a, b) => b.monat.localeCompare(a.monat))
    .slice(0, 3);
  const aenderung = (monat: string) => {
    let gehalt = 0, kk = 0;
    for (const a of e.personalAenderungen ?? []) {
      if (!a || !/^\d{4}-\d{2}-\d{2}$/.test(a.ab) || !Number.isFinite(a.bruttoMonat) || a.ab.slice(0, 7) > monat) continue;
      const tage = Number(monatsLetzter(monat).slice(8, 10));
      const anteil = a.ab.slice(0, 7) < monat ? 1 : (tage - Number(a.ab.slice(8, 10)) + 1) / tage;
      kk += a.bruttoMonat * KK_ANTEIL * anteil;
      gehalt += a.bruttoMonat * (AG_FAKTOR - KK_ANTEIL) * anteil;
    }
    return { gehalt, kk };
  };
  const bereinigt = fertig.map((m) => {
    const einmalig = (e.einmaligeKosten ?? []).filter((k) => k.monat === m.monat && PERSONAL_PLAN.test(k.notiz ?? "")).reduce((s, k) => s + Math.max(0, k.betrag), 0);
    // Bonus auf Gehalt/Krankenkassen aufteilen: nach dem, was der Monat jeweils über den anderen liegt
    const andere = fertig.filter((x) => x !== m);
    const mehrG = Math.max(0, m.gehalt - medianVon(andere.map((x) => x.gehalt))), mehrK = Math.max(0, m.kk - medianVon(andere.map((x) => x.kk)));
    const abzug = andere.length ? Math.min(einmalig, mehrG + mehrK) : 0;
    const anteilG = mehrG + mehrK > 0 ? mehrG / (mehrG + mehrK) : 0;
    const ae = aenderung(m.monat);
    return { gehalt: m.gehalt - abzug * anteilG - ae.gehalt, kk: m.kk - abzug * (1 - anteilG) - ae.kk };
  });
  const g0 = medianVon(bereinigt.map((x) => x.gehalt)), k0 = medianVon(bereinigt.map((x) => x.kk));
  return (monat) => {
    if (!fertig.length) return { gehalt: 0, kk: 0 };
    const ae = aenderung(monat);
    return { gehalt: r2(Math.max(0, g0 + ae.gehalt)), kk: r2(Math.max(0, k0 + ae.kk)) };
  };
}

/** Bis zum 15. des Folgemonats gilt eine nicht (ganz) gebuchte Zahlung als „noch offen“, danach als erledigt. */
const FIX_NACHLAUF_TAG = 15;

/**
 * Gehälter, Krankenkassen und Miete als eigene Posten am Termin (User 24.12.2026: „die Positionen im Chart zum
 * realistischen Datum abziehen“). Das Gehaltskonto zählt zum Kontostand, Überträge dorthin ändern die Kurve nicht.
 * Was für den Monat schon abgebucht ist, fällt weg — früher bezahlte Gehälter zählen also nie doppelt.
 */
export function festkostenPlan(roh: Pick<LiqRohdaten, "festkosten" | "heute">, e: LiqEinstellungen, start: string, ende: string): { ereignisse: Ereignis[]; monate: FixMonat[] } {
  const f = roh.festkosten;
  if (!f) return { ereignisse: [], monate: [] };
  const normal = personalNormal(f, e, roh.heute);
  const ereignisse: Ereignis[] = [];
  const monate: FixMonat[] = [];
  const NAME: Record<FixArt, string> = { gehalt: "Gehälter", kk: "Krankenkassen", miete: "Miete" };
  const startMonat = start.slice(0, 7);
  for (let m = vorMonat(startMonat); m <= ende.slice(0, 7) || m <= naechsterMonat(startMonat); m = naechsterMonat(m)) {
    const lohn = f.lohn.find((x) => x.monat === m) ?? null;
    const n = normal(m);
    const gebucht = f.monate.find((x) => x.monat === m);
    const mieteWeg = f.mieteGebucht.find((x) => x.monat === m)?.betrag ?? 0;
    const soll: Record<FixArt, number> = { gehalt: lohn?.gehalt ?? n.gehalt, kk: lohn?.kk ?? n.kk, miete: f.mieteMonat };
    const weg: Record<FixArt, number> = { gehalt: gebucht?.gehalt ?? 0, kk: (lohn ? gebucht?.kkAbgang : gebucht?.kk) ?? 0, miete: mieteWeg };
    if (m >= startMonat) monate.push({ monat: m, gehalt: r2(soll.gehalt), kk: r2(soll.kk), miete: r2(soll.miete), exakt: !!lohn, normal: r2(n.gehalt + n.kk + f.mieteMonat) });
    for (const art of ["gehalt", "kk", "miete"] as const) {
      if (soll[art] <= 0) continue;
      const rest = r2(soll[art] - weg[art]);
      // Kleine Reste sind Ungenauigkeit der Schätzung, keine offene Zahlung
      const exakt = art !== "miete" && !!lohn;
      if (rest < (weg[art] > 0 ? (exakt ? 250 : Math.max(500, soll[art] * 0.25)) : 1)) continue;
      const key = `${art}|${m}`;
      const regel = fixTermin(art, m);
      const hand = e.fixTermine?.[key];
      let datum = hand ?? regel;
      const frist = `${art === "miete" ? m : naechsterMonat(m)}-${FIX_NACHLAUF_TAG}`;
      const offen = datum < start;
      if (offen) {
        if (start > frist) continue;
        datum = start;
      }
      if (datum > ende) continue;
      const name = `${NAME[art]} ${m.slice(5, 7)}/${m.slice(0, 4)}`;
      ereignisse.push({
        datum,
        betrag: -rest,
        art: "fix",
        fix: art,
        fixKey: key,
        label: `${name}${weg[art] > 0 ? " (Rest)" : ""}${offen ? " — noch nicht abgebucht" : ""}`,
        ...(exakt || art === "miete" ? {} : { schaetzung: true }),
        ...(offen ? { sofort: true } : {}),
        ...(hand && !offen && hand !== regel ? { verschoben: true } : {}),
        rechnung: [
          { text: exakt ? `${NAME[art]} laut Lohnabrechnung` : art === "miete" ? "übliche Miete" : "üblicher Monat (letzte 3 Lohnmonate, ohne Boni, mit Gehaltsänderungen)", betrag: r2(soll[art]) },
          ...(weg[art] !== 0 ? [{ text: "davon schon gebucht", betrag: r2(-weg[art]) }] : []),
        ],
      });
    }
  }
  return { ereignisse, monate };
}

/** Reicht das Guthaben auf dem Gehaltskonto für die nächsten Gehälter, Krankenkassen und Mieten? */
export function gehaltskontoBedarf(roh: Pick<LiqRohdaten, "bankSalden" | "festkosten">, ereignisse: Ereignis[], anzahl = 3): GehaltskontoBedarf | null {
  const konto = (roh.bankSalden ?? []).find((b) => b.iban.slice(4, 12) === GEHALTSKONTO_BLZ);
  if (!konto || !roh.festkosten) return null;
  const saldo = r2(konto.saldo + roh.festkosten.unterwegs);
  const proTag = new Map<string, number>();
  for (const x of ereignisse) if (x.art === "fix") proTag.set(x.datum, (proTag.get(x.datum) ?? 0) - x.betrag);
  let summe = 0, ueberwiesen = 0;
  const termine = [...proTag.entries()].sort((a, b) => a[0].localeCompare(b[0])).slice(0, anzahl).map(([datum, betrag]) => {
    summe += betrag;
    const fehlt = r2(Math.max(0, summe - saldo - ueberwiesen));
    ueberwiesen += fehlt;
    return { datum, betrag: r2(betrag), fehlt };
  });
  return { saldo, termine };
}

export function erstellePlan(roh: LiqRohdaten, e: LiqEinstellungen, sz: LiqSzenario | null = null): Plan {
  const start = plusTage(roh.saldoStand, 1) > roh.heute ? roh.heute : plusTage(roh.saldoStand, 1);
  const ende = plusTage(start, e.horizontTage);
  const hinweise: string[] = [];
  const fx = e.fxUsdProEur ?? roh.fxAuto?.kurs ?? 1.1;
  const fxQuelle: PrognoseErgebnis["fxQuelle"] = e.fxUsdProEur ? "manuell" : roh.fxAuto ? "auto" : "standard";
  if (fxQuelle === "standard") hinweise.push("Kein Wechselkurs in den Kontoumsätzen gefunden — Standard 1,10 USD/€ verwendet.");
  const amStart = (d: string) => (d < start ? start : d);
  const ereignisse: Ereignis[] = [];
  const bestellInfo: Plan["bestellInfo"] = new Map();
  const eustProMonat: Record<string, number> = { ...roh.steuern.eustBezahlt };

  const einfuhrFuer = (usd: number, importVatEur: number | null) => {
    const warenwert = (usd / fx) * (1 + e.frachtProzent / 100);
    const zoll = warenwert * (e.zollSatz / 100);
    const eust = importVatEur ?? (warenwert + zoll) * (e.eustSatz / 100);
    return { zoll: r2(zoll), eust: r2(eust) };
  };

  // Einfuhrabgaben einer Lieferung: ohne Rechnungsnummer bis die Ware angekommen ist (Status). Mit
  // Rechnungsnummer zählt das Konto — erst die Abbuchung erledigt sie, auch wenn die Ware schon eingelagert ist.
  // Schon abgebuchte, aber nicht zugeordnete Verzoller-Rechnungen: gegen verschickte Ware ohne Nummer
  // verrechnen (sonst steckt der Betrag im Kontostand UND als Zahlung "heute" in der Vorschau).
  const UNTERWEGS = ["shipped", "in_customs"];
  // Amanda angekommen, aber DHL hat (vermutlich) noch nicht abgebucht
  const amandaFrischDa = (b: { status: string; eta: string | null }) =>
    WARE_DA.includes(b.status) && !!b.eta && b.eta.slice(0, 10) >= plusTage(start, -AMANDA_ZOLL_NACHLAUF_TAGE);
  const ebruEinzelnVorab = roh.einfuhrAndere !== undefined && !e.andereLieferantenEinrechnen;
  const vermutungen = new Map<string, EinfuhrVermutung>();
  if (e.zollAbbuchungenVerrechnen && roh.zollBuchungen?.length) {
    const kand = (b: { id: string; status: string; eta: string | null; versandAm?: string | null; einfuhrRechnung?: string | null; importVatEur: number | null }, usd: number, art: ZollBuchung["art"]) => {
      const frischDa = art === "dhl" && amandaFrischDa(b);
      if ((!UNTERWEGS.includes(b.status) && !frischDa) || !b.versandAm || rechnungsNummern(b.einfuhrRechnung).length || usd <= 0) return [];
      const ab = einfuhrFuer(usd, b.importVatEur);
      return [{ id: b.id, art, versandAm: b.versandAm, eur: r2(ab.eust + ab.zoll) }];
    };
    const kandidaten = [
      ...roh.bestellungen.flatMap((b) => kand(b, b.invoiceUsd ?? 0, "dhl")),
      ...(ebruEinzelnVorab ? roh.einfuhrAndere ?? [] : []).flatMap((b) => kand(b, b.warenUsd, "ungewitter")),
    ];
    for (const [id, v] of zollVermutungen(kandidaten, roh.zollBuchungen)) vermutungen.set(id, v);
  }

  // Termin: Amanda (DHL-ZIT) bei Ankunft; Ebru (Ungewitter) wenige Tage nach Versand, Versand = Ankunft − Vorlauf
  // wie bei der Ebru-Rechnung. Noch nicht versendete Ware mit überholtem Datum kann nicht heute ankommen →
  // Versand/Ankunft frühestens in VERSAND_FRUEHESTENS_TAGE.
  const einfuhrDatum = (b: { status: string; eta: string | null; zollAm?: string | null }, termin: "ankunft" | "versand") => {
    // "Auf Verzollung" markiert → Abgaben sind real fällig: ab dem Markier-Tag im Diagramm
    // (amStart klemmt Vergangenheit auf heute — offenes Geld kann nicht gestern abfließen).
    if (b.zollAm) return amStart(b.zollAm);
    // Schon versendet: echter Versandtag liegt zurück → keine Untergrenze außer heute
    const frueh = VERSENDET.includes(b.status) ? "" : plusTage(start, VERSAND_FRUEHESTENS_TAGE);
    const max = (a: string, c: string) => (a > c ? a : c);
    // Schon angekommen: Ankunft liegt hinter uns, egal was im ETA-Feld steht
    // Noch in Produktion: Zahlung/Versand frühestens in 7 Tagen → Ankunft erst danach + Transit (Ware nie vor der Zahlung).
    // Versandbereit: Versand steht kurz bevor → Ankunft frühestens in 7 Tagen (wie bisher).
    const fruehAnkunft = frueh && !SOFORT_STATUS.includes(b.status) ? plusTage(frueh, e.zahlungVorAnkunftTage) : frueh;
    if (termin === "ankunft") return WARE_DA.includes(b.status) ? start : amStart(max(b.eta ?? start, fruehAnkunft));
    const versand = max(b.eta ? plusTage(b.eta, -e.zahlungVorAnkunftTage) : start, frueh);
    return amStart(plusTage(versand, ZOLL_NACH_VERSAND_TAGE));
  };
  const planeEinfuhr = (b: { id: string; label: string; status: string; eta: string | null; warenUsd: number; importVatEur: number | null; einfuhrZahlung?: EinfuhrZahlung | null }, termin: "ankunft" | "versand") => {
    const ez = b.einfuhrZahlung ?? null;
    const ezErledigt = !!ez && ez.gefunden.length === ez.rechnungen.length;
    // Angekommen ohne Rechnungsnummer: Ebru (Ungewitter bucht sofort) = erledigt; Amanda (DHL sammelt) bleibt eine Weile offen
    const amandaOffen = termin === "ankunft" && amandaFrischDa(b);
    if (ezErledigt || (WARE_DA.includes(b.status) && !ez && !amandaOffen) || b.warenUsd <= 0) return null;
    const ab = einfuhrFuer(b.warenUsd, b.importVatEur);
    // Teil schon abgebucht (mehrere Rechnungen): nur der Rest; bei Sammelzahlungen ist der Anteil unbekannt
    const summe = ab.eust + ab.zoll;
    const vm = vermutungen.get(b.id);
    const schon = ez && !ez.sammel ? Math.min(ez.betragEur, summe) : vm ? Math.min(vm.anteilEur, summe) : 0;
    const f = summe > 0 ? 1 - schon / summe : 0;
    const rest = { eust: r2(ab.eust * f), zoll: r2(ab.zoll * f) };
    if (rest.eust + rest.zoll <= 0.005) return null;
    const datum = einfuhrDatum(b, termin);
    const daOhneAbbuchung = amandaOffen && !ez;
    ereignisse.push({
      datum,
      betrag: -r2(rest.eust + rest.zoll),
      art: "einfuhr",
      label: `Einfuhrabgaben ${b.label}${daOhneAbbuchung ? " (angekommen, DHL-Abbuchung steht noch aus)" : ""}`,
      orderId: b.id,
      ...(daOhneAbbuchung ? { sofort: true, schaetzung: true } : {}),
    });
    eustProMonat[monatVon(datum)] = (eustProMonat[monatVon(datum)] ?? 0) + rest.eust;
    return { datum, ...rest };
  };

  // 0) Eingetragene Zahlungen, die das Konto noch nicht zeigt: Rest der Bestellung ist schon kleiner,
  //    der Kontostand aber noch nicht → heute abziehen, bis die Abbuchung kommt.
  for (const z of roh.zahlungenUnterwegs ?? []) {
    ereignisse.push({
      datum: amStart(z.datum),
      betrag: -r2(z.usd / fx),
      art: z.art === "amanda" ? "lieferant" : "manuell",
      label: `${z.label} · bezahlt ${deKurz(z.datum)}, noch nicht auf dem Konto`,
      orderId: z.orderId,
      ...(z.art === "raten" ? { ratenLieferant: z.lieferant } : {}),
      unterwegs: true,
    });
  }

  // 0b) Vorgemerkte Verzoller-Abbuchungen (DHL/Ungewitter): echter Betrag als Zahlung. Die passende Schätzung
  //     ist schon raus — sie stecken in zollBuchungen (→ zollVermutungen) bzw. die ZIT-Nummer in einfuhrZahlung.
  const vorgemerktInfo: VorgemerktInfo[] = [];
  const zollVm = (roh.vorgemerkt ?? []).filter((v) => v.kategorie === "st_eust" && v.betrag < 0);
  for (const v of zollVm) {
    const datum = amStart(v.datum);
    if (datum > ende) continue;
    const nr = [...new Set(nurZeichen(v.zweck ?? "").match(/ZIT\d{5,}/g) ?? [])];
    const zn = nurZeichen(v.zweck ?? "");
    const fuer = [...new Set([
      ...[...vermutungen.entries()].filter(([, vm]) => vm.teile?.some((t) => t.datum === v.datum && Math.abs(t.betragEur + v.betrag) < 0.01)).map(([id]) => id),
      // ZIT-/Rechnungsnummer an der Bestellung eingetragen → einfuhrZahlung hat die Vormerkung schon als bezahlt gezählt
      ...[...roh.bestellungen, ...(roh.einfuhrAndere ?? [])].filter((b) => rechnungsNummern(b.einfuhrRechnung).some((x) => zn.includes(x))).map((b) => b.id),
    ])];
    ereignisse.push({
      datum,
      betrag: r2(v.betrag),
      art: "einfuhr",
      label: `${v.name || "Verzoller"}${nr.length ? ` ${nr.join(", ")}` : ""} · vorgemerkt`,
      vorgemerkt: true,
    });
    eustProMonat[monatVon(datum)] = (eustProMonat[monatVon(datum)] ?? 0) - v.betrag;
    vorgemerktInfo.push({
      ...v,
      behandlung: fuer.length ? "ersetzt" : "eingerechnet",
      text: fuer.length ? `ersetzt die geschätzten Einfuhrabgaben (${fuer.length === 1 ? "1 Lieferung" : `${fuer.length} Lieferungen`})` : "als Einfuhrabgabe eingerechnet",
    });
  }

  // 0b2) Gehälter, Krankenkassen, Miete am Termin
  const fix = festkostenPlan(roh, e, start, ende);
  ereignisse.push(...fix.ereignisse);
  const lohnMonate = new Set((roh.lohnabrechnungen ?? []).map((a) => a.monat));

  // 0c) Geplante Einzelzahlungen (Annahmen): eigener Posten am Tag; Vergangenheit steckt schon im Kontostand
  for (const [einzelIndex, z] of (e.geplanteZahlungen ?? []).entries()) {
    if (!z || !/^\d{4}-\d{2}-\d{2}$/.test(z.datum) || !(Number(z.betrag) > 0)) continue;
    // Bonus/Lohn-Posten eines Monats mit Lohnabrechnung (Anfang des Monats = Vormonat) stecken dort schon drin;
    // die Lohnsteuer kommt exakt aus dem Steuer-Ledger (Soll laut Lohnsteuer-Anmeldung).
    {
      const lm = Number(z.datum.slice(8, 10)) <= 15 ? vorMonat(z.datum.slice(0, 7)) : z.datum.slice(0, 7);
      if (lohnMonate.has(lm) && PERSONAL_PLAN.test(z.notiz ?? "")) {
        hinweise.push(`Geplante Zahlung „${z.notiz}“ ist durch die Lohnabrechnung ${lm.slice(5, 7)}/${lm.slice(0, 4)} ersetzt (exakte Zahlen) — kann entfernt werden.`);
        continue;
      }
    }
    if (z.datum < start) {
      hinweise.push(`Geplante Zahlung „${z.notiz || "ohne Notiz"}“ am ${deKurz(z.datum)} liegt vor dem Vorschau-Start — zählt nicht mehr (steckt schon im Kontostand). Bitte entfernen, falls erledigt.`);
      continue;
    }
    if (z.datum > ende) continue;
    ereignisse.push({ datum: z.datum, betrag: r2(z.einnahme ? z.betrag : -z.betrag), art: "einzel", label: z.notiz || (z.einnahme ? "Geplanter Eingang" : "Geplante Zahlung"), einzelIndex });
  }

  // 1) Amanda-Bestellungen: Zahlung bei "versandbereit" (≈ Ankunft − X Tage), Einfuhrabgaben bei Ankunft
  for (const b of roh.bestellungen) {
    const bezahlt = b.restUsd <= 0.01;
    // Bezahlt wird erst, wenn die Ware versandbereit ist (User 17.12.2026). Noch in Produktion mit verstrichenem
    // oder fehlendem Ankunftsdatum → Versand frühestens in VERSAND_FRUEHESTENS_TAGE, nicht „heute“.
    const versandbereit = SOFORT_STATUS.includes(b.status);
    const fruehesteZahlung = plusTage(start, VERSAND_FRUEHESTENS_TAGE);
    const etaZahlung = b.eta ? plusTage(b.eta.slice(0, 10), -e.zahlungVorAnkunftTage) : null;
    const sofortRegel = !bezahlt && versandbereit;
    const regelDatum = versandbereit ? start : etaZahlung && etaZahlung > fruehesteZahlung ? etaZahlung : fruehesteZahlung;
    // Hinweis nur, wenn das Ankunftsdatum erreicht/vorbei ist (oder fehlt) und die Bestellung noch in Produktion hängt (User 17.12.2026)
    const etaTag = b.eta ? b.eta.slice(0, 10) : null;
    const etaPruefen = !bezahlt && !versandbereit && (!etaTag || etaTag <= start) ? (etaTag ?? "") : undefined;
    if (etaPruefen !== undefined) {
      hinweise.push(
        `${b.label}: ${etaTag ? `Ankunft ${deKurz(etaTag)} ist erreicht` : "kein Ankunftsdatum"}, Bestellung aber noch nicht versandbereit — Zahlung frühestens in ${VERSAND_FRUEHESTENS_TAGE} Tagen angenommen (${deKurz(fruehesteZahlung)}). Bitte Ankunftsdatum an der Bestellung prüfen.`,
      );
    }
    const v = bezahlt ? undefined : roh.verschiebungen?.bestellungen[b.id];
    const t = terminMit(regelDatum, v, start);
    const eur = r2(b.restUsd / fx);
    // Anzahlung + Rest: jede Zahlung seit dem Planen zählt als Anzahlung, danach ist nur noch der Rest offen
    let teilung: Teilung | null = null;
    if (v?.anzahlungUsd && v.anzahlungUsd > 0 && v.restDatum) {
      const anzahlungBezahlt = v.restBasisUsd != null && b.restUsd < v.restBasisUsd - 0.01;
      const anzUsd = anzahlungBezahlt ? 0 : Math.min(v.anzahlungUsd, b.restUsd);
      const tRest = terminMit(regelDatum, { datum: v.restDatum, notiz: v.notiz }, start);
      const restDatum = !anzahlungBezahlt && tRest.datum < t.datum ? t.datum : tRest.datum;
      teilung = {
        anzahlungUsd: r2(anzahlungBezahlt ? v.anzahlungUsd : anzUsd),
        anzahlungEur: r2((anzahlungBezahlt ? v.anzahlungUsd : anzUsd) / fx),
        anzahlungDatum: t.datum,
        anzahlungBezahlt,
        restUsd: r2(b.restUsd - anzUsd),
        restEur: r2((b.restUsd - anzUsd) / fx),
        restDatum,
        restAbgelaufenAm: tRest.abgelaufenAm,
      };
      if (!anzahlungBezahlt) {
        const h = terminHinweis(`${b.label} (Anzahlung)`, t, ende);
        if (h) hinweise.push(h);
        ereignisse.push({ datum: t.datum, betrag: -teilung.anzahlungEur, art: "lieferant", label: `${b.label} · Anzahlung`, orderId: b.id, sofort: !!t.abgelaufenAm, verschoben: true, teil: "anzahlung" });
      }
      if (teilung.restUsd > 0.01) {
        const h = terminHinweis(`${b.label} (Rest)`, tRest, ende);
        if (h) hinweise.push(h);
        ereignisse.push({ datum: restDatum, betrag: -teilung.restEur, art: "lieferant", label: `${b.label} · Rest`, orderId: b.id, sofort: !!tRest.abgelaufenAm, verschoben: true, teil: "rest" });
      }
    } else {
      const hinweis = terminHinweis(b.label, t, ende);
      if (hinweis) hinweise.push(hinweis);
    }
    const sofort = teilung
      ? !!(teilung.anzahlungBezahlt ? teilung.restAbgelaufenAm : t.abgelaufenAm)
      : t.verschoben ? false : !!t.abgelaufenAm || sofortRegel;
    const zahlDatum = teilung?.anzahlungBezahlt ? teilung.restDatum : t.datum;
    if (!bezahlt && !teilung) {
      ereignisse.push({ datum: zahlDatum, betrag: -eur, art: "lieferant", label: b.label, orderId: b.id, sofort, verschoben: t.verschoben, ...(etaPruefen !== undefined && !t.verschoben ? { etaPruefen } : {}) });
    }
    const einfuhr = planeEinfuhr({ ...b, warenUsd: b.invoiceUsd ?? 0 }, "ankunft");
    const termin = { regelDatum: t.regelDatum, verschoben: t.verschoben, notiz: t.notiz, abgelaufenAm: t.abgelaufenAm };
    bestellInfo.set(b.id, { zahlDatum, sofort, termin, usd: b.restUsd, eur, einfuhr, teilung });
  }

  // 1a) Ebru-Lieferungen: Einfuhrabgaben kurz nach Versand (Ungewitter), die Ware selbst läuft über die Raten.
  //     Mit dem Lieferanten-Ø aus der Bank stecken sie schon dort drin → dann nicht einzeln.
  const ebruEinzeln = roh.einfuhrAndere !== undefined && !e.andereLieferantenEinrechnen;
  const einfuhrAndere: Plan["einfuhrAndere"] = new Map();
  if (ebruEinzeln) {
    for (const b of roh.einfuhrAndere ?? []) {
      const ab = planeEinfuhr(b, "versand");
      if (b.eta && b.eta < start && !VERSENDET.includes(b.status)) {
        hinweise.push(`${b.label}: Ankunft ${deKurz(b.eta)} ist vorbei, aber noch nicht versendet — Versand frühestens in ${VERSAND_FRUEHESTENS_TAGE} Tagen angenommen${ab ? `, Einfuhrabgaben ca. ${deKurz(ab.datum)}` : ""}. Bitte Ankunftsdatum an der Bestellung aktualisieren.`);
      }
      einfuhrAndere.set(b.id, ab);
    }
  }

  // Szenario „nur das Nötigste“: Bestellmengen nach Lagerbestand statt nach Verbrauch
  const nb = sz?.nurNoetigstes ? sz : null;
  const bedarf: Plan["bedarf"] = nb ? { glatt: null, wellig: null } : null;
  const bedarfFuer = (q: "glatt" | "wellig", tage: string[], leadTage: number, verbrauch: number, unterwegsKg: number): number[] | null => {
    if (!nb) return null;
    const mindest = q === "glatt" ? nb.amandaKgMonat : nb.ebruKgMonat;
    const lager = roh.lagerKg?.[q];
    if (lager === undefined || lager === null || !(lager > 0)) {
      // Ohne Lagerbestand: Mindestbedarf für den ganzen Zeitraum (alte Rechnung) — mit Warnung
      hinweise.push(`„Nur das Nötigste“ (${q}): Lagerbestand nicht verfügbar — Mindestbedarf gilt für den ganzen Zeitraum, das unterschätzt spätere Bestellungen.`);
      return tage.map(() => Math.round(((mindest * 12 * e.nachbestellAbstandTage) / 365) * 10) / 10);
    }
    const ladenhueter = q === "glatt" ? nb.ladenhueterGlattKg : nb.ladenhueterWelligKg;
    const verkaufbar = Math.max(0, lager + unterwegsKg - ladenhueter);
    const r = bedarfsMengen({ bestellTage: tage, start, leadTage, abstandTage: e.nachbestellAbstandTage, verkaufbarKg: verkaufbar, verbrauchKgMonat: verbrauch, mindestKgMonat: mindest, zielMonate: nb.zielMonate });
    bedarf![q] = {
      lagerKg: r2(lager), unterwegsKg: r2(unterwegsKg), ladenhueterKg: ladenhueter, verkaufbarKg: r2(verkaufbar),
      verbrauchKgMonat: verbrauch, mindestKgMonat: mindest, zielKg: r2(nb.zielMonate * verbrauch), umstieg: r.umstieg,
      mengen: tage.map((datum, i) => ({ datum, kg: r.kg[i] })),
    };
    return r.kg;
  };

  // 1a') Künftige Ebru-Nachbestellungen (Schätzung): im Bestellrhythmus ab der letzten Bestellung, Rechnung bei Versand
  const ebruNb = roh.ebruNachbestellung ?? null;
  // Nachbestellt wird nach Verbrauch (Usbekisch wellig laut Verkaufsanalyse), sonst Ø Bestellungen — außer kg/Monat ist eingestellt
  const ebruVerbrauchKgMonat = ebruNb?.kgVerbrauchMonat ?? ebruNb?.kgProMonatAuto ?? 0;
  const ebruNachbestellKgMonat = e.ebruNachbestellKgMonat ?? ebruVerbrauchKgMonat;
  const nbPositionen: LiqManuellePosition[] = [];
  const ebruUsdKg = e.ebruUsdProKg ?? ebruNb?.usdProKgAuto ?? 0;
  // Unterwegs = Ebru-Ware noch nicht angekommen (Warenwert ÷ $/kg) + Ware in Produktion ohne Ankunftsdatum
  const ebruUnterwegsKg = ebruNb && ebruUsdKg > 0
    ? ((roh.einfuhrAndere ?? []).filter((b) => !WARE_DA.includes(b.status)).reduce((s, b) => s + b.warenUsd, 0) +
        Object.entries(roh.ratenKommendUsd ?? {}).filter(([l]) => l === ebruNb.lieferant).reduce((s, [, v]) => s + v, 0)) / ebruUsdKg
    : 0;
  const ankuenfte: Record<"glatt" | "wellig", Array<{ datum: string; kg: number; bestellt: string }>> = { glatt: [], wellig: [] };
  if (e.ebruNachbestellungenEinrechnen && ebruNb && ebruEinzeln) {
    const usdKg = ebruUsdKg;
    const kgStandard = (ebruNachbestellKgMonat * 12 * e.nachbestellAbstandTage) / 365;
    if (kgStandard <= 0 || usdKg <= 0) hinweise.push("Ebru-Nachbestellungen: keine kg/Monat oder kein Preis pro kg — nicht eingerechnet.");
    else {
      const tage = bestellTage(ebruNb.letzteBestellung, start, ende, e.nachbestellAbstandTage);
      const mengen = bedarfFuer("wellig", tage, ebruNb.leadWochen * 7, ebruVerbrauchKgMonat, ebruUnterwegsKg);
      for (const [i, d] of tage.entries()) {
        const kgBestellung = mengen ? mengen[i] : kgStandard;
        if (kgBestellung <= 0.05) continue;
        const usd = r2(kgBestellung * usdKg);
        const ankunft = plusTage(d, ebruNb.leadWochen * 7);
        ankuenfte.wellig.push({ datum: ankunft, kg: kgBestellung, bestellt: d });
        const rechnung = plusTage(ankunft, -e.zahlungVorAnkunftTage);
        const label = `Ebru-Nachbestellung ~${kgBestellung.toFixed(1)} kg (bestellt ${deKurz(d)})`;
        if (rechnung <= ende) nbPositionen.push({ id: `nb-ebru-${d}`, label, lieferant: ebruNb.lieferant, datum: rechnung, restUsd: usd, geschaetzt: true });
        // Verzoller-Rechnung kurz nach Versand (Versand = Rechnung von Ebru)
        const zoll = plusTage(rechnung, ZOLL_NACH_VERSAND_TAGE);
        if (zoll <= ende) {
          const ab = einfuhrFuer(usd, null);
          ereignisse.push({ datum: zoll, betrag: -r2(ab.eust + ab.zoll), art: "einfuhr", label: `Einfuhrabgaben Ebru-Nachbestellung ${deKurz(d)}`, schaetzung: true });
          eustProMonat[monatVon(zoll)] = (eustProMonat[monatVon(zoll)] ?? 0) + ab.eust;
        }
      }
    }
  }

  // 1b) Ratenzahlung (Ebru: alle offenen Rechnungen; andere Lieferanten: nur manuelle Positionen)
  const ratenPos = [...(roh.ratenPositionen ?? roh.manuellePositionen ?? []), ...nbPositionen].filter((p) => p.restUsd > 0.01);
  const raten = ratenplan(ratenPos, roh.letzteZahlung ?? {}, e, start, roh.verschiebungen?.raten, roh.ratenZahlTage);
  // „Rate 14/30“ zählte künftige Nachbestellungen mit (User 10.12.2026: „haben wir noch 30 Raten offen?“) →
  // Nummer/Anzahl nur für heute offene Rechnungen + Ware in Produktion; danach „Rate für Nachbestellung“.
  const istNachbestellung = (id: string) => id.startsWith("nb-");
  const altBis = new Map<string, number>();
  for (const r of raten) if (r.positionen.some((x) => !istNachbestellung(x.id))) altBis.set(r.lieferant, Math.max(altBis.get(r.lieferant) ?? 0, r.nr));
  for (const r of raten) {
    const hinweis = terminHinweis(`${r.lieferant} Rate ${r.nr}`, { ...r.termin, datum: r.datum }, ende);
    if (hinweis) hinweise.push(hinweis);
    const nAlt = altBis.get(r.lieferant) ?? 0;
    const titel = r.nr <= nAlt ? `${r.lieferant} Rate ${r.nr}/${nAlt}` : `${r.lieferant} Rate ${r.nr} für Nachbestellungen`;
    ereignisse.push({
      datum: r.datum,
      betrag: -r2(r.usd / fx),
      art: "manuell",
      label: `${titel} · ${r.usd.toLocaleString("de-DE", { maximumFractionDigits: 0 })} $ (${r.positionen.map((x) => (x.geschaetzt ? `≈ ${x.label}` : x.label)).join(", ")})`,
      ...(r.positionen.some((x) => x.geschaetzt) ? { schaetzung: true } : {}),
      orderIds: r.positionen.map((x) => x.id),
      sofort: !r.termin.verschoben && r.datum <= start,
      verschoben: r.termin.verschoben,
      ratenLieferant: r.lieferant,
      rateTermin: { ...r.termin, lieferant: r.lieferant, schluessel: r.schluessel },
    });
  }
  if (ratenPos.length && e.andereLieferantenEinrechnen) {
    hinweise.push("Ebru-Raten sind eingeplant UND andere Lieferanten als Ø eingerechnet — Ebru-Zahlungen zählen dadurch doppelt.");
  }

  // 2) Künftige Nachbestellungen (Schätzung): im Bestellrhythmus ab der letzten Amanda-Bestellung
  const amandaVerbrauchKgMonat = roh.nachbestellung.kgVerbrauchMonat ?? roh.nachbestellung.kgProMonatAuto;
  const nachbestellKgMonat = e.nachbestellKgMonat ?? amandaVerbrauchKgMonat;
  const amandaUsdKg = e.usdProKg ?? roh.nachbestellung.usdProKgAuto;
  const amandaLeadTage = roh.nachbestellung.leadWochen * 7;
  // Unterwegs = Amanda-Bestellungen noch nicht angekommen (kg, sonst Rechnung ÷ $/kg)
  const amandaUnterwegsKg = roh.bestellungen
    .filter((b) => !WARE_DA.includes(b.status))
    .reduce((s, b) => s + (b.kg ?? (amandaUsdKg > 0 ? (b.invoiceUsd ?? 0) / amandaUsdKg : 0)), 0);
  if (e.nachbestellungenEinrechnen) {
    const kgMonat = nachbestellKgMonat;
    const usdKg = amandaUsdKg;
    const leadTage = amandaLeadTage;
    const kgStandard = (kgMonat * 12 * e.nachbestellAbstandTage) / 365;
    const tage = bestellTage(roh.nachbestellung.letzteBestellung, start, ende, e.nachbestellAbstandTage);
    const mengen = bedarfFuer("glatt", tage, leadTage, amandaVerbrauchKgMonat, amandaUnterwegsKg);
    for (const [i, d] of tage.entries()) {
      const kgBestellung = mengen ? mengen[i] : kgStandard;
      if (kgBestellung <= 0.05) continue;
      const usd = kgBestellung * usdKg;
      const zahl = plusTage(d, leadTage - e.zahlungVorAnkunftTage);
      const ankunft = plusTage(d, leadTage);
      ankuenfte.glatt.push({ datum: ankunft, kg: kgBestellung, bestellt: d });
      if (zahl <= ende) ereignisse.push({ datum: zahl, betrag: -r2(usd / fx), art: "nachbestellung", label: `Amanda-Nachbestellung ~${kgBestellung.toFixed(1)} kg (bestellt ${deKurz(d)})` });
      if (ankunft <= ende) {
        const ab = einfuhrFuer(usd, null);
        ereignisse.push({ datum: ankunft, betrag: -(ab.eust + ab.zoll), art: "einfuhr", label: `Einfuhrabgaben Amanda-Nachbestellung ${deKurz(d)}` });
        eustProMonat[monatVon(ankunft)] = (eustProMonat[monatVon(ankunft)] ?? 0) + ab.eust;
      }
    }
  }

  // 2a) Lagerbestand je Qualität mit diesen Nachbestellungen: droht ein Engpass, und ab wann?
  const lager: Plan["lager"] = { glatt: null, wellig: null };
  const tageMonat = 365 / 12;
  for (const [q, verbrauch, unterwegs, leadTage, aktiv] of [
    ["glatt", amandaVerbrauchKgMonat, amandaUnterwegsKg, amandaLeadTage, e.nachbestellungenEinrechnen],
    ["wellig", ebruVerbrauchKgMonat, ebruUnterwegsKg, (ebruNb?.leadWochen ?? 8) * 7, e.ebruNachbestellungenEinrechnen && !!ebruNb && ebruEinzeln],
  ] as const) {
    const lagerKg = roh.lagerKg?.[q];
    if (lagerKg === undefined || lagerKg === null || !(lagerKg > 0) || !(verbrauch > 0)) continue;
    const ladenhueter = q === "glatt" ? (sz?.ladenhueterGlattKg ?? SZENARIO_STANDARD.ladenhueterGlattKg) : (sz?.ladenhueterWelligKg ?? SZENARIO_STANDARD.ladenhueterWelligKg);
    const verkaufbar = Math.max(0, lagerKg + unterwegs - ladenhueter);
    const mindestKg = r2((verbrauch * (leadTage + e.nachbestellAbstandTage)) / tageMonat);
    const pr = lagerProjektion({ start, ende, verkaufbarKg: verkaufbar, verbrauchKgMonat: verbrauch, ankuenfte: ankuenfte[q], mindestKg });
    const tageGesamt = Math.max(1, tageZwischen(start, ende) + 1);
    // Ø bestellt nach Bestelltag (nicht Ankunft — sonst fehlt wegen der Lieferzeit der Anfang)
    const bestellt = ankuenfte[q].filter((a) => a.bestellt <= ende).reduce((s2, a) => s2 + a.kg, 0);
    lager[q] = {
      lagerKg: r2(lagerKg), unterwegsKg: r2(unterwegs), ladenhueterKg: ladenhueter, verkaufbarKg: r2(verkaufbar),
      verbrauchKgMonat: verbrauch,
      bestellKgMonat: aktiv ? Math.round(((bestellt / tageGesamt) * tageMonat) * 10) / 10 : 0,
      mindestKg, leadTage, ...pr,
    };
  }

  // 2b) Verkaufsaktion (Black Friday): Mehrumsatz nach Tagesprofil, Gutschrift nach Auszahlungsverzug.
  //     Die USt auf den Mehrumsatz erhöht die USt-VA des Aktionsmonats.
  const ustZusatz: Record<string, number> = {};
  const a = e.aktion;
  for (const ak of [a, ...(e.weitereAktionen ?? [])]) {
    if (!ak || !ak.aktiv || !(ak.mehrumsatzBrutto > 0) || ak.von > ak.bis) continue;
    const tage = tageZwischen(ak.von, ak.bis) + 1;
    const profil = ak.profil.length === tage && ak.profil.some((x) => x > 0) ? ak.profil.map((x) => Math.max(0, x)) : Array(tage).fill(1);
    const summe = profil.reduce((s, x) => s + x, 0);
    for (let i = 0; i < tage; i++) {
      const tag = plusTage(ak.von, i);
      const brutto = (ak.mehrumsatzBrutto * profil[i]) / summe;
      if (brutto <= 0) continue;
      // Werktage (Stripe zahlt Mo–Fr aus): Verkauf Fr 13.11. → Konto Mi 18.11. bei 3. Ein Eingang an einem Tag, dessen
      // Buchungen schon geladen sind (saldoStand), steckt bereits im Kontostand → nicht nochmal (User 03.12.2026:
      // BF-Rest 28.11. stand doppelt drin, obwohl Stripe 18,9k heute gezahlt hatte).
      const eingang = plusWerktage(tag, ak.verzugTage);
      if (eingang >= start && eingang > roh.saldoStand && eingang <= ende) {
        ereignisse.push({ datum: eingang, betrag: r2((brutto * ak.auszahlungProzent) / 100), art: "aktion", label: `${ak.label} Mehrumsatz ${tag.slice(8, 10)}.${tag.slice(5, 7)}.` });
      }
      ustZusatz[monatVon(tag)] = (ustZusatz[monatVon(tag)] ?? 0) + (brutto * 19) / 119;
    }
  }
  // 2c) Flaute nach der Aktion: Kunden haben vorgezogen gekauft → weniger Einnahmen (und weniger USt)
  const einnahmenKorrektur = new Map<string, number>();
  const nl = a?.nachlauf;
  if (nl?.aktiv) {
    const normal = normaleEinnahmen(roh, e).proTag;
    for (const ab of nl.abschnitte) {
      if (!(ab.faktor >= 0) || ab.von > ab.bis) continue;
      for (let d = ab.von < start ? start : ab.von; d <= ab.bis && d <= ende; d = plusTage(d, 1)) {
        const fehl = normal * (ab.faktor - 1);
        einnahmenKorrektur.set(d, r2((einnahmenKorrektur.get(d) ?? 0) + fehl));
        ustZusatz[monatVon(d)] = (ustZusatz[monatVon(d)] ?? 0) + (fehl * 19) / 119;
      }
    }
  }

  // 3) Umsatzsteuer: Zahllast = Basis (USt auf Umsätze − Inlands-Vorsteuer) − EUSt des Monats.
  //    EUSt eines vergangenen Monats = tatsächlich gezahlt (alle Lieferanten). Laufender/künftiger
  //    Monat = gezahlt + Amanda-Ankünfte (einzeln) + Ø EUSt der übrigen Lieferanten (Ebru …) aus der
  //    Historie — so landet ein Normalmonat bei der tatsächlichen Ø Zahllast (2026: ~18,4k).
  //    Mit Dauerfristverlängerung fällig am 10. des übernächsten Monats; Erstattungen ~3 Wochen später.
  const hist = roh.steuern.ustHistorie.filter((h) => Number.isFinite(h.ust));
  const ustBasis = e.ustBasisMonat ?? (hist.length ? r2(hist.reduce((s, h) => s + h.ust + h.eust, 0) / hist.length) : 0);
  const amandaEustHist = (m: string) => {
    const usd = roh.steuern.amandaImportUsd?.[m] ?? 0;
    return usd > 0 ? einfuhrFuer(usd, null).eust : 0;
  };
  const eustAndereMonat = hist.length ? r2(hist.reduce((s, h) => s + Math.max(0, h.eust - amandaEustHist(h.monat)), 0) / hist.length) : 0;
  const ustIstSchnitt = hist.length ? r2(hist.reduce((s, h) => s + h.ust, 0) / hist.length) : null;
  const aktMonat = monatVon(roh.heute);
  if (!e.ustBasisMonat && !hist.length) hinweise.push("Keine USt-Historie — Umsatzsteuer nicht eingerechnet (Basis in den Einstellungen setzen).");
  if (ustBasis !== 0) {
    let m = roh.steuern.ustErledigtBis ? naechsterMonat(roh.steuern.ustErledigtBis) : monatVon(start);
    for (let i = 0; i < 48; i++, m = naechsterMonat(m)) {
      const faellig = faelligkeit("ust_va", m);
      if (!faellig || faellig > ende) break;
      // Ebru einzeln geplant → deren EUSt steckt schon in eustProMonat, kein Ø obendrauf
      const eustAndere = m >= aktMonat && !ebruEinzeln ? eustAndereMonat : 0;
      const eustBank = roh.steuern.eustBezahlt[m] ?? 0;
      // Einheitliche Rangfolge (ladeUstMonate → stand): gemeldetes Soll > berechnet (abgeschlossener
      // Monat, echte Daten) > geschätztes Soll aus dem Ledger > Ø-Modell. Noch nicht abgebuchte EUSt
      // geplanter Einfuhren dieses Monats (DHL bucht Wochen später) wird zusätzlich abgezogen.
      const st = roh.steuern.ustStand?.[m];
      const ausDaten = m < aktMonat && st?.status === "berechnet" ? st.betrag : undefined;
      const siRoh = sollInfo(roh, `ust_va|${m}`);
      const si = ausDaten !== undefined && siRoh.soll !== undefined && siRoh.schaetzung ? { soll: undefined, zusatz: "", schaetzung: true } : siRoh;
      const soll = si.soll;
      const eustGeplantRest = r2(Math.max(0, (eustProMonat[m] ?? 0) - eustBank));
      const betrag = soll !== undefined
        ? r2(soll)
        : ausDaten !== undefined
          ? r2(ausDaten - eustGeplantRest)
          : r2(ustBasis + (ustZusatz[m] ?? 0) - (eustProMonat[m] ?? 0) - eustAndere);
      const rechnung = soll !== undefined
        ? [{ text: si.schaetzung ? "Schätzung, eingetragen bei den Vorauszahlungen" : "Soll laut Vorauszahlungen (Steuerberater)", betrag: r2(soll) }]
        : ausDaten !== undefined
          ? [
              { text: "Berechnet aus echten Umsätzen, Vorsteuer und EUSt laut Konto (Monat abgeschlossen)", betrag: r2(ausDaten) },
              { text: "EUSt geplanter Einfuhren (noch nicht abgebucht)", betrag: r2(-eustGeplantRest) },
            ].filter((x, i) => i === 0 || Math.abs(x.betrag) >= 1)
        : [
            { text: e.ustBasisMonat ? "USt-Basis laut Einstellung" : `Ø USt vor Einfuhr-Verrechnung (${hist.length} Monate)`, betrag: r2(ustBasis) },
            { text: "USt auf Aktion / Flaute danach", betrag: r2(ustZusatz[m] ?? 0) },
            { text: "EUSt schon bezahlt (Konto)", betrag: r2(-eustBank) },
            { text: "EUSt geplanter Einfuhren", betrag: r2(-((eustProMonat[m] ?? 0) - eustBank)) },
            { text: "Ø EUSt übriger Lieferanten", betrag: r2(-eustAndere) },
          ].filter((x, i) => i === 0 || Math.abs(x.betrag) >= 1);
      // Erstattung: von Hand eingetragener Eingangstermin, sonst ca. 3 Wochen nach dem Termin
      const eingetragen = roh.steuern.sollFaellig?.[`ust_va|${m}`];
      const datum = betrag >= 0 ? faellig : eingetragen && eingetragen !== faellig ? eingetragen : plusTage(faellig, 21);
      if (datum > ende) continue;
      ereignisse.push({
        datum: amStart(datum),
        betrag: -betrag,
        art: "steuer",
        label: (betrag < 0 ? `USt-Erstattung ${m} (EUSt-Verrechnung)` : `USt-VA ${m}`) + si.zusatz,
        sofort: datum < start,
        steuer: "ust",
        ustMonat: m,
        schaetzung: si.schaetzung,
        rechnung,
      });
    }
  }

  // 4) Lohnsteuer: Ø der letzten Anmeldungen, fällig am 10. des Folgemonats
  if (roh.steuern.lstLetzte.length) {
    // Ab 3 Monaten Median statt Ø: ein Monat mit Bonus/Einmalzahlung (Nov. 2026: 9.927 € statt ~4.400 €) soll
    // nicht jede künftige Lohnsteuer-Schätzung hochziehen (User 18.12.2026).
    const lw = [...roh.steuern.lstLetzte].sort((a, b) => a - b);
    const lstMedian = lw.length >= 3;
    const lst = r2(lstMedian ? (lw.length % 2 ? lw[(lw.length - 1) / 2] : (lw[lw.length / 2 - 1] + lw[lw.length / 2]) / 2) : lw.reduce((s, x) => s + x, 0) / lw.length);
    let m = roh.steuern.lstErledigtBis ? naechsterMonat(roh.steuern.lstErledigtBis) : monatVon(start);
    for (let i = 0; i < 48; i++, m = naechsterMonat(m)) {
      const faellig = faelligkeit("lst_anmeldung", m);
      if (!faellig || faellig > ende) break;
      const si = sollInfo(roh, `lst_anmeldung|${m}`);
      ereignisse.push({
        datum: amStart(faellig),
        betrag: -(si.soll ?? lst),
        art: "steuer",
        label: `Lohnsteuer ${m}${si.zusatz}`,
        sofort: faellig < start,
        steuer: "lst",
        schaetzung: si.schaetzung,
        rechnung: si.soll !== undefined
          ? [{ text: si.schaetzung ? "Schätzung, eingetragen bei den Vorauszahlungen" : "Soll laut Vorauszahlungen", betrag: r2(si.soll) }]
          : [{ text: `${lstMedian ? "Mittlerer Wert (Median) — ein Ausreißer wie eine Bonus-Lohnsteuer zählt nicht —" : "Ø"} der letzten ${roh.steuern.lstLetzte.length} Lohnsteuer-Anmeldungen (${roh.steuern.lstLetzte.map((x) => Math.round(x).toLocaleString("de-DE")).join(" · ")} €)`, betrag: lst }],
      });
    }
  }

  // 5) ESt-/GewSt-Vorauszahlungen: letzter Betrag je Quartal. Mit eingeplanter Nachzahlung (Bescheid) setzt das
  //    Finanzamt die Vorauszahlungen der Folgejahre auf Jahressteuer/4: Quartale ab dem Bescheid zum neuen Betrag,
  //    schon fällige Quartale (Folgejahre) werden mit dem Bescheid nachgefordert.
  const [sy] = start.split("-").map(Number);
  const sp = roh.steuerPrognose ?? null;
  type Kurz = "est" | "gewst";
  const bescheide = (e.steuerNachzahlungen ?? []).filter((x) => x.aktiv).sort((a, b) => a.datum.localeCompare(b.datum) || a.jahr - b.jahr);
  const nzBetrag = (nz: LiqSteuerNachzahlung, art: Kurz): number | null => {
    const eigen = art === "est" ? nz.estEur : nz.gewstEur;
    if (eigen !== null && eigen !== undefined) return eigen;
    return sp && sp.jahr === nz.jahr ? (art === "est" ? sp.nachEst : sp.nachGewst) : null;
  };
  // Neue Vorauszahlung je Quartal nach diesem Bescheid (nur mit Hochrechnung des Jahres)
  const neuVz = (nz: LiqSteuerNachzahlung, art: Kurz): number | null => {
    const nach = nzBetrag(nz, art);
    if (!nz.vzAnpassen || nach === null || !sp || sp.jahr !== nz.jahr) return null;
    const jahresSteuer = nach + (art === "est" ? sp.vzEst : sp.vzGewst);
    return jahresSteuer > 0 ? r2(jahresSteuer / 4) : null;
  };
  // Welcher Bescheid bestimmt am Stichtag die Vorauszahlung eines Quartals? Der jüngste Steuerjahr-Bescheid, der schon da ist.
  const massgeblich = (art: Kurz, quartalsJahr: number, vorDatum: (d: string) => boolean) =>
    bescheide.filter((b) => b.jahr < quartalsJahr && vorDatum(b.datum) && neuVz(b, art) !== null).sort((a, b) => a.jahr - b.jahr || a.datum.localeCompare(b.datum)).at(-1) ?? null;
  const nachgefordert = new Map<LiqSteuerNachzahlung, Record<Kurz, number>>(bescheide.map((b) => [b, { est: 0, gewst: 0 }]));
  // Welche Quartale nachgefordert werden (für die Beschriftung: „Q1 2027 – Q1 2028“)
  const nachQuartale = new Map<LiqSteuerNachzahlung, Record<Kurz, string[]>>(bescheide.map((b) => [b, { est: [], gewst: [] }]));
  for (const jahr of [sy, sy + 1, sy + 2, sy + 3]) {
    for (let q = 1; q <= 4; q++) {
      for (const [art, betrag, name] of [
        ["est_vz", roh.steuern.estLetzte, "ESt-Vorauszahlung"],
        ["gewst_vz", roh.steuern.gewstLetzte, "GewSt-Vorauszahlung"],
      ] as const) {
        const zeitraum = `Q${q} ${jahr}`;
        const faellig = faelligkeit(art, zeitraum);
        const si = sollInfo(roh, `${art}|${zeitraum}`);
        const kurz: Kurz = art === "est_vz" ? "est" : "gewst";
        if (faellig && si.soll === undefined) {
          // Nachforderung: Bescheid kommt nach der Fälligkeit → Differenz zum damals gültigen Betrag kommt mit dem Bescheid
          for (const b of bescheide) {
            const neu = neuVz(b, kurz);
            if (neu === null || jahr <= b.jahr || faellig >= b.datum) continue;
            if (massgeblich(kurz, jahr, (d) => d <= b.datum) !== b) continue; // ein jüngerer Bescheid regelt das Quartal schon
            const vorher = massgeblich(kurz, jahr, (d) => d < b.datum);
            const alt = vorher ? (neuVz(vorher, kurz) ?? 0) : (betrag ?? 0);
            const r = nachgefordert.get(b)!;
            r[kurz] = r2(r[kurz] + Math.max(0, neu - alt));
            if (neu - alt > 0) nachQuartale.get(b)![kurz].push(zeitraum);
          }
        }
        const regel = si.soll === undefined && faellig ? massgeblich(kurz, jahr, (d) => d <= faellig) : null;
        const neu = regel ? neuVz(regel, kurz) : null;
        // Ohne Soll = letzter Bescheidbetrag (Vorauszahlungen sind festgesetzt, keine echte Schätzung)
        const wert = si.soll ?? neu ?? betrag;
        if (!wert || !faellig || faellig < start || faellig > ende) continue;
        if (roh.steuern.quartaleErledigt.includes(`${art}|${zeitraum}`)) continue;
        ereignisse.push({
          datum: faellig,
          betrag: -wert,
          art: "steuer",
          label: `${name} ${zeitraum}${si.soll !== undefined ? si.zusatz : regel ? ` (angepasst nach Bescheid ${regel.jahr})` : ""}`,
          steuer: kurz,
          schaetzung: (si.soll !== undefined && si.schaetzung) || !!regel,
          rechnung: [
            regel
              ? { text: `Jahressteuer ${regel.jahr} laut Hochrechnung ÷ 4 (Finanzamt passt die Vorauszahlungen mit dem Bescheid an)`, betrag: r2(wert) }
              : { text: si.soll !== undefined ? "Soll laut Vorauszahlungen" : "Festgesetzte Vorauszahlung (zuletzt bezahlter Quartalsbetrag)", betrag: r2(wert) },
          ],
        });
      }
    }
  }

  // 6) Einzelne offene Steuerposten ohne festen Rhythmus (Nachzahlungen, Nachmeldungen, Sonstiges):
  //    eingetragenes Soll zum eingetragenen Fälligkeitsdatum — ein offener Posten darf nie still fehlen.
  //    Verstrichenes Datum → sofort fällig.
  const EINZELPOSTEN: Record<string, { name: string; steuer: Ereignis["steuer"] }> = {
    ust_nachzahlung: { name: "USt-Nachzahlung", steuer: "ust" },
    est_nachzahlung: { name: "ESt-Nachzahlung", steuer: "est" },
    gewst_nachzahlung: { name: "GewSt-Nachzahlung", steuer: "gewst" },
    sonstige: { name: "Steuer", steuer: undefined },
  };
  for (const [key, soll] of Object.entries(roh.steuern.sollOffen ?? {})) {
    const [art, zeitraum] = key.split("|");
    const info = EINZELPOSTEN[art];
    if (!info || !soll) continue;
    const faellig = roh.steuern.sollFaellig?.[key];
    if (!faellig) {
      hinweise.push(`${info.name} ${zeitraum}: kein Fälligkeitsdatum eingetragen — nicht in der Kurve.`);
      continue;
    }
    if (faellig > ende) continue;
    const si = sollInfo(roh, key);
    ereignisse.push({
      datum: faellig < start ? start : faellig,
      betrag: -soll,
      art: "steuer",
      label: `${info.name} ${zeitraum}${si.zusatz}`,
      sofort: faellig < start,
      steuer: info.steuer,
      schaetzung: si.schaetzung,
      rechnung: [{ text: si.schaetzung ? "Schätzung, eingetragen bei den Vorauszahlungen" : "Soll laut Vorauszahlungen", betrag: r2(soll) }],
    });
  }

  // 6b) Erwartete ESt-/GewSt-Nachzahlungen (je Steuerjahr) — nur wenn kein Soll im Steuer-Ledger steht
  for (const nz of bescheide) {
    for (const [kurz, art, name] of [["est", "est_nachzahlung", "ESt-Nachzahlung"], ["gewst", "gewst_nachzahlung", "GewSt-Nachzahlung"]] as const) {
      const imLedger = Object.keys(roh.steuern.sollOffen ?? {}).some((k) => k.startsWith(`${art}|`) && k.includes(String(nz.jahr)));
      if (imLedger) continue;
      const betrag = nzBetrag(nz, kurz);
      if (betrag === null) {
        hinweise.push(`${name} ${nz.jahr}: keine Hochrechnung verfügbar — Betrag bei „Erwartete Nachzahlung“ eintragen.`);
        continue;
      }
      const datum = amStart(nz.datum);
      const extra = nachgefordert.get(nz)?.[kurz] ?? 0;
      if (datum > ende || betrag + extra <= 0.5) continue;
      const auto = (kurz === "est" ? nz.estEur : nz.gewstEur) == null;
      // Zwei getrennte Posten (User 20.12.2026: „das sollte im Chart ersichtlich sein, ich dachte es ist alles
      // für 2026“): die Nachzahlung für das Steuerjahr und die rückwirkend erhöhten Vorauszahlungen der Folgejahre.
      if (betrag > 0.5) {
        ereignisse.push({
          datum,
          betrag: -r2(betrag),
          art: "steuer",
          label: `${name} ${nz.jahr} (erwartet)`,
          steuer: kurz,
          schaetzung: true,
          rechnung: [
            { text: auto && sp ? `Jahressteuer ${nz.jahr} laut Hochrechnung (${sp.monate} Monate${sp.vorjahr ? ` + ${sp.vorjahr}` : ""}) minus gezahlte Vorauszahlungen ${nz.jahr}` : "Betrag laut Eingabe", betrag: r2(betrag) },
          ],
        });
      }
      if (extra > 0.5) {
        const qs = nachQuartale.get(nz)?.[kurz] ?? [];
        const spanne = qs.length ? (qs.length > 1 ? `${qs[0]} – ${qs[qs.length - 1]}` : qs[0]) : "Folgejahre";
        const kurzName = kurz === "est" ? "ESt" : "GewSt";
        const neu = neuVz(nz, kurz);
        ereignisse.push({
          datum,
          betrag: -r2(extra),
          art: "steuer",
          label: `${kurzName}-Vorauszahlungen ${spanne} nachgefordert (erwartet, nach Bescheid ${nz.jahr})`,
          steuer: kurz,
          schaetzung: true,
          rechnung: [
            {
              text: `Steuer für ${spanne}, nicht für ${nz.jahr}: mit dem Bescheid ${nz.jahr} setzt das Finanzamt die Vorauszahlung auf ${neu !== null ? `${Math.round(neu).toLocaleString("de-DE")} € je Quartal (Jahressteuer ÷ 4)` : "Jahressteuer ÷ 4"} und fordert die Differenz für ${qs.length || "die"} schon fällige${qs.length === 1 ? "s" : "n"} Quartal${qs.length === 1 ? "" : "e"} auf einmal nach`,
              betrag: r2(extra),
            },
          ],
        });
      }
    }
  }

  // 7) Vorgemerkte Finanzamt-/Steuer-Abbuchungen: echter Betrag statt Schätzung. Ersetzt wird die zeitlich
  //    nächste Schätzung derselben Steuer (±VORGEMERKT_FENSTER Tage); ohne passende Schätzung zählt die Vormerkung
  //    zusätzlich (Geld geht ab, das die Vorschau sonst nicht kennt). Alles andere steckt schon im Ø.
  const STEUER_VON: Record<string, Ereignis["steuer"]> = { st_ust: "ust", st_lohnsteuer: "lst", st_est: "est", st_gewst: "gewst" };
  for (const v of roh.vorgemerkt ?? []) {
    if (v.kategorie === "st_eust" && v.betrag < 0) continue; // oben (0b)
    const datum = amStart(v.datum);
    if (v.kategorie.startsWith("st_")) {
      if (datum > ende) continue;
      const steuer = STEUER_VON[v.kategorie];
      const kandidaten = ereignisse
        .map((x, i) => ({ x, i, abstand: Math.abs(tageZwischen(x.datum, datum)) }))
        .filter(({ x, abstand }) => x.art === "steuer" && !x.vorgemerkt && steuer && x.steuer === steuer && abstand <= VORGEMERKT_FENSTER)
        .sort((a, b) => a.abstand - b.abstand);
      const ersetzt = kandidaten[0]?.x ?? null;
      if (ersetzt) ereignisse.splice(kandidaten[0].i, 1);
      ereignisse.push({
        datum,
        betrag: r2(v.betrag),
        art: "steuer",
        label: `${ersetzt ? ersetzt.label.replace(/\s*\(.*\)$/, "") : v.name || "Finanzamt"} · vorgemerkt`,
        steuer,
        vorgemerkt: true,
        rechnung: [
          { text: `Von der Bank vorgemerkt${v.zweck ? `: ${v.zweck.slice(0, 80)}` : ""}`, betrag: r2(-v.betrag) },
          ...(ersetzt ? [{ text: `statt geschätzt (${ersetzt.label})`, betrag: r2(-ersetzt.betrag) }] : []),
        ],
      });
      vorgemerktInfo.push({
        ...v,
        behandlung: ersetzt ? "ersetzt" : "eingerechnet",
        text: ersetzt ? `ersetzt „${ersetzt.label}“ (geschätzt ${Math.round(-ersetzt.betrag).toLocaleString("de-DE")} €)` : "zusätzlich eingerechnet (keine passende Schätzung)",
      });
      continue;
    }
    const grund = v.kategorie === "aus_wareneinkauf"
      ? "läuft über die Bestellung / Rate"
      : v.betrag > 0
        ? "steckt im Ø Einnahmen"
        : v.kategorie === "umbuchung_gehalt"
          ? "Übertrag zwischen euren Konten"
          : ["aus_personal", "aus_sozialversicherung", "aus_miete"].includes(v.kategorie)
            ? "steht als eigener Posten in der Vorschau"
            : "steckt im Ø laufende Abgänge";
    vorgemerktInfo.push({ ...v, behandlung: "im_schnitt", text: grund });
  }

  // Innerhalb eines Tages: Eingänge vor Ausgängen, sonst stabil
  ereignisse.sort((a, b) => a.datum.localeCompare(b.datum) || Math.sign(b.betrag) - Math.sign(a.betrag));
  return { start, ende, fx, fxQuelle, ereignisse, vorgemerkt: vorgemerktInfo, ustBasis, eustAndereMonat, ustIstSchnitt, bestellInfo, hinweise, nachbestellKgMonat, ebruNachbestellKgMonat, einfuhrAndere, vermutungen, einnahmenKorrektur, fixMonate: fix.monate, bedarf, lager, ebruNachbestellRechnungen: nbPositionen.map((x) => ({ datum: x.datum, usd: x.restUsd })) };
}

function simuliere(
  startSaldo: number,
  start: string,
  ende: string,
  proTag: number,
  ereignisse: Ereignis[],
  korrektur: Map<string, number> = new Map(),
  fluss: Map<string, number> | null = null,
): { tage: Array<{ datum: string; saldo: number }>; nachEreignis: Map<Ereignis, number>; tiefpunkt: { datum: string; saldo: number } } {
  const tage: Array<{ datum: string; saldo: number }> = [];
  const nachEreignis = new Map<Ereignis, number>();
  let saldo = startSaldo;
  let tief = { datum: start, saldo: startSaldo };
  let i = 0;
  for (let d = start; d <= ende; d = plusTage(d, 1)) {
    // Tagesgenau: echte Einnahmen/Abgänge des Tages statt Ø (fehlt der Tag → Ø)
    saldo += (fluss ? fluss.get(d) ?? proTag : proTag) + (korrektur.get(d) ?? 0);
    while (i < ereignisse.length && ereignisse[i].datum === d) {
      saldo += ereignisse[i].betrag;
      nachEreignis.set(ereignisse[i], saldo);
      if (saldo < tief.saldo) tief = { datum: d, saldo };
      i++;
    }
    if (saldo < tief.saldo) tief = { datum: d, saldo };
    tage.push({ datum: d, saldo: r2(saldo) });
  }
  return { tage, nachEreignis, tiefpunkt: { datum: tief.datum, saldo: r2(tief.saldo) } };
}

/** Zahlungen, die das Szenario "Lieferanten glätten" verschieben/teilen darf. */
export const istLieferantenZahlung = (ev: Ereignis) => (ev.art === "lieferant" || ev.art === "manuell" || ev.art === "nachbestellung") && !ev.unterwegs;

/**
 * Lieferanten so zahlen, dass das Konto über der Reserve bleibt: feste Zahlungen (Steuern, Einfuhr, Einnahmen)
 * bleiben, Lieferantenzahlungen gehen in ihrer Reihenfolge (älteste zuerst) raus, sobald der Betrag bis zum
 * Ende der Vorschau nirgends unter die Reserve drückt — nie früher als geplant. Reicht es nur für einen Teil
 * (≥ minTeil), wird geteilt. Was im Zeitraum nicht mehr passt, fällt hinten raus (offenAmEnde).
 */
export function glaetteLieferanten(
  ereignisse: Ereignis[],
  startSaldo: number,
  start: string,
  ende: string,
  proTag: number,
  korrektur: Map<string, number>,
  puffer: number,
  minTeil: number,
  fluss: Map<string, number> | null = null,
): { ereignisse: Ereignis[]; info: Glaettung } {
  // Termine nach dem Vorschau-Ende (z.B. späte Ebru-Raten) bleiben, wie sie sind — sie sind nicht in der Kurve
  const verschiebbar = (x: Ereignis) => istLieferantenZahlung(x) && x.datum <= ende;
  const fest = ereignisse.filter((x) => !verschiebbar(x));
  const queue = ereignisse.filter(verschiebbar).map((ev) => ({ ev, rest: -ev.betrag }));
  const { tage } = simuliere(startSaldo, start, ende, proTag, fest, korrektur, fluss);
  // Tiefster Stand ab jedem Tag bis zum Ende (nur feste Zahlungen)
  const abHier: number[] = new Array(tage.length);
  for (let i = tage.length - 1, m = Infinity; i >= 0; i--) abHier[i] = m = Math.min(m, tage[i].saldo);
  const neu: Ereignis[] = [];
  let bezahlt = 0;
  let verzugGewicht = 0;
  let summeBezahlt = 0;
  let verschoben = 0;
  let geteilt = 0;
  let kopf = 0;
  for (let i = 0; i < tage.length && kopf < queue.length; i++) {
    const d = tage[i].datum;
    let frei = abHier[i] - bezahlt - puffer;
    while (kopf < queue.length && queue[kopf].ev.datum <= d) {
      const q = queue[kopf];
      const teil = q.rest <= frei + 0.005 ? q.rest : frei >= minTeil ? Math.floor(frei / 100) * 100 : 0;
      if (teil <= 0) break;
      const ganz = teil >= q.rest - 0.005;
      const erstesStueck = Math.abs(q.rest + q.ev.betrag) < 0.01;
      if (d !== q.ev.datum || !ganz || !erstesStueck) {
        neu.push({
          ...q.ev,
          datum: d,
          betrag: -r2(teil),
          glattVon: q.ev.datum,
          sofort: false,
          label: `${q.ev.label}${!ganz || !erstesStueck ? " · Teilzahlung" : ""}${d !== q.ev.datum ? ` (geplant ${deKurz(q.ev.datum)})` : ""}`,
        });
        if (d !== q.ev.datum && erstesStueck) verschoben++;
        if (!ganz && erstesStueck) geteilt++;
      } else neu.push(q.ev);
      verzugGewicht += teil * tageZwischen(q.ev.datum, d);
      summeBezahlt += teil;
      q.rest = r2(q.rest - teil);
      bezahlt += teil;
      frei -= teil;
      if (q.rest <= 0.005) kopf++;
    }
  }
  const offenAmEnde = r2(queue.reduce((s, q) => s + Math.max(0, q.rest), 0));
  const alle = [...fest, ...neu].sort((a, b) => a.datum.localeCompare(b.datum) || Math.sign(b.betrag) - Math.sign(a.betrag));
  return {
    ereignisse: alle,
    info: { verschoben, geteilt, verzugTageSchnitt: summeBezahlt > 0 ? Math.round(verzugGewicht / summeBezahlt) : 0, offenAmEnde },
  };
}

/**
 * Einnahmen nach Wochentag (Bank bucht am Wochenende nichts, montags mehr; Summe = Ø × Tage), laufende Abgänge
 * gleichmäßig je Tag — was einen festen Termin hat (Gehälter, Krankenkassen, Miete), steht als eigener Posten drin.
 */
export function tagesFluss(
  roh: LiqRohdaten,
  start: string,
  ende: string,
  einnahmenProTag: number,
  laufendProTag: number,
  sonstProTag: number,
  korrektur: Map<string, number>,
): { fluss: Map<string, number>; korrektur: Map<string, number>; details: TagesFlussTag[] } | null {
  const m = roh.basis.tagesMuster;
  if (!m || m.einnahmenWochentag.length !== 7) return null;
  const roheSumme = m.einnahmenWochentag.reduce((s, w) => s + w.summe, 0);
  if (!(roheSumme > 0)) return null;
  const schnitt = roheSumme / Math.max(1, roh.basis.tage);
  const faktor = m.einnahmenWochentag.map((w) => (w.tage > 0 ? w.summe / w.tage / schnitt : 1));
  const fluss = new Map<string, number>();
  const korrNeu = new Map<string, number>();
  const details: TagesFlussTag[] = [];
  for (let d = start; d <= ende; d = plusTage(d, 1)) {
    const w = new Date(`${d}T00:00:00Z`).getUTCDay();
    const einnahmen = einnahmenProTag * faktor[w];
    fluss.set(d, r2(einnahmen + laufendProTag + sonstProTag));
    const k = korrektur.get(d);
    if (k) korrNeu.set(d, r2(k * faktor[w]));
    details.push({ datum: d, einnahmen: r2(einnahmen), abgaenge: laufendProTag < 0 ? [{ kategorie: "laufend", betrag: laufendProTag }] : [], ...(k ? { korrektur: r2(k * faktor[w]) } : {}) });
  }
  return { fluss, korrektur: korrNeu, details };
}

export interface TagesFlussTag {
  datum: string;
  einnahmen: number;
  /** Laufende Abgänge des Tages je Kategorie (negativ). */
  abgaenge: Array<{ kategorie: string; betrag: number }>;
  /** Weniger Einnahmen an diesem Tag (Flaute nach der Aktion, nach Wochentag gewichtet) — steckt NICHT in
   *  `einnahmen`/`abgaenge`, wird in der Kurve zusätzlich gerechnet. Nur zur Anzeige. */
  korrektur?: number;
}

/**
 * Der Startstand enthält schon alles, was heute gebucht ist — die Tagesschätzung darf nur noch das ergänzen, was
 * fehlt (User 23.12.2026: Stripe + Nexi waren da, die Vorschau schätzte trotzdem 9,8k Einnahmen obendrauf).
 * - Einnahmen: Stripe zahlt einmal pro Werktag aus (26.11.–23.12.2026: 16 von 20 Tagen, meist bis 9:30, spätestens
 *   11 Uhr). Ist sie gebucht oder war der Abruf nach 12 Uhr, kommt nichts mehr dazu; vorher Schätzung − Gebuchtes.
 *   PayPal-Überträge am Nachmittag sind kein neues Geld (Guthaben steckt im Startstand).
 * - Laufende Abgänge: je Kategorie Schätzung − Gebuchtes; was noch nicht gebucht ist, bleibt eingeplant.
 * Wochenende: unverändert (Bank bucht nicht; beim gleichmäßigen Ø steht der Tag anteilig für die Werktage).
 */
export function heuteAbgleich(
  gebucht: TagGebucht[],
  start: string,
  ende: string,
  schaetzung: (datum: string) => { einnahmen: number; abgaenge: Array<{ kategorie: string; betrag: number }> },
  /** Kategorien, die hier nicht abgeglichen werden (ausgeblendet). */
  ausgeblendet: string[],
): HeuteAbgleich[] {
  const aus = new Set(ausgeblendet);
  return gebucht
    .filter((g) => g.datum >= start && g.datum <= ende && ![0, 6].includes(new Date(`${g.datum}T00:00:00Z`).getUTCDay()))
    .map((g) => {
      const s = schaetzung(g.datum);
      const einnahmenRest = g.eingaengeDurch ? 0 : r2(Math.max(0, s.einnahmen - g.einnahmen));
      const schon = g.laufend.filter((x) => !aus.has(x.kategorie));
      const abgaengeRest = s.abgaenge
        .map((a) => ({ kategorie: a.kategorie, betrag: r2(Math.min(0, a.betrag - schon.filter((x) => a.kategorie === "laufend" || x.kategorie === a.kategorie).reduce((x, y) => x + y.betrag, 0))) }))
        .filter((a) => a.betrag < 0);
      const summe = (l: Array<{ betrag: number }>) => l.reduce((x, y) => x + y.betrag, 0);
      return {
        datum: g.datum,
        einnahmenGebucht: r2(g.einnahmen),
        einnahmenRest,
        eingaengeDurch: g.eingaengeDurch,
        abgaengeRest,
        korrektur: r2(einnahmenRest - s.einnahmen + summe(abgaengeRest) - summe(s.abgaenge)),
      };
    });
}

export function prognose(roh: LiqRohdaten, eIn: Partial<LiqEinstellungen> | null | undefined, szenario?: LiqSzenario | null): PrognoseErgebnis {
  const e = mitDefaults(eIn);
  // "Nur das Nötigste": Bestellmengen nach Lagerbestand (Mindestbedarf, bis die Ziel-Reichweite erreicht ist)
  const plan = erstellePlan(roh, e, szenario?.nurNoetigstes ? szenario : null);
  const tage = Math.max(1, roh.basis.tage);
  const normal = normaleEinnahmen(roh, e);
  const einnahmenProTag = normal.proTag;
  const aus = new Set(e.ausgeblendeteKategorien);
  // Einmaliges im Basiszeitraum (Bonus o.ä.) wiederholt sich nicht → aus dem Ø heraus (laufend ist negativ)
  const einmalig = (e.einmaligeKosten ?? []).filter((k) => roh.basis.monate.includes(k.monat) && !(roh.festkosten && PERSONAL_PLAN.test(k.notiz ?? ""))).reduce((s, k) => s + Math.max(0, k.betrag), 0);
  const laufendProTag = r2(Math.min(0, roh.basis.laufend.filter((x) => !aus.has(x.kategorie)).reduce((s, x) => s + x.summe, 0) + einmalig) / tage);
  const andereProTag = r2(roh.basis.andereLieferanten / tage);
  // Andere Lieferanten (Ebru …): Ware UND deren Einfuhrabgaben — die EUSt-Rückholung steckt schon in der USt
  const andereGesamtProTag = andereProTag - (plan.eustAndereMonat * 12) / 365;
  const proTag = einnahmenProTag + laufendProTag + (e.andereLieferantenEinrechnen ? andereGesamtProTag : 0);

  // PayPal-Guthaben = verkaufte, noch nicht überwiesene Ware → verfügbar. Nur mit frischem Stand
  // (≤ 2 Tage), sonst würde ein veralteter Wert die Vorschau schönrechnen.
  const pp = (roh.bankSalden ?? []).find((b) => b.iban === "PAYPAL") ?? null;
  const ppFrisch = !!pp && tageZwischen(pp.abgerufenAm.slice(0, 10), roh.heute) <= 2;
  const ppEin = !!pp && ppFrisch && e.paypalEinrechnen;
  if (pp && !ppFrisch) plan.hinweise.push(`PayPal-Stand ist vom ${pp.abgerufenAm.slice(0, 10)} — nicht eingerechnet (Worker/PayPal-API prüfen).`);
  const startSaldo = roh.startSaldo + (ppEin && pp ? pp.saldo : 0);

  const gk = (roh.bankSalden ?? []).find((b) => b.iban.slice(4, 12) === GEHALTSKONTO_BLZ);
  if (roh.festkosten && !gk) plan.hinweise.push("Kein Kontostand vom Gehaltskonto (Targobank) — es fehlt im Startstand, Gehälter, Krankenkassen und Miete sind trotzdem abgezogen.");
  else if (roh.festkosten && gk && tageZwischen(gk.abgerufenAm.slice(0, 10), roh.heute) > 2) plan.hinweise.push(`Stand des Gehaltskontos (Targobank) ist vom ${deKurz(gk.abgerufenAm.slice(0, 10))} — bitte Bankabruf prüfen.`);

  const tg = tagesFluss(roh, plan.start, plan.ende, einnahmenProTag, laufendProTag, e.andereLieferantenEinrechnen ? andereGesamtProTag : 0, plan.einnahmenKorrektur);
  const korrektur = tg?.korrektur ?? plan.einnahmenKorrektur;
  const korrGesamt = new Map(korrektur);
  // Heute schon Gebuchtes steckt im Startstand → aus der Tagesschätzung herausnehmen
  const tgAm = new Map((tg?.details ?? []).map((x) => [x.datum, x]));
  const abgleich = heuteAbgleich(roh.tagGebucht ?? [], plan.start, plan.ende, (d) => {
    const x = tgAm.get(d);
    return tg
      ? { einnahmen: (x?.einnahmen ?? 0) + (x?.korrektur ?? 0), abgaenge: x?.abgaenge ?? [] }
      : { einnahmen: einnahmenProTag + (plan.einnahmenKorrektur.get(d) ?? 0), abgaenge: [{ kategorie: "laufend", betrag: laufendProTag }] };
  }, e.ausgeblendeteKategorien);
  for (const h of abgleich) korrGesamt.set(h.datum, r2((korrGesamt.get(h.datum) ?? 0) + h.korrektur));
  let glaettung: Glaettung | null = null;
  if (szenario?.glaetten) {
    const g = glaetteLieferanten(plan.ereignisse, startSaldo, plan.start, plan.ende, proTag, korrGesamt, e.puffer, Math.max(100, szenario.minTeilEur), tg?.fluss ?? null);
    plan.ereignisse = g.ereignisse;
    glaettung = g.info;
    if (g.info.offenAmEnde > 0) plan.hinweise.push(`Szenario „Lieferanten glätten“: ${Math.round(g.info.offenAmEnde).toLocaleString("de-DE")} € Lieferantenzahlungen passen nicht mehr in den Vorschau-Zeitraum, ohne die Reserve zu unterschreiten — sie fehlen in der Kurve und bleiben offen.`);
  }
  const sim = simuliere(startSaldo, plan.start, plan.ende, proTag, plan.ereignisse, korrGesamt, tg?.fluss ?? null);
  const simAndere = e.andereLieferantenEinrechnen
    ? sim
    : simuliere(startSaldo, plan.start, plan.ende, proTag + andereGesamtProTag, plan.ereignisse, korrGesamt,
        tagesFluss(roh, plan.start, plan.ende, einnahmenProTag, laufendProTag, andereGesamtProTag, plan.einnahmenKorrektur)?.fluss ?? null);

  const bestellungen: BestellPrognose[] = [];
  for (const b of roh.bestellungen) {
    const info = plan.bestellInfo.get(b.id);
    if (!info) continue;
    // Bei Anzahlung + Rest zählt die knappere der beiden Zahlungen
    const zahlEvs = plan.ereignisse.filter((x) => x.orderId === b.id && x.art === "lieferant" && !x.unterwegs);
    const einfEv = plan.ereignisse.find((x) => x.orderId === b.id && x.art === "einfuhr");
    const saldoNach = zahlEvs.length ? Math.min(...zahlEvs.map((x) => sim.nachEreignis.get(x) ?? startSaldo)) : startSaldo;
    const ampel = zahlEvs.length ? ampelFuer(saldoNach, e.puffer) : "ok";
    const einfSaldo = einfEv ? sim.nachEreignis.get(einfEv) ?? saldoNach : null;
    bestellungen.push({
      orderId: b.id,
      label: b.label,
      status: b.status,
      eta: b.eta,
      zahlDatum: glaettung && zahlEvs.length ? zahlEvs.map((x) => x.datum).sort()[0] : info.zahlDatum,
      sofort: info.sofort,
      termin: info.termin,
      bezahlt: info.usd <= 0.01,
      betragUsd: info.usd,
      betragEur: info.eur,
      saldoNachZahlung: r2(saldoNach),
      ampel,
      fehlbetrag: r2(Math.max(0, (ampel === "luecke" ? 0 : e.puffer) - saldoNach)),
      einfuhr: info.einfuhr && einfSaldo !== null
        ? { ...info.einfuhr, saldoDanach: r2(einfSaldo), ampel: ampelFuer(einfSaldo, e.puffer) }
        : null,
      einfuhrRechnung: b.einfuhrRechnung ?? null,
      einfuhrZahlung: b.einfuhrZahlung ?? null,
      einfuhrVermutung: plan.vermutungen.get(b.id) ?? null,
      teilung: info.teilung,
    });
  }

  const einfuhrAndere: EinfuhrPrognose[] = [];
  for (const b of roh.einfuhrAndere ?? []) {
    if (!plan.einfuhrAndere.has(b.id)) continue;
    const ab = plan.einfuhrAndere.get(b.id) ?? null;
    const ev = ab ? plan.ereignisse.find((x) => x.orderId === b.id && x.art === "einfuhr") : undefined;
    const saldo = ev ? sim.nachEreignis.get(ev) ?? startSaldo : null;
    einfuhrAndere.push({
      orderId: b.id,
      label: b.label,
      lieferant: b.lieferant,
      status: b.status,
      eta: b.eta,
      warenUsd: b.warenUsd,
      geschaetzt: b.geschaetzt,
      einfuhr: ab && saldo !== null ? { ...ab, saldoDanach: r2(saldo), ampel: ampelFuer(saldo, e.puffer) } : null,
      einfuhrRechnung: b.einfuhrRechnung ?? null,
      einfuhrZahlung: b.einfuhrZahlung ?? null,
      einfuhrVermutung: plan.vermutungen.get(b.id) ?? null,
    });
  }

  return {
    start: plan.start,
    fx: plan.fx,
    fxQuelle: plan.fxQuelle,
    einnahmenProTag,
    laufendEinmalig: r2(einmalig),
    einnahmenBereinigung: { roh: normal.roh, aktionImBasis: normal.aktionImBasis, flauteTageImBasis: normal.flauteTageImBasis },
    nachlaufSumme: r2([...korrektur.values()].reduce((s, x) => s + x, 0)),
    nachlaufTage: [...korrektur.entries()].map(([datum, betrag]) => ({ datum, betrag })),
    tagesFluss: tg?.details ?? null,
    laufendProTag,
    andereLieferantenProTag: r2(andereGesamtProTag),
    ustBasis: plan.ustBasis,
    eustAndereMonat: plan.eustAndereMonat,
    ustIstSchnitt: plan.ustIstSchnitt,
    paypal: pp ? { saldo: pp.saldo, stand: pp.stand, abgerufenAm: pp.abgerufenAm, eingerechnet: ppEin } : null,
    startSaldoGesamt: r2(startSaldo),
    nachbestellKgMonat: plan.nachbestellKgMonat,
    tage: sim.tage,
    ereignisse: plan.ereignisse,
    bestellungen,
    einfuhrAndere,
    ebruNachbestellKgMonat: plan.ebruNachbestellKgMonat,
    tiefpunkt: sim.tiefpunkt,
    tiefpunktMitAnderen: simAndere.tiefpunkt,
    hinweise: plan.hinweise,
    glaettung,
    bedarf: plan.bedarf,
    lager: plan.lager,
    ebruNachbestellRechnungen: plan.ebruNachbestellRechnungen,
    vorgemerkt: plan.vorgemerkt,
    heuteAbgleich: abgleich,
    fixMonate: plan.fixMonate,
    // Üblicher Monat = der nächste volle Monat (Stand der Gehaltsänderungen dann)
    fixProTag: r2((-(plan.fixMonate[1] ?? plan.fixMonate[0])?.normal || 0) * 12 / 365),
    gehaltskonto: gehaltskontoBedarf(roh, plan.ereignisse),
  };
}
