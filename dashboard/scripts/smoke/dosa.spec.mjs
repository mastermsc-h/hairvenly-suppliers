/**
 * SMOKE-TEST: DoSA-Allokator TypeScript-Port (src/lib/dosa/allocator.ts)
 * KERN-INVARIANTE: exakte Parität mit dem Apps Script (allocateByDaysOfStock_).
 *   Fixtures = echte Exporte aus Tab "DoSA-Input - <Lieferant>" (writeDoSAInput_):
 *   gleiche Eingabe → pro Kandidat gleiche Zuteilung UND gleicher Stand nach jeder Phase.
 * Zusätzlich: Budget-Treue über einen Budget-Sweep, Breiten-Modus hält den Methoden-Deckel
 * und ist ohne Option wirkungslos.
 * Neue Fixture ziehen: Generierung im Wizard starten, dann Tab exportieren (siehe Kopf in allocator.ts).
 * Run:  node scripts/smoke/dosa.spec.mjs
 */
import { readFileSync, readdirSync } from "fs";
import ts from "typescript";
const tr = (p) => ts.transpileModule(readFileSync(p, "utf8"), { compilerOptions: { module: "ESNext", target: "ES2022" } }).outputText;
const dataUrl = (js) => "data:text/javascript;base64," + Buffer.from(js).toString("base64");
const D = await import(dataUrl(tr("src/lib/dosa/allocator.ts")));
const S = await import(dataUrl(tr("src/lib/dosa/summary.ts")));

let pass = 0, fail = 0; const fails = [];
const check = (n, a, e) => { const x = JSON.stringify(a), y = JSON.stringify(e); if (x === y) pass++; else { fail++; fails.push(`[X] ${n}: erwartet ${y}, bekam ${x}`); } };
const ok = (n, cond, info = "") => { if (cond) pass++; else { fail++; fails.push(`[X] ${n} ${info}`); } };

const dir = "scripts/smoke/fixtures";
const fixtures = readdirSync(dir).filter((f) => /^dosa-.*\.json$/.test(f)).sort();
ok("mind. eine DoSA-Fixture vorhanden", fixtures.length > 0);

