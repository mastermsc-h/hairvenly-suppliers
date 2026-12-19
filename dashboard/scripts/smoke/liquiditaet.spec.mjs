/**
 * SMOKE-TEST: Liquiditätsvorschau (src/lib/liquiditaet/rechnung.ts)
 *
 * KERN-INVARIANTEN:
 *  - Kontostand nur aus "Information zur Abrechnung Kontostand am …" (nicht aus dem
 *    "Rechnungsabschluss", der die Entgelte des Folgetags schon enthält).
 *  - Zahlungen laufen in Datumsreihenfolge; die Ampel einer Bestellung berücksichtigt
 *    alle vorher fälligen Zahlungen.
 *  - EUSt einer Ankunft verringert die USt-VA desselben Monats (Vorsteuer).
 *
 * Run:  node scripts/smoke/liquiditaet.spec.mjs
 */
import { readFileSync } from "fs";
import path from "path";
import ts from "typescript";

function transpile(rel) {
  return ts.transpileModule(readFileSync(path.resolve(process.cwd(), rel), "utf8"), {
    compilerOptions: { module: "ESNext", target: "ES2022" },
  }).outputText;
}
const toUrl = (js) => "data:text/javascript;base64," + Buffer.from(js).toString("base64");
const kategorienUrl = toUrl(transpile("src/lib/bank/kategorien.ts"));
const L = await import(toUrl(transpile("src/lib/liquiditaet/rechnung.ts").replace('"@/lib/bank/kategorien"', JSON.stringify(kategorienUrl))));

let pass = 0, fail = 0; const fails = [];
function check(name, actual, expected) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a === e) pass++;
  else { fail++; fails.push(`[X] ${name}: erwartet ${e}, bekam ${a}`); }
}

// ── Kontoauszug-Texte (echte Sparkassen-Zwecke) ─────────────────────────────
check("Kontostand Abschluss (zusammengeklebt)",
  L.parseKontostand("Abrechnung 30.09.2026Information zur AbrechnungKontostand am 30.09.202698.449,21 + --------------Abrechnungszeitraum"),
  { am: "2026-09-30", betrag: 98449.21 });
check("Kontostand kleines Konto",
  L.parseKontostand("Abrechnung 30.09.2026Information zur AbrechnungKontostand am 30.09.20262.797,12 +--------------"),
  { am: "2026-09-30", betrag: 2797.12 });
check("Kontostand negativ",
  L.parseKontostand("Information zur AbrechnungKontostand am 31.10.20261.234,56 -"),
  { am: "2026-10-31", betrag: -1234.56 });
check("Rechnungsabschluss wird NICHT genommen",
  L.parseKontostand("Kontostand/Rechnungsabschluss am 30.09.2026 98.400,46+Rechnungsnummer"), null);
check("FX-Kurs", L.parseFxKurs("FXP/260909735471BIC DHBKHKHHXXXUSD30000,00 1,15950INVOICE NO AMANDAGRM"), 1.1595);
check("FX-Kurs kleiner Betrag", L.parseFxKurs("FXP/261008746325BIC DHBKHKHHXXXUSD1290,00 1,11290INVOICE"), 1.1129);
check("FX-Kurs fehlt", L.parseFxKurs("Rechnungsnr. 2026/1758"), null);

// ── Prognose ────────────────────────────────────────────────────────────────
const roh = (o = {}) => ({
  heute: "2026-10-18",
  startSaldo: 100000,
  saldoStand: "2026-10-16",
  konten: [],
  bankSalden: [],
  basis: { monate: ["2026-09"], tage: 30, einnahmen: 30000, laufend: [{ kategorie: "aus_x", summe: -15000 }], andereLieferanten: -6000, monatsWerte: [] },
  fxAuto: { kurs: 1.25, datum: "2026-10-09" },
  bestellungen: [],
  steuern: { ustHistorie: [], ustErledigtBis: null, eustBezahlt: {}, lstLetzte: [], lstErledigtBis: null, estLetzte: null, gewstLetzte: null, quartaleErledigt: [] },
  nachbestellung: { kgProMonatAuto: 0, kgVerbrauchMonat: null, usdProKgAuto: 0, leadWochen: 6 },
  ...o,
});
const best = (o) => ({ id: "x", label: "B", status: "in_production", eta: "2026-11-10", invoiceUsd: 50000, restUsd: 50000, importVatEur: null, kg: 40, ...o });
const E0 = { zollSatz: 0, eustSatz: 19, horizontTage: 60, puffer: 20000 };

let p = L.prognose(roh(), E0);
check("Start = Tag nach letzter Buchung", p.start, "2026-10-17");
check("Netto pro Tag", [p.einnahmenProTag, p.laufendProTag], [1000, -500]);
check("Ohne Ereignisse: Saldo wächst um 500/Tag", p.tage[1].saldo, 101000);

p = L.prognose(roh({ bestellungen: [best({})] }), E0);
const b = p.bestellungen[0];
check("Zahltag = Ankunft − 7", b.zahlDatum, "2026-11-03");
check("USD → EUR mit Kurs aus Bank", b.betragEur, 40000);
// 17.10.–03.11. = 18 Tage × 500 = 9000 → 109000 − 40000 = 69000
check("Saldo nach Zahlung", b.saldoNachZahlung, 69000);
check("Ampel ok", b.ampel, "ok");
check("EUSt 19 % am Ankunftstag", [b.einfuhr.datum, b.einfuhr.eust, b.einfuhr.zoll], ["2026-11-10", 7600, 0]);

// Zwei Bestellungen: die zweite sieht die erste
p = L.prognose(roh({ bestellungen: [best({ id: "a", eta: "2026-11-01", restUsd: 75000, invoiceUsd: 75000 }), best({ id: "b", eta: "2026-11-02", restUsd: 75000, invoiceUsd: 75000 })] }), E0);
const [pa, pb] = p.bestellungen;
// 17.–25.10. = 9 Tage × 500 → 104500 − 60000
check("Erste ok", [pa.ampel, pa.saldoNachZahlung], ["ok", 44500]);
check("Zweite sieht die erste: Lücke, Fehlbetrag", [pb.ampel, pb.saldoNachZahlung, pb.fehlbetrag], ["luecke", -15000, 15000]);
check("Tiefpunkt erkannt", p.tiefpunkt.saldo < 0, true);

// Status versandbereit → sofort fällig
p = L.prognose(roh({ bestellungen: [best({ status: "ready_to_ship", eta: "2026-12-01" })] }), E0);
check("Versandbereit = sofort", [p.bestellungen[0].zahlDatum, p.bestellungen[0].sofort], ["2026-10-17", true]);

// Knapp: unter Puffer, aber positiv
p = L.prognose(roh({ startSaldo: 50000, bestellungen: [best({ eta: "2026-10-25", restUsd: 50000 })] }), E0);
// Ankunft 25.10. → Zahlung wäre 18.10., noch in Produktion → frühestens 24.10. (6 Tage mehr Einnahmen = 3000)
check("Knapp + Fehlbetrag bis Puffer", [p.bestellungen[0].ampel, p.bestellungen[0].fehlbetrag], ["knapp", 6000]);
// Noch in Produktion, Ankunft vorbei: Zahlung nicht heute, sondern frühestens in 7 Tagen — mit Hinweis (User 17.12.2026)
const pvp = L.prognose(roh({ bestellungen: [best({ status: "in_production", eta: "2026-10-01" })] }), E0);
check("In Produktion, Ankunft vorbei → Zahlung frühestens +7, nicht sofort", [pvp.bestellungen[0].zahlDatum, pvp.bestellungen[0].sofort], ["2026-10-24", false]);
check("… Einfuhr erst nach Zahlung + Transit", pvp.bestellungen[0].einfuhr.datum, "2026-10-31");
check("… Hinweis Ankunftsdatum aktualisieren", pvp.hinweise.some((h) => h.includes("Ankunftsdatum an der Bestellung prüfen")), true);
const pk = L.prognose(roh({ bestellungen: [best({ status: "in_production", eta: null })] }), E0);
check("Ohne Ankunftsdatum, in Produktion → frühestens +7", pk.bestellungen[0].zahlDatum, "2026-10-24");
// Ankunft bald (21.10.), noch in Produktion: Zahlung frühestens +7, aber KEIN Hinweis (Datum noch nicht erreicht)
const pb2 = L.prognose(roh({ bestellungen: [best({ status: "in_production", eta: "2026-10-21" })] }), E0);
check("Ankunft noch nicht erreicht: Zahlung +7, ohne Prüf-Hinweis", [pb2.bestellungen[0].zahlDatum, pb2.ereignisse.some((x) => x.etaPruefen !== undefined)], ["2026-10-24", false]);
check("Ankunft erreicht: Prüf-Hinweis am Termin", pvp.ereignisse.find((x) => x.art === "lieferant").etaPruefen, "2026-10-01");
check("Versendet, Ankunft vorbei → sofort", L.prognose(roh({ bestellungen: [best({ status: "shipped", eta: "2026-10-01" })] }), E0).bestellungen[0].sofort, true);

// Bereits bezahlt (Rest 0): keine Zahlung, aber Einfuhrabgaben
p = L.prognose(roh({ bestellungen: [best({ restUsd: 0, status: "shipped" })] }), E0);
check("Bezahlt: nur Einfuhr", p.ereignisse.map((x) => x.art), ["einfuhr"]);

// "Auf Verzollung" markiert: Einfuhrabgaben am Markier-Tag, nicht an ETA/Versand
p = L.prognose(roh({ bestellungen: [best({ restUsd: 0, status: "in_customs", eta: "2026-12-01", zollAm: "2026-10-20" })] }), E0);
check("Verzollung markiert: Einfuhr am Markier-Tag", p.bestellungen[0].einfuhr.datum, "2026-10-20");
// Markier-Tag in der Vergangenheit → auf heute (Start) geklemmt
p = L.prognose(roh({ bestellungen: [best({ restUsd: 0, status: "in_customs", eta: "2026-12-01", zollAm: "2026-10-01" })] }), E0);
check("Markier-Tag in Vergangenheit → heute", p.bestellungen[0].einfuhr.datum, p.start);
// Ohne zollAm bleibt alles wie vorher (Regression)
p = L.prognose(roh({ bestellungen: [best({ restUsd: 0, status: "in_customs", eta: "2026-12-01" })] }), E0);
check("Ohne Markier-Tag: Einfuhr an ETA wie bisher", p.bestellungen[0].einfuhr.datum, "2026-12-01");
check("Bezahlt: nicht \"sofort\", sondern bezahlt", [p.bestellungen[0].bezahlt, p.bestellungen[0].sofort], [true, false]);

// USt: Basis − EUSt des Monats, fällig 10. übernächster Monat; Erstattung +21 Tage
p = L.prognose(roh({
  bestellungen: [best({ eta: "2026-11-10", invoiceUsd: 250000, restUsd: 0, status: "shipped" })],
  steuern: { ustHistorie: [{ monat: "2026-08", ust: 20000, eust: 2000 }], ustErledigtBis: "2026-08", eustBezahlt: { "2026-09": 17000 },
    lstLetzte: [4000, 4200], lstErledigtBis: "2026-09", estLetzte: 1735, gewstLetzte: 1025, quartaleErledigt: ["est_vz|Q3 2026", "gewst_vz|Q3 2026"] },
}), { ...E0, horizontTage: 120 });
const st = p.ereignisse.filter((x) => x.art === "steuer").map((x) => [x.datum, x.label, x.betrag]);
check("USt-Basis = Ø(ust+eust)", p.ustBasis, 22000);
check("Ø EUSt andere = Historie ohne Amanda", p.eustAndereMonat, 2000);
check("Ø tatsächliche Zahllast", p.ustIstSchnitt, 20000);
check("USt Sep = 22000 − 17000, fällig 10.11.", st.find((s) => s[1] === "USt-VA 2026-09"), ["2026-11-10", "USt-VA 2026-09", -5000]);
check("USt Nov: EUSt 38000 > Basis → Erstattung 21 Tage nach 11.01.", st.find((s) => s[1].startsWith("USt") && s[1].includes("2026-11")), ["2027-02-01", "USt-Erstattung 2026-11 (EUSt-Verrechnung)", 18000]);
check("Lohnsteuer Okt Ø 4100 am 10.11.", st.find((s) => s[1] === "Lohnsteuer 2026-10"), ["2026-11-10", "Lohnsteuer 2026-10", -4100]);
check("GewSt Q4 am 16.11.", st.find((s) => s[1].startsWith("GewSt")), ["2026-11-16", "GewSt-Vorauszahlung Q4 2026", -1025]);
check("ESt Q4 am 10.12.", st.find((s) => s[1].startsWith("ESt")), ["2026-12-10", "ESt-Vorauszahlung Q4 2026", -1735]);
check("Q3 schon bezahlt → nicht nochmal", st.some((s) => s[1].includes("Q3")), false);

