/**
 * SMOKE-TEST: Bestell-Wächter „nur das Nötigste" (src/lib/bestell-waechter.ts)
 *
 * KERN-INVARIANTEN:
 *  - Farbabgleich: exakter Treffer vor Teiltreffer; kurzer Code "2" trifft NIE "2E"/"2A".
 *  - "Tapes" trifft keine "Invisible Tapes"/"Mini Tapes"; Clip-ins nach Gewicht (100/150/225 g).
 *  - nötig = Verkauf/Tag (max aus 30/90 Tagen) × (Lieferzeit + 14 + 14) − Lager − unterwegs (ohne diese Bestellung).
 *  - Ladenhüter (kein Verkauf, aber Lager) → ganze Menge zu viel; kein Verkauf + kein Lager → nicht bewertbar.
 *  - Toleranz max(300 g, 25 %); Warnung ab 500 g zu viel.
 *
 * Run:  node scripts/smoke/bestell-waechter.spec.mjs
 */
import { readFileSync } from "fs";
import path from "path";
import ts from "typescript";

const js = ts.transpileModule(readFileSync(path.resolve(process.cwd(), "src/lib/bestell-waechter.ts"), "utf8"), {
  compilerOptions: { module: "ESNext", target: "ES2022" },
}).outputText;
const W = await import("data:text/javascript;base64," + Buffer.from(js).toString("base64"));

let ok = 0, fail = 0;
const check = (name, cond, info = "") => { if (cond) ok++; else { fail++; console.error("✗", name, info); } };

const P = (gruppe, titel, lagerG, unterwegsG, v30, v90, eigen = 0) => ({ gruppe, titel, lagerG, unterwegsG, verkauft30G: v30, verkauft90G: v90, eigeneUnterwegsG: eigen });
const wellig = [
  P("Tapes 55CM (Usbekisch Wellig)", "#2E Dunkelbraun | Echthaar Tape Extensions 55 cm | US Wellig ♡", 0, 2000, 1700, 3000),
  P("Tapes 55CM (Usbekisch Wellig)", "#2 Mittelbraun | Echthaar Tape Extensions 55 cm | US Wellig ♡", 500, 0, 300, 600),
  P("Tapes 65CM (Usbekisch Wellig)", "#2A Aschbraun | Echthaar Tape Extensions 65 cm | US Wellig ♡", 125, 0, 975, 1800),
  P("Invisible Tapes 65CM (Usbekisch Wellig)", "#2A Aschbraun | Echthaar Invisible Tapes 65 cm | US Wellig ♡", 900, 0, 50, 100),
  P("Tapes 85CM (Usbekisch Wellig)", "#Silver | Echthaar Tape Extensions 85 cm | US Wellig ♡", 1650, 500, 25, 60),
  P("Tapes 55CM (Usbekisch Wellig)", "#5M/Silver | Echthaar | US Wellig ♡", 0, 0, 0, 0),
  P("Butterfly Tressen 65CM (Usbekisch Wellig)", "#Natural | Schwarzbraune | Echthaar Butterfly Tressen 65 cm | US Wellig ♡", 50, 0, 850, 1500),
];
const glatt = [
  P("Standard Tapes (Russisch Glatt)", "#Pearl White | Eisblond | Echthaar | Standard Tape Extensions | RU Glatt ♡", 2775, 0, 1850, 3600),
  P("Minitapes (Russisch Glatt)", "#Pearl White | Eisblond | Echthaar Mini Tape Extensions | RU Glatt ♡", 0, 0, 500, 900),
  P("Clip-ins 150G (Russisch Glatt)", "#Ebony | Echthaar Invisible Clip Extensions ♡", 0, 1050, 1050, 1500, 900),
  P("Clip-ins 225G (Russisch Glatt)", "#Ebony | Echthaar Invisible Clip Extensions ♡", 2000, 0, 0, 0),
  P("Bondings (Russisch Glatt)", "#Ash Melt | Echthaar Bondings | RU Glatt 1g ♡", 400, 0, 0, 0),
];
const pos = (methode, laenge, farbe, mengeG) => ({ methode, laenge, farbe, mengeG });

// Farbabgleich
check("2E exakt", W.findeProdukt(pos("Tapes", "55cm", "2E", 1), wellig, "wellig")?.titel.startsWith("#2E"));
check("2 nicht 2E", W.findeProdukt(pos("Tapes", "55cm", "2", 1), wellig, "wellig")?.titel.startsWith("#2 "));
check("2A Tapes nicht Invisible", W.findeProdukt(pos("Tapes", "65cm", "2A", 1), wellig, "wellig")?.gruppe.startsWith("Tapes 65"));
check("Invisible Tapes 2A", W.findeProdukt(pos("Invisible Tapes", "65cm", "2A", 1), wellig, "wellig")?.gruppe.startsWith("Invisible"));
check("Länge 45 → nichts", W.findeProdukt(pos("Tapes", "45cm", "2E", 1), wellig, "wellig") === null);
check("Natural Butterfly", W.findeProdukt(pos("Butterfly Tressen", "65cm", "Natural", 1), wellig, "wellig")?.gruppe.startsWith("Butterfly"));
check("Silver mit US-Wellig-Zusatz", W.findeProdukt(pos("Tapes", "85cm", "SILVER US WELLIGE", 1), wellig, "wellig")?.titel.startsWith("#Silver"));
check("Standard ≠ Mini", W.findeProdukt(pos("Standard Tapes", "60cm", "PEARL WHITE", 1), glatt, "glatt")?.gruppe.startsWith("Standard"));
check("Mini ≠ Standard", W.findeProdukt(pos("Minitapes", "60cm", "PEARL WHITE", 1), glatt, "glatt")?.gruppe.startsWith("Minitapes"));
check("Clip 150g", W.findeProdukt(pos("Clip-ins", "150g", "EBONY", 1), glatt, "glatt")?.gruppe.includes("150G"));
check("Clip 225g", W.findeProdukt(pos("Clip-ins", "225g", "EBONY", 1), glatt, "glatt")?.gruppe.includes("225G"));
check("Tippfehler Vanila", W.findeProdukt(pos("Clip-ins", "150g", "VANILA OMBRE", 1), [...glatt, P("Clip-ins 150G (Russisch Glatt)", "#Vanilla Ombré Balayage | Echthaar Invisible Clip Extensions ♡", 0, 0, 0, 0)], "glatt")?.titel.startsWith("#Vanilla"));
check("unbekannte Farbe", W.findeProdukt(pos("Tapes", "55cm", "Lila", 1), wellig, "wellig") === null);

