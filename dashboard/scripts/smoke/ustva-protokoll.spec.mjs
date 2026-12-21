/**
 * SMOKE-TEST: DATEV-Übermittlungsprotokoll USt-VA lesen + prüfen (src/lib/steuer/ustva-protokoll.ts)
 *
 * KERN-INVARIANTEN:
 *  - Zeitraum, Übermittlungsdatum, alle Kennzahlen (Bemessung ohne Komma, Steuer mit Komma) und Kz. 83
 *    werden gelesen; die Rechenprobe (USt − Vorsteuer = Kz. 83) muss aufgehen.
 *  - Kz. 83 der Titelseite wird nicht doppelt gezählt.
 *  - Salon fehlt, wenn Kz. 81 ≈ nur Shop Deutschland (Anteil Salon < 50 %) → Fehler mit USt-Betrag.
 *  - EUSt kumuliert: Zollrechnung im Vormonat, im Folgemonat gemeldet → kein Doppel-Fehler.
 *  - Formale Fehler: Kz. 61 ohne Erwerb (Sep 2026), Kz. 73 (Jun 2026), verspätete Übermittlung.
 *
 * Run:  node scripts/smoke/ustva-protokoll.spec.mjs
 */
import { readFileSync } from "fs";
import path from "path";
import ts from "typescript";

const js = ts.transpileModule(readFileSync(path.resolve(process.cwd(), "src/lib/steuer/ustva-protokoll.ts"), "utf8"), {
  compilerOptions: { module: "ESNext", target: "ES2022" },
}).outputText;
const P = await import("data:text/javascript;base64," + Buffer.from(js).toString("base64"));
const FX = JSON.parse(readFileSync(path.resolve(process.cwd(), "scripts/smoke/fixtures/ustva-protokolle.json"), "utf8"));

let pass = 0, fail = 0; const fails = [];
function check(name, actual, expected) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a === e) pass++;
  else { fail++; fails.push(`[X] ${name}: erwartet ${e}, bekam ${a}`); }
}

// ── Lesen ──
const jan = P.parseUstvaProtokoll(FX.jan);
check("Jan zeitraum", jan.zeitraum, "2026-01");
check("Jan übermittelt", jan.uebermitteltAm, "2026-03-10");
check("Jan Kz81", jan.kennzahlen["81"], { bemessung: 140648, steuer: 26723.12 });
check("Jan Kz45 nur Bemessung", jan.kennzahlen["45"], { bemessung: 5972 });
check("Jan Kz66", jan.kennzahlen["66"], { steuer: 1695.21 });
check("Jan Ergebnis", jan.ergebnis, 25027.91);
check("Jan Rechenprobe", jan.rechenprobeOk, true);
check("Jan kein Kz62", jan.kennzahlen["62"], undefined);

const okt = P.parseUstvaProtokoll(FX.okt);
check("Okt zeitraum", okt.zeitraum, "2026-10");
check("Okt erfolgte am", okt.uebermitteltAm, "2026-11-17");
check("Okt Ergebnis negativ", okt.ergebnis, -14321.17);
check("Okt Kz62", okt.kennzahlen["62"], { steuer: 40019.46 });
check("Okt Rechenprobe", okt.rechenprobeOk, true);

const jun = P.parseUstvaProtokoll(FX.jun);
check("Jun Kz73", jun.kennzahlen["73"], { bemessung: 2212, steuer: 420.32 });
check("Jun Rechenprobe", jun.rechenprobeOk, true);
const sep = P.parseUstvaProtokoll(FX.sep);
check("Sep Kz61", sep.kennzahlen["61"], { steuer: 2773.42 });
check("Sep Rechenprobe", sep.rechenprobeOk, true);

check("kein Protokoll → null", P.parseUstvaProtokoll("Rechnung Nr. 4711 Kz. 83 100,00"), null);
check("kaputte Werte → Rechenprobe falsch", P.parseUstvaProtokoll(FX.okt.replace("40.019,46", "40.019,40")).rechenprobeOk, false);

