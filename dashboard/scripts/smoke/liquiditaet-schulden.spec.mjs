/**
 * SMOKE-TEST: Schuldenabbau (src/lib/liquiditaet/schuldenabbau.ts)
 * User 11.12.2026: „Komme ich jemals aus den Schulden und Steuernachzahlungen raus?“
 * Run:  node scripts/smoke/liquiditaet-schulden.spec.mjs
 */
import { readFileSync } from "fs";
import path from "path";
import ts from "typescript";

const transpile = (rel) => ts.transpileModule(readFileSync(path.resolve(process.cwd(), rel), "utf8"), { compilerOptions: { module: "ESNext", target: "ES2022" } }).outputText;
const toUrl = (js) => "data:text/javascript;base64," + Buffer.from(js).toString("base64");
const kat = toUrl(transpile("src/lib/bank/kategorien.ts"));
const rech = toUrl(transpile("src/lib/liquiditaet/rechnung.ts").replace('"@/lib/bank/kategorien"', JSON.stringify(kat)));
const S = await import(toUrl(transpile("src/lib/liquiditaet/schuldenabbau.ts").replace('"./rechnung"', JSON.stringify(rech))));
const L = await import(rech);

let pass = 0, fail = 0; const fails = [];
const check = (n, a, e) => { const x = JSON.stringify(a), y = JSON.stringify(e); if (x === y) pass++; else { fail++; fails.push(`[X] ${n}: erwartet ${y}, bekam ${x}`); } };

const roh = (o = {}) => ({
  heute: "2026-12-11", startSaldo: 100000, saldoStand: "2026-12-10", konten: [], bankSalden: [],
  basis: { monate: ["2026-09"], tage: 30, einnahmen: 30000, laufend: [{ kategorie: "aus_x", summe: -15000 }], andereLieferanten: 0, monatsWerte: [] },
  fxAuto: { kurs: 1.25, datum: "2026-12-01" },
  bestellungen: [{ id: "a", label: "Amanda A", status: "in_production", eta: "2027-01-20", invoiceUsd: 50000, restUsd: 50000, importVatEur: null, kg: 40 }],
  ratenPositionen: [{ id: "e", label: "EHL1", lieferant: "Ebru (CN + TR)", datum: "2026-11-01", restUsd: 25000 }],
  letzteZahlung: { "Ebru (CN + TR)": "2026-12-01" },
  steuern: { ustHistorie: [], ustErledigtBis: null, eustBezahlt: {}, lstLetzte: [], lstErledigtBis: null, estLetzte: null, gewstLetzte: null, quartaleErledigt: [] },
  nachbestellung: { kgProMonatAuto: 0, kgVerbrauchMonat: null, usdProKgAuto: 0, leadWochen: 6 },
  ...o,
});
const E = { zollSatz: 0, eustSatz: 0, puffer: 0, steuerNachzahlungen: [{ aktiv: true, jahr: 2025, datum: "2027-06-30", estEur: 60000, gewstEur: 0, vzAnpassen: false }] };
const r = roh();
const p = L.prognose(r, { ...E, horizontTage: S.SCHULDEN_TAGE });
const pf = S.schuldenPfad(r, { ...E, horizontTage: S.SCHULDEN_TAGE }, p);
check("Heute: Lieferanten = Amanda 40k + Ebru 20k (fx 1,25)", pf.heute.lieferanten, 60000);
check("Heute: offene Steuernachzahlung 60k", pf.heute.steuern, 60000);
check("Heute: Netto = Konto − Schulden − Steuern", pf.heute.netto, pf.heute.konto - 120000);
const feb = pf.monate.find((m) => m.monat === "2027-02");
check("Nach Zahlung Amanda + Ebru-Rate: Lieferanten 0", feb.lieferanten, 0);
const jul = pf.monate.find((m) => m.monat === "2027-07");
check("Nach der Nachzahlung: keine offene Steuer mehr", jul.steuern, 0);
check("Netto bleibt über die Zeit gleich, wenn nur Schulden bezahlt werden (+500 €/Tag)", jul.netto - pf.heute.netto > 0, true);
check("Frei ab = erster Monat mit Netto ≥ 0 dauerhaft", pf.freiAb !== null && pf.monate.filter((m) => m.monat >= pf.freiAb).every((m) => m.netto >= 0), true);
check("3 Jahre Monate", pf.monate.length >= 35, true);
const tief = S.schuldenPfad(roh({ startSaldo: 0, bestellungen: [], ratenPositionen: [] }), { ...E, horizontTage: S.SCHULDEN_TAGE }, L.prognose(roh({ startSaldo: 0, bestellungen: [], ratenPositionen: [] }), { ...E, horizontTage: S.SCHULDEN_TAGE }));
check("Ohne Schulden, nur Steuer: frei, sobald Konto die Steuer deckt (60k / 500 € ≈ 4 Monate)", tief.freiAb, "2027-04");

console.log(`liquiditaet-schulden: ${pass} ok, ${fail} Fehler`);
if (fail) { console.log(fails.join("\n")); process.exit(1); }