// Andere Lieferanten: Standard aus, aber Warn-Tiefpunkt wird gerechnet
p = L.prognose(roh(), E0);
check("Andere Lieferanten nur im Warn-Tiefpunkt", p.tage.at(-1).saldo > p.tiefpunktMitAnderen.saldo || p.tiefpunktMitAnderen.saldo <= p.tiefpunkt.saldo, true);
const pMit = L.prognose(roh(), { ...E0, andereLieferantenEinrechnen: true });
check("Eingerechnet: 300/Tag weniger", pMit.tage[0].saldo, 100300);
// Amanda-Anteil der historischen EUSt wird herausgerechnet: 12.500 USD / 1,25 = 10.000 € → EUSt 1.900
const pAm = L.prognose(roh({ steuern: { ustHistorie: [{ monat: "2026-08", ust: 15000, eust: 5000 }], ustErledigtBis: "2026-08", eustBezahlt: {}, lstLetzte: [], lstErledigtBis: null, estLetzte: null, gewstLetzte: null, quartaleErledigt: [], amandaImportUsd: { "2026-08": 12500 } } }), { ...E0, horizontTage: 60 });
check("EUSt andere = 5000 − Amanda 1900", pAm.eustAndereMonat, 3100);
check("Laufender Monat Okt: Basis 20000 − andere 3100", pAm.ereignisse.find((x) => x.label === "USt-VA 2026-10").betrag, -16900);
check("Vergangener Monat Sep: nur tatsächliche EUSt (0)", pAm.ereignisse.find((x) => x.label === "USt-VA 2026-09").betrag, -20000);

// Nachbestellungen
const pn = L.prognose(roh({ nachbestellung: { kgProMonatAuto: 52, kgVerbrauchMonat: null, usdProKgAuto: 1250, leadWochen: 6 } }), { ...E0, nachbestellungenEinrechnen: true, horizontTage: 60 });
check("Ohne Verbrauch: Bestellrhythmus", pn.nachbestellKgMonat, 52);
const pv = L.prognose(roh({ nachbestellung: { kgProMonatAuto: 52, kgVerbrauchMonat: 24.3, usdProKgAuto: 1250, leadWochen: 6 } }), { ...E0, nachbestellungenEinrechnen: true });
check("Verbrauch hat Vorrang vor Bestellrhythmus", pv.nachbestellKgMonat, 24.3);
check("Manuell hat Vorrang vor Verbrauch", L.prognose(roh({ nachbestellung: { kgProMonatAuto: 52, kgVerbrauchMonat: 24.3, usdProKgAuto: 1250, leadWochen: 6 } }), { ...E0, nachbestellKgMonat: 30 }).nachbestellKgMonat, 30);
// Ausgeblendete Kategorie (Kredit abbezahlt)
const rk = roh({ basis: { monate: ["2026-09"], tage: 30, einnahmen: 30000, laufend: [{ kategorie: "aus_kredit", summe: -9000 }, { kategorie: "aus_x", summe: -6000 }], andereLieferanten: 0, monatsWerte: [] } });
check("Mit Kredit", L.prognose(rk, E0).laufendProTag, -500);
check("Kredit fällt weg", L.prognose(rk, { ...E0, ausgeblendeteKategorien: ["aus_kredit"] }).laufendProTag, -200);
check("Nachbestellungen erzeugen Zahlungen", pn.ereignisse.some((x) => x.art === "nachbestellung"), true);
check("Erste Nachbestellung: Mo 19.10. + 35 Tage", pn.ereignisse.find((x) => x.art === "nachbestellung").datum, "2026-11-23");

// Verkaufsaktion (Black Friday)
const akt = { aktiv: true, label: "BF", von: "2026-11-15", bis: "2026-11-16", mehrumsatzBrutto: 11900, profil: [1, 3], verzugTage: 3, auszahlungProzent: 100, quelle: "test" };
const pa2 = L.prognose(roh({ steuern: { ustHistorie: [{ monat: "2026-08", ust: 10000, eust: 0 }], ustErledigtBis: "2026-10", eustBezahlt: {}, lstLetzte: [], lstErledigtBis: null, estLetzte: null, gewstLetzte: null, quartaleErledigt: [] } }), { ...E0, horizontTage: 100, aktion: akt });
check("Aktion: Eingänge nach Profil + Verzug", pa2.ereignisse.filter((x) => x.art === "aktion").map((x) => [x.datum, x.betrag]), [["2026-11-18", 2975], ["2026-11-19", 8925]]);
check("Aktion: USt Nov = Basis + 19/119 vom Mehrumsatz", pa2.ereignisse.find((x) => x.label === "USt-VA 2026-11").betrag, -11900);
check("Aktion aus = nichts", L.prognose(roh(), { ...E0, aktion: { ...akt, aktiv: false } }).ereignisse.length, 0);
check("Falsches Profil → gleichmäßig", L.prognose(roh(), { ...E0, aktion: { ...akt, profil: [1, 2, 3] } }).ereignisse.filter((x) => x.art === "aktion").map((x) => x.betrag), [5950, 5950]);

// Ratenzahlung: Ebru 40k $, erste Rate Rechnung + 14 T, dann alle 14 T ab der LETZTEN ZAHLUNG (Bank)
const mp = (o) => ({ id: "m", label: "M", lieferant: "Ebru (CN + TR)", datum: "2026-10-10", restUsd: 0, ...o });
const pm = L.prognose(roh({
  ratenPositionen: [mp({ id: "a", label: "A", restUsd: 68625 }), mp({ id: "b", label: "B", datum: "2026-10-20", restUsd: 30000 })],
  letzteZahlung: { "Ebru (CN + TR)": "2026-10-19" },
}), E0);
const raten = pm.ereignisse.filter((x) => x.art === "manuell");
check("Ebru: Rhythmus läuft ab letzter Zahlung weiter", raten.map((x) => x.datum), ["2026-11-02", "2026-11-16", "2026-11-30"]);
check("Ebru: Raten in EUR (40k/40k/Rest, Kurs 1,25)", raten.map((x) => x.betrag), [-32000, -32000, -14900]);
check("Ebru: Rate 2 bedient A-Rest + B", raten[1].label.includes("(A, B)"), true);
const pf = L.prognose(roh({ ratenPositionen: [mp({ restUsd: 50000 })] }), E0).ereignisse.filter((x) => x.art === "manuell");
check("Ebru ohne Zahlungshistorie: Rechnung + 14 T, dann 14 T", pf.map((x) => x.datum), ["2026-10-24", "2026-11-07"]);
const pn2 = L.prognose(roh({ ratenPositionen: [mp({ datum: "2026-11-01", restUsd: 40000 })], letzteZahlung: { "Ebru (CN + TR)": "2026-09-01" } }), E0).ereignisse.filter((x) => x.art === "manuell");
check("Ebru: neue Rechnung nach langer Pause → Frist ab Rechnungseingang", pn2.map((x) => x.datum), ["2026-11-15"]);
const pu = L.prognose(roh({ ratenPositionen: [mp({ datum: "2026-08-01", restUsd: 50000 })] }), E0).ereignisse.filter((x) => x.art === "manuell");
check("Überfällig: erste Rate sofort, dann Abstand", pu.map((x) => [x.datum, !!x.sofort]), [["2026-10-17", true], ["2026-10-31", false]]);
check("Bezahlt = keine Rate", L.prognose(roh({ ratenPositionen: [mp({ restUsd: 0 })] }), E0).ereignisse.length, 0);
const pz = L.prognose(roh({ ratenPositionen: [mp({ datum: "2026-10-01", restUsd: 40000 }), mp({ id: "z", lieferant: "Amanda", datum: "2026-10-01", restUsd: 40000 })] }), { ...E0, manuellFristTage: 28 }).ereignisse.filter((x) => x.art === "manuell");
check("Andere Lieferanten: allgemeine Regel (Frist 28), Ebru eigene (14)", pz.map((x) => x.datum).sort(), ["2026-10-17", "2026-10-29"]);
check("Alte Rohdaten (manuellePositionen) gehen weiter", L.prognose(roh({ manuellePositionen: [mp({ restUsd: 1000 })] }), E0).ereignisse.filter((x) => x.art === "manuell").length, 1);

const rp = L.ratenplan([mp({ id: "a", label: "A", restUsd: 50000 }), mp({ id: "b", label: "B", datum: "2026-10-11", restUsd: 30000 })], { "Ebru (CN + TR)": "2026-10-19" }, L.mitDefaults({}), "2026-10-20");
check("ratenplan: Anteile je Rechnung", rp.map((r) => [r.datum, r.positionen.map((x) => `${x.id}:${x.usd}`)]), [["2026-11-02", ["a:40000"]], ["2026-11-16", ["a:10000", "b:30000"]]]);

// Soll aus dem Steuer-Ledger hat Vorrang vor der Schätzung
const rs = roh({ steuern: { ustHistorie: [{ monat: "2026-08", ust: 20000, eust: 0 }], ustErledigtBis: "2026-08", eustBezahlt: {}, lstLetzte: [4000], lstErledigtBis: "2026-09",
  estLetzte: 1735, gewstLetzte: 1025, quartaleErledigt: [], sollOffen: { "ust_va|2026-09": 18200, "lst_anmeldung|2026-10": 4500, "gewst_vz|Q4 2026": 1500 } } });
const ps = L.prognose(rs, { ...E0, horizontTage: 60 });
const lbl = (pre) => ps.ereignisse.find((x) => x.label.startsWith(pre));
check("USt Sep = Soll", [lbl("USt-VA 2026-09").betrag, lbl("USt-VA 2026-09").label.includes("Soll")], [-18200, true]);
check("USt Okt ohne Soll = Schätzung", lbl("USt-VA 2026-10").betrag, -20000);
check("LSt Okt = Soll", lbl("Lohnsteuer 2026-10").betrag, -4500);
check("GewSt Q4 = Soll", lbl("GewSt-Vorauszahlung Q4 2026").betrag, -1500);
// Soll als Schätzung markiert → Merkmal + Label; Modellwert → Merkmal ohne Label-Zusatz
const rsg = roh({ steuern: { ...rs.steuern, sollGeschaetzt: ["ust_va|2026-09"] } });
const psg = L.prognose(rsg, { ...E0, horizontTage: 60 });
const ustSep = psg.ereignisse.find((x) => x.label.startsWith("USt-VA 2026-09"));
check("Soll-Schätzung markiert", [ustSep.schaetzung, ustSep.steuer, ustSep.label.includes("Schätzung")], [true, "ust", true]);
check("Echtes Soll (LSt) nicht als Schätzung", psg.ereignisse.find((x) => x.label.startsWith("Lohnsteuer 2026-10")).schaetzung, false);
check("Modellwert (USt Okt) = Schätzung ohne Zusatz", [psg.ereignisse.find((x) => x.label === "USt-VA 2026-10").schaetzung], [true]);

// Erstattung mit eingetragenem Eingangstermin (Ledger), sonst Termin + 21 Tage
const ustRoh = (extra) => roh({ steuern: { ustHistorie: [{ monat: "2026-09", ust: 18000, eust: 0 }], ustErledigtBis: "2026-09", eustBezahlt: {}, lstLetzte: [], lstErledigtBis: null, estLetzte: null, gewstLetzte: null, quartaleErledigt: [], sollOffen: { "ust_va|2026-10": -22000 }, sollGeschaetzt: ["ust_va|2026-10"], ...extra } });
const ustEv = (x) => x.ereignisse.find((ev) => ev.steuer === "ust" && ev.label.includes("2026-10"));
const EH = { ...E0, horizontTage: 90 };
check("Erstattung ohne Termin: Fälligkeit + 21 T", ustEv(L.prognose(ustRoh({}), EH)).datum, "2026-12-31");
check("Erstattung mit eingetragenem Eingang", [ustEv(L.prognose(ustRoh({ sollFaellig: { "ust_va|2026-10": "2026-12-04" } }), EH)).datum, ustEv(L.prognose(ustRoh({ sollFaellig: { "ust_va|2026-10": "2026-12-04" } }), EH)).betrag, ustEv(L.prognose(ustRoh({ sollFaellig: { "ust_va|2026-10": "2026-12-04" } }), EH)).schaetzung], ["2026-12-04", 22000, true]);
check("Regeltermin im Ledger zählt nicht als eigener Eingang", ustEv(L.prognose(ustRoh({ sollFaellig: { "ust_va|2026-10": "2026-12-10" } }), EH)).datum, "2026-12-31");
check("Zahlung bleibt am Fälligkeitstag", ustEv(L.prognose(ustRoh({ sollOffen: { "ust_va|2026-10": 5000 }, sollFaellig: { "ust_va|2026-10": "2026-12-04" } }), EH)).datum, "2026-12-10");

