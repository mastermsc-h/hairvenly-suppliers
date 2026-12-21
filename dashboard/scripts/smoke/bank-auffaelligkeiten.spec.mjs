/**
 * SMOKE-TEST: Auffälligkeiten auf den Konten (src/lib/bank/auffaelligkeiten.ts) +
 * Import-Sperre gegen doppelte Umsätze in anderer BIC-Schreibweise (src/lib/bank/rows.ts).
 * KERN-INVARIANTEN:
 *  - echte Probleme werden gemeldet (Rücklastschrift, Mahnung, doppelte Miete, Konto im Minus …)
 *  - Routine wird NICHT gemeldet (wiederkehrende 500-€-Kartenzahlungen, schwankende Versandkosten,
 *    Finanzamt, Überträge zwischen eigenen Konten)
 *  - Import überspringt denselben Umsatz in anderer Schreibweise, behält aber echte Mehrfach-Umsätze.
 * Echte Fälle: Miete Reifen Plate Nov./Dez. 2026, AOK-Rücklastschrift 05/2026, WSG-Mahnung 10/2026.
 * Run:  node scripts/smoke/bank-auffaelligkeiten.spec.mjs
 */
import { readFileSync } from "fs";
import ts from "typescript";
const tr = (p) => ts.transpileModule(readFileSync(p, "utf8"), { compilerOptions: { module: "ESNext", target: "ES2022" } }).outputText;
const load = (p) => import("data:text/javascript;base64," + Buffer.from(tr(p)).toString("base64"));
const datevUrl = "data:text/javascript;base64," + Buffer.from(tr("src/lib/lohn/datev.ts")).toString("base64");
const A = await import("data:text/javascript;base64," + Buffer.from(tr("src/lib/bank/auffaelligkeiten.ts").replace(/from "\.\.\/lohn\/datev"/, `from "${datevUrl}"`)).toString("base64"));
const R = await load("src/lib/bank/rows.ts");

let pass = 0, fail = 0; const fails = [];
const check = (n, a, e) => { const x = JSON.stringify(a), y = JSON.stringify(e); if (x === y) pass++; else { fail++; fails.push(`[X] ${n}: erwartet ${y}, bekam ${x}`); } };

const SPK = "DE55290501010084626019", TARGO = "DE21300209005360977267";
let n = 0;
const tx = (d, amount, name, purpose = "", kategorie = null, konto = SPK) => ({ id: `00000000-0000-0000-0000-${String(++n).padStart(12, "0")}`, account_iban: konto, booking_date: d, amount, counterparty_name: name, purpose, posting_text: null, kategorie });
const opts = (extra = {}) => ({ heute: "2026-12-02", berlinStunde: 8, jetztMs: Date.parse("2026-12-02T07:00:00Z"), letzterAbruf: null, salden: [], ...extra });
const regeln = (txs, o = opts()) => A.pruefeKonten(txs, o).map((w) => w.regel).sort();

// Echte Zwecke der doppelt eingelesenen Miete (Sparkasse, 01./02.12.2026)
const MIETE_A = "AUSFÜHRUNG DAUERAUFTRAG     AUFTRAGSNUMMER 0300001 IBAN:DE30280200504660658800       BIC:OLBODEH2XXX MIETE FUER DIE LADENFLAECHE HANS-BOECKLER-STR. 60";
const MIETE_B = "AUSFÜHRUNG DAUERAUFTRAG     AUFTRAGSNUMMER 0300001:OLBODEH2XXX IBAN:DE30280200504660658800 MIETE FUER DIE LADENFLAECHE HANS-BOECKLER-STR. 60";

check("normZweck gleich (rows)", R.normZweck(MIETE_A) === R.normZweck(MIETE_B), true);
check("normZweck gleich (auffaelligkeiten)", A.normZweck(MIETE_A) === A.normZweck(MIETE_B), true);
check("normZweck trennt andere Aufträge", R.normZweck(MIETE_A) === R.normZweck(MIETE_A.replace("0300001", "0300002")), false);

