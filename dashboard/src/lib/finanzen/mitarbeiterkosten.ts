// Mitarbeiterkosten-Übersicht für die Finanz-Startseite — aus derselben Rechnung wie /staff/members.
import type { PersonalkostenDaten } from "@/lib/staff/personalkosten-laden";

export interface MitarbeiterkostenMonat {
  monat: string; // YYYY-MM
  netto: number;
  sv: number;
  lohnsteuer: number;
  gesamt: number;
  erstattung: number;
  quelle: "konto" | "lohnabrechnung" | "prognose";
}

export interface Mitarbeiterkosten {
  monate: MitarbeiterkostenMonat[]; // aufsteigend, max. 12
  aktuell: MitarbeiterkostenMonat | null;
  personen: number;
  abteilungen: Array<{ team: string; gesamt: number; personen: number }>;
  jahr: { jahr: number; summe: number; monate: number; erstattung: number };
  schnitt3: number | null; // Ø der letzten 3 vollen Monate
}

const r2 = (n: number) => Math.round(n * 100) / 100;

export function baueMitarbeiterkosten(pk: PersonalkostenDaten): Mitarbeiterkosten {
  const akt = pk.heute.slice(0, 7);
  const fertig = pk.monate.filter((m) => m.monat < akt && m.vollstaendig).sort((a, b) => a.monat.localeCompare(b.monat));
  const zuMonat = (m: { monat: string; netto: number; sv: number; lohnsteuer: number; erstattung: number }, quelle: MitarbeiterkostenMonat["quelle"]): MitarbeiterkostenMonat => ({
    monat: m.monat, netto: r2(m.netto), sv: r2(m.sv), lohnsteuer: r2(m.lohnsteuer), gesamt: r2(m.netto + m.sv + m.lohnsteuer), erstattung: r2(m.erstattung), quelle,
  });
  const reihe = fertig.map((m) => zuMonat(m, "konto"));
  const p = pk.prognose;
  const aktuell = p ? zuMonat({ ...p, erstattung: p.erstattung ?? 0 }, p.ausLohnabrechnung ? "lohnabrechnung" : "prognose") : null;
  if (aktuell) reihe.push(aktuell);
  const monate = reihe.slice(-12);
  const jahr = Number(akt.slice(0, 4));
  const imJahr = reihe.filter((m) => m.monat.startsWith(`${jahr}-`));
  const letzte3 = fertig.slice(-3);
  return {
    monate,
    aktuell,
    personen: p ? p.posten.filter((x) => x.team !== "ohne").length : 0,
    abteilungen: (p?.abteilungen ?? [])
      .map((a) => ({ team: a.team, gesamt: r2(a.gesamt), personen: a.personen.length }))
      .sort((a, b) => b.gesamt - a.gesamt),
    jahr: { jahr, summe: r2(imJahr.reduce((s, m) => s + m.gesamt, 0)), monate: imJahr.length, erstattung: r2(imJahr.reduce((s, m) => s + m.erstattung, 0)) },
    schnitt3: letzte3.length ? r2(letzte3.reduce((s, m) => s + m.netto + m.sv + m.lohnsteuer, 0) / letzte3.length) : null,
  };
}