// PayPal-Guthaben
const rpp = (abgerufen) => roh({ bankSalden: [{ iban: "PAYPAL", saldo: 25000, stand: "2026-10-18", abgerufenAm: abgerufen }] });
check("PayPal frisch → im Startstand", L.prognose(rpp("2026-10-18T10:00:00Z"), E0).startSaldoGesamt, 125000);
check("PayPal frisch → erster Tag", L.prognose(rpp("2026-10-18T10:00:00Z"), E0).tage[0].saldo, 125500);
check("PayPal veraltet → nicht eingerechnet", L.prognose(rpp("2026-10-10T10:00:00Z"), E0).startSaldoGesamt, 100000);
check("PayPal abgeschaltet", L.prognose(rpp("2026-10-18T10:00:00Z"), { ...E0, paypalEinrechnen: false }).paypal.eingerechnet, false);

// Verschobene Zahltermine (nur Planung)
const vs = (bestellungen = {}, raten = {}) => ({ verschiebungen: { bestellungen, raten } });
const zahlEv = (x) => x.ereignisse.find((ev) => ev.art === "lieferant");
const bv = best({ status: "shipped", eta: "2026-11-10" });
const pv0 = L.prognose(roh({ bestellungen: [bv] }), E0);
const pv1 = L.prognose(roh({ bestellungen: [bv], ...vs({ x: { datum: "2026-11-05", notiz: "abgesprochen" } }) }), E0);
check("Amanda ohne Verschiebung sofort", [pv0.bestellungen[0].zahlDatum, pv0.bestellungen[0].sofort], ["2026-10-17", true]);
check("Amanda verschoben: neuer Termin, nicht mehr sofort", [pv1.bestellungen[0].zahlDatum, pv1.bestellungen[0].sofort, pv1.bestellungen[0].termin.verschoben], ["2026-11-05", false, true]);
check("Amanda verschoben: berechneter Termin + Notiz bleiben sichtbar", [pv1.bestellungen[0].termin.regelDatum, pv1.bestellungen[0].termin.notiz], ["2026-10-17", "abgesprochen"]);
check("Amanda verschoben: Betrag unverändert", zahlEv(pv1).betrag, zahlEv(pv0).betrag);
check("Amanda verschoben: Einfuhrabgaben bleiben bei Ankunft", pv1.bestellungen[0].einfuhr.datum, "2026-11-10");
check("Verschieben ändert nur die Zeitachse, nicht den Endstand", pv1.tage.at(-1).saldo, pv0.tage.at(-1).saldo);
const pvA = L.prognose(roh({ bestellungen: [bv], ...vs({ x: { datum: "2026-10-10", notiz: null } }) }), E0);
check("Termin verstrichen, unbezahlt: wieder sofort", [pvA.bestellungen[0].zahlDatum, pvA.bestellungen[0].sofort, pvA.bestellungen[0].termin.verschoben, pvA.bestellungen[0].termin.abgelaufenAm], ["2026-10-17", true, false, "2026-10-10"]);
check("Termin verstrichen: Hinweis", pvA.hinweise.some((h) => h.includes("verstrichen")), true);
const pvZ = L.prognose(roh({ bestellungen: [best({ eta: "2026-12-01" })], ...vs({ x: { datum: "2026-10-05", notiz: null } }) }), E0);
check("Vorgezogener Termin verstrichen: Zahlung bleibt in der Rechnung", [pvZ.bestellungen[0].zahlDatum, pvZ.bestellungen[0].sofort], ["2026-10-17", true]);
check("Termin hinter dem Zeitraum: Warnung", L.prognose(roh({ bestellungen: [bv], ...vs({ x: { datum: "2027-03-01", notiz: null } }) }), E0).hinweise.some((h) => h.includes("Vorschau-Zeitraum")), true);
const pvB = L.prognose(roh({ bestellungen: [best({ restUsd: 0, status: "shipped" })], ...vs({ x: { datum: "2026-10-10", notiz: null } }) }), E0);
check("Bezahlte Bestellung ignoriert Verschiebung", [pvB.bestellungen[0].termin.verschoben, pvB.bestellungen[0].termin.abgelaufenAm, pvB.hinweise.some((h) => h.includes("verstrichen"))], [false, null, false]);

const EB = "Ebru (CN + TR)";
const rv = (raten, letzte = "2026-10-19") => L.prognose(roh({ ratenPositionen: [mp({ restUsd: 120000 })], letzteZahlung: { [EB]: letzte }, ...vs({}, raten) }), E0).ereignisse.filter((x) => x.art === "manuell");
check("Rate verschoben: Folgeraten rutschen mit", rv({ [EB]: { datum: "2026-11-09", notiz: null, basisZahlung: "2026-10-19" } }).map((x) => x.datum), ["2026-11-09", "2026-11-23", "2026-12-07"]);
check("Rate verschoben: alle Raten tragen Termin + Schlüssel", rv({ [EB]: { datum: "2026-11-09", notiz: null, basisZahlung: "2026-10-19" } }).map((x) => [!!x.verschoben, x.rateTermin.schluessel]), [[true, EB], [false, `${EB}#2`], [false, `${EB}#3`]]);
// Beliebige Rate verschieben (User 10.11.2026)
const rvZ = (raten, zahlTage) => L.prognose(roh({ ratenPositionen: [mp({ restUsd: 120000 })], letzteZahlung: { [EB]: "2026-10-19" }, ratenZahlTage: zahlTage, ...vs({}, raten) }), E0).ereignisse.filter((x) => x.art === "manuell");
check("Rate 2 verschieben: Rate 1 bleibt, Folgeraten ab Rate 2", rvZ({ [`${EB}#2`]: { datum: "2026-11-25", notiz: null, basisZahlung: "2026-10-19" } }).map((x) => [x.datum, !!x.verschoben]), [["2026-11-02", false], ["2026-11-25", true], ["2026-12-09", false]]);
check("Rate 2 + Rate 3 einzeln verschoben", rvZ({ [`${EB}#2`]: { datum: "2026-11-25", notiz: null, basisZahlung: "2026-10-19" }, [`${EB}#3`]: { datum: "2026-12-20", notiz: null, basisZahlung: "2026-10-19" } }).map((x) => x.datum), ["2026-11-02", "2026-11-25", "2026-12-20"]);
check("Nach einer Bankzahlung rückt die Verschiebung vor (Rate 2 → Rate 1)", rvZ({ [`${EB}#2`]: { datum: "2026-11-25", notiz: null, basisZahlung: "2026-10-05" } }, { [EB]: ["2026-10-19", "2026-10-05"] }).map((x) => x.datum)[0], "2026-11-25");
check("Verschobene Rate bezahlt: Verschiebung erledigt", rvZ({ [EB]: { datum: "2026-11-25", notiz: null, basisZahlung: "2026-10-05" } }, { [EB]: ["2026-10-19", "2026-10-05"] }).map((x) => x.datum), ["2026-11-02", "2026-11-16", "2026-11-30"]);
check("Zwei Einträge für dieselbe Rate: der zuletzt geplante gilt", rvZ({ [`${EB}#3`]: { datum: "2026-12-30", notiz: null, basisZahlung: "2026-10-05" }, [`${EB}#2`]: { datum: "2026-11-25", notiz: null, basisZahlung: "2026-10-19" } }, { [EB]: ["2026-10-19", "2026-10-05"] }).map((x) => x.datum)[1], "2026-11-25");
check("Ohne Zahltage-Liste: neuere Bankzahlung beendet auch Rate-2-Verschiebung", rvZ({ [`${EB}#2`]: { datum: "2026-11-25", notiz: null, basisZahlung: "2026-10-05" } }).map((x) => x.datum)[1], "2026-11-16");
check("Schlüssel zerlegen", [L.zerlegeRateSchluessel(EB), L.zerlegeRateSchluessel(`${EB}#4`), L.rateSchluessel(EB, 1), L.rateSchluessel(EB, 2)], [{ lieferant: EB, nr: 1 }, { lieferant: EB, nr: 4 }, EB, `${EB}#2`]);
check("Rate vorziehen geht auch", rv({ [EB]: { datum: "2026-10-26", notiz: null, basisZahlung: "2026-10-19" } }).map((x) => x.datum), ["2026-10-26", "2026-11-09", "2026-11-23"]);
check("Neue Bankzahlung beendet die Verschiebung", rv({ [EB]: { datum: "2026-11-09", notiz: null, basisZahlung: "2026-10-05" } }).map((x) => x.datum), ["2026-11-02", "2026-11-16", "2026-11-30"]);
check("Ohne Zahlungsstand: erste Bankzahlung beendet sie", rv({ [EB]: { datum: "2026-11-09", notiz: null, basisZahlung: null } }).map((x) => x.datum)[0], "2026-11-02");
const rvA = rv({ [EB]: { datum: "2026-10-12", notiz: null, basisZahlung: "2026-10-19" } });
check("Rate verstrichen, unbezahlt: sofort, Rest läuft ab heute", [rvA[0].datum, rvA[0].sofort, rvA[0].rateTermin.abgelaufenAm, rvA[1].datum], ["2026-10-17", true, "2026-10-12", "2026-10-31"]);
check("ratenplan: Bestell-Termine folgen der Verschiebung", L.ratenplan([mp({ id: "a", restUsd: 50000 })], { [EB]: "2026-10-19" }, L.mitDefaults({}), "2026-10-20", { [EB]: { datum: "2026-11-20", notiz: null, basisZahlung: "2026-10-19" } }).map((r) => r.datum), ["2026-11-20", "2026-12-04"]);
check("Keine Verschiebungen (alte Rohdaten) ändern nichts", L.prognose(roh({ bestellungen: [bv] }), E0).bestellungen[0].termin, { regelDatum: "2026-10-17", verschoben: false, notiz: null, abgelaufenAm: null });

// Anzahlung + Rest (Amanda)
const anz = (o = {}, rest = 50000) => L.prognose(roh({ bestellungen: [best({ restUsd: rest })], ...vs({ x: { datum: "2026-10-25", notiz: null, anzahlungUsd: 10000, restDatum: "2026-11-22", restBasisUsd: 50000, ...o } }) }), E0);
const lief = (x) => x.ereignisse.filter((ev) => ev.art === "lieferant").map((ev) => [ev.datum, ev.teil, Math.round(-ev.betrag * x.fx)]);
const pA = anz();
check("Anzahlung: zwei Zahlungen", lief(pA), [["2026-10-25", "anzahlung", 10000], ["2026-11-22", "rest", 40000]]);
check("Anzahlung: Summe unverändert", pA.tage.at(-1).saldo, L.prognose(roh({ bestellungen: [best({})] }), E0).tage.at(-1).saldo);
check("Anzahlung: Teilung in der Bestellung", [pA.bestellungen[0].teilung.anzahlungBezahlt, pA.bestellungen[0].teilung.restUsd, pA.bestellungen[0].zahlDatum], [false, 40000, "2026-10-25"]);
const nachAnz = (x) => x.ereignisse.filter((ev) => ev.art === "lieferant").map((ev) => x.tage.find((t) => t.datum === ev.datum).saldo);
check("Anzahlung: Ampel nach der knapperen Zahlung", pA.bestellungen[0].saldoNachZahlung, Math.min(...nachAnz(pA)));
const pB = anz({}, 41000);
check("Anzahlung bezahlt (Rest kleiner als beim Planen): nur noch der Rest", lief(pB), [["2026-11-22", "rest", 41000]]);
check("Anzahlung bezahlt: Zahltag = Rest-Termin", [pB.bestellungen[0].zahlDatum, pB.bestellungen[0].teilung.anzahlungBezahlt], ["2026-11-22", true]);
check("Anzahlung ≥ Rest: nur eine Zahlung", lief(anz({ anzahlungUsd: 60000 })), [["2026-10-25", "anzahlung", 50000]]);
check("Rest-Termin vor der Anzahlung: rückt auf die Anzahlung", lief(anz({ restDatum: "2026-10-20" })).map((x) => x[0]), ["2026-10-25", "2026-10-25"]);
const pC = anz({ datum: "2026-10-10" });
check("Anzahlung verstrichen, unbezahlt: sofort", [lief(pC)[0][0], pC.bestellungen[0].sofort, pC.hinweise.some((h) => h.includes("(Anzahlung)"))], ["2026-10-17", true, true]);
const pD = anz({ restDatum: "2026-10-12" }, 41000);
check("Rest verstrichen: sofort + Hinweis", [lief(pD)[0][0], pD.bestellungen[0].sofort, pD.bestellungen[0].teilung.restAbgelaufenAm], ["2026-10-17", true, "2026-10-12"]);
check("Ohne Teilung: kein teilung-Feld", L.prognose(roh({ bestellungen: [bv] }), E0).bestellungen[0].teilung, null);
check("Einfuhrabgaben bleiben bei Ankunft", pA.bestellungen[0].einfuhr.datum, "2026-11-10");