// ── Import-Sperre ──
const row = (purpose, amount = -3439.1) => ({ booking_date: "2026-12-01", value_date: null, amount, currency: "EUR", counterparty_name: "REIFEN PLATE", counterparty_iban: null, purpose, posting_text: null, end_to_end_ref: null, account_iban: SPK });
{
  const bestand = [{ key: "k-alt#1", inhalt: R.inhaltsKey(row(MIETE_A)) }];
  check("Miete in anderer Schreibweise wird übersprungen", [...R.schonVorhanden([{ key: "k-neu#1", inhalt: R.inhaltsKey(row(MIETE_B)) }], bestand)], [0]);
  check("Neuer Umsatz bleibt", [...R.schonVorhanden([{ key: "x#1", inhalt: R.inhaltsKey(row("ANDERER ZWECK")) }], bestand)], []);
  // Kundin überweist zweimal identisch; einer ist schon da → genau einer wird übersprungen, und zwar der mit vorhandenem Schlüssel
  const k = R.inhaltsKey(row("Bestellung 29301", 120));
  check("Mehrfach-Umsatz: nur der vorhandene wird übersprungen",
    [...R.schonVorhanden([{ key: "b#1", inhalt: k }, { key: "b#2", inhalt: k }], [{ key: "b#1", inhalt: k }])], [0]);
  check("Ohne Bestand nichts überspringen", [...R.schonVorhanden([{ key: "c#1", inhalt: k }], [])], []);
}

// ── Doppelte Abbuchung ──
check("Miete doppelt (BIC-Schreibweise) → rot", regeln([
  tx("2026-11-02", -3439.1, "REIFEN PLATE ANNA PLATE GMBH U CO. KG", MIETE_A, "aus_miete"),
  tx("2026-12-01", -3439.1, "REIFEN PLATE ANNA PLATE GMBH U CO. KG", MIETE_A, "aus_miete"),
  tx("2026-12-01", -3439.1, "REIFEN PLATE ANNA PLATE GMBH U CO. KG", MIETE_B, "aus_miete"),
]), ["doppelt"]);
check("Miete einmal im Monat → nichts", regeln([
  tx("2026-11-02", -3439.1, "REIFEN PLATE", MIETE_A, "aus_miete"),
  tx("2026-12-01", -3439.1, "REIFEN PLATE", MIETE_A, "aus_miete"),
]), []);
{
  const karte = (d, t) => tx(d, -500, "Landesbank Hessen-Thüringen", `${d}T${t}Debitk.0 2029-12 Zahl.System VISA Debit`, "aus_karte");
  check("Wiederkehrende 500-€-Kartenzahlungen → nichts", regeln([
    karte("2026-10-20", "10.01"), karte("2026-10-27", "11.02"), karte("2026-11-03", "12.03"), karte("2026-11-10", "13.04"),
    karte("2026-11-17", "15.24"), karte("2026-11-18", "14.25"), karte("2026-11-20", "11.30"), karte("2026-11-20", "19.35"),
    karte("2026-11-23", "09.42"), karte("2026-11-30", "15.19"), karte("2026-11-30", "15.45"),
  ]), []);
}
check("Zwei gleiche Zahlungen an neuen Empfänger → rot", regeln([
  tx("2026-11-28", -850, "Handwerker Müller", "Rechnung 4711", "aus_sonstige"),
  tx("2026-11-30", -850, "Handwerker Müller", "Rechnung 4711 Zahlung", "aus_sonstige"),
]), ["doppelt"]);
check("Überträge eigene Konten nie doppelt", regeln([
  tx("2026-11-28", -15000, "Hairvenly", "Umbuchung", "umbuchung_gehalt"),
  tx("2026-11-30", -15000, "Hairvenly", "Umbuchung", "umbuchung_gehalt"),
]), []);

