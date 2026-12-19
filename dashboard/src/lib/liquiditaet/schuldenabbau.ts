/**
 * Schuldenabbau — „Komme ich jemals aus den Schulden und Steuernachzahlungen raus?“ (User 11.12.2026).
 * Monat für Monat über 3 Jahre: Konto − offene Lieferantenschulden − noch offene Steuernachzahlungen = Netto.
 * Daneben der Lagerwert (verkaufbar, zum Einkaufspreis). Gleiche Rechnung wie die Liquiditätsvorschau.
 * REINE FUNKTIONEN, getestet in scripts/smoke/liquiditaet.spec.mjs.
 */
import { mitDefaults, prognose, type LiqEinstellungen, type LiqRohdaten, type LiqSzenario, type PrognoseErgebnis } from "./rechnung";

export const SCHULDEN_TAGE = 1095; // 3 Jahre

export interface SchuldenMonat {
  monat: string; // YYYY-MM (Stand Monatsende)
  konto: number;
  lieferanten: number;
  steuern: number;
  /** Konto − Lieferantenschulden − offene Steuernachzahlungen. */
  netto: number;
  /** Verkaufbares Lager zum Einkaufspreis (ohne Ladenhüter). */
  lagerwert: number;
}

export interface SchuldenPfad {
  monate: SchuldenMonat[];
  /** Erster Monat, ab dem Netto ≥ 0 bleibt (null = nicht in 3 Jahren). */
  freiAb: string | null;
  heute: SchuldenMonat;
}

const monatsEnde = (m: string) => {
  const [y, mo] = m.split("-").map(Number);
  return new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10);
};
const naechster = (m: string) => {
  const [y, mo] = m.split("-").map(Number);
  return mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, "0")}`;
};

/** Stand über die Zeit aus einer (langen) Prognose. */
export function schuldenPfad(roh: LiqRohdaten, eIn: Partial<LiqEinstellungen>, p: PrognoseErgebnis): SchuldenPfad {
  const e = mitDefaults(eIn);
  const fx = p.fx;
  // Heute offen: Amanda (alle unbezahlten Bestellungen) + Ratenlieferanten (Rechnungen + Ware in Produktion)
  const amandaOffen = roh.bestellungen.reduce((s, b) => s + Math.max(0, b.restUsd), 0) / fx;
  const ratenOffen = (roh.ratenPositionen ?? roh.manuellePositionen ?? []).reduce((s, x) => s + Math.max(0, x.restUsd), 0) / fx;
  const schuld0 = amandaOffen + ratenOffen;
  // Neue Schulden: Ebru-Nachbestellungen ab Rechnung; Amanda-Nachbestellungen werden bei Versand bezahlt (kein Zeitraum dazwischen)
  const neu = p.ebruNachbestellRechnungen.map((x) => ({ datum: x.datum, eur: x.usd / fx }));
  const zahlungen = p.ereignisse.filter((x) => (x.art === "lieferant" || x.art === "manuell") && !x.unterwegs).map((x) => ({ datum: x.datum, eur: -x.betrag }));
  // Steuernachzahlungen (inkl. nachgeforderter Vorauszahlungen) sind offen, bis sie gezahlt werden
  const nachzahlungen = p.ereignisse.filter((x) => x.art === "steuer" && /Nachzahlung|nachgefordert/.test(x.label)).map((x) => ({ datum: x.datum, eur: -x.betrag }));
  const saldo = new Map(p.tage.map((t) => [t.datum, t.saldo]));
  // Lagerwert: verkaufbares Lager je Woche × Einkaufspreis (Dollar → Euro + Zoll)
  const zoll = 1 + e.zollSatz / 100;
  const preisGlatt = ((e.usdProKg ?? roh.nachbestellung.usdProKgAuto) / fx) * zoll;
  const preisWellig = ((e.ebruUsdProKg ?? roh.ebruNachbestellung?.usdProKgAuto ?? 0) / fx) * zoll;
  const lagerAm = (punkte: Array<{ datum: string; kg: number }> | undefined, datum: string) => {
    if (!punkte?.length) return 0;
    let kg = punkte[0].kg;
    for (const pt of punkte) if (pt.datum <= datum) kg = pt.kg;
    return Math.max(0, kg);
  };

  const stand = (datum: string, monat: string): SchuldenMonat => {
    const lieferanten = Math.max(0, schuld0 + neu.filter((x) => x.datum <= datum).reduce((s, x) => s + x.eur, 0) - zahlungen.filter((x) => x.datum <= datum).reduce((s, x) => s + x.eur, 0));
    const steuern = nachzahlungen.filter((x) => x.datum > datum).reduce((s, x) => s + x.eur, 0);
    const konto = saldo.get(datum) ?? p.startSaldoGesamt;
    const lagerwert = lagerAm(p.lager.glatt?.punkte, datum) * preisGlatt + lagerAm(p.lager.wellig?.punkte, datum) * preisWellig;
    const r = (n: number) => Math.round(n);
    return { monat, konto: r(konto), lieferanten: r(lieferanten), steuern: r(steuern), netto: r(konto - lieferanten - steuern), lagerwert: r(lagerwert) };
  };

  const ende = p.tage.at(-1)?.datum ?? p.start;
  const monate: SchuldenMonat[] = [];
  for (let m = p.start.slice(0, 7); monatsEnde(m) <= ende; m = naechster(m)) monate.push(stand(monatsEnde(m), m));
  let freiAb: string | null = null;
  for (let i = monate.length - 1; i >= 0 && monate[i].netto >= 0; i--) freiAb = monate[i].monat;
  return { monate, freiAb, heute: stand(p.start, "heute") };
}

/** Beide Wege: wie eingestellt und „nur das Nötigste“ (Lager auf Ziel-Reichweite abbauen). */
export function schuldenAbbau(roh: LiqRohdaten, e: LiqEinstellungen, sz: LiqSzenario): { geplant: SchuldenPfad; noetigstes: SchuldenPfad } {
  const lang = { ...e, horizontTage: SCHULDEN_TAGE };
  const pG = prognose(roh, lang, sz.glaetten ? { ...sz, nurNoetigstes: false } : null);
  const pN = prognose(roh, lang, { ...sz, nurNoetigstes: true });
  return { geplant: schuldenPfad(roh, lang, pG), noetigstes: schuldenPfad(roh, lang, pN) };
}

