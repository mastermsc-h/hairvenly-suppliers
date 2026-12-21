/**
 * DATEV-Lohnabrechnung (PDF vom Steuerbüro, „Hairvenly Lohn MM YYYY AG“) → exakte Monatszahlen.
 * Arbeitet auf dem Text von `pdftotext -layout` (rein funktional, keine Imports — Smoke-Test:
 * scripts/smoke/lohn-datev.spec.mjs). Import: scripts/lohn-import.mjs.
 *
 * Liest je Person den Auszahlungsbetrag (= Überweisung vom Gehaltskonto), Brutto und Austritt,
 * je Krankenkasse den Beitragsnachweis (= Lastschrift am drittletzten Bankarbeitstag) und den
 * Gesamtbetrag der Lohnsteuer-Anmeldung (= Abbuchung Finanzamt am 10. des Folgemonats).
 */

export type LohnPerson = { name: string; auszahlung: number; brutto: number | null; austritt: string | null; eintritt: string | null };
export type LohnKasse = { kasse: string; betrag: number };
export type Lohnabrechnung = {
  monat: string; // YYYY-MM
  personen: LohnPerson[];
  kassen: LohnKasse[];
  lohnsteuer: number | null; // Gesamtbetrag Lohnsteuer-Anmeldung (Kz. 83)
  netto_summe: number;
  kk_summe: number;
};

const MONATE: Record<string, number> = { januar: 1, februar: 2, märz: 3, maerz: 3, april: 4, mai: 5, juni: 6, juli: 7, august: 8, september: 9, oktober: 10, november: 11, dezember: 12 };
const zahl = (s: string) => {
  const neg = s.trim().endsWith("-");
  const n = Number(s.replace(/-$/, "").replace(/\./g, "").replace(",", "."));
  return neg ? -n : n;
};
const r2 = (n: number) => Math.round(n * 100) / 100;
/** „150725“ → 2025-07-15 */
const datum6 = (s: string | undefined) => (s && /^\d{6}$/.test(s) ? `20${s.slice(4, 6)}-${s.slice(2, 4)}-${s.slice(0, 2)}` : null);

export function parseDatevLohn(text: string): Lohnabrechnung {
  const m = /Abrechnung der Brutto\/Netto-Bez(?:ü|ue)ge\s+f(?:ü|ue)r\s+([A-Za-zäÄ]+)\s+(\d{4})/.exec(text);
  if (!m || !MONATE[m[1].toLowerCase()]) throw new Error("Keine DATEV-Lohnabrechnung erkannt (Monat fehlt).");
  const monat = `${m[2]}-${String(MONATE[m[1].toLowerCase()]).padStart(2, "0")}`;

  const personen: LohnPerson[] = [];
  for (const block of text.split(/Abrechnung der Brutto\/Netto-Bez(?:ü|ue)ge/).slice(1)) {
    const aus = /Auszahlungsbetrag\s*\n[^\n]*?([\d.]+,\d\d-?)\s*\n/.exec(block);
    if (!aus) continue;
    const zeilen = block.split("\n");
    let name = "";
    const i = zeilen.findIndex((z) => z.includes("*Pers.-Nr."));
    for (const z of zeilen.slice(i + 1, i + 9)) {
      const t = /^\s{6,14}(\S.*?)(?:\s{3,}|$)/.exec(z)?.[1]?.trim() ?? "";
      if (t && !t.startsWith("-") && !/BMG|Sachzuw|Hinweise/.test(t)) { name = t; break; }
    }
    const ea = zeilen.findIndex((z) => /Eintritt\s+Austritt/.test(z));
    const [ein, austr] = ea >= 0 ? (zeilen[ea + 1].trim().split(/\s+/).filter((x) => /^\d{6}$/.test(x))) : [];
    const brutto = /Steuer\/Sozialversicherung\s+([\d.]+,\d\d)/.exec(block)?.[1];
    if (name) personen.push({ name, auszahlung: zahl(aus[1]), brutto: brutto ? zahl(brutto) : null, eintritt: datum6(ein), austritt: datum6(austr) });
  }

  const kassen: LohnKasse[] = [];
  for (const p of text.split("DÜ-Protokoll Beitragsnachweis").slice(1)) {
    const kasse = /KK-Nr\.\s*\d+\s+(.+?)\s{2,}/.exec(p)?.[1]?.trim();
    const betrag = /z\s*u\s+z\s*a\s*h\s*l\s*e\s*n\s*d\s*e\s*r[^\n]*?([\d.]+,\d\d-?)/.exec(p)?.[1];
    if (kasse && betrag) kassen.push({ kasse, betrag: zahl(betrag) });
  }
  const lst = /G\s*e\s*s\s*a\s*m\s*t\s*b\s*e\s*t\s*r\s*a\s*g\s*:\s*Kz\.\s*83\s+([\d.]+,\d\d-?)/.exec(text)?.[1];

  if (!personen.length) throw new Error("Keine Auszahlungsbeträge gefunden.");
  return {
    monat,
    personen,
    kassen,
    lohnsteuer: lst ? zahl(lst) : null,
    netto_summe: r2(personen.reduce((s, x) => s + x.auszahlung, 0)),
    kk_summe: r2(kassen.reduce((s, x) => s + x.betrag, 0)),
  };
}

/** Namen vergleichbar machen (Umlaute, Groß/Klein). */
export function nameTokens(s: string): string[] {
  return s.toLowerCase().replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue").replace(/ß/g, "ss")
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter(Boolean);
}
function abstand(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++)
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}
/**
 * Passt ein (kurzer) Name aus Überweisung/Mitarbeiterliste zu einem Namen der Lohnabrechnung?
 * Vorname muss gleich sein; jeder weitere Teil muss vorkommen oder fast gleich sein
 * („BLASZYK“ ↔ „Blayszyk“, abgeschnittenes „OENC“ ↔ „Öncü“).
 */
export function namePasst(kurz: string, lohnName: string): boolean {
  const a = nameTokens(kurz), b = nameTokens(lohnName);
  if (!a.length || !b.length || a[0] !== b[0]) return false;
  return a.slice(1).every((t) => b.some((x) => x === t || (t.length >= 4 && x.startsWith(t)) || (t.length >= 5 && abstand(t, x) <= 2)));
}