// ── Schlüsselwörter ──
check("Rücklastschrift mangels Deckung → rot", regeln([tx("2026-11-25", 8179, "AOK Bremen/Bremerhaven", "RUECKLASTSCHRIFT MANGELS DECKUNG Beitraege", "aus_sozialversicherung", TARGO)]), ["rueckbuchung"]);
check("2. Mahnung → rot", regeln([tx("2026-11-25", -3417.99, "WSG Bremen PartmbB", "2. Mahnung / Belegnr.. 1214,1216", "aus_steuerberater")]), ["mahnung"]);
check("Pfändungshinweis → rot", regeln([tx("2026-11-25", 0, null, "GESICHERTER BETRAG PFÄNDUNG       2.496,56", "info")]), ["mahnung"]);
check("Überziehungszinsen → gelb", regeln([tx("2026-11-30", -12.4, "Sparkasse", "Sollzinsen 4. Quartal", "aus_bank")]), ["zinsen"]);
check("Normale Lastschrift → nichts", regeln([tx("2026-11-25", -77.35, "Telekom", "Rechnung November", "aus_telefon")]), []);

// ── Betragsprüfungen ──
{
  const wella = (d, a) => tx(d, a, "Wella Germany GmbH", "Rechnung", "aus_material");
  check("Ungewöhnlich hoch → gelb", regeln([wella("2026-06-01", -420), wella("2026-08-01", -390), wella("2026-10-01", -450), wella("2026-11-28", -3430.88)]), ["ungewoehnlich_hoch"]);
  check("Normale Schwankung → nichts", regeln([wella("2026-06-01", -420), wella("2026-08-01", -390), wella("2026-10-01", -450), wella("2026-11-28", -610)]), []);
  const dhl = (d, a) => tx(d, a, "DHL AG", "Versand", "aus_versand");
  check("Versandkosten schwanken → nichts", regeln([dhl("2026-09-01", -300), dhl("2026-10-01", -320), dhl("2026-11-01", -310), dhl("2026-11-28", -3945)]), []);
}
check("Neuer Empfänger großer Betrag → gelb", regeln([tx("2026-11-29", -4800, "Unbekannte GmbH", "Rechnung 1", "aus_sonstige")]), ["neuer_empfaenger"]);
check("Finanzamt (neu, groß) → nichts", regeln([tx("2026-11-29", -21600, "Finanzkasse in LHK Bremen", "UMS.ST OKT.26", "st_ust")]), []);
check("Lieferant (eigene Prüfung) → nichts", regeln([tx("2026-11-29", -40000, "JUANCHENG COUNTY", "INVOICE", "aus_wareneinkauf")]), []);

