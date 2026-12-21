/**
 * SMOKE-TEST: DATEV-Lohnabrechnung (src/lib/lohn/datev.ts) + Personalkosten-Prognose mit Lohnabrechnung
 * (src/lib/staff/personalkosten.ts) + Liquidität (src/lib/liquiditaet/rechnung.ts, Mehrbetrag statt Bonus-Plan).
 * KERN-INVARIANTEN: dieselben exakten Zahlen überall (Netto-Summe, Krankenkassen-Summe, Lohnsteuer);
 * Namensabgleich robust (Tippfehler, abgeschnittene Namen), aber nie zwei Personen verwechseln.
 * Echter Fall: Lohnabrechnung Dezember 2026 (20 Personen, 43.630,96 € netto, 28.859,38 € KK, 10.819,27 € LSt).
 * Run:  node scripts/smoke/lohn-datev.spec.mjs
 */
import { readFileSync } from "fs";
import ts from "typescript";
const tr = (p) => ts.transpileModule(readFileSync(p, "utf8"), { compilerOptions: { module: "ESNext", target: "ES2022" } }).outputText;
const url = (code) => "data:text/javascript;base64," + Buffer.from(code).toString("base64");
const datevUrl = url(tr("src/lib/lohn/datev.ts"));
const L = await import(datevUrl);
const P = await import(url(tr("src/lib/staff/personalkosten.ts").replace(/from "@\/lib\/lohn\/datev"/, `from "${datevUrl}"`)));

let pass = 0, fail = 0; const fails = [];
const check = (n, a, e) => { const x = JSON.stringify(a), y = JSON.stringify(e); if (x === y) pass++; else { fail++; fails.push(`[X] ${n}: erwartet ${y}, bekam ${x}`); } };

// ── Parser (gekürzter echter Aufbau von pdftotext -layout) ──
const block = (nr, name, aus, brutto, ea) => `
Abrechnung der Brutto/Netto-Bezüge                                               für Dezember 2026                                                                                       21.12.2026 Blatt: 1
                                                                                                                                   Eintritt               Austritt                Anw. Std.
                                                                                                                                   ${ea}
          *Pers.-Nr. ${nr}*                                                                              80D                       Hinweise zur Abrechnung
                                                                                                                                   - BMG Kammer lfd. Monat:                                                              3.000,00

          ${name}
          Hermannsburg 181
Steuer/Sozialversicherung                                                                                                                                                                                                ${brutto}
Bank        Spk                                                                                         SV-AG-Anteil             Zus. AG-Kosten                        Gesamtkosten                Auszahlungsbetrag
Konto       DE96 2415                                                                                    63570                                                                                        ${aus}
`;
const kasse = (n, betrag) => `
DÜ-Protokoll Beitragsnachweis             Dezember 2026
KK-Nr. 001                        ${n}                KK-Betriebs-Nr.:       20012084
z u        z a h l e n d e r        B e t r a g / G u t h a b e n :                        ${betrag}
`;
const text = block("00001", "Thu Thao Ta", "2.000,25", "3.020,21", "150725") + block("00003", "Tanja Darcin", "1.876,08", "2.700,00", "150725 311226") +
  block("00005", "Mustafa Can", "8.408,43", "14.896,00", "150725") +
  kasse("AOK Bremen/Bremerhaven", "11.631,97") + kasse("EK Barmer Ersatzkasse", "7.314,43") +
  "\nG e s a m t b e t r a g :                               Kz. 83                          10.819,27\n";
const r = L.parseDatevLohn(text);
check("Monat", r.monat, "2026-12");
check("Personen + Auszahlung", r.personen.map((p) => [p.name, p.auszahlung]), [["Thu Thao Ta", 2000.25], ["Tanja Darcin", 1876.08], ["Mustafa Can", 8408.43]]);
check("Austritt", r.personen.map((p) => p.austritt), [null, "2026-12-31", null]);
check("Brutto", r.personen[2].brutto, 14896);
check("Summen", [r.netto_summe, r.kk_summe, r.lohnsteuer], [12284.76, 18946.4, 10819.27]);
let fehler = ""; try { L.parseDatevLohn("irgendwas"); } catch (e) { fehler = e.message; }
check("Kein DATEV → Fehler", fehler.startsWith("Keine DATEV"), true);