// Rechnung wellig (China 56 Tage → 84 Tage Reichweite)
const rw = W.pruefeBestellung(
  [pos("Tapes", "85cm", "Silver", 500), pos("Tapes", "65cm", "2A", 1500), pos("Butterfly Tressen", "65cm", "Natural", 1000), pos("Tapes", "55cm", "5M/SILVER", 500), pos("Tapes", "55cm", "Lila", 500)],
  wellig, { qualitaet: "wellig", lieferzeitTage: 56 },
);
const z = (r, farbe) => r.zeilen.find((x) => x.position.farbe === farbe);
check("Reichweite 84", rw.reichweiteTage === 84);
check("Silver 85 = zu viel", z(rw, "Silver").bewertung === "zu_viel" && z(rw, "Silver").noetigG === 0 && z(rw, "Silver").zuVielG === 500, JSON.stringify(z(rw, "Silver")));
// 2A 65: max(1800/90, 975/30)=32,5 g/Tag × 84 = 2730 − 125 = 2605 nötig ≥ 1500 → ok
check("2A ok", z(rw, "2A").bewertung === "ok" && z(rw, "2A").noetigG === 2605, JSON.stringify(z(rw, "2A")));
check("Natural Butterfly ok", z(rw, "Natural").bewertung === "ok");
check("ohne Verkauf + ohne Lager = nicht bewertbar", z(rw, "5M/SILVER").bewertung === "nicht_bewertbar" && z(rw, "5M/SILVER").zuVielG === 0);
check("nicht gefunden", z(rw, "Lila").bewertung === "nicht_gefunden");
check("warnt (500 g)", rw.warnen && rw.zuVielG === 500);

// Rechnung glatt (Amanda 42 → 70 Tage), eigene Unterwegs-Menge abziehen
const rg = W.pruefeBestellung(
  [pos("Standard Tapes", "60cm", "PEARL WHITE", 2500), pos("Clip-ins", "150g", "EBONY", 900), pos("Bondings", "60cm", "ASH MELT", 300)],
  glatt, { qualitaet: "glatt", lieferzeitTage: 42 },
);
// Pearl White: max(40, 61,67)=61,67 × 70 = 4317 − 2775 = 1542 nötig; 2500 − 1542 = 958 > 625 → zu viel
check("Pearl White zu viel", z(rg, "PEARL WHITE").bewertung === "zu_viel" && z(rg, "PEARL WHITE").noetigG === 1542 && z(rg, "PEARL WHITE").zuVielG === 958, JSON.stringify(z(rg, "PEARL WHITE")));
// Ebony 150: 35 g/Tag × 70 = 2450 − (0 + 1050 − 900) = 2300 ≥ 900 → ok (eigene 900 g nicht doppelt gezählt)
check("Ebony ok, eigene Menge abgezogen", z(rg, "EBONY").bewertung === "ok" && z(rg, "EBONY").vorhandenG === 150, JSON.stringify(z(rg, "EBONY")));
check("Ladenhüter", z(rg, "ASH MELT").bewertung === "ladenhueter" && z(rg, "ASH MELT").zuVielG === 300);
check("glatt warnt", rg.warnen && rg.zuVielG === 1258);

// Toleranz: knapp drüber → keine Meldung
const rt = W.pruefeBestellung([pos("Tapes", "55cm", "2", 1000)], wellig, { qualitaet: "wellig", lieferzeitTage: 56 });
// 2: max(6,67, 10)=10 × 84 = 840 − 500 = 340 nötig; 1000 − 340 = 660 > 300 → zu viel
check("2 zu viel", z(rt, "2").bewertung === "zu_viel" && z(rt, "2").zuVielG === 660, JSON.stringify(z(rt, "2")));
const rt2 = W.pruefeBestellung([pos("Tapes", "55cm", "2", 600)], wellig, { qualitaet: "wellig", lieferzeitTage: 56 });
check("Toleranz 300 g", z(rt2, "2").bewertung === "ok" && !rt2.warnen);

console.log(fail ? `bestell-waechter: FAIL: ${ok} ok, ${fail} Fehler` : `bestell-waechter: PASS: ${ok} ok, 0 Fehler`);
if (fail) process.exit(1);