// ── Zustände ──
check("Konto im Minus → rot", regeln([], opts({ salden: [{ iban: SPK, saldo: -120 }, { iban: "PAYPAL", saldo: -5 }] })), ["saldo_negativ"]);
{
  // Gehaltskonto-Vorschau: Krankenkassen am drittletzten Bankarbeitstag, Löhne am selben Tag, Miete am 1.
  // Okt. + Nov. 2026 wie echt (26.11. = drittletzter Bankarbeitstag), heute 21.12.2026
  const kk = (d, a) => tx(d, a, "AOK Niedersachsen", "Beitraege", "aus_sozialversicherung", TARGO);
  const lohn = (d, a) => tx(d, a, "ECHTZEITÜBERWEISUNG INLAND", "Gehalt", "aus_personal", TARGO);
  const miete = (d) => tx(d, -3439.1, "REIFEN PLATE", "Miete", "aus_miete", TARGO);
  const hist = [kk("2026-10-28", -20000), lohn("2026-10-28", -24000), miete("2026-10-01"),
                kk("2026-11-26", -21000), lohn("2026-11-26", -20500), miete("2026-11-02"), miete("2026-12-01")];
  const o = opts({ heute: "2026-12-21", jetztMs: Date.parse("2026-12-21T09:00:00Z"), salden: [{ iban: TARGO, saldo: 9000 }] });
  const p = A.prognoseKonto(hist, TARGO, 9000, "2026-12-21");
  check("Vorschau: erster Minus-Tag = drittletzter Bankarbeitstag (29.12., Feiertage 25./26.)", p.ersterMinus?.datum, "2026-12-29");
  check("Vorschau: Miete Dez. schon gebucht → nicht nochmal, Jan. am 04.01. (1.1. Feiertag, 2./3. WE)", p.tage.filter((t) => t.posten.some((x) => x.label === "Miete")).map((t) => t.datum), ["2027-01-04"]);
  const w = A.pruefeKonten(hist, o).find((x) => x.regel === "gehaltskonto_knapp");
  check("Warnung nennt den Tag", w?.titel.includes("Di 29.12."), true);
  check("Warnung gelb (8 Tage vorher)", w?.stufe, "gelb");
  check("Warnung rot (≤ 5 Tage vorher)", A.pruefeKonten(hist, { ...o, heute: "2026-12-24" }).find((x) => x.regel === "gehaltskonto_knapp")?.stufe, "rot");
  check("Genug Geld → keine Warnung", regeln(hist, { ...o, salden: [{ iban: TARGO, saldo: 60000 }] }), []);
  check("Löhne schon gezahlt → keine Warnung", regeln([...hist, kk("2026-12-29", -21000), lohn("2026-12-29", -20500)],
    { ...o, heute: "2026-12-30", salden: [{ iban: TARGO, saldo: 5000 }] }), []);
  check("Minus erst in > 14 Tagen → keine Warnung", regeln(hist, { ...o, heute: "2026-12-10" }), []);
  check("Nur ein Monat Historie → keine Vorschau", A.prognoseKonto([kk("2026-11-26", -21000)], TARGO, 100, "2026-12-21"), null);
  check("Bankarbeitstage: Karfreitag/Ostermontag 2027 frei", [A.istBankTag("2027-03-26"), A.istBankTag("2027-03-29"), A.istBankTag("2027-03-30")], [false, false, true]);
}
{
  // Bonus-Monate dürfen nicht als „normaler Monat“ wiederkehren (echter Fall Dez. 2026: Mehmet Nov.-Gehalt
  // 8.048 statt 3.016, Bonus-Überweisungen 28.12., Krankenkassen-Nachberechnung BARMER/AOK im Dezember).
  const p = (d, a, name, zusatz = "GEHALT") => tx(d, a, null, `ECHTZEITÜBERWEISUNG INLAND  TBOL ${name} ${zusatz}`, "aus_personal", TARGO);
  const kk = (d, a, n = "BARMER Ersatzkasse") => tx(d, a, n, "Beitraege", "aus_sozialversicherung", TARGO);
  const basis = [
    p("2026-10-02", -3015.71, "MEHMET CAKMAK"), p("2026-11-02", -3015.71, "MEHMET CAKMAK"), p("2026-12-01", -8048.21, "MEHMET CAKMAK"),
    p("2026-10-29", -1512.81, "NERMIN KAPSIZLAR"), p("2026-11-26", -1512.81, "NERMIN KAPSIZLAR"), p("2026-12-29", -1052.26, "NERMIN KAPSIZLAR"),
    p("2026-12-28", -5000, "MEHMET CAKMAK", "JAHRESBONUS"), p("2026-12-28", -5000, "MUSTAFA CAN", "WEIHNACHTSBONUS"),
    p("2026-10-02", -1778.3, "MUSTAFA CAN"), p("2026-11-02", -1778.3, "MUSTAFA CAN"), p("2026-12-02", -1778.3, "MUSTAFA CAN"),
    p("2026-12-29", -568.68, "SEDRA AHMAD"), // neue Mitarbeiterin: zählt weiter
    kk("2026-10-06", -773.63), kk("2026-11-06", -773.63), kk("2026-12-07", -4344.0),
  ];
  const v = A.prognoseKonto(basis, TARGO, 0, "2027-01-15", 35);
  const posten = (lab) => v.tage.flatMap((t) => t.posten.filter((x) => x.label === lab).map((x) => [t.datum, x.betrag]));
  const lohnFeb = v.tage.filter((t) => t.datum.startsWith("2027-02")).flatMap((t) => t.posten).filter((x) => x.label === "Löhne/Personal").reduce((a, x) => a + x.betrag, 0);
  check("Bonus im Gehalt → übliches Gehalt (Mehmet 3.016 am Mo 01.02., Mustafa 1.778 am 02.02.)", posten("Löhne/Personal").filter(([d]) => d.startsWith("2027-02")), [["2027-02-01", -3015.71], ["2027-02-02", -1778.3]]);
  check("Bonus-Überweisungen + weniger Stunden (Nermin) + Neue (Sedra) Ende Jan.", posten("Löhne/Personal").filter(([d]) => d.startsWith("2027-01")).map(([, b]) => b), [-1620.94]);
  check("Krankenkassen-Nachberechnung → üblicher Beitrag (Feb.)", posten("Krankenkassen").map(([, b]) => b), [-773.63]);
  check("Löhne Feb. ohne Bonus", Math.round(lohnFeb), -4794);
  // Neue Mitarbeiterin: Okt.-Gehalt am 02.11. nachgezahlt, Nov.-Gehalt pünktlich am 26.11. → im Dez. nur einmal (Ende)
  const tuana = [p("2026-10-29", -2000, "ALINA CHURILOVA"), p("2026-11-26", -2000, "ALINA CHURILOVA"),
                 p("2026-11-02", -1343.04, "TUANA DURMUS"), p("2026-11-26", -1343.04, "TUANA DURMUS")];
  const vt = A.prognoseKonto(tuana, TARGO, 0, "2026-12-21", 35);
  const tuanaTage = vt.tage.filter((t) => t.posten.some((x) => x.label === "Löhne/Personal")).map((t) => [t.datum, t.summe]);
  check("Nachgezahltes Gehalt zählt nicht als zweite Monatszahlung", tuanaTage, [["2026-12-29", -3343.04]]);
  // Echt zweimal im Monat (schon im Monat davor) → bleibt zweimal
  const zwei = [p("2026-10-05", -500, "AB SCHLAG"), p("2026-10-28", -900, "AB SCHLAG"), p("2026-11-05", -500, "AB SCHLAG"), p("2026-11-26", -900, "AB SCHLAG")];
  check("Zwei feste Termine im Monat bleiben", A.prognoseKonto(zwei, TARGO, 0, "2026-12-21", 35).tage.map((t) => t.datum), ["2026-12-29", "2027-01-05"]);
  // Geplante Zahlungen aus der Liquiditätsvorschau: nur Gehaltskonto-Posten, keine Steuern
  const plan = A.geplanteFuersGehaltskonto([
    { datum: "2026-12-28", betrag: 10000, notiz: "Bonus Dez. Manager: netto 2 × ~5.000 € (am 28.12. überwiesen)" },
    { datum: "2027-01-10", betrag: 8900, notiz: "Bonus Dez. Manager: Krankenkassen-Nachberechnung" },
    { datum: "2027-01-11", betrag: 5500, notiz: "Bonus Dez. Manager: zusätzliche Lohnsteuer" },
    { datum: "2027-01-20", betrag: 4000, notiz: "Neuer Laptop" },
    { datum: "kaputt", betrag: 1, notiz: "Bonus" },
  ]);
  check("Plan: Bonus + Krankenkasse ja, Lohnsteuer/Laptop nein", plan.map((z) => [z.datum, z.betrag]), [["2026-12-28", -10000], ["2027-01-10", -8900]]);
  check("Plan: Label ohne Klammer-Notiz", plan[0].label, "Geplant: Bonus Dez. Manager: netto 2 × ~5.000 €");
  const hist = [kk("2026-10-28", -20000, "AOK"), kk("2026-11-26", -21000, "AOK")];
  const ohne = A.prognoseKonto(hist, TARGO, 8000, "2026-12-21");
  const mit = A.prognoseKonto(hist, TARGO, 8000, "2026-12-21", 35, plan);
  check("Plan: Bonus am 28.12. → Minus einen Tag früher", [ohne.ersterMinus?.datum, mit.ersterMinus?.datum], ["2026-12-29", "2026-12-28"]);
  check("Plan: 10.01. (So) → Mo 11.01.", mit.tage.some((t) => t.datum === "2027-01-11" && t.posten.some((x) => x.betrag === -8900)), true);
  check("Plan: vergangener Termin zählt nicht (steckt im Kontostand)", A.prognoseKonto(hist, TARGO, 15000, "2026-12-29", 35, plan).tage.some((t) => t.posten.some((x) => x.betrag === -10000)), false);
  const w = A.pruefeKonten(hist, opts({ heute: "2026-12-21", salden: [{ iban: TARGO, saldo: 15000 }], geplantGehaltskonto: plan })).find((x) => x.regel === "gehaltskonto_knapp");
  check("Warnung nennt Liquiditätsvorschau", w?.text.includes("Liquiditätsvorschau"), true);
}
{
  // Manager: Dezember-Gehalt diesmal schon am 31.12. (statt Anfang Januar); Mustafa ab Nov. 4.800 brutto statt 2.600
  const p = (d, a, name, zusatz = "GEHALT") => tx(d, a, null, `ECHTZEITÜBERWEISUNG INLAND  TBOL ${name} ${zusatz}`, "aus_personal", TARGO);
  const hist = [p("2026-10-02", -3015.71, "MEHMET CAKMAK"), p("2026-11-02", -3015.71, "MEHMET CAKMAK"), p("2026-12-01", -3015.71, "MEHMET CAKMAK"),
                p("2026-10-02", -1778.3, "MUSTAFA CAN"), p("2026-11-02", -1778.3, "MUSTAFA CAN"),
                p("2026-10-02", -1933.96, "SEHMUS CAN"), p("2026-11-02", -1933.96, "SEHMUS CAN"), p("2026-12-01", -1989.4, "SEHMUS CAN")];
  const ta = [{ person: "mehmet cakmak", fuer_monat: "2027-01", neues_datum: "2026-12-31" }, { person: "mustafa can", fuer_monat: "2027-01", neues_datum: "2026-12-31" }];
  const geh = [{ name: "Mehmet", aenderungen: [{ ab: "2026-10-13", brutto: 4800 }] }, { name: "Mustafa", aenderungen: [{ ab: "2026-10-13", brutto: 2600 }, { ab: "2026-11-01", brutto: 4800 }] }];
  const tageVon = (v) => v.tage.map((t) => [t.datum, Math.round(t.summe)]);
  check("Ohne Änderungen: alle drei am 04.01., Mustafa mit altem Gehalt", tageVon(A.prognoseKonto(hist, TARGO, 0, "2026-12-21", 20)), [["2027-01-04", -6728]]);
  const v = A.prognoseKonto(hist, TARGO, 0, "2026-12-21", 20, [], { terminAenderungen: ta, gehaelter: geh });
  check("Manager am 31.12. (Mustafa ≈ 3.010 nach Erhöhung), Sehmus bleibt 04.01.", tageVon(v), [["2026-12-31", -6026], ["2027-01-04", -1934]]);
  check("Erhöhung gilt auch ohne Terminänderung", tageVon(A.prognoseKonto(hist, TARGO, 0, "2026-12-21", 20, [], { gehaelter: geh })), [["2027-01-04", -7960]]);
  check("Schon am 30.12. gezahlt → nicht nochmal", tageVon(A.prognoseKonto([...hist, p("2026-12-30", -3015.71, "MEHMET CAKMAK"), p("2026-12-30", -3010, "MUSTAFA CAN")], TARGO, 0, "2026-12-30", 20, [], { terminAenderungen: ta, gehaelter: geh })), [["2027-01-04", -1934]]);
  check("Im Januar: vorgezogenes Gehalt nicht nochmal am 04.01. (Sehmus mit Dez.-Betrag)", tageVon(A.prognoseKonto(hist, TARGO, 0, "2027-01-02", 5, [], { terminAenderungen: ta, gehaelter: geh })), [["2027-01-04", -1989]]);
  check("Name nicht eindeutig (zwei „Mustafa“) → keine Gehaltsanpassung", tageVon(A.prognoseKonto(hist, TARGO, 0, "2026-12-21", 20, [], { gehaelter: [...geh, { name: "Mustafa", aenderungen: [{ ab: "2026-01-01", brutto: 9000 }] }] })), [["2027-01-04", -6728]]);
}
{
  const shop = (d) => tx(d, 9000, "SHOPIFY", "SHOPIFY", "ein_shop");
  const reihe = ["2026-11-20", "2026-11-21", "2026-11-22", "2026-11-23", "2026-11-24"].map(shop);
  check("Shop-Auszahlungen seit 8 Tagen aus → rot", A.pruefeKonten(reihe, opts()).map((w) => `${w.regel}:${w.stufe}`), ["shopify_fehlt:rot"]);
  check("Shop-Auszahlung gestern → nichts", regeln([...reihe, shop("2026-12-01")]), []);
}
check("Bank-Abruf tagsüber 3 Std. alt → gelb", A.pruefeKonten([], opts({ berlinStunde: 14, jetztMs: Date.parse("2026-12-02T13:00:00Z"), letzterAbruf: "2026-12-02T10:00:00Z" })).map((w) => `${w.regel}:${w.stufe}`), ["abruf_alt:gelb"]);
check("Bank-Abruf nachts 8 Std. alt → nichts", regeln([], opts({ berlinStunde: 6, jetztMs: Date.parse("2026-12-02T05:00:00Z"), letzterAbruf: "2026-12-01T21:00:00Z" })), []);
check("Bank-Abruf 30 Std. alt → rot", A.pruefeKonten([], opts({ letzterAbruf: "2026-12-01T01:00:00Z" })).map((w) => `${w.regel}:${w.stufe}`), ["abruf_alt:rot"]);

