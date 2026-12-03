/**
 * DoSA-Allokator (Days-of-Stock-Allocation) — exakter TypeScript-Port von
 * allocateByDaysOfStock_() aus dem Apps Script "Stock calculation" (src/Code.js).
 *
 * Reine Funktion: kein Sheets-Zugriff, keine Seiteneffekte, Eingabe wird nicht
 * verändert. Damit kann der Budget-Regler im Wizard die Verteilung sofort im
 * Browser/Server neu rechnen, ohne jedes Mal eine Apps-Script-Generierung
 * (Trigger-Wartezeit ~1 Min + Lauf ~25 s) anzustoßen.
 *
 * PARITÄT: scripts/smoke/dosa.spec.mjs vergleicht gegen einen echten Export
 * (Tab "DoSA-Input - <Lieferant>", geschrieben von writeDoSAInput_). Jede
 * Abweichung pro Kandidat und Phase lässt das Regression-Gate rot werden.
 * → Änderungen an der Logik IMMER in beiden Implementierungen + neue Fixture.
 *
 * Breiten-Modus (opts.breite) ist eine OPT-IN-Erweiterung, die es im Apps Script
 * nicht gibt. Default aus → Ergebnis identisch mit dem Apps Script.
 */

export type DosaTier = "TOP7" | "MID" | "REST" | "KAUM" | string;

export interface DosaCandidate {
  method?: string;
  länge?: string;
  product?: string;
  tier?: DosaTier;
  rang?: number | null;
  lager?: number;
  unterwegs?: number;
  rueckstand?: number;
  tagesrate?: number;
  /** Bestelleinheit in g (Amanda meist 100, Clip-ins 225) */
  einheit?: number;
  /** Bestand bei Ankunft der Lieferung (null → lager+unterwegs−rueckstand) */
  stockArr?: number | null;
  g30d?: number;
  g60d_alt?: number;
  g90d?: number;
  grundbedarf?: number;
  isPrio?: boolean;
}

export interface DosaConfig {
  label: string;
  zielReichweite: number;
  minSockel?: number | null;
  tierReichweiten: { top: number; mid: number; rest: number };
  regalMindest: number;
  minBestellung: number;
  minBestellungRest?: number | null;
  lieferantStep?: number | null;
  restNachReichweite?: boolean;
  minMonatsRate?: number | null;
  vorratskauf?: boolean;
}

export interface DosaBreiteOptions {
  /**
   * Reichweiten-Ausgleich statt "einer nach dem anderen voll" (ersetzt A1/A2):
   * Jede Einheit geht an das Produkt mit der aktuell kürzesten Reichweite
   * (Stufe 1 relativ zum Tier-Sockel 42/28/14 d, Stufe 2 bis 42 d), erster Posten
   * je Produkt = Mindestmenge. Bei knappem Budget bekommen so ALLE dringenden
   * Produkte etwas, statt dass wenige Schnelldreher das ganze Budget füllen.
   */
  reichweitenAusgleich?: boolean;
  /**
   * max. Anteil einer Methode am Budget (z.B. 0.5 = Standard Tapes max 50 %).
   * Gilt für A2/C/D/D'/E. Ausgenommen (Engpass-Schutz): Sockel A1, Regal-Präsenz B,
   * Mindestmengen-Cleanup — die dürfen den Deckel überschreiten.
   */
  maxAnteilProMethode?: number | null;
}

export interface DosaOptions {
  breite?: DosaBreiteOptions | null;
}

export type DosaPhase = "A1" | "A2" | "B" | "C" | "D" | "R";

export interface DosaResultRow {
  zugeteilt: number;
  bedarf42d: number | null;
  tr: Record<DosaPhase, number>;
}

export interface DosaResult {
  rows: DosaResultRow[];
  /** Rest-Budget nach allen Phasen (kann bei Lieferanten-Rundung leicht negativ sein) */
  pool: number;
  total: number;
}

interface Work extends DosaCandidate {
  zugeteilt: number;
  _ziel: number;
  _sockel: number;
  _dring: number;
  _rank: number;
  _tr: Record<string, number>;
}