// Eingelagert, aber unbezahlt: bleibt Schuld, sofort fällig, keine Einfuhrabgaben mehr
const eingelagert = L.prognose(roh({ bestellungen: [{ ...bv, status: "stocked", eta: "2026-12-20" }] }), E0);
check("Eingelagert unbezahlt ist sofort fällig", eingelagert.bestellungen[0].sofort, true);
check("Eingelagert: Zahlung am ersten Tag", eingelagert.ereignisse.filter((x) => x.art === "lieferant").map((x) => x.datum), [eingelagert.start]);
check("Eingelagert vor > 45 Tagen: keine Einfuhrabgaben mehr", L.prognose(roh({ bestellungen: [{ ...bv, status: "stocked", eta: "2026-08-01" }] }), E0).ereignisse.filter((x) => x.art === "einfuhr").length, 0);
// User 19.11.2026: DHL bucht für angekommene Amanda-Sendungen gesammelt später ab (19k vorgemerkt) — die fehlten
check("Frisch angekommen ohne ZIT: Einfuhr noch offen, sofort", eingelagert.ereignisse.filter((x) => x.art === "einfuhr").map((x) => [x.datum, !!x.sofort, x.label.includes("DHL-Abbuchung steht noch aus")]), [[eingelagert.start, true, true]]);
const daBezahlt = { ...bv, id: "d", status: "delivered", eta: "2026-10-30", restUsd: 0, versandAm: "2026-10-30" };
const ohneDhl = L.prognose(roh({ bestellungen: [daBezahlt] }), E0);
check("Angekommen + bezahlt, keine DHL-Abbuchung: Einfuhr offen", ohneDhl.ereignisse.filter((x) => x.art === "einfuhr").length, 1);
const mitDhl = L.prognose(roh({ bestellungen: [daBezahlt], zollBuchungen: [{ datum: "2026-11-05", betragEur: 50000, nummern: ["ZIT1"], art: "dhl" }] }), E0);
check("Angekommen + DHL-Abbuchung danach: gedeckt", mitDhl.ereignisse.filter((x) => x.art === "einfuhr").length, 0);
const dhlVorher = L.prognose(roh({ bestellungen: [daBezahlt], zollBuchungen: [{ datum: "2026-10-20", betragEur: 50000, nummern: ["ZIT1"], art: "dhl" }] }), E0);
check("DHL-Abbuchung vor der Ankunft deckt nicht", dhlVorher.ereignisse.filter((x) => x.art === "einfuhr").length, 1);
check("Ebru angekommen ohne Nummer: weiter erledigt (Ungewitter bucht sofort)", L.prognose(roh({ einfuhrAndere: [{ id: "e", label: "China", lieferant: "Ebru", status: "delivered", eta: "2026-11-01", warenUsd: 30000, importVatEur: null, geschaetzt: false }] }), E0).ereignisse.filter((x) => x.art === "einfuhr").length, 0);
check("Angekommen verhält sich gleich", L.prognose(roh({ bestellungen: [{ ...bv, status: "delivered", eta: "2026-12-20" }] }), E0).bestellungen[0].sofort, true);

// Einfuhrabgaben per DHL-Rechnungsnummer (ZIT) mit dem Konto abgleichen
check("Rechnungsnummern: Komma/Leerzeichen/Groß-klein", L.rechnungsNummern(" zit8150777, ZIT 8150778; 26 33474 ;x1"), ["ZIT8150777", "ZIT8150778", "2633474"]);
check("Rechnungsnummern leer", L.rechnungsNummern(null), []);
const dhl = (datum, betrag, zweck) => ({ datum, betrag, zweck });
const ezB = [
  dhl("2026-11-04", -7790.76, "/OBO/DHL EXPRESS GERMANY GMBH/INV/ZIT8150777 INV/ZIT8150777 INV/ZIT8150777 INV/ZIT8150777"),
  dhl("2026-10-30", -23887.6, "/OBO/DHL EXPRESS GERMANY GMBH/INV/ZIT8044246 INV/ZIT8044246 INV/ZIT8048169 INV/ZIT8048169 INV/ZIT8"),
  dhl("2026-10-28", -24749.74, "RG.-Nr.. 26 33474 / Kundennr.. 180590"),
  dhl("2026-10-01", 50, "Gutschrift ZIT9999999"),
];
const ezM = L.einfuhrZahlungen([
  { id: "a", rechnung: "ZIT8150777" },
  { id: "b", rechnung: "ZIT8044246" },
  { id: "c", rechnung: "ZIT8150777, ZIT8150999" },
  { id: "d", rechnung: "26 33474" },
  { id: "e", rechnung: "ZIT9999999" },
  { id: "f", rechnung: null },
], ezB);
check("ZIT gefunden: Betrag + Datum", [ezM.get("a").gefunden, ezM.get("a").betragEur, ezM.get("a").datum], [["ZIT8150777"], 7790.76, "2026-11-04"]);
check("Gleiche ZIT an zwei Bestellungen = Sammelzahlung", [ezM.get("a").sammel, ezM.get("c").sammel], [true, true]);
check("Fremde ZIT in der Abbuchung = Sammelzahlung", ezM.get("b").sammel, true);
check("Teilweise gefunden", [ezM.get("c").gefunden, ezM.get("c").rechnungen.length], [["ZIT8150777"], 2]);
check("Nummer mit Leerzeichen (Ungewitter)", [ezM.get("d").gefunden, ezM.get("d").sammel], [["2633474"], false]);
check("Gutschrift zählt nicht", ezM.get("e").gefunden, []);
check("Ohne Nummer kein Eintrag", ezM.has("f"), false);

const ezVoll = { rechnungen: ["ZIT1"], gefunden: ["ZIT1"], betragEur: 8000, datum: "2026-10-17", sammel: false };
const ezNichts = { rechnungen: ["ZIT1"], gefunden: [], betragEur: 0, datum: null, sammel: false };
const pz1 = L.prognose(roh({ bestellungen: [best({ restUsd: 0, status: "shipped", einfuhrRechnung: "ZIT1", einfuhrZahlung: ezVoll })] }), E0);
check("ZIT abgebucht: keine Einfuhrabgaben mehr, obwohl noch unterwegs", [pz1.ereignisse.filter((x) => x.art === "einfuhr").length, pz1.bestellungen[0].einfuhr], [0, null]);
check("ZIT abgebucht: Abgleich an der Bestellung", [pz1.bestellungen[0].einfuhrRechnung, pz1.bestellungen[0].einfuhrZahlung.betragEur], ["ZIT1", 8000]);
const pz2 = L.prognose(roh({ bestellungen: [best({ restUsd: 0, status: "stocked", eta: "2026-10-10", einfuhrZahlung: ezNichts })] }), E0);
check("ZIT eingetragen, nicht abgebucht: bleibt trotz Eingelagert (am ersten Tag)", pz2.ereignisse.filter((x) => x.art === "einfuhr").map((x) => [x.datum, x.betrag]), [[pz2.start, -7600]]);
const pz3 = L.prognose(roh({ bestellungen: [best({ restUsd: 0, status: "shipped", einfuhrZahlung: { rechnungen: ["ZIT1", "ZIT2"], gefunden: ["ZIT1"], betragEur: 3000, datum: "2026-10-17", sammel: false } })] }), E0);
check("Teil abgebucht: nur der Rest bleibt", pz3.ereignisse.filter((x) => x.art === "einfuhr").map((x) => x.betrag), [-4600]);
const pz4 = L.prognose(roh({ bestellungen: [best({ restUsd: 0, status: "shipped", einfuhrZahlung: { rechnungen: ["ZIT1", "ZIT2"], gefunden: ["ZIT1"], betragEur: 30000, datum: "2026-10-17", sammel: true } })] }), E0);
check("Teil in Sammelzahlung: Anteil unbekannt → Schätzung bleibt", pz4.ereignisse.filter((x) => x.art === "einfuhr").map((x) => x.betrag), [-7600]);
check("Ohne ZIT unverändert", L.prognose(roh({ bestellungen: [best({ restUsd: 0, status: "shipped" })] }), E0).ereignisse.filter((x) => x.art === "einfuhr").map((x) => x.betrag), [-7600]);

// Echter Verlauf: rückwärts aus dem heutigen Stand
const vb = (iban, datum, betrag, name = "X", intern = false) => ({ iban, datum, betrag, name, intern });
const vBuchungen = [
  vb("A", "2026-10-01", 100), vb("B", "2026-10-02", 50),
  vb("A", "2026-10-03", -500, "Finanzamt"), vb("A", "2026-10-03", 20, "Shop"),
  vb("A", "2026-10-05", -300, "Übertrag", true), vb("B", "2026-10-05", 300, "Übertrag", true),
];
const vKonten = [{ iban: "A", saldo: 1000 }, { iban: "B", saldo: 2000 }];
const v = L.kontoVerlauf(vBuchungen, vKonten, "2026-10-06");
check("Verlauf startet, sobald alle Konten Daten haben", v[0].datum, "2026-10-02");
check("Verlauf Tagesende-Stände", v.map((t) => t.saldo), [3480, 3000, 3000, 3000, 3000]);
check("Letzter Tag = heutiger Stand", v.at(-1).saldo, 3000);
check("Tage ohne Buchung sind dabei", v[2].datum, "2026-10-04");
check("Größte Buchung zuerst", v[1].buchungen, [{ name: "Finanzamt", betrag: -500 }, { name: "Shop", betrag: 20 }]);
check("Übertrag zwischen eigenen Konten nicht in der Tagesliste", v[3].buchungen, []);
check("Mehr Buchungen als angezeigt werden gezählt", L.kontoVerlauf(vBuchungen, vKonten, "2026-10-06", 1)[1].weitere, 1);
const vg = L.kontoVerlauf([...vBuchungen, vb("A", "2026-10-04", -700, "Amanda · AMANDAGRM1"), vb("B", "2026-10-04", -90, "Finanzamt")].map((x) => ({ ...x, gruppe: x.name.startsWith("Amanda") ? "amanda" : x.name === "Finanzamt" ? "steuern" : null })), vKonten, "2026-10-06");
check("Verlauf: Zahlungsgruppen je Tag (alle, nicht nur die größten)", vg.find((t) => t.datum === "2026-10-04").zahlungen, [{ gruppe: "amanda", name: "Amanda · AMANDAGRM1", betrag: -700 }, { gruppe: "steuern", name: "Finanzamt", betrag: -90 }]);
check("Verlauf: Tage ohne Gruppenzahlung ohne Feld", "zahlungen" in vg.find((t) => t.datum === "2026-10-05"), false);
check("Termin-Gruppen", ["lieferant", "nachbestellung", "manuell", "einfuhr", "steuer", "aktion"].map((art) => L.zahlGruppe({ art })), ["amanda", "amanda", "ebru", "einfuhr", "steuern", null]);
check("Konto ohne Buchungen → kein Verlauf statt falscher Summe", L.kontoVerlauf(vBuchungen, [...vKonten, { iban: "C", saldo: 5 }], "2026-10-06"), []);

