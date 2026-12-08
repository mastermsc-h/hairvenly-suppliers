/**
 * SMOKE-TEST: „Seit … geändert“ (src/lib/liquiditaet/vergleich.ts)
 * User 08.12.2026: „Der Chart verändert sich jeden Tag enorm — wie kommt das?“
 * Run:  node scripts/smoke/liquiditaet-vergleich.spec.mjs
 */
import { readFileSync } from "fs";
import path from "path";
import ts from "typescript";

const transpile = (rel) => ts.transpileModule(readFileSync(path.resolve(process.cwd(), rel), "utf8"), { compilerOptions: { module: "ESNext", target: "ES2022" } }).outputText;
const toUrl = (js) => "data:text/javascript;base64," + Buffer.from(js).toString("base64");
const kat = toUrl(transpile("src/lib/bank/kategorien.ts"));
const rech = toUrl(transpile("src/lib/liquiditaet/rechnung.ts").replace('"@/lib/bank/kategorien"', JSON.stringify(kat)));
const V = await import(toUrl(transpile("src/lib/liquiditaet/vergleich.ts").replace('"./rechnung"', JSON.stringify(rech))));

let pass = 0, fail = 0; const fails = [];
const check = (n, a, e) => { const x = JSON.stringify(a), y = JSON.stringify(e); if (x === y) pass++; else { fail++; fails.push(`[X] ${n}: erwartet ${y}, bekam ${x}`); } };

const stand = (o = {}) => ({
  tag: "2026-12-07", start: "2026-12-07", ende: "2027-04-05", startSaldo: 100000, einnahmenProTag: 8000, laufendProTag: -2800,
  tiefpunkt: { datum: "2027-02-23", saldo: -20000 },
  saldo: { "2026-12-07": 100000, "2026-12-08": 95000 },
  ereignisse: [
    { datum: "2026-12-17", betrag: -35000, art: "manuell", label: "Ebru Rate 1/13 · 40.000 $", ratenLieferant: "Ebru (CN + TR)" },
    { datum: "2026-12-10", betrag: -20000, art: "steuer", label: "USt-VA 2026-10 (Soll)", steuer: "ust" },
    { datum: "2026-12-20", betrag: -13000, art: "lieferant", label: "Amanda 29.09.2026", orderId: "a1" },
    { datum: "2026-12-12", betrag: -4000, art: "einfuhr", label: "Einfuhrabgaben Amanda 11.09.2026", orderId: "a2" },
  ],
  eingaben: { fx: 1.08, verbrauchGlatt: 42, verbrauchWellig: 70, lagerGlatt: 300, lagerWellig: 400, lagerErsatz: false },
  ...o,
});
const alt = stand();
const neu = stand({
  tag: "2026-12-08", start: "2026-12-08", startSaldo: 60000, einnahmenProTag: 7900,
  tiefpunkt: { datum: "2027-02-23", saldo: -80000 },
  ereignisse: [
    { datum: "2026-12-31", betrag: -35000, art: "manuell", label: "Ebru Rate 1/12 · 40.000 $", ratenLieferant: "Ebru (CN + TR)" },
    { datum: "2026-12-10", betrag: -22000, art: "steuer", label: "USt-VA 2026-10 (Soll)", steuer: "ust" },
    { datum: "2026-12-27", betrag: -13000, art: "lieferant", label: "Amanda 29.09.2026", orderId: "a1" },
    { datum: "2026-12-15", betrag: -5000, art: "lieferant", label: "Amanda 02.11.2026", orderId: "a3" },
  ],
  eingaben: { fx: 1.07, verbrauchGlatt: 44, verbrauchWellig: 70, lagerGlatt: 300, lagerWellig: 400, lagerErsatz: false },
});
const v = V.vorschauVergleich(alt, neu, [{ datum: "2026-12-07", gruppe: "ebru", name: "Ebru · Juancheng", betrag: -40689 }]);
const t = v.punkte.map((p) => p.text);
const has = (re) => t.some((x) => re.test(x));
check("Tiefpunkt alt/neu", [v.tiefpunkt.alt.saldo, v.tiefpunkt.neu.saldo], [-20000, -80000]);
check("Kontostand gegen Erwartung für gestern Abend (100k)", v.punkte.find((p) => /Kontostand/.test(p.text))?.eur, -40000);
check("Ungeplante Ebru-Zahlung erkannt", has(/Gezahlt 07\.12\.: Ebru · Juancheng 40\.689 € — so nicht geplant/), true);
check("Ø Einnahmen-Änderung mit Monatswirkung", v.punkte.find((p) => /Ø Einnahmen/.test(p.text))?.eur, Math.round(-100 * 365 / 12));
check("Nächste Rate verschoben", has(/Nächste Ebru-Rate 31\.12\. \(vorher 17\.12\.\)/), true);
check("Steuer anderer Betrag", has(/USt-VA 2026-10: −20\.000 € → −22\.000 €/), true);
check("Amanda verschoben", has(/Amanda 29\.09\.2026: 20\.12\. → 27\.12\./), true);
check("Neue Zahlung", has(/Neu: Amanda 02\.11\.2026/), true);
check("Entfallene Zahlung (Einfuhr bezahlt)", v.punkte.find((p) => /Entfällt: Einfuhrabgaben Amanda 11\.09/.test(p.text))?.eur, 4000);
check("Verbrauch-Änderung", has(/Verbrauch glatt .* 42 → 44 kg/), true);
check("Dollarkurs-Änderung", has(/Dollarkurs 1,0800 → 1,0700/), true);
check("Geplante Zahlung wird als geplant erkannt", V.vorschauVergleich(alt, neu, [{ datum: "2026-12-16", gruppe: "ebru", name: "Ebru", betrag: -35500 }]).punkte.some((p) => /war für 17\.12\. geplant/.test(p.text)), true);
check("Gleicher Stand → keine Punkte", V.vorschauVergleich(alt, { ...alt, tag: "2026-12-08", start: "2026-12-08", startSaldo: 95000 }).punkte.filter((p) => !/Kontostand/.test(p.text)).length, 0);

console.log(`liquiditaet-vergleich: ${pass} ok, ${fail} Fehler`);
if (fail) { console.log(fails.join("\n")); process.exit(1); }
