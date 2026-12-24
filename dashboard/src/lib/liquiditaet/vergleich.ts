/**
 * „Seit … geändert“ — täglicher Stand der Liquiditätsvorschau und Vergleich zweier Stände.
 * User 08.12.2026: „Der Chart verändert sich jeden Tag enorm — wie kommt das?“ → jeden Tag sehen, WARUM.
 * REINE FUNKTIONEN (Server + Client), getestet in scripts/smoke/liquiditaet-vergleich.spec.mjs.
 */
import { plusTage, zahlGruppe, type Ereignis, type PrognoseErgebnis, type ZahlGruppe } from "./rechnung";

export interface VorschauStand {
  /** Version der Rechnung (fehlt = 1): Stände verschiedener Versionen werden nicht verglichen. */
  rechnung?: number;
  tag: string;
  start: string;
  ende: string;
  startSaldo: number;
  einnahmenProTag: number;
  laufendProTag: number;
  tiefpunkt: { datum: string; saldo: number };
  /** Kontostand am Tagesende laut Vorschau. */
  saldo: Record<string, number>;
  ereignisse: Array<Pick<Ereignis, "datum" | "betrag" | "art" | "label" | "orderId" | "teil" | "ratenLieferant" | "steuer">>;
  eingaben: { fx: number; verbrauchGlatt: number | null; verbrauchWellig: number | null; lagerGlatt: number | null; lagerWellig: number | null; lagerErsatz: boolean };
}

export interface VergleichPunkt {
  text: string;
  /** Wirkung aufs Konto im Vergleichszeitraum: + besser, − schlechter; null = ohne Betrag. */
  eur: number | null;
}

export interface VorschauVergleich {
  seit: string;
  bis: string;
  tiefpunkt: { alt: { datum: string; saldo: number }; neu: { datum: string; saldo: number } };
  punkte: VergleichPunkt[];
}