// Ebru: Ware in Produktion als geschätzte Rechnung hinten in den Raten
const pg = L.prognose(roh({
  ratenPositionen: [mp({ id: "a", label: "A", restUsd: 40000 }), mp({ id: "g", label: "G", datum: "2026-11-03", restUsd: 20000, geschaetzt: true })],
  letzteZahlung: { "Ebru (CN + TR)": "2026-10-19" },
}), E0).ereignisse.filter((x) => x.art === "manuell");
check("Geschätzte Position reiht sich hinten ein", pg.map((x) => [x.datum, !!x.schaetzung]), [["2026-11-02", false], ["2026-11-17", true]]);
check("Geschätzte Position im Label mit ≈", pg[1].label.includes("(≈ G)"), true);

// Ebru-Lieferungen: Einfuhrabgaben bei Ankunft
const ea = (o) => ({ id: "e1", label: "China X", lieferant: "Ebru (CN + TR)", status: "in_production", eta: "2026-11-20", warenUsd: 50000, importVatEur: null, geschaetzt: true, ...o });
const einf = (pp) => pp.ereignisse.filter((x) => x.art === "einfuhr").map((x) => [x.datum, x.betrag]);
const pe1 = L.prognose(roh({ einfuhrAndere: [ea({})] }), E0);
check("Ebru-Einfuhr 3 Tage nach Versand (Versand = Ankunft − 7)", einf(pe1), [["2026-11-16", -7600]]);
check("Ebru-Einfuhr im Ergebnis", [pe1.einfuhrAndere[0].einfuhr.eust, pe1.einfuhrAndere[0].geschaetzt], [7600, true]);
const pe2 = L.prognose(roh({ einfuhrAndere: [ea({ eta: "2026-10-01" })] }), E0);
check("Ankunft vorbei, noch nicht versendet: Versand frühestens +7, Zoll +3, mit Hinweis", [einf(pe2), pe2.hinweise.some((h) => h.includes("China X") && h.includes("noch nicht versendet"))], [[["2026-10-27", -7600]], true]);
check("Ankunft vorbei, versendet: Ungewitter-Rechnung sofort", einf(L.prognose(roh({ einfuhrAndere: [ea({ eta: "2026-10-01", status: "shipped" })] }), E0)), [["2026-10-17", -7600]]);
check("Ankunft bald, noch in Produktion: nicht vor Versand +7 +3", einf(L.prognose(roh({ einfuhrAndere: [ea({ eta: "2026-10-20" })] }), E0)), [["2026-10-27", -7600]]);
check("Amanda: Ankunft vorbei, noch versandbereit → Einfuhr frühestens in 7 Tagen", L.prognose(roh({ bestellungen: [best({ restUsd: 0, status: "ready_to_ship", eta: "2026-10-01" })] }), E0).bestellungen[0].einfuhr.datum, "2026-10-24");
check("Amanda: Ankunft vorbei, versendet → Einfuhr sofort", L.prognose(roh({ bestellungen: [best({ restUsd: 0, status: "shipped", eta: "2026-10-01" })] }), E0).bestellungen[0].einfuhr.datum, "2026-10-17");
check("Eingelagert ohne Rechnungsnr.: keine Abgaben", einf(L.prognose(roh({ einfuhrAndere: [ea({ status: "stocked" })] }), E0)), []);
check("Eingelagert, Zoll-Rechnung noch offen: Abgaben bleiben", einf(L.prognose(roh({ einfuhrAndere: [ea({ status: "stocked", eta: "2026-10-10", einfuhrZahlung: ezNichts })] }), E0)), [["2026-10-17", -7600]]);
check("Zoll-Rechnung abgebucht: keine Abgaben", einf(L.prognose(roh({ einfuhrAndere: [ea({ einfuhrZahlung: ezVoll })] }), E0)), []);
check("Mit Lieferanten-Ø: Ebru-Einfuhr nicht einzeln (sonst doppelt)", einf(L.prognose(roh({ einfuhrAndere: [ea({})] }), { ...E0, andereLieferantenEinrechnen: true })), []);
// USt: Ebru einzeln geplant → kein Ø-EUSt der anderen Lieferanten mehr obendrauf
const ustEbru = (extra) => L.prognose(roh({ ...extra, steuern: { ustHistorie: [{ monat: "2026-08", ust: 20000, eust: 2000 }], ustErledigtBis: "2026-08", eustBezahlt: {}, lstLetzte: [], lstErledigtBis: null, estLetzte: null, gewstLetzte: null, quartaleErledigt: [] } }), { ...E0, horizontTage: 120 })
  .ereignisse.find((x) => x.label === "USt-VA 2026-10").betrag;
check("USt Okt alt: Basis − Ø EUSt andere", ustEbru({}), -20000);
check("USt Okt mit Ebru einzeln: ohne Ø", ustEbru({ einfuhrAndere: [] }), -22000);
check("USt Nov mit Ebru-Ankunft: deren EUSt verrechnet", L.prognose(roh({ einfuhrAndere: [ea({})], steuern: { ustHistorie: [{ monat: "2026-08", ust: 20000, eust: 2000 }], ustErledigtBis: "2026-08", eustBezahlt: {}, lstLetzte: [], lstErledigtBis: null, estLetzte: null, gewstLetzte: null, quartaleErledigt: [] } }), { ...E0, horizontTage: 120 }).ereignisse.find((x) => x.label === "USt-VA 2026-11").betrag, -14400);

// Ebru-Nachbestellungen (Schätzung)
const nb = { lieferant: "Ebru (CN + TR)", kgProMonatAuto: 130 / 3, usdProKgAuto: 1000, leadWochen: 8 };
const pnb = L.prognose(roh({ einfuhrAndere: [], ebruNachbestellung: nb }), { ...E0, ebruNachbestellungenEinrechnen: true });
check("Ebru-Nachbestellung: Einfuhr 3 Tage nach Versand (bestellt Mo 19.10. + 8 Wochen − 7 + 3)", pnb.ereignisse.filter((x) => x.art === "einfuhr" && x.label.includes("Ebru-Nachbestellung")).map((x) => [x.datum, x.betrag, x.schaetzung]), [["2026-12-10", -3031.67, true]]);
// Bestellrhythmus ab der letzten echten Bestellung (User 14.11.2026: alle 2 Wochen, letzte Ebru-Bestellung 02.11.)
check("Bestelltage: alle 14 Tage ab letzter Bestellung", L.bestellTage("2026-11-02", "2026-11-14", "2026-12-31", 14), ["2026-11-16", "2026-11-30", "2026-12-14", "2026-12-28"]);
check("Bestelltage: überfällig → ab heute", L.bestellTage("2026-10-01", "2026-11-14", "2026-11-30", 14), ["2026-11-14", "2026-11-28"]);
check("Bestelltage: ohne letzte Bestellung ab nächstem Montag", L.bestellTage(null, "2026-11-14", "2026-11-30", 14), ["2026-11-16", "2026-11-30"]);
const pnbR = L.prognose(roh({ einfuhrAndere: [], ebruNachbestellung: { ...nb, letzteBestellung: "2026-10-12" } }), { ...E0, horizontTage: 70, ebruNachbestellungenEinrechnen: true });
check("Ebru-Nachbestellung im Rhythmus ab letzter Bestellung (12.10. → 26.10.)", pnbR.ereignisse.filter((x) => x.art === "einfuhr" && x.label.includes("Ebru-Nachbestellung")).map((x) => x.label), ["Einfuhrabgaben Ebru-Nachbestellung 26.10.26"]);
check("Ebru-Nachbestellung: kg/Monat im Ergebnis", Math.round(pnb.ebruNachbestellKgMonat * 10) / 10, 43.3);
check("Ebru-Nachbestellung: Verbrauch geht vor Ø Bestellungen", L.prognose(roh({ einfuhrAndere: [], ebruNachbestellung: { ...nb, kgVerbrauchMonat: 30 } }), { ...E0, ebruNachbestellungenEinrechnen: true }).ebruNachbestellKgMonat, 30);
check("Ebru-Nachbestellung: manuell geht vor Verbrauch", L.prognose(roh({ einfuhrAndere: [], ebruNachbestellung: { ...nb, kgVerbrauchMonat: 30 } }), { ...E0, ebruNachbestellungenEinrechnen: true, ebruNachbestellKgMonat: 20 }).ebruNachbestellKgMonat, 20);
check("Ebru-Nachbestellung aus: nichts", L.prognose(roh({ einfuhrAndere: [], ebruNachbestellung: nb }), E0).ereignisse.length, 0);
const pnb2 = L.prognose(roh({ einfuhrAndere: [], ebruNachbestellung: nb }), { ...E0, ebruNachbestellungenEinrechnen: true, horizontTage: 120 });
check("Ebru-Nachbestellung: Rechnung reiht sich als geschätzte Rate ein", pnb2.ereignisse.filter((x) => x.art === "manuell").every((x) => x.schaetzung && x.label.includes("≈ Ebru-Nachbestellung")), true);
check("Amanda-Nachbestellung im Namen erkennbar", pn.ereignisse.filter((x) => x.art === "nachbestellung").every((x) => x.label.startsWith("Amanda-Nachbestellung")), true);
check("Ebru-Nachbestellung: es gibt Raten", pnb2.ereignisse.some((x) => x.art === "manuell"), true);

// Nicht zugeordnete Verzoller-Abbuchungen (06.11.2026: ZIT8150777 abgebucht, an keiner Bestellung → doppelt gezählt)
const zb = (o) => ({ datum: "2026-10-16", betrag: -8000, zweck: "/OBO/DHL EXPRESS GERMANY GMBH/INV/ZIT8150777 INV/ZIT8150777", gegenpartei: "DHL AG", kategorie: "st_eust", ...o });
const offen = L.offeneZollBuchungen([
  zb({}),
  zb({ zweck: "/OBO/DHL EXPRESS GERMANY GMBH/INV/ZIT8000001", betrag: -500 }),
  zb({ zweck: "RG.-Nr.. 26 33474 / Kundennr.. 180590 / Hairvenly", gegenpartei: "Carl Ungewitter Trinidad Lake", betrag: -2000 }),
  zb({ kategorie: "aus_versand", zweck: "/OBO/DHL PAKET GMBH/ZIT8999999" }),
  zb({ betrag: 100 }),
], ["zit 8000001"]);
check("Offene Zoll-Buchungen: ZIT + Ungewitter, eingetragene/fremde/Gutschrift raus", offen.map((b) => [b.art, b.nummern, b.betragEur]), [["dhl", ["ZIT8150777"], 8000], ["ungewitter", ["26 33474"], 2000]]);
const zv = L.zollVermutungen(
  [{ id: "a", art: "dhl", versandAm: "2026-10-10", eur: 5000 }, { id: "b", art: "dhl", versandAm: "2026-10-12", eur: 4000 }, { id: "c", art: "dhl", versandAm: "2026-10-20", eur: 1000 }, { id: "d", art: "ungewitter", versandAm: "2026-10-01", eur: 1000 }],
  [{ datum: "2026-10-16", betragEur: 8000, nummern: ["ZIT1"], art: "dhl" }],
);
check("Vermutung: älteste Sendung zuerst, Abbuchung deckt mehrere", [zv.get("a"), zv.get("b")].map((v) => [v.anteilEur, v.vollstaendig, v.betragEur]), [[5000, true, 8000], [3000, false, 8000]]);
check("Vermutung: Abbuchung vor dem Versand / anderer Verzoller zählt nicht", [zv.has("c"), zv.has("d")], [false, false]);
// User 24.11.2026: Status „Verzollung“ am selben Tag gesetzt, an dem Ungewitter abgebucht hat → muss zählen
check("Vermutung: Abbuchung am Markier-Tag zählt", L.zollVermutungen([{ id: "a", art: "dhl", versandAm: "2026-10-16", eur: 5000 }], [{ datum: "2026-10-16", betragEur: 8000, nummern: ["ZIT1"], art: "dhl" }]).get("a")?.vollstaendig, true);
check("Vermutung: Abbuchung 2 Tage vor dem Markieren zählt (Status nachgetragen)", L.zollVermutungen([{ id: "a", art: "ungewitter", versandAm: "2026-10-16", eur: 5000 }], [{ datum: "2026-10-14", betragEur: 8000, nummern: ["26 1"], art: "ungewitter" }]).size, 1);
check("Vermutung: Abbuchung 3 Tage vorher zählt nicht", L.zollVermutungen([{ id: "a", art: "ungewitter", versandAm: "2026-10-16", eur: 5000 }], [{ datum: "2026-10-13", betragEur: 8000, nummern: ["26 1"], art: "ungewitter" }]).size, 0);
const drei = L.zollVermutungen(["x", "y", "z"].map((id, i) => ({ id, art: "ungewitter", versandAm: "2026-11-24", eur: [22600, 3230, 2700][i] })), [{ datum: "2026-11-24", betragEur: 26676.11, nummern: ["26 33620"], art: "ungewitter" }]);
check("Drei Ebru-Sendungen, eine Ungewitter-Rechnung: verteilt, Rest offen", ["x", "y", "z"].map((id) => [drei.get(id)?.vollstaendig ?? false, Math.round(drei.get(id)?.anteilEur ?? 0)]), [[true, 22600], [true, 3230], [false, 846]]);
const zbRoh = (o, b = {}) => roh({ bestellungen: [best({ restUsd: 0, status: "shipped", versandAm: "2026-10-15", ...b })], zollBuchungen: [{ datum: "2026-10-16", betragEur: 8000, nummern: ["ZIT8150777"], art: "dhl" }], ...o });
const pzv = L.prognose(zbRoh({}), E0);
check("Abgebucht nach Versand, nicht zugeordnet: keine Einfuhr mehr in der Vorschau", [pzv.ereignisse.filter((x) => x.art === "einfuhr").length, pzv.bestellungen[0].einfuhr, pzv.bestellungen[0].einfuhrVermutung.nummern], [0, null, ["ZIT8150777"]]);
check("Kleinere Abbuchung: nur der Rest bleibt", L.prognose(zbRoh({ zollBuchungen: [{ datum: "2026-10-16", betragEur: 3000, nummern: ["ZIT1"], art: "dhl" }] }), E0).ereignisse.filter((x) => x.art === "einfuhr").map((x) => x.betrag), [-4600]);
check("Schalter aus: Schätzung bleibt", L.prognose(zbRoh({}), { ...E0, zollAbbuchungenVerrechnen: false }).ereignisse.filter((x) => x.art === "einfuhr").map((x) => x.betrag), [-7600]);
check("Ohne Versandtag: keine Vermutung", L.prognose(zbRoh({}, { versandAm: null }), E0).ereignisse.filter((x) => x.art === "einfuhr").map((x) => x.betrag), [-7600]);
check("Noch nicht versendet: keine Vermutung", L.prognose(zbRoh({}, { status: "ready_to_ship" }), E0).bestellungen[0].einfuhrVermutung, null);
check("Eigene Nummer eingetragen: keine Vermutung", L.prognose(zbRoh({}, { einfuhrRechnung: "ZIT7777777", einfuhrZahlung: ezNichts }), E0).bestellungen[0].einfuhrVermutung, null);
const pvE = L.prognose(roh({ einfuhrAndere: [ea({ status: "shipped", versandAm: "2026-10-15" })], zollBuchungen: [{ datum: "2026-10-17", betragEur: 9000, nummern: ["26 33474"], art: "ungewitter" }] }), E0);
check("Ebru: Ungewitter-Abbuchung nach Versand verrechnet", [einf(pvE), pvE.einfuhrAndere[0].einfuhrVermutung.nummern], [[], ["26 33474"]]);