const tierRank = (t: DosaTier | undefined) => (t === "TOP7" ? 0 : t === "MID" ? 1 : t === "REST" ? 2 : 3);

export function allocateDoSA(input: DosaCandidate[], budgetG: number, cfg: DosaConfig, opts: DosaOptions = {}): DosaResult {
  const cs: Work[] = input.map((c) => ({ ...c, zugeteilt: 0, _ziel: 0, _sockel: 0, _dring: 0, _rank: 3, _tr: {} }));

  const einheitOf = (c: Work) => Math.max(1, c.einheit || 100);
  const stockOf = (c: Work) => {
    const v = c.stockArr;
    return v != null && !isNaN(v) ? v : (c.lager || 0) + (c.unterwegs || 0) - (c.rueckstand || 0);
  };
  const ceilEinh = (c: Work, val: number) => Math.ceil(val / einheitOf(c)) * einheitOf(c);
  const floorEinh = (c: Work, val: number) => Math.floor(val / einheitOf(c)) * einheitOf(c);
  const minSockelFor = (c: Work) => {
    const base = cfg.minSockel != null ? cfg.minSockel : 200;
    return Math.max(einheitOf(c), ceilEinh(c, base));
  };
  const snap = (ph: DosaPhase) => { for (const c of cs) c._tr[ph] = c.zugeteilt || 0; };

  // ── Breiten-Modus (opt-in): Deckel pro Methode für die "Tiefe"-Phasen ──
  const maxAnteil = opts.breite?.maxAnteilProMethode;
  const methodCap = maxAnteil != null && maxAnteil > 0 && maxAnteil < 1 ? Math.floor(budgetG * maxAnteil) : null;
  const methodSum = (m: string | undefined) => {
    let s = 0;
    for (const c of cs) if (c.method === m) s += c.zugeteilt;
    return s;
  };
  /** wie viel darf diese Methode noch bekommen (Infinity ohne Breiten-Modus) */
  const methodRoom = (c: Work) => (methodCap == null ? Infinity : Math.max(0, methodCap - methodSum(c.method)));

  let pool = budgetG;

  const aktive = cs.filter((c) => (c.tagesrate || 0) > 0);
  const inaktive = cs.filter((c) => (c.tagesrate || 0) <= 0);

  // ── Phase A Setup ──
  const zielR = cfg.zielReichweite;
  const tierFaktor = (tier: DosaTier) => (tier === "TOP7" ? 1.0 : tier === "MID" ? 0.67 : tier === "REST" ? 0.33 : 0);
  for (const c of aktive) {
    const rate = c.tagesrate as number;
    const base = stockOf(c);
    const gesamtVorrat = (c.lager || 0) + (c.unterwegs || 0) - (c.rueckstand || 0);
    const gesamtReichweite = gesamtVorrat / Math.max(0.01, rate);
    const tier = c.tier || "REST";
    const faktor = tierFaktor(tier);
    const hatGenugTotal = gesamtReichweite >= zielR;
    const istKaum = tier === "KAUM" || faktor === 0;
    const sockelReichweite = Math.round(zielR * faktor);
    const rawSockel = sockelReichweite * rate - base;
    const rawZiel = zielR * rate - base;
    c._ziel = !istKaum && !hatGenugTotal && rawZiel > 0 ? ceilEinh(c, rawZiel) : 0;
    c._sockel = !istKaum && !hatGenugTotal && rawSockel > 0 ? ceilEinh(c, rawSockel) : 0;
    c._dring = base / Math.max(0.01, rate);
    c._rank = tierRank(tier);
  }
  const sortedActive = aktive.slice().sort((a, b) => (a._rank !== b._rank ? a._rank - b._rank : a._dring - b._dring));

  // ── Breiten-Modus: Reichweiten-Ausgleich (ersetzt A1 + A2) ──
  const ausgleich = !!opts.breite?.reichweitenAusgleich;
  const waterFill = (inGroup: (c: Work) => boolean, capOf: (c: Work) => number, levelOf: (c: Work) => number, useMethodCap: boolean) => {
    const offen = new Set(sortedActive.filter((c) => inGroup(c) && capOf(c) > c.zugeteilt));
    while (offen.size > 0) {
      let best: Work | null = null;
      let bestL = Infinity;
      for (const c of offen) {
        const l = levelOf(c);
        if (l < bestL - 1e-9 || (Math.abs(l - bestL) < 1e-9 && best && (c.tagesrate as number) > (best.tagesrate as number))) { best = c; bestL = l; }
      }
      if (!best) break;
      // Erster Posten = Lieferanten-Mindestmenge, danach Lieferanten-Schritte (China 500 g, Amanda Einheit).
      // So entstehen keine Kleinstposten, die das Mindestmengen-Cleanup später wieder streichen würde.
      const e = einheitOf(best);
      const step = cfg.lieferantStep && cfg.lieferantStep > e ? ceilEinh(best, cfg.lieferantStep) : e;
      const add = best.zugeteilt === 0
        ? Math.max(minSockelFor(best), ceilEinh(best, cfg.minBestellung), step)
        : step;
      if (add > pool || (useMethodCap && add > methodRoom(best))) { offen.delete(best); continue; }
      best.zugeteilt += add;
      pool -= add;
      if (best.zugeteilt >= capOf(best)) offen.delete(best);
    }
  };
  const reachOf = (c: Work) => (stockOf(c) + c.zugeteilt) / (c.tagesrate as number);
  const tierTage = (c: Work) => Math.max(1, Math.round(zielR * tierFaktor(c.tier || "REST")));

  if (ausgleich) {
    // Rangfolge wie im Standardverfahren: Topseller (TOP7+MID) vor REST — ausgeglichen wird
    // INNERHALB der Gruppe, nicht über Tier-Grenzen hinweg.
    const top = (c: Work) => c.tier === "TOP7" || c.tier === "MID";
    const rest = (c: Work) => !top(c);
    // Stufe 1 (Engpass-Schutz, ohne Methoden-Deckel): bis Tier-Sockel (TOP7 42 d, MID 28 d, REST 14 d)
    waterFill(top, (c) => c._sockel, (c) => reachOf(c) / tierTage(c), false);
    waterFill(rest, (c) => c._sockel, (c) => reachOf(c), false);
    snap("A1");
    // Stufe 2: bis volle Ziel-Reichweite
    waterFill(top, (c) => c._ziel, (c) => reachOf(c), true);
    waterFill(rest, (c) => c._ziel, (c) => reachOf(c), true);
    snap("A2");
  } else {
    // ── A1: Tier-Sockel ──
    for (const c of sortedActive) {
      if (pool < einheitOf(c)) break;
      if (c._sockel <= 0) continue;
      const mS = minSockelFor(c);
      let assign = Math.min(c._sockel, pool);
      assign = floorEinh(c, assign);
      if (assign < mS) {
        if (pool >= mS && c._sockel > 0) assign = mS;
        else continue;
      }
      c.zugeteilt = assign;
      pool -= assign;
    }
    snap("A1");

    // ── A2: Aufstockung auf zielReichweite ──
    for (const c of sortedActive) {
      if (pool < einheitOf(c)) break;
      if (c._ziel <= 0) continue;
      const fehlt = c._ziel - c.zugeteilt;
      if (fehlt <= 0) continue;
      let add = Math.min(fehlt, pool, methodRoom(c));
      add = floorEinh(c, add);
      if (add < einheitOf(c)) continue;
      c.zugeteilt += add;
      pool -= add;
    }
    snap("A2");
  } // Ende Standard-A1/A2 (Apps-Script-Parität)

  // ── B: Regal-Präsenz für inaktive ──
  for (const c of inaktive) {
    if (pool < einheitOf(c)) break;
    const vorrat = (c.lager || 0) + (c.unterwegs || 0);
    if (vorrat >= cfg.regalMindest) continue;
    const menge = ceilEinh(c, cfg.regalMindest);
    if (pool < menge) continue;
    c.zugeteilt = menge;
    pool -= menge;
  }
  snap("B");

  // ── C: Überschuss-Reserve bis Tier-Reichweiten (nur wenn alle aktiven auf zielR) ──
  // Breiten-Modus: Methoden-Deckel limitiert die Erfüllung von A2 → Gate darf daran nicht scheitern.
  const alleAktivenAufZielR = aktive.every((c) => {
    if ((c._ziel || 0) <= 0) return true;
    if (methodCap != null && methodRoom(c) < einheitOf(c)) return true;
    return stockOf(c) + c.zugeteilt >= c._ziel;
  });
  if (alleAktivenAufZielR && pool >= cfg.minBestellung) {
    const tiers = [
      { filter: (c: Work) => c.tier === "TOP7", maxTage: cfg.tierReichweiten.top },
      { filter: (c: Work) => c.tier === "MID", maxTage: cfg.tierReichweiten.mid },
      { filter: (c: Work) => c.tier === "REST", maxTage: cfg.tierReichweiten.rest },
    ];
    for (const t of tiers) {
      if (pool < cfg.minBestellung) break;
      const group = aktive.filter(t.filter);
      if (group.length === 0) continue;
      for (let pass = 0; pass < 30; pass++) {
        if (pool < cfg.minBestellung) break;
        const unter = group.filter((c) => {
          const rate = c.tagesrate as number;
          const gesamtReichweite = ((c.lager || 0) + (c.unterwegs || 0) + c.zugeteilt) / rate;
          if (gesamtReichweite >= t.maxTage) return false;
          return (stockOf(c) + c.zugeteilt) / rate < t.maxTage;
        });
        if (unter.length === 0) break;
        unter.sort((a, b) => (stockOf(a) + a.zugeteilt) / (a.tagesrate as number) - (stockOf(b) + b.zugeteilt) / (b.tagesrate as number));
        let anyAdded = false;
        for (const c of unter) {
          const rate = c.tagesrate as number;
          const step = Math.max(einheitOf(c), 100);
          if (pool < step) continue;
          const gesamtNow = ((c.lager || 0) + (c.unterwegs || 0) + c.zugeteilt) / rate;
          if (gesamtNow >= t.maxTage) continue;
          const rNow = (stockOf(c) + c.zugeteilt) / rate;
          if (rNow >= t.maxTage) continue;
          const maxExtra = (t.maxTage - rNow) * rate;
          const extra = Math.min(step, floorEinh(c, maxExtra));
          if (extra < einheitOf(c)) continue;
          if (extra > methodRoom(c)) continue;
          c.zugeteilt += extra;
          pool -= extra;
          anyAdded = true;
        }
        if (!anyAdded) break;
      }
    }
  }
  snap("C");

  // ── D': Rest nach kürzester Reichweite ──
  if (cfg.restNachReichweite && pool >= cfg.minBestellung) {
    const minRate = (cfg.minMonatsRate || 100) / 30;
    const step = cfg.lieferantStep || cfg.minBestellung;
    let poolD = cs.filter((c) => c.tier !== "KAUM" && (c.tagesrate || 0) >= minRate);
    const reach = (c: Work) => (stockOf(c) + (c.zugeteilt || 0)) / (c.tagesrate as number);
    for (let iter = 0; iter < 10000 && pool >= step && poolD.length > 0; iter++) {
      let best: Work | null = null;
      let bestR = Infinity;
      for (const c of poolD) {
        const r = reach(c);
        if (r < bestR - 1e-9 || (Math.abs(r - bestR) < 1e-9 && best && (c.tagesrate as number) > (best.tagesrate as number))) { best = c; bestR = r; }
      }
      if (!best) break;
      const add = (best.zugeteilt || 0) === 0 ? Math.max(step, ceilEinh(best, cfg.minBestellung)) : step;
      if (pool < add) break;
      if (add > methodRoom(best)) { poolD = poolD.filter((c) => c !== best); continue; }
      best.zugeteilt = (best.zugeteilt || 0) + add;
      pool -= add;
    }
  }

  // ── D: TOP7/MID-Breite-Reserve ──
  if (!cfg.restNachReichweite && pool >= cfg.minBestellung) {
    const candidatesD = cs.filter((c) => (c.zugeteilt || 0) === 0 && (c.tagesrate || 0) > 0 && (c.tier === "TOP7" || c.tier === "MID"));
    candidatesD.sort((a, b) => {
      const ta = a.tier === "TOP7" ? 0 : 1;
      const tb = b.tier === "TOP7" ? 0 : 1;
      if (ta !== tb) return ta - tb;
      const ra = ((a.lager || 0) + (a.unterwegs || 0)) / Math.max(0.01, a.tagesrate as number);
      const rb = ((b.lager || 0) + (b.unterwegs || 0)) / Math.max(0.01, b.tagesrate as number);
      return ra - rb;
    });
    for (const c of candidatesD) {
      const minMenge = ceilEinh(c, cfg.minBestellung);
      if (pool < minMenge) break;
      if (minMenge > methodRoom(c)) continue; // Breiten-Modus: Methode voll → Budget bleibt für andere Methoden
      c.zugeteilt = minMenge;
      pool -= minMenge;
    }
  }
  snap("D");

  // ── E: Vorratskauf ──
  if (cfg.vorratskauf && pool >= cfg.minBestellung) {
    const CAP: Record<string, number> = { TOP7: 240, MID: 168, REST: 84 };
    const histRate = (c: Work) => Math.max(c.tagesrate || 0, (c.g30d || 0) / 30, (c.g60d_alt || 0) / 60, (c.g90d || 0) / 90);
    const effCap = (c: Work) => { const t = CAP[c.tier as string] || 0; return t === 0 ? 0 : t * histRate(c); };
    const blocked = new Set<Work>();
    for (let iter = 0; iter < 5000; iter++) {
      if (pool < cfg.minBestellung) break;
      const stockable = cs.filter((c) => {
        if (!CAP[c.tier as string] || blocked.has(c)) return false;
        const cap = effCap(c);
        if (cap <= 0) return false;
        return (c.lager || 0) + (c.unterwegs || 0) + c.zugeteilt < cap;
      });
      if (stockable.length === 0) break;
      stockable.sort((a, b) => {
        const ta = tierRank(a.tier), tb = tierRank(b.tier);
        if (ta !== tb) return ta - tb;
        const va = (a.lager || 0) + (a.unterwegs || 0) + a.zugeteilt;
        const vb = (b.lager || 0) + (b.unterwegs || 0) + b.zugeteilt;
        return va / (effCap(a) || 1) - vb / (effCap(b) || 1);
      });
      const c = stockable[0];
      const step = einheitOf(c);
      if (pool < step) break;
      if (step > methodRoom(c)) { blocked.add(c); continue; }
      c.zugeteilt += step;
      pool -= step;
    }
  }

  // ── Cleanup: Mindestbestellmenge ──
  {
    const tooSmall = cs.filter((c) => (c.zugeteilt || 0) > 0 && c.zugeteilt < ceilEinh(c, cfg.minBestellung));
    tooSmall.sort((a, b) => tierRank(a.tier) - tierRank(b.tier));
    for (const c of tooSmall) {
      const minMenge = ceilEinh(c, cfg.minBestellung);
      const fehlt = minMenge - c.zugeteilt;
      if (pool >= fehlt) { c.zugeteilt = minMenge; pool -= fehlt; }
      else { pool += c.zugeteilt; c.zugeteilt = 0; }
    }
  }

  // ── Lieferanten-Schritt-Rundung (kaufmännisch) ──
  if (cfg.lieferantStep && cfg.lieferantStep > 1) {
    const step = cfg.lieferantStep;
    const minMenge = cfg.minBestellung || step;
    let deltaSum = 0;
    for (const c of cs) {
      if ((c.zugeteilt || 0) <= 0) continue;
      const before = c.zugeteilt;
      let after = Math.round(before / step) * step;
      if (after < minMenge) after = minMenge;
      if (after !== before) { c.zugeteilt = after; deltaSum += after - before; }
    }
    pool -= deltaSum;
  }
  snap("R");

  let total = 0;
  const rows: DosaResultRow[] = cs.map((c) => {
    total += c.zugeteilt;
    return { zugeteilt: c.zugeteilt, bedarf42d: c._ziel > 0 ? c._ziel : null, tr: c._tr as Record<DosaPhase, number> };
  });
  return { rows, pool, total };
}