// ── Prüfen ──
const basis = { shopDeBrutto: 0, salonBrutto: 0, shopDrittBrutto: 0, eustKonto: 0, eustFehltVorher: 0, konto: null, frist: "2026-12-10", heute: "2026-12-21" };
const arten = (pr) => pr.befunde.map((b) => b.art).sort();

// Oktober echt: Shop DE 149.795 netto, Salon 42.992 netto, EUSt abgebucht ≈ Kz62, Erstattung kam
const pOkt = P.pruefeUstvaProtokoll(okt, { ...basis, shopDeBrutto: 149795 * 1.19, salonBrutto: 42992 * 1.19, eustKonto: 40100, konto: -14321.17 });
check("Okt: nur Salon fehlt", arten(pOkt), ["salon_fehlt"]);
check("Okt: USt fehlt = (Shop+Salon−Kz81)×19 %", pOkt.ustFehlt, Math.round((149795 + 42992 - 148280) * 0.19 * 100) / 100);

// Salon gemeldet → kein Fehler
const mitSalon = P.pruefeUstvaProtokoll(okt, { ...basis, shopDeBrutto: 110000 * 1.19, salonBrutto: 38280 * 1.19, eustKonto: 40019, konto: -14321.17 });
check("Salon gemeldet → keine Befunde", arten(mitSalon), []);

// Sep: Kz61 ohne Erwerb; zu spät nicht (06.11. vor 10.11.)
const pSep = P.pruefeUstvaProtokoll(sep, { ...basis, shopDeBrutto: 143922 * 1.19, eustKonto: 35386.76, konto: -10815, frist: "2026-11-10" });
check("Sep: Kz61-Hinweis", arten(pSep), ["kz61_ohne_erwerb"]);
// Jun: Kz73
const pJun = P.pruefeUstvaProtokoll(jun, { ...basis, shopDeBrutto: 181379 * 1.19, eustKonto: 49682.6, konto: -18114.12, frist: "2026-08-10" });
check("Jun: Kz73-Hinweis", arten(pJun), ["kz73_grundstueck"]);

// EUSt: Jan nichts gemeldet trotz Zollrechnung → Erstattung; Folgemonat holt nach → kein neuer Fehler
const pJan = P.pruefeUstvaProtokoll(jan, { ...basis, shopDeBrutto: 140648 * 1.19, eustKonto: 3500, konto: 25027.91, frist: "2026-03-10" });
check("Jan: EUSt fehlt", arten(pJan).includes("eust_fehlt"), true);
check("Jan: EUSt-Betrag negativ (kommt zurück)", pJan.befunde.find((b) => b.art === "eust_fehlt").betrag, -3500);
check("Jan: kumuliert 3500", pJan.eustFehltKumuliert, 3500);
const nachgeholt = P.pruefeUstvaProtokoll(okt, { ...basis, shopDeBrutto: 148280 * 1.19, eustKonto: 36519.46, eustFehltVorher: 3500, konto: -14321.17 });
check("nachgeholt: kein EUSt-Fehler", arten(nachgeholt).includes("eust_fehlt"), false);
check("nachgeholt: kumuliert 0", nachgeholt.eustFehltKumuliert, 0);

// Verspätet + Konto
const spaet = P.pruefeUstvaProtokoll(okt, { ...basis, shopDeBrutto: 148280 * 1.19, eustKonto: 40019, frist: "2026-11-14", konto: -14000 });
check("verspätet + Konto-Abweichung", arten(spaet), ["konto_abweichung", "verspaetet"]);
const keinKonto = P.pruefeUstvaProtokoll(okt, { ...basis, shopDeBrutto: 148280 * 1.19, eustKonto: 40019, heute: "2026-12-21" });
check("kein Konto nach 3 Wochen", arten(keinKonto), ["konto_fehlt"]);

console.log(fail === 0 ? `ustva-protokoll: PASS: ${pass} ok, 0 Fehler` : `ustva-protokoll: FAIL: ${fail} Fehler\n${fails.join("\n")}`);
process.exit(fail === 0 ? 0 : 1);