// Eingetragene Zahlungen, die das Konto noch nicht zeigt (06.11.2026: 3 Amanda-Anzahlungen, Bank erst nach 1–3 Tagen)
check("USD aus Verwendungszweck", [L.usdImZweck("FXP/261029BIC DHBKHKHHXXXUSD12190,03 1,10810INVOICE"), L.usdImZweck("EMPF. CN BETRAG. USD       -6.142,00KURS."), L.usdImZweck("SEPA")], [[12190.03], [6142], []]);
const zt = (o) => ({ datum: "2026-10-16", betrag: -10000, zweck: "FXP/x BIC DHBKHKHHXXXUSD13000,00 1,11", kategorie: "aus_wareneinkauf", ...o });
const zu = (o) => ({ id: "z", datum: "2026-10-16", usd: 13000, ...o });
check("Zahlung mit passender Abbuchung: nicht unterwegs", L.zahlungenOhneAbbuchung([zu({})], [zt({})], "2026-10-18").length, 0);
check("Zahlung ohne Abbuchung: unterwegs", L.zahlungenOhneAbbuchung([zu({})], [zt({ zweck: "USD12999,00" })], "2026-10-18").map((z) => z.id), ["z"]);
check("Gebühren-Zeile mit gleichem USD-Betrag zählt nicht", L.zahlungenOhneAbbuchung([zu({})], [zt({ betrag: -22.5, kategorie: "aus_bank", zweck: "GEBUEHRENUSD 13000,00" })], "2026-10-18").length, 1);
check("Zwei gleiche Zahlungen, eine Abbuchung: eine bleibt unterwegs", L.zahlungenOhneAbbuchung([zu({ id: "a" }), zu({ id: "b" })], [zt({})], "2026-10-18").length, 1);
check("Ältere Zahlung (>10 Tage): nicht mehr unterwegs", L.zahlungenOhneAbbuchung([zu({ datum: "2026-10-01" })], [], "2026-10-18").length, 0);
const pun = L.prognose(roh({ zahlungenUnterwegs: [{ id: "z", orderId: "x", label: "Amanda 03.08.2026", lieferant: "Amanda", datum: "2026-10-16", usd: 12500, art: "amanda" }] }), E0);
check("Unterwegs: heute abgezogen", pun.ereignisse.filter((x) => x.unterwegs).map((x) => [x.datum, x.betrag, x.art]), [["2026-10-17", -10000, "lieferant"]]);
check("Unterwegs: senkt den Tiefpunkt", pun.tiefpunkt.saldo < L.prognose(roh(), E0).tiefpunkt.saldo, true);
const pun2 = L.prognose(roh({ bestellungen: [best({ id: "x" })], zahlungenUnterwegs: [{ id: "z", orderId: "x", label: "B", lieferant: "Amanda", datum: "2026-10-16", usd: 5000, art: "amanda" }] }), E0);
check("Unterwegs: Ampel/Termin der Bestellung unverändert", pun2.bestellungen[0].zahlDatum, L.prognose(roh({ bestellungen: [best({ id: "x" })] }), E0).bestellungen[0].zahlDatum);
check("Unterwegs Ebru: als Raten-Abgang", L.prognose(roh({ zahlungenUnterwegs: [{ id: "z", orderId: "y", label: "EHL1", lieferant: "Ebru (CN + TR)", datum: "2026-10-16", usd: 12500, art: "raten" }] }), E0).ereignisse.filter((x) => x.unterwegs).map((x) => [x.art, x.ratenLieferant]), [["manuell", "Ebru (CN + TR)"]]);

// Rhythmuswechsel (User 12.11.2026: ab 07.12. jede Woche eine Ebru-Rate)
const rw = (regel, raten = {}) => L.prognose(roh({ ratenPositionen: [mp({ restUsd: 400000 })], letzteZahlung: { [EB]: "2026-10-19" }, ...vs({}, raten) }), { ...E0, horizontTage: 90, ratenLieferanten: [{ name: "Ebru", rateUsd: 40000, fristTage: 14, abstandTage: 14, bankMuster: "X", ...regel }] }).ereignisse.filter((x) => x.art === "manuell").map((x) => x.datum);
check("Ab 07.12. wöchentlich: Rate nach altem Rhythmus über den Wechsel hinaus → am Wechseltag", rw({ wechselAb: "2026-12-07", abstandTageAb: 7 }).slice(0, 7), ["2026-11-02", "2026-11-16", "2026-11-30", "2026-12-07", "2026-12-14", "2026-12-21", "2026-12-28"]);
check("Ab 07.12. wöchentlich mit verschobener Rate 1 (01.12.)", rw({ wechselAb: "2026-12-07", abstandTageAb: 7 }, { [EB]: { datum: "2026-12-01", notiz: null, basisZahlung: "2026-10-19" } }).slice(0, 4), ["2026-12-01", "2026-12-07", "2026-12-14", "2026-12-21"]);
check("Ohne Wechsel unverändert", rw({}).slice(0, 3), ["2026-11-02", "2026-11-16", "2026-11-30"]);

// Flaute nach der Aktion (Bank 2025/26: 08.12.–04.01. nur 57 % der normalen Eingänge)
const aktNl = (nachlauf) => ({ ...E0, horizontTage: 120, aktion: { aktiv: false, label: "BF", von: "2026-11-15", bis: "2026-11-30", mehrumsatzBrutto: 0, profil: [], verzugTage: 0, auszahlungProzent: 100, quelle: "", nachlauf } });
const nlOhne = L.prognose(roh(), aktNl(null));
const nlMit = L.prognose(roh(), aktNl({ aktiv: true, quelle: "", abschnitte: [{ von: "2026-12-08", bis: "2026-12-17", faktor: 0.5 }] }));
const tagN = (p, d) => p.tage.find((t) => t.datum === d).saldo;
const normalTag = nlOhne.einnahmenProTag;
check("Flaute: 10 Tage × halbe Einnahmen weniger", Math.round(tagN(nlOhne, "2026-12-20") - tagN(nlMit, "2026-12-20")), Math.round(normalTag * 0.5 * 10));
check("Flaute: Summe im Ergebnis", Math.round(nlMit.nachlaufSumme), -Math.round(normalTag * 0.5 * 10));
check("Flaute aus: nichts", L.prognose(roh(), aktNl({ aktiv: false, quelle: "", abschnitte: [{ von: "2026-12-08", bis: "2026-12-17", faktor: 0.5 }] })).nachlaufSumme, 0);
check("Flaute vor dem Start zählt nicht", L.prognose(roh(), aktNl({ aktiv: true, quelle: "", abschnitte: [{ von: "2026-10-01", bis: "2026-10-10", faktor: 0.5 }] })).nachlaufSumme, 0);

// ── Szenario: Lieferanten glätten (User 18.11.2026: "so bezahlen, dass wir keine Engpässe bekommen") ──
const zweiBest = [best({ id: "a", label: "A", eta: "2026-10-25", invoiceUsd: 150000, restUsd: 150000 }), best({ id: "b", label: "Bb", eta: "2026-10-30", invoiceUsd: 25000, restUsd: 25000 })];
const SZ = { glaetten: true, minTeilEur: 5000, nurNoetigstes: false, amandaKgMonat: 0, ebruKgMonat: 0 };
const ohneG = L.prognose(roh({ bestellungen: zweiBest }), E0);
const mitG = L.prognose(roh({ bestellungen: zweiBest }), E0, SZ);
check("Glätten: ohne Szenario Lücke", ohneG.tiefpunkt.saldo < 0, true);
check("Glätten: Konto bleibt über der Reserve", mitG.tiefpunkt.saldo >= 20000 - 0.01, true);
check("Glätten: nie früher als geplant", mitG.ereignisse.filter((x) => x.art === "lieferant").every((x) => !x.glattVon || x.datum >= x.glattVon), true);
const liefSum = (pp) => -pp.ereignisse.filter((x) => x.art === "lieferant").reduce((s, x) => s + x.betrag, 0);
check("Glätten: bezahlt + offen am Ende = vorher", Math.round(liefSum(mitG) + mitG.glaettung.offenAmEnde), Math.round(liefSum(ohneG)));
check("Glätten: Reihenfolge — ältere Bestellung zuerst fertig", mitG.ereignisse.filter((x) => x.orderId === "b" && x.art === "lieferant").every((x) => x.datum >= mitG.ereignisse.filter((y) => y.orderId === "a" && y.art === "lieferant").map((y) => y.datum).sort().at(-1)), true);
check("Glätten: Teilzahlungen ≥ Mindestbetrag (außer Restbetrag)", mitG.ereignisse.filter((x) => x.art === "lieferant" && x.label.includes("Teilzahlung")).slice(0, -1).every((x) => -x.betrag >= 5000), true);
const klein = L.prognose(roh({ bestellungen: [best({ invoiceUsd: 10000, restUsd: 10000 })] }), E0, SZ);
check("Glätten ohne Engpass: nichts verschoben", [klein.glaettung.verschoben, klein.glaettung.geteilt, klein.glaettung.offenAmEnde], [0, 0, 0]);
check("Glätten ohne Engpass: gleiche Kurve", klein.tage.at(-1).saldo, L.prognose(roh({ bestellungen: [best({ invoiceUsd: 10000, restUsd: 10000 })] }), E0).tage.at(-1).saldo);
check("Glätten aus = Szenario null", L.prognose(roh({ bestellungen: zweiBest }), E0, { ...SZ, glaetten: false }).tiefpunkt, ohneG.tiefpunkt);