const r0 = (n: number) => Math.round(n);
const de = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.`;
const eur = (n: number) => `${Math.round(n).toLocaleString("de-DE")} €`;
const plus = (n: number) => `${n >= 0 ? "+" : "−"}${eur(Math.abs(n))}`;

export function vorschauStand(
  p: Pick<PrognoseErgebnis, "start" | "startSaldoGesamt" | "einnahmenProTag" | "laufendProTag" | "tiefpunkt" | "tage" | "ereignisse" | "fx" | "lager" | "nachbestellKgMonat" | "ebruNachbestellKgMonat">,
  tag: string,
  verbrauch: { glatt: number | null; wellig: number | null },
  lagerErsatz: boolean,
): VorschauStand {
  return {
    rechnung: RECHNUNG,
    tag,
    start: p.start,
    ende: p.tage.at(-1)?.datum ?? p.start,
    startSaldo: r0(p.startSaldoGesamt),
    einnahmenProTag: p.einnahmenProTag,
    laufendProTag: p.laufendProTag,
    tiefpunkt: { datum: p.tiefpunkt.datum, saldo: r0(p.tiefpunkt.saldo) },
    saldo: Object.fromEntries(p.tage.map((t) => [t.datum, r0(t.saldo)])),
    ereignisse: p.ereignisse.map((x) => ({
      datum: x.datum,
      betrag: Math.round(x.betrag * 100) / 100,
      art: x.art,
      label: x.label,
      ...(x.orderId ? { orderId: x.orderId } : {}),
      ...(x.teil ? { teil: x.teil } : {}),
      ...(x.ratenLieferant ? { ratenLieferant: x.ratenLieferant } : {}),
      ...(x.steuer ? { steuer: x.steuer } : {}),
    })),
    eingaben: {
      fx: p.fx,
      verbrauchGlatt: verbrauch.glatt,
      verbrauchWellig: verbrauch.wellig,
      lagerGlatt: p.lager.glatt?.lagerKg ?? null,
      lagerWellig: p.lager.wellig?.lagerKg ?? null,
      lagerErsatz,
    },
  };
}

const GRUPPE_NAME: Record<string, string> = {
  lieferant: "Amanda-Zahlungen",
  manuell: "Ebru-Raten",
  nachbestellung: "Nachbestellungen (Schätzung)",
  einfuhr: "Einfuhrabgaben",
  steuer: "Steuern",
  aktion: "Aktions-Eingänge",
  fix: "Gehälter, Krankenkassen, Miete",
};

/** Stände vor dem 24.12.2026 kannten das Gehaltskonto nicht (Gehälter steckten im Ø) — nicht mehr vergleichbar. */
export const vergleichbar = (alt: VorschauStand) => (alt.rechnung ?? 1) === RECHNUNG;
const RECHNUNG = 2;

/** Schlüssel, um dieselbe Zahlung in zwei Ständen wiederzufinden (Raten werden gesondert verglichen). */
function schluessel(x: VorschauStand["ereignisse"][number]): string | null {
  if (x.art === "manuell") return null;
  if ((x.art === "lieferant" || x.art === "einfuhr") && x.orderId) return `${x.art}|${x.orderId}|${x.teil ?? ""}`;
  if (x.art === "nachbestellung" || (x.art === "einfuhr" && /Nachbestellung/.test(x.label))) return `${x.art}|${x.label.match(/bestellt (\d\d\.\d\d\.\d\d)/)?.[1] ?? x.label.match(/Nachbestellung (\d\d\.\d\d\.\d\d)/)?.[1] ?? x.label}`;
  // Steuern/Aktionen: Bezeichnung ohne Zusatz in Klammern ("USt-VA 2026-11", "ESt-Vorauszahlung Q1 2027")
  return `${x.art}|${x.label.replace(/\s*\(.*$/, "").trim()}`;
}

/** Gezahlt zwischen den Ständen (Kontoumsätze je Zahlungsgruppe). */
export interface GezahltePosten {
  datum: string;
  gruppe: ZahlGruppe;
  name: string;
  betrag: number;
}

const GRUPPE_VON_ART = (art: Ereignis["art"]) => zahlGruppe({ art });

export function vorschauVergleich(alt: VorschauStand, neu: VorschauStand, gezahlt: GezahltePosten[] = []): VorschauVergleich {
  const punkte: VergleichPunkt[] = [];
  const bis = alt.ende < neu.ende ? alt.ende : neu.ende;
  const imFenster = (d: string) => d >= neu.start && d <= bis;

  // 1) Kontostand heute gegenüber dem, was der alte Stand für gestern Abend erwartet hat
  const gestern = plusTage(neu.start, -1);
  const erwartet = alt.saldo[gestern] ?? (gestern < alt.start ? alt.startSaldo : undefined);
  if (erwartet !== undefined && Math.abs(neu.startSaldo - erwartet) >= 500) {
    punkte.push({ text: `Kontostand jetzt ${eur(neu.startSaldo)} — laut Stand vom ${de(alt.tag)} erwartet ${eur(erwartet)}`, eur: r0(neu.startSaldo - erwartet) });
  }

  // 2) Was seitdem tatsächlich gezahlt wurde — und ob es so geplant war
  for (const g of gezahlt.filter((z) => z.betrag < 0 && Math.abs(z.betrag) >= 5000).sort((a, b) => a.datum.localeCompare(b.datum))) {
    const plan = alt.ereignisse.find(
      (x) => GRUPPE_VON_ART(x.art) === g.gruppe && Math.abs(plusTageDiff(x.datum, g.datum)) <= 7 && Math.abs(Math.abs(x.betrag) - Math.abs(g.betrag)) <= Math.abs(g.betrag) * 0.1,
    );
    const naechster = alt.ereignisse.filter((x) => GRUPPE_VON_ART(x.art) === g.gruppe && x.datum >= g.datum).sort((a, b) => a.datum.localeCompare(b.datum))[0];
    punkte.push({
      text: `Gezahlt ${de(g.datum)}: ${g.name} ${eur(-g.betrag)} — ${plan ? `war für ${de(plan.datum)} geplant` : `so nicht geplant${naechster ? ` (geplant war ${eur(-naechster.betrag)} am ${de(naechster.datum)})` : ""}`}`,
      eur: null,
    });
  }

  // 3) Durchschnitte
  const dEin = neu.einnahmenProTag - alt.einnahmenProTag;
  if (Math.abs(dEin) >= Math.max(20, alt.einnahmenProTag * 0.01)) {
    punkte.push({ text: `Ø Einnahmen ${eur(alt.einnahmenProTag)} → ${eur(neu.einnahmenProTag)} pro Tag`, eur: r0(dEin * (365 / 12)) });
  }
  const dLauf = neu.laufendProTag - alt.laufendProTag;
  if (Math.abs(dLauf) >= Math.max(20, Math.abs(alt.laufendProTag) * 0.01)) {
    punkte.push({ text: `Ø laufende Abgänge ${eur(-alt.laufendProTag)} → ${eur(-neu.laufendProTag)} pro Tag`, eur: r0(dLauf * (365 / 12)) });
  }

  // 4) Je Zahlungsart im gemeinsamen Zeitraum
  const summe = (s: VorschauStand, art: string) => s.ereignisse.filter((x) => x.art === art && imFenster(x.datum)).reduce((a, x) => a + x.betrag, 0);
  for (const art of Object.keys(GRUPPE_NAME)) {
    const a = summe(alt, art);
    const n = summe(neu, art);
    if (Math.abs(n - a) >= 500) punkte.push({ text: `${GRUPPE_NAME[art]} bis ${de(bis)}: ${plus(n)} statt ${plus(a)}`, eur: r0(n - a) });
  }

  // 5) Nächste Ebru-/Lieferanten-Rate
  const rate = (s: VorschauStand) => s.ereignisse.filter((x) => x.art === "manuell" && x.datum >= neu.start).sort((a, b) => a.datum.localeCompare(b.datum))[0];
  const ra = rate(alt);
  const rn = rate(neu);
  if (ra && rn && ra.datum !== rn.datum) punkte.push({ text: `Nächste ${rn.ratenLieferant?.split(" ")[0] ?? "Lieferanten"}-Rate ${de(rn.datum)} (vorher ${de(ra.datum)})`, eur: null });

  // 6) Einzelne Zahlungen: neu, entfallen, verschoben, anderer Betrag
  const einzel: VergleichPunkt[] = [];
  const altMap = new Map<string, VorschauStand["ereignisse"][number]>();
  for (const x of alt.ereignisse) {
    const k = schluessel(x);
    if (k && imFenster(x.datum)) altMap.set(k, x);
  }
  const gesehen = new Set<string>();
  for (const x of neu.ereignisse) {
    const k = schluessel(x);
    if (!k || !imFenster(x.datum)) continue;
    gesehen.add(k);
    const a = altMap.get(k);
    const name = x.label.replace(/\s*\(.*$/, "");
    if (!a) {
      einzel.push({ text: `Neu: ${name} ${plus(x.betrag)} am ${de(x.datum)}`, eur: r0(x.betrag) });
      continue;
    }
    const dB = x.betrag - a.betrag;
    if (Math.abs(dB) >= Math.max(100, Math.abs(a.betrag) * 0.03)) einzel.push({ text: `${name}: ${plus(a.betrag)} → ${plus(x.betrag)}`, eur: r0(dB) });
    if (a.datum !== x.datum) einzel.push({ text: `${name}: ${de(a.datum)} → ${de(x.datum)}`, eur: null });
  }
  for (const [k, a] of altMap) {
    if (gesehen.has(k)) continue;
    einzel.push({ text: `Entfällt: ${a.label.replace(/\s*\(.*$/, "")} (war ${plus(a.betrag)} am ${de(a.datum)})`, eur: r0(-a.betrag) });
  }
  einzel.sort((a, b) => Math.abs(b.eur ?? 0) - Math.abs(a.eur ?? 0));
  punkte.push(...einzel.slice(0, 8));

  // 7) Eingaben aus Sheets/Bank
  const ea = alt.eingaben;
  const en = neu.eingaben;
  const kg = (n: number) => n.toLocaleString("de-DE", { maximumFractionDigits: 1 });
  if (ea.verbrauchGlatt != null && en.verbrauchGlatt != null && Math.abs(en.verbrauchGlatt - ea.verbrauchGlatt) >= 0.5) punkte.push({ text: `Verbrauch glatt (Verkaufsanalyse) ${kg(ea.verbrauchGlatt)} → ${kg(en.verbrauchGlatt)} kg/Monat`, eur: null });
  if (ea.verbrauchWellig != null && en.verbrauchWellig != null && Math.abs(en.verbrauchWellig - ea.verbrauchWellig) >= 0.5) punkte.push({ text: `Verbrauch wellig (Verkaufsanalyse) ${kg(ea.verbrauchWellig)} → ${kg(en.verbrauchWellig)} kg/Monat`, eur: null });
  if (ea.lagerGlatt != null && en.lagerGlatt != null && Math.abs(en.lagerGlatt - ea.lagerGlatt) >= 10) punkte.push({ text: `Lager glatt ${kg(ea.lagerGlatt)} → ${kg(en.lagerGlatt)} kg`, eur: null });
  if (ea.lagerWellig != null && en.lagerWellig != null && Math.abs(en.lagerWellig - ea.lagerWellig) >= 10) punkte.push({ text: `Lager wellig ${kg(ea.lagerWellig)} → ${kg(en.lagerWellig)} kg`, eur: null });
  if (en.lagerErsatz && !ea.lagerErsatz) punkte.push({ text: "Lager-Sheet unvollständig — Ersatzwert (Median 7 Tage) verwendet", eur: null });
  if (Math.abs(en.fx - ea.fx) >= 0.003) punkte.push({ text: `Dollarkurs ${ea.fx.toFixed(4).replace(".", ",")} → ${en.fx.toFixed(4).replace(".", ",")} USD/€`, eur: null });

  return { seit: alt.tag, bis, tiefpunkt: { alt: alt.tiefpunkt, neu: neu.tiefpunkt }, punkte };
}

function plusTageDiff(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86_400_000);
}
