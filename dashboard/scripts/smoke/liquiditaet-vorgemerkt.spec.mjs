/**
 * SMOKE-TEST: Vorgemerkte Bankumsätze in der Liquiditätsvorschau (rechnung.ts, Schritte 0b + 7)
 * User 14.12.2026: „DHL 3.900 € und Lohnsteuer 9.900 € (2 × 10k Bonus) sind vorgemerkt — kannst du die per FinTS anzapfen?“
 *
 * KERN-INVARIANTEN:
 *  - Vormerkung einer Steuer ersetzt die zeitlich nächste Schätzung derselben Steuer (±15 Tage), sonst zählt sie zusätzlich.
 *  - Vorgemerkte Verzoller-Abbuchung ersetzt die Schätzung der Lieferung, nie doppelt.
 *  - Laufende Kosten / Einnahmen / Wareneinkauf zählen nicht extra (stecken im Ø bzw. in Bestellung/Rate).
 * Run:  node scripts/smoke/liquiditaet-vorgemerkt.spec.mjs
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

const roh = (o = {}) => ({
  heute: "2026-12-14", startSaldo: 100000, saldoStand: "2026-12-13", konten: [], bankSalden: [],
  basis: { monate: ["2026-09"], tage: 30, einnahmen: 30000, laufend: [{ kategorie: "aus_x", summe: -15000 }], andereLieferanten: 0, monatsWerte: [] },
  fxAuto: { kurs: 1.25, datum: "2026-12-01" },
  bestellungen: [],
  steuern: { ustHistorie: [], ustErledigtBis: null, eustBezahlt: {}, lstLetzte: [4000], lstErledigtBis: "2026-10", estLetzte: null, gewstLetzte: null, quartaleErledigt: [] },
  nachbestellung: { kgProMonatAuto: 0, kgVerbrauchMonat: null, usdProKgAuto: 0, leadWochen: 6 },
  ...o,
});
const E = { zollSatz: 0, eustSatz: 19, horizontTage: 60, puffer: 0 };
const lst = (p) => p.ereignisse.filter((x) => x.steuer === "lst").map((x) => [x.datum, x.betrag, !!x.vorgemerkt]);

// Ohne Vormerkung: LSt Nov (fällig 10.12., verstrichen → heute) + Dez (10.01.) geschätzt
const p0 = L.prognose(roh(), E);
check("Ohne Vormerkung: LSt-Schätzungen (Nov überfällig → heute)", lst(p0), [["2026-12-14", -4000, false], ["2027-01-11", -4000, false], ["2027-02-10", -4000, false]]);

// LSt 9.900 vorgemerkt am 15.12. → ersetzt die Nov-Schätzung, Jan bleibt
const vmLst = { datum: "2026-12-15", betrag: -9900, name: "Finanzamt Bremen", zweck: "LOHNST NOV.26", kategorie: "st_lohnsteuer" };
const p1 = L.prognose(roh({ vorgemerkt: [vmLst] }), E);
check("LSt-Vormerkung ersetzt nächste Schätzung", lst(p1), [["2026-12-15", -9900, true], ["2027-01-11", -4000, false], ["2027-02-10", -4000, false]]);
check("Info: ersetzt", p1.vorgemerkt.map((v) => v.behandlung), ["ersetzt"]);
check("Kurve: nur 5.900 € mehr Abfluss als vorher (nicht doppelt)", Math.round(p0.tage.at(-1).saldo - p1.tage.at(-1).saldo), 5900);

// Steuer-Vormerkung ohne Schätzung in der Nähe (USt, kein Ø-Modell) → zählt zusätzlich
const vmUst = { datum: "2026-12-16", betrag: -3000, name: "Finanzamt", zweck: "UST NOV.26", kategorie: "st_ust" };
const p2 = L.prognose(roh({ vorgemerkt: [vmUst] }), E);
check("USt-Vormerkung ohne Schätzung: zusätzlich", [p2.vorgemerkt[0].behandlung, p2.ereignisse.filter((x) => x.vorgemerkt).length], ["eingerechnet", 1]);

// Laufende Kosten / Einnahmen / Wareneinkauf: nicht extra (stecken im Ø)
const p3 = L.prognose(roh({ vorgemerkt: [
  { datum: "2026-12-15", betrag: -2500, name: "Vermieter", zweck: "Miete", kategorie: "aus_miete" },
  { datum: "2026-12-15", betrag: 1800, name: "Stripe", zweck: "Auszahlung", kategorie: "ein_shop" },
  { datum: "2026-12-15", betrag: -9000, name: "YW BEAUTY", zweck: "AMANDA", kategorie: "aus_wareneinkauf" },
] }), E);
check("Laufendes/Einnahmen/Ware: keine Zusatzzahlung", p3.ereignisse.filter((x) => x.vorgemerkt).length, 0);
check("… aber gelistet mit Grund", p3.vorgemerkt.map((v) => v.text), ["steht als eigener Posten in der Vorschau", "steckt im Ø Einnahmen", "läuft über die Bestellung / Rate"]);
check("Kurve unverändert", p3.tage.at(-1).saldo, p0.tage.at(-1).saldo);

// DHL vorgemerkt (ohne eingetragene ZIT) gegen verschickte Amanda-Ware: Schätzung raus, echter Betrag rein
const ware = { id: "a", label: "Amanda A", status: "shipped", eta: "2026-12-20", invoiceUsd: 25000, restUsd: 0, importVatEur: null, kg: 20, versandAm: "2026-12-10" };
const ohne = L.prognose(roh({ bestellungen: [ware] }), E);
const geschaetzt = ohne.ereignisse.filter((x) => x.art === "einfuhr").reduce((s, x) => s + x.betrag, 0);
check("Ohne Vormerkung: Einfuhr geschätzt (20k × 19 %)", Math.round(geschaetzt), -3800);
const vmDhl = { datum: "2026-12-15", betrag: -3900, name: "DHL AG", zweck: "/OBO/DHL EXPRESS GERMANY GMBH/INV/ZIT8300001", kategorie: "st_eust" };
const zb = { datum: "2026-12-15", betragEur: 3900, nummern: ["ZIT8300001"], art: "dhl" };
const mit = L.prognose(roh({ bestellungen: [ware], zollBuchungen: [zb], vorgemerkt: [vmDhl] }), E);
check("DHL-Vormerkung: nur noch die echte Zahlung", mit.ereignisse.filter((x) => x.art === "einfuhr").map((x) => [x.datum, x.betrag, !!x.vorgemerkt]), [["2026-12-15", -3900, true]]);
check("DHL-Vormerkung: Info ersetzt", mit.vorgemerkt.map((v) => v.behandlung), ["ersetzt"]);
// Mit eingetragener ZIT-Nummer erledigt einfuhrZahlung (daten.ts) die Schätzung; Info erkennt die Nummer
const mitNr = L.prognose(roh({ bestellungen: [{ ...ware, einfuhrRechnung: "ZIT8300001", einfuhrZahlung: { rechnungen: ["ZIT8300001"], gefunden: ["ZIT8300001"], betragEur: 3900, datum: "2026-12-15", sammel: false } }], vorgemerkt: [vmDhl] }), E);
check("ZIT eingetragen: keine Schätzung, nur Vormerkung", mitNr.ereignisse.filter((x) => x.art === "einfuhr").map((x) => x.betrag), [-3900]);
check("ZIT eingetragen: Info ersetzt", mitNr.vorgemerkt[0].behandlung, "ersetzt");

console.log(`liquiditaet-vorgemerkt: ${pass} ok, ${fail} Fehler`);
if (fail) { console.log(fails.join("\n")); process.exit(1); }