const spaet = L.prognose(roh({ bestellungen: [best({ id: "s", eta: "2027-03-01", invoiceUsd: 10000, restUsd: 10000 })] }), E0, SZ);
check("Glätten: Zahlung nach dem Vorschau-Ende zählt nicht als 'passt nicht mehr'", [spaet.glaettung.offenAmEnde, spaet.ereignisse.filter((x) => x.orderId === "s" && x.art === "lieferant").map((x) => x.datum)], [0, ["2027-02-22"]]);

// ── Szenario: nur das Nötigste nachbestellen ────────────────────────────────
const nbRoh = roh({ nachbestellung: { kgProMonatAuto: 40, kgVerbrauchMonat: 30, usdProKgAuto: 1000, leadWochen: 2, letzteBestellung: "2026-10-10" } });
const nbSum = (pp) => -pp.ereignisse.filter((x) => x.art === "nachbestellung").reduce((s, x) => s + x.betrag, 0);
const nbVoll = L.prognose(nbRoh, { ...E0, nachbestellungenEinrechnen: true });
const nbMin = L.prognose(nbRoh, { ...E0, nachbestellungenEinrechnen: true }, { ...SZ, glaetten: false, nurNoetigstes: true, amandaKgMonat: 5, ebruKgMonat: 0 });
check("Nötigstes: ein Sechstel der Verbrauchs-Bestellungen (±1 %, kg auf 0,1 gerundet)", Math.abs(nbSum(nbMin) * 6 / nbSum(nbVoll) - 1) < 0.01, true);
check("Nötigstes ohne Lagerbestand: Warnung statt stiller Annahme", nbMin.hinweise.some((h) => h.includes("Lagerbestand nicht verfügbar")), true);

// Bestand gekoppelt (User 19.11.2026: "auf Dauer" — Mindestbedarf nur solange Übervorrat da ist)
const tage14 = (n) => Array.from({ length: n }, (_, i) => L.plusTage("2026-11-20", 14 * i));
const bm = (o) => L.bedarfsMengen({ bestellTage: tage14(40), start: "2026-11-19", leadTage: 56, abstandTage: 14, verbrauchKgMonat: 57, mindestKgMonat: 24, zielMonate: 3, verkaufbarKg: 440, ...o });
const r1 = bm({});
const vProB = (57 * 12 * 14) / 365, mProB = (24 * 12 * 14) / 365;
check("Bedarf: erst Mindestbedarf", Math.abs(r1.kg[0] - mProB) < 0.1, true);
check("Bedarf: Umstieg kommt (Übervorrat ist endlich)", r1.umstieg !== null, true);
check("Bedarf: Umstieg ungefähr wenn Bestand aufs Ziel sinkt (~6–8 Monate)", r1.umstieg >= "2027-04-01" && r1.umstieg <= "2027-08-01", true);
check("Bedarf: auf Dauer = Verbrauch (letzte 10 Bestellungen im Schnitt)", Math.abs(r1.kg.slice(-10).reduce((a, b) => a + b, 0) / 10 - vProB) < 0.5, true);
check("Bedarf: nie mehr als doppelter Verbrauch je Bestellung", r1.kg.every((k) => k <= 2 * vProB + 0.1), true);
const proj = (r, i) => 440 - (57 * 12 / 365) * L.tageZwischen("2026-11-19", L.plusTage(tage14(40)[i], 56)) + r.kg.slice(0, i + 1).reduce((a, b) => a + b, 0);
check("Bedarf: Bestand fällt nach dem Umstieg nicht unter 2 Monate Verbrauch", tage14(40).every((d, i) => d < L.plusTage(r1.umstieg, 60) || proj(r1, i) >= 2 * 57), true);
check("Bedarf: kein Übervorrat → sofort voller Verbrauch", Math.abs(bm({ verkaufbarKg: 171 }).kg[0] - vProB) < 0.6 || bm({ verkaufbarKg: 171 }).kg[0] > vProB, true);
check("Bedarf: Mindestbedarf nie über Verbrauch", L.bedarfsMengen({ bestellTage: tage14(3), start: "2026-11-19", leadTage: 56, abstandTage: 14, verbrauchKgMonat: 10, mindestKgMonat: 24, zielMonate: 3, verkaufbarKg: 1000 }).kg.every((k) => k <= (10 * 12 * 14) / 365 + 0.1), true);
const nbLager = L.prognose({ ...nbRoh, lagerKg: { glatt: 400, wellig: 0, stand: null } }, { ...E0, horizontTage: 365, nachbestellungenEinrechnen: true }, { ...SZ, glaetten: false, nurNoetigstes: true, amandaKgMonat: 5, ebruKgMonat: 0, zielMonate: 3, ladenhueterGlattKg: 50, ladenhueterWelligKg: 0 });
check("Prognose: Bedarfsplan glatt mit verkaufbar = Lager + unterwegs − Ladenhüter", nbLager.bedarf.glatt.verkaufbarKg, 350);
check("Prognose: Umstieg auf Verbrauch im Zeitraum", nbLager.bedarf.glatt.umstieg !== null, true);
check("Prognose: nach Umstieg mehr als Mindestbedarf", nbLager.ereignisse.filter((x) => x.art === "nachbestellung").some((x) => -x.betrag > (5 * 12 * 14 / 365) * 1000 / 1.25 + 1), true);

// ── Weitere Aktionen (Ladenhüter-Sale 12.–15.01.2027) ───────────────────────
const sale = { aktiv: true, label: "Sale", von: "2026-11-01", bis: "2026-11-04", mehrumsatzBrutto: 40000, profil: [], verzugTage: 2, auszahlungProzent: 100, quelle: "" };
const mitSale = L.prognose(roh(), { ...E0, weitereAktionen: [sale] });
check("Weitere Aktion: Eingänge = Mehrumsatz", Math.round(mitSale.ereignisse.filter((x) => x.art === "aktion").reduce((s, x) => s + x.betrag, 0)), 40000);
check("Weitere Aktion: gleichmäßig, mit Verzug", mitSale.ereignisse.filter((x) => x.art === "aktion").map((x) => [x.datum, x.betrag]), [["2026-11-03", 10000], ["2026-11-04", 10000], ["2026-11-05", 10000], ["2026-11-06", 10000]]);
check("Weitere Aktion inaktiv: nichts", L.prognose(roh(), { ...E0, weitereAktionen: [{ ...sale, aktiv: false }] }).ereignisse.filter((x) => x.art === "aktion").length, 0);
check("BF + weitere Aktion zusammen", L.prognose(roh(), { ...E0, aktion: { ...sale, label: "BF", von: "2026-11-20", bis: "2026-11-20", mehrumsatzBrutto: 5000 }, weitereAktionen: [sale] }).ereignisse.filter((x) => x.art === "aktion").length, 5);

// ── Erwartete ESt-/GewSt-Nachzahlung + angepasste Vorauszahlungen ───────────
const stRoh = (o = {}) => roh({ steuern: { ...roh().steuern, estLetzte: 1735, gewstLetzte: 1025, ...o }, steuerPrognose: { jahr: 2026, est: 120000, gewst: 60000, vzEst: 7000, vzGewst: 4000, nachEst: 113000, nachGewst: 56000, gewinnJahr: 400000, monate: 10 } });
const NZ = { aktiv: true, jahr: 2026, datum: "2027-06-30", estEur: null, gewstEur: null, vzAnpassen: true };
const pnz = L.prognose(stRoh(), { ...E0, horizontTage: 365, steuerNachzahlung: NZ });
const stz = (pp, re) => pp.ereignisse.filter((x) => x.art === "steuer" && re.test(x.label)).map((x) => [x.label.split(" (")[0], -x.betrag]);
// User 20.12.2026: Nachzahlung und nachgeforderte Vorauszahlungen der Folgejahre als ZWEI Posten
check("Nachzahlung ESt 2026 allein", stz(pnz, /ESt-Nachzahlung/), [["ESt-Nachzahlung 2026", 113000]]);
check("ESt-VZ Q1+Q2 2027 nachgefordert als eigener Posten", stz(pnz, /^ESt-Vorauszahlungen .*nachgefordert/), [["ESt-Vorauszahlungen Q1 2027 – Q2 2027 nachgefordert", 2 * (30000 - 1735)]]);
check("Nachzahlung GewSt 2026 allein", stz(pnz, /GewSt-Nachzahlung/), [["GewSt-Nachzahlung 2026", 56000]]);
check("GewSt-VZ nachgefordert als eigener Posten", stz(pnz, /^GewSt-Vorauszahlungen .*nachgefordert/).map((x) => x[1]), [2 * (15000 - 1025)]);
check("Nachforderung am selben Tag wie die Nachzahlung", pnz.ereignisse.filter((x) => /ESt-Nachzahlung|^ESt-Vorauszahlungen .*nachgefordert/.test(x.label)).map((x) => x.datum), ["2027-06-30", "2027-06-30"]);
check("ESt-VZ: vor Bescheid alt, danach Jahressteuer/4", stz(pnz, /^ESt-Vorauszahlung /).map((x) => x[1]), [1735, 1735, 1735, 30000]);
check("GewSt-VZ: Q3 2027 angepasst", stz(pnz, /^GewSt-Vorauszahlung Q3 2027/).map((x) => x[1]), [15000]);
const pnzOhneVz = L.prognose(stRoh(), { ...E0, horizontTage: 365, steuerNachzahlung: { ...NZ, vzAnpassen: false } });
check("Ohne VZ-Anpassung: nur Nachzahlung", stz(pnzOhneVz, /Nachzahlung/).map((x) => x[1]), [113000, 56000]);
check("Eigener Betrag hat Vorrang", stz(L.prognose(stRoh(), { ...E0, horizontTage: 365, steuerNachzahlung: { ...NZ, vzAnpassen: false, estEur: 90000 } }), /ESt-Nachzahlung/).map((x) => x[1]), [90000]);
check("Soll im Ledger → keine doppelte Nachzahlung", stz(L.prognose(stRoh({ sollOffen: { "est_nachzahlung|2026": 100000 }, sollFaellig: { "est_nachzahlung|2026": "2027-05-01" } }), { ...E0, horizontTage: 365, steuerNachzahlung: { ...NZ, vzAnpassen: false } }), /ESt-Nachzahlung/).length, 1);
check("Nachzahlung inaktiv: nichts", stz(L.prognose(stRoh(), { ...E0, horizontTage: 365, steuerNachzahlung: { ...NZ, aktiv: false } }), /Nachzahlung/).length, 0);
check("Ohne Hochrechnung: Hinweis statt stiller Lücke", L.prognose(roh(), { ...E0, horizontTage: 365, steuerNachzahlung: NZ }).hinweise.some((h) => h.includes("keine Hochrechnung")), true);

// User 19.11.2026: Nachzahlung 2026 erst März 2028 (Abgabe Jahresabschluss), 2025 im März 2027 (klein wegen Kaufvertrag)
const N26 = { aktiv: true, jahr: 2026, datum: "2028-03-31", estEur: null, gewstEur: null, vzAnpassen: true };
const N25 = { aktiv: true, jahr: 2025, datum: "2027-03-31", estEur: 5000, gewstEur: 2000, vzAnpassen: true };
const p28 = L.prognose(stRoh(), { ...E0, horizontTage: 548, steuerNachzahlungen: [N25, N26] });
check("März 2028: ESt-Nachzahlung 2026", stz(p28, /ESt-Nachzahlung 2026/).map((x) => x[1]), [113000]);
check("März 2028: ganzes Jahr 2027 + Q1 2028 nachgefordert (ESt)", stz(p28, /^ESt-Vorauszahlungen .*nach Bescheid 2026/), [["ESt-Vorauszahlungen Q1 2027 – Q1 2028 nachgefordert", 5 * (30000 - 1735)]]);
check("März 2028: GewSt nachgefordert (Q1 2028 am 15.02. schon fällig)", stz(p28, /^GewSt-Vorauszahlungen .*nach Bescheid 2026/).map((x) => x[1]), [5 * (15000 - 1025)]);
check("Vorauszahlungen 2027 bleiben bis zum Bescheid alt", stz(p28, /^ESt-Vorauszahlung Q[1-4] 2027/).map((x) => x[1]), [1735, 1735, 1735, 1735]);
check("2025: fester Betrag im März 2027, ohne Hochrechnung keine VZ-Änderung", stz(p28, /Nachzahlung 2025/).map((x) => [x[0], x[1]]), [["ESt-Nachzahlung 2025", 5000], ["GewSt-Nachzahlung 2025", 2000]]);
check("2025 mit 0 €: kein Termin", stz(L.prognose(stRoh(), { ...E0, horizontTage: 548, steuerNachzahlungen: [{ ...N25, estEur: 0, gewstEur: 0 }] }), /Nachzahlung 2025/).length, 0);
check("Alte Einzel-Einstellung wird übernommen", L.mitDefaults({ steuerNachzahlung: N26 }).steuerNachzahlungen, [N26]);
check("Liste hat Vorrang vor alter Einstellung", L.mitDefaults({ steuerNachzahlung: N26, steuerNachzahlungen: [] }).steuerNachzahlungen, []);

