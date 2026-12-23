/**
 * SMOKE-TEST: heute schon Gebuchtes nicht nochmal schätzen (rechnung.ts heuteAbgleich)
 * User 23.12.2026: Stripe 4.643 € + Nexi 2.412 € waren gebucht, die Vorschau schätzte trotzdem 9.781 € Einnahmen dazu.
 * Run:  node scripts/smoke/liquiditaet-heute.spec.mjs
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

// 23.12.2026 = Mittwoch. Einnahmen 1.000/Tag, nur Mo–Fr; laufend −500/Tag am 23. (Versand) und 5. (Miete)
const roh = (o = {}) => ({
  heute: "2026-12-23", startSaldo: 50000, saldoStand: "2026-12-23", konten: [], bankSalden: [],
  basis: { monate: ["2026-09", "2026-10", "2026-11"], tage: 91, einnahmen: 91000, laufend: [{ kategorie: "aus_versand", summe: -22750 }, { kategorie: "aus_miete", summe: -22750 }], andereLieferanten: 0, monatsWerte: [],
    tagesMuster: { einnahmenWochentag: [0, 18200, 18200, 18200, 18200, 18200, 0].map((summe) => ({ summe, tage: 13 })), laufendTage: [{ kategorie: "aus_versand", tag: 23, summe: -22750 }, { kategorie: "aus_miete", tag: 5, summe: -22750 }] } },
  fxAuto: { kurs: 1.25, datum: "2026-12-01" }, bestellungen: [],
  steuern: { ustHistorie: [], ustErledigtBis: null, eustBezahlt: {}, lstLetzte: [], lstErledigtBis: null, estLetzte: null, gewstLetzte: null, quartaleErledigt: [] },
  nachbestellung: { kgProMonatAuto: 0, kgVerbrauchMonat: null, usdProKgAuto: 0, leadWochen: 6 }, ...o,
});
const E = { zollSatz: 0, eustSatz: 0, puffer: 0, horizontTage: 30 };
const TG = { tagesgenau: true };
const g = (o = {}) => [{ datum: "2026-12-23", einnahmen: 900, laufend: [], eingaengeDurch: false, ...o }];
const tag1 = (r, opt) => L.prognose(r, E, null, opt).tage[0].saldo;
const versand = L.prognose(roh(), E, null, TG).tagesFluss[0].abgaenge[0].betrag;

check("Ohne tagGebucht: unverändert (Schätzung ganz)", tag1(roh(), TG), Math.round((50000 + 1400 + versand) * 100) / 100);
check("Stripe da: keine weiteren Einnahmen, Abgang bleibt", tag1(roh({ tagGebucht: g({ eingaengeDurch: true }) }), TG), Math.round((50000 + versand) * 100) / 100);
check("Nur Nexi da: Rest bis zur Schätzung", tag1(roh({ tagGebucht: g() }), TG), Math.round((50000 + 500 + versand) * 100) / 100);
check("Mehr gebucht als geschätzt: Rest 0, nicht negativ", tag1(roh({ tagGebucht: g({ einnahmen: 9000 }) }), TG), Math.round((50000 + versand) * 100) / 100);
check("Versand schon gebucht: kein zweites Mal", tag1(roh({ tagGebucht: g({ eingaengeDurch: true, laufend: [{ kategorie: "aus_versand", betrag: -20000 }] }) }), TG), 50000);
check("Andere Kategorie gebucht: Versand bleibt geplant", tag1(roh({ tagGebucht: g({ eingaengeDurch: true, laufend: [{ kategorie: "aus_miete", betrag: -20000 }] }) }), TG), Math.round((50000 + versand) * 100) / 100);
check("Ø-Ansicht: Einnahmen da → nur Ø-Abgänge", tag1(roh({ tagGebucht: g({ eingaengeDurch: true }) })), 49500);
check("Ø-Ansicht: 200 € Abgang gebucht → 300 € Rest", tag1(roh({ tagGebucht: g({ eingaengeDurch: true, laufend: [{ kategorie: "aus_miete", betrag: -200 }] }) })), 49700);
const a = L.prognose(roh(), E, null, TG), b = L.prognose(roh({ tagGebucht: g({ eingaengeDurch: true }) }), E, null, TG);
check("Folgetage: nur um den heutigen Betrag verschoben", [...new Set(a.tage.map((t, i) => Math.round(t.saldo - b.tage[i].saldo)))], [1400]);
check("Abgleich im Ergebnis", b.heuteAbgleich.map((h) => [h.datum, h.einnahmenGebucht, h.einnahmenRest, h.korrektur]), [["2026-12-23", 900, 0, -1400]]);
const so = { heute: "2026-12-20", saldoStand: "2026-12-20" };
check("Wochenende: Ø unverändert", tag1(roh({ ...so, tagGebucht: [{ datum: "2026-12-20", einnahmen: 0, laufend: [], eingaengeDurch: true }] })), 50500);
check("Tag vor dem Start wird ignoriert", tag1(roh({ tagGebucht: [{ datum: "2026-12-22", einnahmen: 5, laufend: [], eingaengeDurch: true }] })), 50500);
console.log(`liquiditaet-heute: ${pass} ok, ${fail} Fehler`);
if (fail) { console.log(fails.join("\n")); process.exit(1); }
