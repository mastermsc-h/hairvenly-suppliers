/**
 * SMOKE-TEST: Warnungen zu Lieferantenzahlungen (src/lib/bank/zahlungs-pruefung.ts)
 * KERN-INVARIANTEN: falsch beschriftete Raten (Teil doppelt, Rate auf schon bezahlte Rechnung)
 * werden erkannt; normale Ratenzahlungen (1/3, 2/3, 3/3 — auch mit gleichen Beträgen) NICHT.
 * Echte Fälle aus Sept. 2026 (EHL20250825 / EHL20260324).
 * Run:  node scripts/smoke/zahlungs-pruefung.spec.mjs
 */
import { readFileSync } from "fs";
import ts from "typescript";
const tr = (p) => ts.transpileModule(readFileSync(p, "utf8"), { compilerOptions: { module: "ESNext", target: "ES2022" } }).outputText;
const dataUrl = (js) => "data:text/javascript;base64," + Buffer.from(js).toString("base64");
// Abhängigkeit (parseUsd) als data:-URL einsetzen, weil data:-Module keine relativen Imports auflösen
const lz = dataUrl(tr("src/lib/bank/lieferanten-zahlungen.ts"));
const Z = await import(dataUrl(tr("src/lib/bank/zahlungs-pruefung.ts").replace(/from\s+["']\.\/lieferanten-zahlungen["']/g, `from "${lz}"`)));

let pass = 0, fail = 0; const fails = [];
const check = (n, a, e) => { const x = JSON.stringify(a), y = JSON.stringify(e); if (x === y) pass++; else { fail++; fails.push(`[X] ${n}: erwartet ${y}, bekam ${x}`); } };

let n = 0;
const ebru = (d, usd, rest) => ({ id: `t${++n}`, booking_date: d, amount: -usd * 0.86, counterparty_name: "JUANCHENG COUNTY SHUNMIN", purpose: `FXP/1BIC PCBCCNBJSDXUSD${usd.toLocaleString("de-DE", { minimumFractionDigits: 2 })} 1,16790INVOICE NR. ${rest}` });
const amanda = (d, usd, rest) => ({ id: `t${++n}`, booking_date: d, amount: -usd * 0.86, counterparty_name: "YW BEAUTY LINK HAIR", purpose: `FXP/1BIC DHBKHKHHXXXUSD${usd.toLocaleString("de-DE", { minimumFractionDigits: 2 })} 1,16370INVOICE NO ${rest}` });
const regeln = (txs, pos) => Z.pruefeZahlungen(txs, pos).map((w) => `${w.regel}:${w.rechnung}`).sort();

check("Parser Teil", [Z.zpTeil("… TEIL 2/3AWV"), Z.zpTeil("/ PART2/2 /"), Z.zpTeil("-PART 2 / EXT / PART 1/2 HA"), Z.zpTeil("ohne")], [{ k: 2, n: 3 }, { k: 2, n: 2 }, { k: 1, n: 2 }, null]);
check("Parser Rechnung", [Z.zpRechnungen("INVOICE NO AMANDAGRM20260821-PART 2 / X"), Z.zpRechnungen("MYS2025000000138 + MYS2026000000090")], [["AMANDAGRM20260821-PART2"], ["MYS2025000000138", "MYS2026000000090"]]);

// Echter Fall 1: Teil 2/2 ein zweites Mal (ein Jahr später)
check("EHL20250825 Teil 2/2 doppelt", regeln([
  ebru("2025-09-08", 53450, "EHL20250825 / X TEIL 1/2"),
  ebru("2025-10-22", 60000, "EHL20250825 / X TEIL 2/2"),
  ebru("2026-09-16", 40000, "EHL20250825 / X TEIL 2/2"),
]), ["teil_doppelt:EHL20250825"]);
// Echter Fall 2: Rechnung voll bezahlt (ohne Teil), später „Teil 1/2"
check("EHL20260324 Teil 1/2 nach Zahlung", regeln([
  ebru("2026-06-24", 68625, "EHL20260324 / X"),
  ebru("2026-09-09", 28625, "EHL20260324 / X TEIL 1/2"),
]), ["teil1_spaet:EHL20260324"]);
// Normale Ratenzahlung mit gleichen Beträgen → keine Warnung
check("Raten 1/3 2/3 3/3 ok", regeln([
  ebru("2026-09-30", 37515, "EHL20260616 / X TEIL 1/3"),
  ebru("2026-10-19", 40000, "EHL20260616 / X TEIL 2/3"),
  ebru("2026-11-18", 40000, "EHL20260616 / X TEIL 3/3"),
], [{ label: "EHL20260616", invoice_total: 117515 }]), []);
// Amanda: erste Rate ohne Teil, Rest als „Part 2/2" → ok; erst Part 1/2, Rest ohne Teil → ok
check("Amanda Rest-Muster ok", regeln([
  amanda("2025-10-06", 22584.2, "AMANDAGRM20251002 /EXT"),
  amanda("2025-11-18", 40000, "AMANDAGRM20251002/ PART 2/2 / EXT"),
  amanda("2025-09-23", 30000, "AMANDAGRM20250919 /PART 1/2 / EXT"),
  amanda("2025-12-09", 32000, "AMANDAGRM20250919 /EXT"),
]), []);
// Gleicher Betrag ohne Teil zweimal kurz hintereinander → Doppelzahlung
check("Doppelzahlung", regeln([
  amanda("2026-07-01", 12000, "AMANDAGRM20260625 /EXT"),
  amanda("2026-07-10", 12000, "AMANDAGRM20260625 /EXT"),
]), ["doppelzahlung:AMANDAGRM20260625"]);
// Überzahlung gegenüber Dashboard-Rechnung
check("Überzahlt", regeln([
  ebru("2026-11-01", 60000, "EHL20261013 / X TEIL 1/2"),
  ebru("2026-11-20", 10000, "EHL20261013 / X TEIL 2/2"),
], [{ label: "EHL20261013", invoice_total: 63000 }]), ["ueberzahlt:EHL20261013"]);
// Nach kompletter Teil-Serie noch eine Zahlung
check("Nach Vollzahlung", regeln([
  ebru("2026-01-01", 30000, "EHL20251201 / X TEIL 1/2"),
  ebru("2026-02-01", 30000, "EHL20251201 / X TEIL 2/2"),
  ebru("2026-03-01", 5000, "EHL20251201 / X"),
]), ["nach_vollzahlung:EHL20251201"]);
// Andere Gegenkonten / Eingänge ignorieren
check("Fremde Umsätze ignoriert", Z.pruefeZahlungen([{ id: "x", booking_date: "2026-01-01", amount: -100, counterparty_name: "DHL", purpose: "EHL20250825 TEIL 1/1" }, { id: "y", booking_date: "2026-01-02", amount: 100, counterparty_name: "JUANCHENG", purpose: "EHL20250825 TEIL 1/1" }]).length, 0);

console.log(`zahlungs-pruefung: ${pass} ok, ${fail} Fehler`);
if (fail) { console.log(fails.join("\n")); process.exit(1); }