// ── Reihenfolge + Schlüssel ──
{
  const res = A.pruefeKonten([
    tx("2026-11-29", -4800, "Unbekannte GmbH", "Rechnung 1", "aus_sonstige"),
    tx("2026-11-25", 8179, "AOK", "RUECKLASTSCHRIFT", "aus_sozialversicherung", TARGO),
  ], opts());
  check("Rot vor gelb", res.map((w) => w.stufe), ["rot", "gelb"]);
  check("Schlüssel-Format passt zur Abhak-Aktion", res.every((w) => /^[a-z_0-9]+:[0-9a-f-]{36}$/i.test(w.schluessel)), true);
}

{
  // Lohnabrechnung Dez. 2026 importiert → exakte Auszahlungen je Person + Krankenkassen-Summe am 29.12.,
  // geplante Bonus-Posten entfallen, Firmen (EGYM) und KK-Erstattungen bleiben, Ausgetretene fehlen im Januar.
  const p = (d, a, name) => tx(d, a, null, `ECHTZEITÜBERWEISUNG INLAND  TBOL ${name} GEHALT`, "aus_personal", TARGO);
  const kk = (d, a, n = "AOK") => tx(d, a, n, "Beitraege", "aus_sozialversicherung", TARGO);
  const hist = [
    p("2026-10-29", -1876.08, "TANJA DARCIN"), p("2026-11-30", -1876.08, "TANJA DARCIN"),
    p("2026-10-29", -2000.25, "THU THAO TA"), p("2026-11-26", -2000.25, "THU THAO TA"),
    p("2026-10-02", -3015.71, "MEHMET CAKMAK"), p("2026-11-02", -3015.71, "MEHMET CAKMAK"), p("2026-12-01", -3015.71, "MEHMET CAKMAK"),
    tx("2026-10-22", -351.05, "EGYM Wellpass GmbH", "Rechnung", "aus_personal", TARGO), tx("2026-11-23", -351.05, "EGYM Wellpass GmbH", "Rechnung", "aus_personal", TARGO),
    kk("2026-10-28", -20000), kk("2026-11-26", -21000),
    tx("2026-10-28", 1090, "AOK", "Erstattung", "aus_sozialversicherung", TARGO), tx("2026-11-26", 1090, "AOK", "Erstattung", "aus_sozialversicherung", TARGO),
  ];
  const abr = { monat: "2026-12", netto_summe: 0, kk_summe: 28859.38, lohnsteuer: 10819.27, kassen: [],
    personen: [{ name: "Tanja Darcin", auszahlung: 1876.08, austritt: "2026-12-31" }, { name: "Thu Thao Ta", auszahlung: 2000.25, austritt: null },
               { name: "Mehmet Cakmak", auszahlung: 8436.02, austritt: null }, { name: "Yilmaz Köksal", auszahlung: 166.8, austritt: null }] };
  const ta = [{ person: "mehmet cakmak", fuer_monat: "2027-01", neues_datum: "2026-12-31" }];
  const plan = [{ datum: "2026-12-28", betrag: -10000, label: "Geplant: Bonus" }, { datum: "2027-01-10", betrag: -8900, label: "Geplant: KK" }];
  const v = A.prognoseKonto(hist, TARGO, 0, "2026-12-21", 40, plan, { lohnabrechnungen: [abr], terminAenderungen: ta });
  const am = (d) => v.tage.find((t) => t.datum === d)?.posten.map((x) => [x.label, Math.round(x.betrag)]) ?? [];
  check("Lohnabr.: 29.12. Krankenkassen exakt + Thu Thao + Minijob", am("2026-12-29").sort(), [["Erstattung Krankenkasse", 1090], ["Krankenkassen", -28859], ["Löhne/Personal", -2167]].sort());
  check("Lohnabr.: 31.12. Tanja exakt + Mehmet inkl. Bonus (vorgezogen)", am("2026-12-31"), [["Löhne/Personal", -10312]]);
  check("Lohnabr.: geplanter Bonus/KK entfällt", v.tage.some((t) => t.posten.some((x) => x.label.startsWith("Geplant"))), false);
  check("Lohnabr.: EGYM (Firma) bleibt", am("2026-12-23"), [["Löhne/Personal", -351]]);
  check("Lohnabr.: Tanja (Austritt 31.12.) nicht mehr Ende Januar", v.tage.filter((t) => t.datum >= "2027-01-20").flatMap((t) => t.posten).filter((x) => x.label === "Löhne/Personal" && x.betrag < -1000).map((x) => Math.round(x.betrag)), [-2000]);
  const ohne = A.prognoseKonto(hist, TARGO, 0, "2026-12-21", 40, plan, { terminAenderungen: ta });
  check("Ohne Lohnabr.: Plan + Vorlage wie bisher", ohne.tage.some((t) => t.posten.some((x) => x.label === "Geplant: Bonus")), true);
}
if (fail) { console.error(fails.join("\n")); console.error(`\nFAIL: ${fail} / ${pass + fail}`); process.exit(1); }
console.log(`PASS: ${pass} / ${pass + fail}`);