// User 28.11.2026: kg/Monat selbst wählen (z. B. Amanda 15 statt Verbrauch) — droht ein Lager-Engpass, und wann?
const lp = (o) => L.lagerProjektion({ start: "2026-12-01", ende: "2027-11-30", verkaufbarKg: 120, verbrauchKgMonat: 30.4375, ankuenfte: [], mindestKg: 56, ...o });
const lp0 = lp({});
check("Lager: ohne Nachschub unter Mindestbestand nach ~64 Tagen", lp0.engpassAb, "2027-02-02");
check("Lager: leer nach ~120 Tagen", lp0.leerAb, "2027-03-30");
const lpVoll = lp({ ankuenfte: Array.from({ length: 26 }, (_, i) => ({ datum: L.plusTage("2026-12-01", 14 * i), kg: 14 })) });
check("Lager: Nachschub = Verbrauch → kein Engpass", [lpVoll.engpassAb, lpVoll.leerAb], [null, null]);
const lpHalb = lp({ ankuenfte: Array.from({ length: 26 }, (_, i) => ({ datum: L.plusTage("2026-12-01", 14 * i), kg: 7 })) });
check("Lager: halber Nachschub → Engpass später als ohne", lpHalb.engpassAb > lp0.engpassAb && lpHalb.engpassAb !== null, true);
const nbRohL = (o = {}) => roh({ lagerKg: { glatt: 200, wellig: 0, stand: null }, nachbestellung: { kgProMonatAuto: 40, kgVerbrauchMonat: 30, usdProKgAuto: 1000, leadWochen: 6, letzteBestellung: "2026-10-10" }, ...o });
const pVerbr = L.prognose(nbRohL(), { ...E0, horizontTage: 365, nachbestellungenEinrechnen: true });
const p15 = L.prognose(nbRohL(), { ...E0, horizontTage: 365, nachbestellungenEinrechnen: true, nachbestellKgMonat: 15 });
check("Prognose: Lagerprojektion glatt vorhanden, Verbrauch bleibt Verbrauch", [pVerbr.lager.glatt.verbrauchKgMonat, p15.lager.glatt.verbrauchKgMonat], [30, 30]);
check("Prognose: verkaufbar = Lager − Ladenhüter-Standard (56)", pVerbr.lager.glatt.verkaufbarKg, 144);
check("Prognose: bei Verbrauch kein Leerlaufen im Jahr", pVerbr.lager.glatt.leerAb, null);
check("Prognose: 15 statt 30 kg → Engpass im Zeitraum", p15.lager.glatt.engpassAb !== null, true);
check("Prognose: 15 kg spart Geld (Kontostand am Ende höher)", p15.tage.at(-1).saldo > pVerbr.tage.at(-1).saldo, true);
check("Prognose: Mindestbestand = Verbrauch × (Lieferzeit + Abstand)", pVerbr.lager.glatt.mindestKg, Math.round((30 * (42 + 14) / (365 / 12)) * 100) / 100);
check("Prognose ohne Lagerbestand: keine Projektion", L.prognose(roh(), E0).lager.glatt, null);

// User 03.12.2026: Stripe zahlt werktags aus; Eingang an bereits gebuchtem Tag nicht doppelt
check("Werktage: Fr + 3 = Mi", L.plusWerktage("2026-11-13", 3), "2026-11-18");
check("Werktage: Sa + 3 = Mi", L.plusWerktage("2026-11-28", 3), "2026-12-02");
const bf = { aktiv: true, label: "BF", von: "2026-11-27", bis: "2026-11-30", mehrumsatzBrutto: 40000, profil: [], verzugTage: 3, auszahlungProzent: 100, quelle: "" };
const bfRoh = roh({ heute: "2026-12-03", saldoStand: "2026-12-03" });
check("Aktion: Eingang am schon gebuchten Tag (heute geladen) zählt nicht doppelt", L.prognose(bfRoh, { ...E0, aktion: bf }).ereignisse.filter((x) => x.art === "aktion").length, 0);
check("Aktion: ohne heutige Buchungen zählt der heutige Eingang noch", L.prognose(roh({ heute: "2026-12-03", saldoStand: "2026-12-02" }), { ...E0, aktion: bf }).ereignisse.filter((x) => x.art === "aktion").map((x) => x.datum), ["2026-12-03"]);

// User 08.12.2026: Ø Einnahmen sprang mit November (Black Friday) im Basiszeitraum — Aktion nicht doppelt zählen
const nbBasis = { basis: { monate: ["2026-09", "2026-10", "2026-11"], tage: 91, einnahmen: 91 * 7000 + 150000, laufend: [], andereLieferanten: 0, monatsWerte: [] } };
const bfAkt = { aktiv: true, label: "BF", von: "2026-11-13", bis: "2026-11-22", mehrumsatzBrutto: 150000, profil: [], verzugTage: 3, auszahlungProzent: 100, quelle: "" };
check("Normale Einnahmen: BF-Mehrumsatz im Basiszeitraum wird herausgerechnet", L.normaleEinnahmen(nbBasis, { aktion: bfAkt, weitereAktionen: [] }).proTag, 7000);
check("Normale Einnahmen: ohne Aktion = roh", L.normaleEinnahmen(nbBasis, { aktion: null, weitereAktionen: [] }).proTag, Math.round(((91 * 7000 + 150000) / 91) * 100) / 100);
check("Normale Einnahmen: Aktion außerhalb der Basis zählt nicht", L.normaleEinnahmen(nbBasis, { aktion: { ...bfAkt, von: "2027-11-13", bis: "2027-11-22" }, weitereAktionen: [] }).aktionImBasis, 0);
const nbFl = { basis: { ...nbBasis.basis, einnahmen: 91 * 7000 - 10 * 7000 * 0.5 } };
check("Normale Einnahmen: Flaute-Tage im Basiszeitraum hochgerechnet", L.normaleEinnahmen(nbFl, { aktion: { ...bfAkt, mehrumsatzBrutto: 0.01, nachlauf: { aktiv: true, quelle: "", abschnitte: [{ von: "2026-11-01", bis: "2026-11-10", faktor: 0.5 }] } }, weitereAktionen: [] }).proTag, 7000);

// User 10.12.2026: „Rate 14/30 — haben wir noch 30 Raten offen?“ → Anzahl nur für offene Rechnungen
const rl = L.prognose(roh({ ratenPositionen: [{ id: "r1", label: "EHL1", lieferant: "Ebru (CN + TR)", datum: "2026-10-01", restUsd: 80000 }], letzteZahlung: { "Ebru (CN + TR)": "2026-10-10" }, ebruNachbestellung: { lieferant: "Ebru (CN + TR)", kgProMonatAuto: 60, usdProKgAuto: 1000, leadWochen: 2, kgVerbrauchMonat: 60, letzteBestellung: "2026-10-10" }, einfuhrAndere: [] }), { ...E0, horizontTage: 120, ebruNachbestellungenEinrechnen: true }).ereignisse.filter((x) => x.art === "manuell").map((x) => x.label.split(" · ")[0]);
check("Raten: Nummer/Anzahl nur für offene Rechnungen", rl.slice(0, 2), ["Ebru (CN + TR) Rate 1/2", "Ebru (CN + TR) Rate 2/2"]);
check("Raten: danach als Rate für Nachbestellungen", rl.slice(2).every((x) => /Rate \d+ für Nachbestellungen$/.test(x)) && rl.length > 2, true);

// User 14.12.2026: Schalter „Tagesgenau“ — echte Tage statt Ø, gleiche Summe
{
  // Basis Sep–Nov (91 Tage = 13 je Wochentag): Einnahmen nur Mo–Fr, Gehalt am 1., Kredit am 15.
  const wt = [0, 1, 1, 1, 1, 1, 0].map((x, i) => ({ summe: x * 13 * 9100 * (i === 1 ? 1.4 : 0.9), tage: 13 }));
  const einn = wt.reduce((s2, w) => s2 + w.summe, 0);
  const tb = roh({
    heute: "2026-12-14", saldoStand: "2026-12-13",
    basis: {
      monate: ["2026-09", "2026-10", "2026-11"], tage: 91, einnahmen: einn, andereLieferanten: 0, monatsWerte: [],
      laufend: [{ kategorie: "umbuchung_gehalt", summe: -60000 }, { kategorie: "aus_kredit", summe: -15000 }],
      tagesMuster: { einnahmenWochentag: wt, laufendTage: [{ kategorie: "umbuchung_gehalt", tag: 1, summe: -60000 }, { kategorie: "aus_kredit", tag: 15, summe: -15000 }] },
    },
  });
  const eT = { ...E0, horizontTage: 90, aktion: null, weitereAktionen: [], steuernEinrechnen: false };
  const glatt = L.prognose(tb, eT);
  const genau = L.prognose(tb, eT, null, { tagesgenau: true });
  const f = new Map(genau.tagesFluss.map((x) => [x.datum, x]));
  check("Tagesgenau: Samstag keine Einnahmen", f.get("2026-12-19").einnahmen, 0);
  check("Tagesgenau: Montag mehr als Dienstag", f.get("2026-12-21").einnahmen > f.get("2026-12-22").einnahmen, true);
  check("Tagesgenau: Gehalt am 01.01. (Fr) als Block = Monatsschnitt", Math.round(f.get("2027-01-01").abgaenge.find((a) => a.kategorie === "umbuchung_gehalt")?.betrag), Math.round((-60000 / 91) * (365 / 12)));
  check("Tagesgenau: Kredit am 15.01. (Fr)", f.get("2027-01-15").abgaenge.some((a) => a.kategorie === "aus_kredit"), true);
  check("Tagesgenau: Wochenende → Montag (15.05.27 ist Sa → 17.05.)", (() => { const g = L.prognose(tb, { ...eT, horizontTage: 200 }, null, { tagesgenau: true }); const m = new Map(g.tagesFluss.map((x) => [x.datum, x])); return [m.get("2027-05-15").abgaenge.length, m.get("2027-05-17").abgaenge.some((a) => a.kategorie === "aus_kredit")]; })(), [0, true]);
  check("Tagesgenau: an Tagen ohne Muster nur Einnahmen", f.get("2026-12-22").abgaenge.length, 0);
  // Über ganze Wochen/Monate gleich viel wie der Ø — nur das Wann ändert sich (±2 % durch Monatslängen/Wochenreste)
  const endeG = glatt.tage.at(-1).saldo, endeT = genau.tage.at(-1).saldo;
  check("Tagesgenau: Endstand ≈ Ø-Ansicht", Math.abs(endeT - endeG) < Math.abs(glatt.tage.at(-1).saldo - glatt.tage[0].saldo) * 0.05 + 5000, true);
  check("Tagesgenau: Tiefpunkt nie höher als Ø-Ansicht + Rundung", genau.tiefpunkt.saldo <= glatt.tiefpunkt.saldo + 5000, true);
  check("Ohne Muster (alte Rohdaten): tagesgenau = Ø", L.prognose(roh(), E0, null, { tagesgenau: true }).tage.at(-1).saldo, L.prognose(roh(), E0).tage.at(-1).saldo);
  check("Standard ohne Option: kein tagesFluss", glatt.tagesFluss, null);
}

// Defaults
check("Defaults vollständig", Object.keys(L.mitDefaults({})).length, Object.keys(L.LIQ_DEFAULTS).length);

console.log(`liquiditaet: ${pass} ok, ${fail} Fehler`);
if (fail) { console.log(fails.join("\n")); process.exit(1); }
