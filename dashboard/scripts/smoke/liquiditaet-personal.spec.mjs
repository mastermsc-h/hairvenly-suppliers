/**
 * SMOKE-TEST: Gehaltsänderungen in der Liquiditätsvorschau (rechnung.ts personalKorrektur)
 * User 16.12.2026: Erhöhung 2.600 → 4.800 brutto ab 01.11., Kündigungen 2.600 (ab 15.12.) und 2.700 (ab 01.01.27).
 * KERN: Kosten = Brutto × AG_FAKTOR; was schon im Basiszeitraum steckt, zählt nicht doppelt.
 * Run:  node scripts/smoke/liquiditaet-personal.spec.mjs
 */
import { readFileSync } from "fs";
import path from "path";
import ts from "typescript";
const transpile = (rel) => ts.transpileModule(readFileSync(path.resolve(process.cwd(), rel), "utf8"), { compilerOptions: { module: "ESNext", target: "ES2022" } }).outputText;
const toUrl = (js) => "data:text/javascript;base64," + Buffer.from(js).toString("base64");
const kat = toUrl(transpile("src/lib/bank/kategorien.ts"));
const L = await import(toUrl(transpile("src/lib/liquiditaet/rechnung.ts").replace('"@/lib/bank/kategorien"', JSON.stringify(kat))));
let pass = 0, fail = 0; const fails = [];
const check = (n, a, e) => { const x = JSON.stringify(a), y = JSON.stringify(e); if (x === y) pass++; else { fail++; fails.push(`[X] ${n}: erwartet ${y}, bekam ${x}`); } };

const roh = {
  heute: "2026-12-16", startSaldo: 100000, saldoStand: "2026-12-15", konten: [], bankSalden: [],
  basis: { monate: ["2026-09", "2026-10", "2026-11"], tage: 91, einnahmen: 91000, laufend: [{ kategorie: "aus_x", summe: -45500 }], andereLieferanten: 0, monatsWerte: [] },
  fxAuto: { kurs: 1.25, datum: "2026-12-01" }, bestellungen: [],
  steuern: { ustHistorie: [], ustErledigtBis: null, eustBezahlt: {}, lstLetzte: [], lstErledigtBis: null, estLetzte: null, gewstLetzte: null, quartaleErledigt: [] },
  nachbestellung: { kgProMonatAuto: 0, kgVerbrauchMonat: null, usdProKgAuto: 0, leadWochen: 6 },
};
const E = { zollSatz: 0, eustSatz: 0, puffer: 0, horizontTage: 60 };
const aend = [
  { ab: "2026-11-01", bruttoMonat: 2200, notiz: "Erhöhung" },
  { ab: "2026-12-15", bruttoMonat: -2600, notiz: "Kündigung A" },
  { ab: "2027-01-01", bruttoMonat: -2700, notiz: "Kündigung B" },
];
const k = L.personalKorrektur(roh, { personalAenderungen: aend }, "2026-12-16", "2027-02-14");
check("Erhöhung ab 01.11.: 30/91 schon im Ø", k.zeilen[0].imBasis, 0.33);
check("Kosten je Monat = Brutto × 1,21", k.zeilen.map((z) => z.kostenMonat), [-2662, 3146, 3267]);
const tag = (d) => Math.round(k.proTag.get(d) * 100) / 100;
// 16.12.: Erhöhungsrest (−2662 × 0,67) + Kündigung A (+3146) → pro Tag (×12/365)
check("Dezember pro Tag", tag("2026-12-20"), Math.round(((-2662 * (61 / 91) + 3146) * 12 / 365) * 100) / 100);
check("Ab Januar alle drei", tag("2027-01-10"), Math.round(((-2662 * (61 / 91) + 3146 + 3267) * 12 / 365) * 100) / 100);
const p0 = L.prognose(roh, E);
const p1 = L.prognose(roh, { ...E, personalAenderungen: aend });
const summe = [...k.proTag.values()].reduce((s, x) => s + x, 0);
check("Kurve am Ende um die Summe besser", Math.round(p1.tage.at(-1).saldo - p0.tage.at(-1).saldo), Math.round(summe));
check("Ergebnis listet die Zeilen", p1.personal.length, 3);
check("Ohne Änderungen: nichts", L.prognose(roh, E).personal.length, 0);
check("Änderung vor dem Basiszeitraum: steckt ganz im Ø", L.personalKorrektur(roh, { personalAenderungen: [{ ab: "2026-05-01", bruttoMonat: 1000, notiz: "" }] }, "2026-12-16", "2027-01-31").proTag.size, 0);
// Lohnsteuer-Schätzung: Median ab 3 Werten — Bonus-Monat zieht nicht hoch (User 18.12.2026)
const lstEv = (werte) => L.prognose({ ...roh, steuern: { ...roh.steuern, lstLetzte: werte, lstErledigtBis: "2026-11" } }, E).ereignisse.find((x) => x.steuer === "lst")?.betrag;
check("LSt: Median bei Ausreißer", lstEv([4216, 4445, 9927]), -4445);
check("LSt: unter 3 Werten weiter Ø", lstEv([4000, 4200]), -4100);
// Geplante Einzelzahlungen (User 18.12.2026)
const gz = [
  { datum: "2026-12-20", betrag: 20000, notiz: "Bonus" },
  { datum: "2027-01-05", betrag: 5000, notiz: "Erstattung", einnahme: true },
  { datum: "2026-12-01", betrag: 999, notiz: "alt" },
  { datum: "2028-01-01", betrag: 777, notiz: "zu spät" },
];
const pg0 = L.prognose(roh, E), pg1 = L.prognose(roh, { ...E, geplanteZahlungen: gz });
const ez = pg1.ereignisse.filter((x) => x.art === "einzel").map((x) => [x.datum, x.betrag, x.label]);
check("Einzelzahlungen: nur im Zeitraum, Vorzeichen", ez, [["2026-12-20", -20000, "Bonus"], ["2027-01-05", 5000, "Erstattung"]]);
check("Einzelzahlungen: Kurve am Ende um −15.000", Math.round(pg1.tage.at(-1).saldo - pg0.tage.at(-1).saldo), -15000);
check("Einzelzahlungen: Vergangenheit mit Hinweis", pg1.hinweise.some((h) => h.includes("„alt“")), true);
check("Einzelzahlungen: keine Lieferantenzahlung", pg1.ereignisse.filter((x) => x.art === "einzel").some((x) => L.istLieferantenZahlung(x)), false);
console.log(`liquiditaet-personal: ${pass} ok, ${fail} Fehler`);
if (fail) { console.log(fails.join("\n")); process.exit(1); }
