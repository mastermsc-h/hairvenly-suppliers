/**
 * SMOKE-TEST: Gehälter, Krankenkassen, Miete als eigene Posten; Gehaltskonto zählt zum Kontostand (rechnung.ts festkostenPlan)
 * User 24.12.2026: „die entsprechenden Positionen im Chart zum realistischen Datum abziehen“; Gehälter nur noch 27.–31.
 * KERN: Ein Übertrag zur Targobank ändert nichts; was gebucht ist, geht kein zweites Mal ab.
 * Run:  node scripts/smoke/liquiditaet-gehaltskonto.spec.mjs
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
const nah = (n, a, e, tol = 5) => { if (Math.abs(a - e) <= tol) pass++; else { fail++; fails.push(`[X] ${n}: erwartet ≈${e}, bekam ${a}`); } };

const targo = (saldo, abgerufenAm = "2026-12-23T16:00:00Z") => [{ iban: "DE21300209005360977267", saldo, stand: "2026-12-23", abgerufenAm }];
const mon = (monat, gehalt, kk, kkAbgang = kk) => ({ monat, gehalt, kk, kkAbgang });
const FK = (o = {}) => ({ monate: [mon("2026-09", 30000, 20000), mon("2026-10", 30000, 20000), mon("2026-11", 30000, 20000)], lohn: [], mieteMonat: 4000, mieteGebucht: [{ monat: "2026-12", betrag: 4000 }], unterwegs: 0, ...o });
const roh = (o = {}) => ({
  heute: "2026-12-23", startSaldo: 80000, saldoStand: "2026-12-23", konten: [], bankSalden: targo(0), festkosten: FK(),
  basis: { monate: ["2026-09", "2026-10", "2026-11"], tage: 91, einnahmen: 182000, laufend: [{ kategorie: "aus_versand", summe: -45500 }], andereLieferanten: 0, monatsWerte: [],
    tagesMuster: { einnahmenWochentag: [0, 36400, 36400, 36400, 36400, 36400, 0].map((summe) => ({ summe, tage: 13 })) } },
  fxAuto: { kurs: 1.25, datum: "2026-12-01" }, bestellungen: [],
  steuern: { ustHistorie: [], ustErledigtBis: null, eustBezahlt: {}, lstLetzte: [], lstErledigtBis: null, estLetzte: null, gewstLetzte: null, quartaleErledigt: [] },
  nachbestellung: { kgProMonatAuto: 0, kgVerbrauchMonat: null, usdProKgAuto: 0, leadWochen: 6 }, ...o,
});
const E = { zollSatz: 0, eustSatz: 0, puffer: 0, horizontTage: 60 };
const fix = (p) => p.ereignisse.filter((x) => x.art === "fix").map((x) => [x.datum, x.fix, x.betrag]);
const am = (p, d) => p.tage.find((t) => t.datum === d).saldo;

// 1) Termine
check("Gehälter Dez. 2026: 27. ist So → 28.", L.fixTermin("gehalt", "2026-12"), "2026-12-28");
const monate = Array.from({ length: 36 }, (_, i) => `${2027 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}`);
check("Gehälter: 3 Jahre lang nie im Folgemonat", monate.every((m) => L.fixTermin("gehalt", m).startsWith(m)), true);
check("Gehälter: ab dem 27., außer es gibt danach keinen Banktag", monate.filter((m) => L.fixTermin("gehalt", m).slice(8) < "27").every((m) => L.fixTermin("gehalt", m) === "2027-02-26"), true);
check("Krankenkassen Dez. 2025 am 23. (wie laut Konto)", L.fixTermin("kk", "2025-12"), "2025-12-23");
check("Krankenkassen Nov. 2026 am 26. (wie laut Konto)", L.fixTermin("kk", "2026-11"), "2026-11-26");
check("Miete Januar: Neujahr → 04.01.", L.fixTermin("miete", "2027-01"), "2027-01-04");

// 2) Posten in der Kurve
const p = L.prognose(roh(), E);
check("Posten bis Mitte Februar", fix(p), [["2026-12-28", "gehalt", -30000], ["2026-12-28", "kk", -20000], ["2027-01-04", "miete", -4000], ["2027-01-27", "gehalt", -30000], ["2027-01-27", "kk", -20000], ["2027-02-01", "miete", -4000]]);
check("Laufend ohne Gehälter, Kassen, Miete", p.laufendProTag, -500);
nah("Umgelegt pro Tag = 54.000 × 12 / 365", p.fixProTag, (-54000 * 12) / 365, 0.01);
nah("Kurve fällt am 28. um beide", am(p, "2026-12-28") - am(p, "2026-12-27"), 2800 - 500 - 50000, 1);

// 3) Übertrag: Startstand enthält beide Konten → Kurve gleich, nur der Bedarf ändert sich
const nach = L.prognose(roh({ bankSalden: targo(30000) }), E);
check("Übertrag ändert die Kurve nicht", JSON.stringify(nach.tage) === JSON.stringify(p.tage), true);
check("Bedarf Gehaltskonto", nach.gehaltskonto.termine.map((t) => [t.datum, t.betrag, t.fehlt]), [["2026-12-28", 50000, 20000], ["2027-01-04", 4000, 4000], ["2027-01-27", 50000, 50000]]);
check("Übertrag unterwegs zählt als Guthaben", L.prognose(roh({ bankSalden: targo(30000), festkosten: FK({ unterwegs: 20000 }) }), E).gehaltskonto.termine[0].fehlt, 0);

// 4) Früh bezahlt → kein zweites Mal
const m4 = FK().monate;
const bez = L.prognose(roh({ startSaldo: 50000, festkosten: FK({ monate: [...m4, mon("2026-12", 30000, 0)] }) }), E);
check("Gehälter schon bezahlt: nur Kassen im Dezember", fix(bez).filter((x) => x[0] < "2027-01").map((x) => x[1]), ["kk"]);
nah("Früh bezahlt: danach gleicher Stand", am(bez, "2026-12-29"), am(p, "2026-12-29"));
const teil = L.prognose(roh({ festkosten: FK({ monate: [...m4, mon("2026-12", 12000, 0)] }) }), E);
check("Teil bezahlt: Rest", fix(teil)[0], ["2026-12-28", "gehalt", -18000]);

// 5) Termin vorbei, aber nicht gebucht → heute; ab Mitte des Folgemonats erledigt
const spaet = { heute: "2027-01-05", saldoStand: "2027-01-05" };
check("Nicht gebucht: bleibt offen (heute)", fix(L.prognose(roh(spaet), E)).filter((x) => x[1] === "gehalt")[0], ["2027-01-05", "gehalt", -30000]);
check("Nach dem 15. gilt der Vormonat als erledigt", fix(L.prognose(roh({ heute: "2027-01-18", saldoStand: "2027-01-18" }), E)).filter((x) => x[1] === "gehalt")[0][0], "2027-01-27");

// 6) Lohnabrechnung schlägt die Schätzung, Nachberechnung (Gutschrift + neue Lastschrift) zählt nur mit Lastschriften
const lohn = L.prognose(roh({ festkosten: FK({ lohn: [{ monat: "2026-12", gehalt: 43631, kk: 28859 }] }) }), E);
check("Dezember laut Lohnabrechnung", fix(lohn).slice(0, 2).map((x) => x[2]), [-43631, -28859]);
check("Dezember exakt, Januar geschätzt", lohn.fixMonate.slice(0, 2).map((m) => m.exakt), [true, false]);

// 7) Termin von Hand
const hand = L.prognose(roh(), { ...E, fixTermine: { "gehalt|2026-12": "2026-12-30" } });
check("Verschoben auf den 30.", hand.ereignisse.filter((x) => x.fix === "gehalt")[0].datum + hand.ereignisse.filter((x) => x.fix === "gehalt")[0].verschoben, "2026-12-30true");

// 8) Ohne Daten vom Gehaltskonto: Posten bleiben, Hinweis statt stiller Lücke
const ohne = L.prognose(roh({ bankSalden: [] }), E);
check("Kein Targobank-Stand: Posten bleiben + Hinweis", [fix(ohne).length, ohne.gehaltskonto, ohne.hinweise.some((h) => h.includes("Targobank"))], [6, null, true]);
check("Alte Rohdaten ohne festkosten: nichts", [L.prognose(roh({ festkosten: null }), E).fixMonate.length, L.prognose(roh({ festkosten: null }), E).fixProTag], [0, 0]);
console.log(`liquiditaet-gehaltskonto: ${pass} ok, ${fail} Fehler`);
if (fail) { console.log(fails.join("\n")); process.exit(1); }