// ── Namen ──
check("Tippfehler BLASZYK ↔ Blayszyk", L.namePasst("fabienne blaszyk", "Fabienne Blayszyk"), true);
check("abgeschnitten OENC ↔ Öncü", L.namePasst("yasmin yonca oenc", "Yasmin Yonca Öncü"), true);
check("nur Vorname (Mitarbeiterliste)", L.namePasst("Mehmet", "Mehmet Cakmak"), true);
check("gleicher Nachname, anderer Vorname → nein", L.namePasst("sehmus can", "Mustafa Can"), false);
check("anderer Nachname → nein", L.namePasst("mustafa yilmaz", "Mustafa Can"), false);

// ── Personalkosten-Prognose mit Lohnabrechnung ──
const monat = (m, posten, sv = 20000, lst = 4400) => ({ monat: m, netto: posten.reduce((s, p) => s + p.betrag, 0), sv, lohnsteuer: lst, gesamt: 0, targobank: 0, sparkasse: lst, vollstaendig: true, abteilungen: [], ohneZuordnung: [], posten, erstattung: 0, erstattungen: [], nachErstattung: 0 });
const po = (key, betrag, team = "salon", aktiv = true) => ({ key, team, aktiv, betrag });
const monate = [monat("2026-11", [po("Mustafa", 8632.43, "management"), po("Tanja Darcin", 1876.08, "salon", false), po("EGYM Wellpass GmbH", 351.05, "ohne")]),
                monat("2026-10", [po("Mustafa", 1778.3, "management"), po("Tanja Darcin", 1876.08, "salon", false), po("EGYM Wellpass GmbH", 351.05, "ohne")])];
const mitglieder = [{ name: "Mustafa", team: "management", active: true }, { name: "Tanja Darcin", team: "salon", active: false }, { name: "Thu Thao Ta", team: "marketing", active: true }];
const ohne = P.prognose(monate, "2026-12", { abrechnung: null, mitglieder });
check("Ohne Lohnabr.: Median, Inaktive raus", [ohne.ausLohnabrechnung, ohne.netto], [false, r2(5205.365 + 351.05)]);
const mit = P.prognose(monate, "2026-12", { abrechnung: r, mitglieder });
check("Mit Lohnabr.: exakt + EGYM", [mit.ausLohnabrechnung, mit.netto, mit.sv, mit.lohnsteuer], [true, r2(12284.76 + 351.05), 18946.4, 10819.27]);
check("Mit Lohnabr.: Teams aus Mitarbeiterliste", mit.abteilungen.map((a) => [a.team, a.personen]).sort(), [["management", ["Mustafa"]], ["marketing", ["Thu Thao Ta"]], ["ohne", []], ["salon", ["Tanja Darcin"]]].sort());
check("Lohnabr. anderer Monat → ignoriert", P.prognose(monate, "2027-01", { abrechnung: r, mitglieder }).ausLohnabrechnung, false);
// ── Lohnsteuer in einer Sammel-Abbuchung des Finanzamts (Mai 2026: LSt April + GewSt + USt, Kategorie st_ust) ──
{
  const tx = (d, amount, kategorie, purpose, steuer_split = null) => ({ booking_date: d, amount, kategorie, counterparty_name: null, purpose, account_iban: "DE00", steuer_split });
  const m = P.berechnePersonalkosten([
    tx("2026-04-15", -3106.7, "st_lohnsteuer", "LOHNST MRZ.26", [{ art: "lst_anmeldung", jahr: 2026, betrag: 3106.7, zeitraum: "2026-03" }]),
    tx("2026-05-15", -36303.71, "st_ust", "LOHNST APR.26 GEW.ST UMS.ST", [{ art: "lst_anmeldung", jahr: 2026, betrag: 3156.86, zeitraum: "2026-04" }, { art: "gewst_vz", jahr: 2026, betrag: 1025, zeitraum: "Q2 2026" }, { art: "ust_va", jahr: 2026, betrag: 32121.85, zeitraum: "2026-03" }]),
  ], []);
  const apr = m.find((x) => x.monat === "2026-04");
  check("Sammel-Abbuchung: nur LSt-Anteil, April vollständig", [apr?.lohnsteuer, apr?.vollstaendig], [3156.86, true]);
}
function r2(n) { return Math.round(n * 100) / 100; }

if (fail) { console.error(fails.join("\n")); console.error(`\nFAIL: ${fail} / ${pass + fail}`); process.exit(1); }
console.log(`lohn-datev: PASS: ${pass} ok, 0 Fehler`);