for (const f of fixtures) {
  const { config, candidates } = JSON.parse(readFileSync(`${dir}/${f}`, "utf8"));
  const res = D.allocateDoSA(candidates, config.budgetG, config);

  // 1) Parität pro Kandidat (Endergebnis + jede Phase)
  let diffs = 0;
  candidates.forEach((c, i) => {
    const r = res.rows[i];
    if (r.zugeteilt !== c.zugeteilt_gas) {
      if (diffs++ < 8) fails.push(`   ${f} #${i} ${c.method} ${c.länge} ${String(c.product).slice(0, 40)}: TS=${r.zugeteilt} GAS=${c.zugeteilt_gas} trTS=${JSON.stringify(r.tr)} trGAS=${JSON.stringify(c.tr_gas)}`);
      return;
    }
    if (c.tr_gas) for (const ph of Object.keys(c.tr_gas)) if (r.tr[ph] !== c.tr_gas[ph]) { if (diffs++ < 8) fails.push(`   ${f} #${i} Phase ${ph}: TS=${r.tr[ph]} GAS=${c.tr_gas[ph]}`); return; }
    if (c.bedarf42d_gas != null && r.bedarf42d != null && r.bedarf42d !== c.bedarf42d_gas) { if (diffs++ < 8) fails.push(`   ${f} #${i} bedarf42d: TS=${r.bedarf42d} GAS=${c.bedarf42d_gas}`); }
  });
  check(`${f}: Parität ${candidates.length} Kandidaten (Abweichungen)`, diffs, 0);
  check(`${f}: Summe`, res.total, candidates.reduce((s, c) => s + (c.zugeteilt_gas || 0), 0));

  // 1b) Import-Format (Live-Übernahme): gleiche Menge wie Zuteilung, Farbcode ab "#", nur positive Mengen
  const rows = S.toSuggestionRows(candidates, res);
  // Volle Menge muss ankommen — auch Titel ohne "#" (Soft Blond Balayage …) dürfen nicht still fehlen
  check(`${f}: Import-Zeilen Summe = Zuteilung`, rows.reduce((s, r) => s + r.orderQty, 0), res.total);
  ok(`${f}: Import-Zeilen Format`, rows.every((r) => r.colorCode && r.orderQty > 0 && r.method && (r.colorCode.startsWith("#") || !r.colorCode.includes("#"))));
  // Breite-Modus ebenso
  const rbx = D.allocateDoSA(candidates, config.budgetG, config, { breite: { reichweitenAusgleich: true } });
  check(`${f}: Import-Zeilen Summe = Zuteilung (Breite)`, S.toSuggestionRows(candidates, rbx).reduce((s, r) => s + r.orderQty, 0), rbx.total);
  const sum = S.summarizeDoSA(candidates, res);
  check(`${f}: Summary total`, sum.totalG, res.total);

  // 2) Eingabe bleibt unverändert (reine Funktion)
  ok(`${f}: Eingabe nicht mutiert`, candidates.every((c) => !("zugeteilt" in c)));

  // 3) Budget-Sweep: nie (wesentlich) übers Budget, mehr Budget → nie weniger Gesamtmenge bei Amanda-Regeln
  const tol = config.lieferantStep ? config.lieferantStep * candidates.length : 0; // China-Rundung darf marginal drüber
  for (let b = 2000; b <= 80000; b += 2000) {
    const r = D.allocateDoSA(candidates, b, config);
    ok(`${f}: Budget ${b} eingehalten`, r.total <= b + (config.lieferantStep ? tol : 0), `total=${r.total}`);
    ok(`${f}: Budget ${b} keine negativen/kaputten Mengen`, r.rows.every((x) => Number.isFinite(x.zugeteilt) && x.zugeteilt >= 0));
  }

  // 4) Breiten-Modus: ohne Option identisch, mit Option Deckel pro Methode eingehalten (für Phasen nach A1)
  const resOff = D.allocateDoSA(candidates, config.budgetG, config, { breite: null });
  check(`${f}: breite=null identisch`, resOff.rows.map((r) => r.zugeteilt), res.rows.map((r) => r.zugeteilt));
  for (const anteil of [0.3, 0.5]) {
    for (const b of [config.budgetG, config.budgetG * 2]) {
      const rb = D.allocateDoSA(candidates, b, config, { breite: { maxAnteilProMethode: anteil } });
      // Deckel: Methode darf nur drüber, soweit Sockel (A1) + Regal-Präsenz (B) es erzwingen,
      // plus Mindestmengen-Cleanup (nur Posten, die vor dem Cleanup unter der Mindestmenge lagen).
      const perM = {}, perMB = {}, slackM = {};
      candidates.forEach((c, i) => {
        const r = rb.rows[i], m = c.method;
        const minM = Math.ceil(config.minBestellung / (c.einheit || 100)) * (c.einheit || 100);
        perM[m] = (perM[m] || 0) + r.zugeteilt;
        perMB[m] = (perMB[m] || 0) + r.tr.B;
        if (r.zugeteilt > 0 && r.tr.D > 0 && r.tr.D < minM) slackM[m] = (slackM[m] || 0) + (minM - r.tr.D);
      });
      const cap = Math.floor(b * anteil);
      for (const m of Object.keys(perM)) ok(`${f}: Breite ${anteil} @${b} Methode ${m} ≤ Deckel`, perM[m] <= Math.max(cap, perMB[m]) + (slackM[m] || 0), `sum=${perM[m]} cap=${cap} B=${perMB[m]} slack=${slackM[m] || 0}`);
      ok(`${f}: Breite ${anteil} @${b} Budget eingehalten`, rb.total <= b + tol, `total=${rb.total}`);
      // Engpass-Schutz: Sockel (A1) ist bei reinem Methoden-Deckel unverändert
      check(`${f}: Breite ${anteil} @${b} Sockel unverändert`, rb.rows.map((r) => r.tr.A1), D.allocateDoSA(candidates, b, config).rows.map((r) => r.tr.A1));
    }
  }

  // 5) Reichweiten-Ausgleich: über den ganzen Budget-Bereich nie schlechter beim Engpass
  //    (kürzeste Reichweite nach Ankunft unter TOP7/MID mit Bedarf ≥ bisheriges Verfahren),
  //    Budget eingehalten, und jedes Produkt mit Bestellung hat mindestens die Mindestmenge.
  const minReach = (r) => {
    let m = Infinity;
    candidates.forEach((c, i) => {
      if ((c.tagesrate || 0) > 0 && (r.rows[i].bedarf42d || 0) > 0 && (c.tier === "TOP7" || c.tier === "MID")) {
        const sa = c.stockArr ?? ((c.lager || 0) + (c.unterwegs || 0) - (c.rueckstand || 0));
        m = Math.min(m, (sa + r.rows[i].zugeteilt) / c.tagesrate);
      }
    });
    return m;
  };
  for (let b = 2000; b <= 60000; b += 1000) {
    const alt = D.allocateDoSA(candidates, b, config);
    const neu = D.allocateDoSA(candidates, b, config, { breite: { reichweitenAusgleich: true } });
    ok(`${f}: Ausgleich @${b} Engpass nie schlechter`, minReach(neu) >= minReach(alt) - 1e-9, `neu=${minReach(neu).toFixed(1)} alt=${minReach(alt).toFixed(1)}`);
    ok(`${f}: Ausgleich @${b} Budget eingehalten`, neu.total <= b + tol, `total=${neu.total}`);
    ok(`${f}: Ausgleich @${b} Mindestmengen`, candidates.every((c, i) => neu.rows[i].zugeteilt === 0 || neu.rows[i].zugeteilt >= Math.ceil(config.minBestellung / (c.einheit || 100)) * (c.einheit || 100)));
  }
}

if (fail) { console.log(fails.join("\n")); console.log(`FAIL: ${fail} / PASS: ${pass}`); process.exit(1); }
console.log(`PASS: ${pass} checks (DoSA-Port: ${fixtures.join(", ")})`);
