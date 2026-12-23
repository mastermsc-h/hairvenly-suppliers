/**
 * SMOKE-TEST: Übertrag aufs Gehaltskonto nicht doppelt zählen (rechnung.ts gehaltVoraus)
 * User 23.12.2026: 30.000 € zur Targobank überwiesen → Kurve fiel um 30.000 €, die geplanten Überträge blieben voll drin.
 * KERN: Ein Übertrag (und das Bezahlen der Gehälter danach) verschiebt nur den Tag, nicht den Stand am Ende.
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

// Überträge ~60.000/Monat: 45.000 am 29., 15.000 am 5. Einnahmen 0-neutral (3.000/Tag Mo–Fr verteilt)
const M = 91 / (365 / 12);
const U = 60000 * M;
const targo = (saldo, abgerufenAm = "2026-12-23T16:00:00Z") => [{ iban: "DE21300209005360977267", saldo, stand: "2026-12-23", abgerufenAm }];
const roh = (o = {}) => ({
  heute: "2026-12-23", startSaldo: 80000, saldoStand: "2026-12-23", konten: [], bankSalden: targo(0), gehaltskontoAbgaenge: [],
  basis: { monate: ["2026-09", "2026-10", "2026-11"], tage: 91, einnahmen: 182000, laufend: [{ kategorie: "umbuchung_gehalt", summe: -U }], andereLieferanten: 0, monatsWerte: [],
    gehaltskonto: { eingang: U, ausgaben: [{ kategorie: "aus_personal", summe: -U }] },
    tagesMuster: { einnahmenWochentag: [0, 36400, 36400, 36400, 36400, 36400, 0].map((summe) => ({ summe, tage: 13 })), laufendTage: [{ kategorie: "umbuchung_gehalt", tag: 29, summe: -45000 * M }, { kategorie: "umbuchung_gehalt", tag: 5, summe: -15000 * M }] } },
  fxAuto: { kurs: 1.25, datum: "2026-12-01" }, bestellungen: [],
  steuern: { ustHistorie: [], ustErledigtBis: null, eustBezahlt: {}, lstLetzte: [], lstErledigtBis: null, estLetzte: null, gewstLetzte: null, quartaleErledigt: [] },
  nachbestellung: { kgProMonatAuto: 0, kgVerbrauchMonat: null, usdProKgAuto: 0, leadWochen: 6 }, ...o,
});
const E = { zollSatz: 0, eustSatz: 0, puffer: 0, horizontTage: 60 };
const TG = { tagesgenau: true };
const am = (p, d) => p.tage.find((t) => t.datum === d).saldo;
const uebertragAm = (p, d) => p.tagesFluss.find((t) => t.datum === d).abgaenge.find((a) => a.kategorie === "umbuchung_gehalt")?.betrag ?? 0;

// 1) Vorher (Targobank leer) gegen nachher (30.000 rübergeschoben)
const vor = L.prognose(roh(), E, null, TG);
const nach = L.prognose(roh({ startSaldo: 50000, bankSalden: targo(30000), tagGebucht: [{ datum: "2026-12-23", einnahmen: 0, laufend: [{ kategorie: "umbuchung_gehalt", betrag: -30000 }], eingaengeDurch: false }] }), E, null, TG);
nah("Vor dem 29.: 30.000 tiefer (Geld ist weg)", am(vor, "2026-12-28") - am(nach, "2026-12-28"), 30000);
nah("Ab dem 29.: gleicher Stand wie ohne Übertrag", am(vor, "2026-12-29") - am(nach, "2026-12-29"), 0);
nah("Am Ende gleich", am(vor, vor.tage.at(-1).datum) - am(nach, vor.tage.at(-1).datum), 0);
nah("Rest-Übertrag am 29. = 15.000", uebertragAm(nach, "2026-12-29"), -15000);
nah("Info: gekürzt", nach.gehaltVoraus.gekuerzt, 30000);
check("Info: nächster Übertrag am 29.", nach.gehaltVoraus.naechster.datum, "2026-12-29");

// 2) Gehälter am 24. früher bezahlt: Guthaben sinkt, Kürzung bleibt
const h24 = { heute: "2026-12-24", saldoStand: "2026-12-24" };
const bez = L.prognose(roh({ ...h24, startSaldo: 50000, bankSalden: targo(2000, "2026-12-24T10:00:00Z"), gehaltskontoAbgaenge: [{ datum: "2026-12-24", betrag: -28000 }] }), E, null, TG);
nah("Früh bezahlt: weiter nur 15.000 am 29.", uebertragAm(bez, "2026-12-29"), -15000);
nah("Info: schon bezahlt", bez.gehaltVoraus.bezahltVoraus, 28000);
check("Abbuchungen aus dem vorigen Lauf zählen nicht", L.prognose(roh({ gehaltskontoAbgaenge: [{ datum: "2026-12-15", betrag: -28000 }] }), E, null, TG).gehaltVoraus, null);

// 3) Alles nach Muster bezahlt: am 30. bleibt der 5. voll geplant
const n30 = L.prognose(roh({ heute: "2026-12-30", saldoStand: "2026-12-30", bankSalden: targo(0, "2026-12-30T10:00:00Z"), gehaltskontoAbgaenge: [{ datum: "2026-12-29", betrag: -45000 }] }), E, null, TG);
nah("Nach Muster bezahlt: 05.01. unverändert", uebertragAm(n30, "2027-01-05"), -15000);

// 4) Lohnabrechnung mit Mehrbetrag: vorbei + bezahlt → kürzt den nächsten Lauf nicht
const lohn = { lohnabrechnungen: [{ monat: "2026-12", netto_summe: 45000, kk_summe: 30000 }] };
const mehr = 75000 - (U / 91) * 31;
const l30 = L.prognose(roh({ ...lohn, heute: "2026-12-31", saldoStand: "2026-12-31", bankSalden: targo(0, "2026-12-31T10:00:00Z"), gehaltskontoAbgaenge: [{ datum: "2026-12-29", betrag: -45000 - mehr }] }), E, null, TG);
nah("Bonus-Mehrbetrag bezahlt: 05.01. bleibt voll", uebertragAm(l30, "2027-01-05"), -15000);
const l24 = L.prognose(roh({ ...lohn, ...h24, bankSalden: targo(0, "2026-12-24T10:00:00Z"), gehaltskontoAbgaenge: [{ datum: "2026-12-24", betrag: -45000 - mehr }] }), E, null, TG);
nah("Alles inkl. Bonus schon bezahlt: bis 05.01. bleiben genau 15.000 (Kurve gesamt)", am(l24, "2027-01-05") - 80000 - l24.tagesFluss.filter((t) => t.datum <= "2027-01-05").reduce((s, t) => s + t.einnahmen, 0), -15000);

const l23 = L.prognose(roh({ ...lohn, bankSalden: targo(30000) }), E, null, TG);
nah("Nächster Übertrag enthält den Mehrbetrag am selben Tag", l23.gehaltVoraus.naechster.betrag, -15000 - mehr);

// 5) Mehr drüben als in diesem Lauf nötig → kürzt den nächsten weiter, nie ins Plus
const viel = L.prognose(roh({ bankSalden: targo(70000) }), E, null, TG);
check("Viel Guthaben: 29. und 05. ohne Übertrag", [uebertragAm(viel, "2026-12-29"), uebertragAm(viel, "2027-01-05")], [0, 0]);
nah("Viel Guthaben: Rest kürzt den 29.01.", uebertragAm(viel, "2027-01-29"), -35000);

// 6) Ø-Ansicht: gleicher Stand am Ende des Laufs, wenn wirklich Geld drüben liegt
const oVor = L.prognose(roh(), E), oNach = L.prognose(roh({ startSaldo: 35000, bankSalden: targo(45000) }), E);
nah("Ø: ab 16.01. nur um das zu wenig Gerechnete auseinander", am(oNach, "2027-01-16") - am(oVor, "2027-01-16"), -45000 + (60000 / (365 / 12)) * 25 - 15000, 20);
check("Ø: Entlastung nie über dem Guthaben", oNach.gehaltVoraus.proTag.reduce((s, x) => s + x.betrag, 0) <= 45001, true);
check("Ø ohne Guthaben: unverändert", oVor.gehaltVoraus, null);

// 7) Schutz: veralteter Stand / kein Gehaltskonto / Kategorie ausgeblendet → wie bisher
check("Stand älter als 2 Tage: nicht verrechnet", L.prognose(roh({ bankSalden: targo(30000, "2026-12-19T10:00:00Z") }), E, null, TG).gehaltVoraus, null);
check("Kein Gehaltskonto", L.prognose(roh({ bankSalden: [] }), E, null, TG).gehaltVoraus, null);
check("Überträge ausgeblendet", L.prognose(roh({ bankSalden: targo(30000) }), { ...E, ausgeblendeteKategorien: ["umbuchung_gehalt"] }, null, TG).gehaltVoraus, null);
check("Kurve = Start + Fluss (tagesgenau, keine doppelte Korrektur)", Math.round(nach.tage[6].saldo), Math.round(50000 + nach.tagesFluss.slice(0, 7).reduce((s, f) => s + f.einnahmen + f.abgaenge.reduce((a, x) => a + x.betrag, 0), 0)));
// 8) Montag: Abgänge vom Wochenende davor kommen heute
const mo = L.prognose(roh({ heute: "2027-03-01", saldoStand: "2027-02-28", bankSalden: [] , basis: { ...roh().basis, tagesMuster: { ...roh().basis.tagesMuster, laufendTage: [{ kategorie: "umbuchung_gehalt", tag: 28, summe: -U }] } } }), E, null, TG);
nah("Montag 01.03.: fällig vom Sonntag 28.02.", uebertragAm(mo, "2027-03-01"), -60000);
console.log(`liquiditaet-gehaltskonto: ${pass} ok, ${fail} Fehler`);
if (fail) { console.log(fails.join("\n")); process.exit(1); }
