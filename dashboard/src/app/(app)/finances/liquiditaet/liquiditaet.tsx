"use client";

import { useMemo, useRef, useState } from "react";
import Link from "next/link";
import { AlertTriangle, Check, ChevronDown, ChevronLeft, ChevronRight, Loader2, X } from "lucide-react";
import { Area, Bar, CartesianGrid, ComposedChart, Line, ReferenceArea, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { KATEGORIE_BY_KEY } from "@/lib/bank/kategorien";
import { AG_FAKTOR, LIQ_DEFAULTS, SZENARIO_STANDARD, VERSAND_FRUEHESTENS_TAGE, bestellTage, fixTermin, flauteAbschnitte, ZOLL_NACH_VERSAND_TAGE, prognose, zahlGruppe, zerlegeRateSchluessel, type Ereignis, type FixArt, type LiqAktion, type LiqEinstellungen, type LiqRohdaten, type LiqSzenario, type HeuteAbgleich, type TagesFlussTag, type VerlaufTag, type ZahlGruppe, istZahlbar } from "@/lib/liquiditaet/rechnung";
import { SYMBOLE, TerminSymbol, symbolTyp, type SymbolTyp } from "./termin-symbol";
import { AMPEL_STIL } from "../../orders/liquiditaet-badge";
import EinfuhrRechnung from "./einfuhr-rechnung";
import ZahlTermin, { type TerminEntwurf } from "./zahl-termin";
import Kennzahlen from "./kennzahlen";
import { saveLiquiditaetEinstellungen, setZahlTermin } from "@/lib/actions/liquiditaet";
import type { VorschauVergleich } from "@/lib/liquiditaet/vergleich";
import { schuldenAbbau, type SchuldenPfad } from "@/lib/liquiditaet/schuldenabbau";

type VerbrauchWerte = { avg12mKg: number; avg3mKg: number; d30Kg: number; avg3mEur: number } | null;
export type Verbrauch = { glatt: VerbrauchWerte; wellig: VerbrauchWerte; stand: string | null };

const MONATE = ["Jan", "Feb", "Mär", "Apr", "Mai", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Dez"];
const STATUS: Record<string, string> = {
  sent_to_supplier: "An Lieferant", confirmed: "Bestätigt", in_production: "In Produktion",
  ready_to_ship: "Versandbereit", shipped: "Versandt", in_customs: "Verzollung", delivered: "Angekommen",
};

function eur(n: number) {
  return Math.round(n).toLocaleString("de-DE") + " €";
}
function usd(n: number) {
  return "$" + Math.round(n).toLocaleString("de-DE");
}
function deDate(iso: string) {
  const [y, m, d] = iso.split("-");
  return `${d}.${m}.${y.slice(2)}`;
}
function monatLabel(m: string) {
  const [y, mo] = m.split("-");
  return `${MONATE[Number(mo) - 1]} ${y}`;
}

/** Diagrammzeile: Vergangenheit hat nur `ist`, Vorschau `saldo`. `b_<gruppe>`/`g_<gruppe>` = bezahlt/geplant (Abfluss positiv). */
type DiagrammTag = {
  datum: string;
  saldo?: number;
  ist?: number;
  ev: Ereignis[];
  /** Heute: schon Gebuchtes ersetzt die Schätzung. */
  abgleich?: HeuteAbgleich;
  buchungen?: VerlaufTag["buchungen"];
  weitere?: number;
  zahlungen?: VerlaufTag["zahlungen"];
  /** Einnahmen (nach Wochentag) + laufende Kosten dieses Tages. */
  fluss?: TagesFlussTag;
} & Partial<Record<`${"b" | "g"}_${ZahlGruppe}`, number>>;

/** Einblendbare Zahlungsarten im Diagramm. */
const GRUPPEN: Array<{ key: ZahlGruppe; name: string; typ: SymbolTyp }> = [
  { key: "amanda", name: "Amanda", typ: "lieferant" },
  { key: "ebru", name: "Ebru / Raten", typ: "manuell" },
  { key: "einfuhr", name: "Einfuhrabgaben", typ: "einfuhr" },
  { key: "steuern", name: "Steuern", typ: "ust" },
  { key: "fix", name: "Gehälter, Kassen & Miete", typ: "gehalt" },
];

/** Offene Lieferantenschulden nach einem Tag (EUR); Einfuhrabgaben nur zur Info, nicht in der Summe. */
type Schulden = { amanda: number; amandaProduktion: number; raten: number; ratenGeschaetzt: number; einfuhr: number; summe: number };

/** Zahlung, die gerade im Diagramm verschoben wird. Phase: ziehen (Maus gedrückt), waehlen (Zieltag anklicken), fertig (Vorschau, speichern). */
type Zug = {
  key: string;
  art: "bestellung" | "rate";
  schluessel: string;
  label: string;
  betrag: number;
  von: string;
  ziel: string;
  phase: "ziehen" | "waehlen" | "fertig";
  gruppe: ZahlGruppe;
  alle?: Zug[];
};

/** Eine Zeile der Zahlungsliste unter dem Diagramm. */
type ZahlZeile = { datum: string; gruppe: ZahlGruppe; label: string; betrag: number; bezahlt: boolean; ev?: Ereignis };

export default function Liquiditaet({
  roh, gespeichert, verbrauch, verlauf, vergleich = null,
}: {
  roh: LiqRohdaten;
  gespeichert: LiqEinstellungen;
  verbrauch: Verbrauch | null;
  verlauf: VerlaufTag[];
  vergleich?: VorschauVergleich | { erster: true; neueRechnung?: boolean } | null;
}) {
  const [e, setE] = useState<LiqEinstellungen>(gespeichert);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  // Offene Terminfelder rechnen sofort mit (Schlüssel "bestellung:<id>" / "rate:<Lieferant>")
  const [entwuerfe, setEntwuerfe] = useState<Record<string, TerminEntwurf>>({});
  const rohMitEntwurf = useMemo(() => {
    const keys = Object.entries(entwuerfe);
    if (!keys.length) return roh;
    const v = { bestellungen: { ...roh.verschiebungen?.bestellungen }, raten: { ...roh.verschiebungen?.raten } };
    for (const [key, ent] of keys) {
      const [art, ...rest] = key.split(":");
      const id = rest.join(":");
      if (art === "bestellung") {
        // Stand beim Planen wie auf dem Server: bleibt, solange dieselbe Anzahlung schon bezahlt ist
        const alt = roh.verschiebungen?.bestellungen[id];
        const offen = roh.bestellungen.find((b) => b.id === id)?.restUsd ?? 0;
        const schonBezahlt = !!ent.anzahlungUsd && alt?.anzahlungUsd === ent.anzahlungUsd && alt.restBasisUsd != null && offen < alt.restBasisUsd - 0.01;
        v.bestellungen[id] = {
          datum: ent.datum,
          notiz: null,
          anzahlungUsd: ent.anzahlungUsd ?? null,
          restDatum: ent.restDatum ?? null,
          restBasisUsd: ent.anzahlungUsd ? (schonBezahlt ? alt.restBasisUsd : offen) : null,
        };
      } else v.raten[id] = { datum: ent.datum, notiz: null, basisZahlung: roh.letzteZahlung?.[zerlegeRateSchluessel(id).lieferant] ?? null };
    }
    return { ...roh, verschiebungen: v };
  }, [roh, entwuerfe]);
  // Was-wäre-wenn: nur Anzeige, nicht gespeichert (die Ampel an den Bestellungen rechnet ohne)
  const [sz, setSz] = useState<LiqSzenario>(SZENARIO_START);
  const szAktiv = sz.glaetten || sz.nurNoetigstes;
  const p = useMemo(() => prognose(rohMitEntwurf, e, szAktiv ? sz : null), [rohMitEntwurf, e, sz, szAktiv]);
  const pOhne = useMemo(() => (szAktiv ? prognose(rohMitEntwurf, e) : null), [rohMitEntwurf, e, szAktiv]);
  const geaendert = JSON.stringify(e) !== JSON.stringify(gespeichert);
  // Angeklickter Tag im Diagramm + Sprung zum Eintrag darunter
  const [pin, setPin] = useState<{ datum: string; x: number } | null>(null);
  // Zahlung im Diagramm verschieben: Balken ziehen (oder anklicken, dann Zieltag anklicken)
  const [zug, setZug] = useState<Zug | null>(null);
  const [zugBusy, setZugBusy] = useState(false);
  const [zugFehler, setZugFehler] = useState<string | null>(null);
  const zugKlickSperre = useRef(false);
  const [markiert, setMarkiert] = useState<string | null>(null);
  const [fokus, setFokus] = useState<{ key: string; n: number } | null>(null);
  const markierTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Wie viele Tage das Diagramm von der Vorschau in die Vergangenheit geschoben ist
  const [zurueck, setZurueck] = useState(0);
  // Eingeblendete Zahlungsarten (Balken + Liste unter dem Diagramm)
  const [zeigen, setZeigen] = useState<ZahlGruppe[]>([]);
  // Flaute-Zeiträume (weniger Einnahmen nach der Aktion) im Chart — nur auf Wunsch, sonst zu unruhig (User 15.12.2026)
  const [flauteZeigen, setFlauteZeigen] = useState(false);

  const set = <K extends keyof LiqEinstellungen>(k: K, v: LiqEinstellungen[K]) => {
    setE((prev) => ({ ...prev, [k]: v }));
    setMsg(null);
  };

  async function speichern() {
    setSaving(true);
    const res = await saveLiquiditaetEinstellungen(e);
    setSaving(false);
    setMsg(res.ok ? { ok: true, text: "Gespeichert — gilt jetzt auch für die Ampel an den Bestellungen." } : { ok: false, text: res.error ?? "Fehler" });
  }

  const terminProps = (art: "bestellung" | "rate", schluessel: string) => {
    const key = `${art}:${schluessel}`;
    return {
      min: p.start,
      max: p.tage.at(-1)?.datum ?? p.start,
      oeffnenSignal: fokus?.key === key ? fokus.n : 0,
      tiefpunkt: `${eur(p.tiefpunkt.saldo)} am ${deDate(p.tiefpunkt.datum)}`,
      onVorschau: (ent: TerminEntwurf | null) =>
        setEntwuerfe((prev) => {
          const next = { ...prev };
          if (ent) next[key] = ent;
          else delete next[key];
          return next;
        }),
      onSpeichern: async (ent: TerminEntwurf | null, notiz: string) => {
        const res = await setZahlTermin({ art, schluessel, datum: ent?.datum ?? null, notiz, anzahlungUsd: ent?.anzahlungUsd ?? null, restDatum: ent?.restDatum ?? null });
        return res.ok ? null : (res.error ?? "Fehler");
      },
    };
  };

  const alleTage = useMemo<DiagrammTag[]>(() => {
    const byDay = new Map<string, Ereignis[]>();
    for (const ev of p.ereignisse) byDay.set(ev.datum, [...(byDay.get(ev.datum) ?? []), ev]);
    const vergangen = verlauf.filter((t) => t.datum < p.start);
    // Heutige Buchungen stecken schon im Startstand, gehören aber als "bezahlt" zum ersten Vorschau-Tag
    const heute = verlauf.find((t) => t.datum === p.start);
    const flussAm = new Map((p.tagesFluss ?? []).map((f) => [f.datum, f]));
    const abgleichAm = new Map((p.heuteAbgleich ?? []).map((h) => [h.datum, h]));
    const vorschau: DiagrammTag[] = p.tage.map((t, i) => ({
      ...t,
      ev: byDay.get(t.datum) ?? [],
      ...(flussAm.has(t.datum) ? { fluss: flussAm.get(t.datum) } : {}),
      ...(abgleichAm.has(t.datum) ? { abgleich: abgleichAm.get(t.datum) } : {}),
      ...(i === 0 && heute?.zahlungen ? { zahlungen: heute.zahlungen } : {}),
      ...(i === 0 && heute?.buchungen.length ? { buchungen: heute.buchungen, weitere: heute.weitere } : {}),
    }));
    // Echte Linie läuft bis an den Start der Vorschau heran
    if (vorschau[0] && vergangen.length) vorschau[0] = { ...vorschau[0], ist: vergangen.at(-1)?.saldo };
    const zeilen: DiagrammTag[] = [
      ...vergangen.map((t) => ({ datum: t.datum, ist: t.saldo, ev: [], buchungen: t.buchungen, weitere: t.weitere, zahlungen: t.zahlungen })),
      ...vorschau,
    ];
    for (const z of zeilen) {
      for (const b of z.zahlungen ?? []) z[`b_${b.gruppe}`] = (z[`b_${b.gruppe}`] ?? 0) - b.betrag;
      for (const ev of z.ev) {
        const g = zahlGruppe(ev);
        if (g) z[`g_${g}`] = (z[`g_${g}`] ?? 0) - ev.betrag;
      }
    }
    return zeilen;
  }, [p, verlauf]);
  const fensterTage = p.tage.length;
  const maxZurueck = Math.max(0, alleTage.length - fensterTage);
  const versatz = Math.min(zurueck, maxZurueck); // Vorschau-Zeitraum kann in den Annahmen kürzer werden
  const schritt = Math.max(7, Math.round(fensterTage / 3));
  const chartData = useMemo(() => alleTage.slice(maxZurueck - versatz, maxZurueck - versatz + fensterTage), [alleTage, maxZurueck, versatz, fensterTage]);
  const verschiebe = (tage: number) => {
    setPin(null);
    setZurueck(Math.max(0, Math.min(maxZurueck, versatz + tage)));
  };
  // Steuertermine als Marken im Diagramm (gleicher Tag → übereinander)
  // Tatsächlich abgebuchte Einfuhrabgaben (EUSt + Zoll) als Marke unten im Diagramm — mit „wofür“ im Hover
  const einfuhrIstMarken = useMemo(
    () =>
      alleTage
        .map((t) => ({ datum: t.datum, posten: (t.zahlungen ?? []).filter((z) => z.gruppe === "einfuhr" && z.betrag < 0) }))
        .filter((x) => x.posten.reduce((s2, z) => s2 - z.betrag, 0) >= 1000),
    [alleTage],
  );
  // Dazu Gehälter, Krankenkassen, Miete — bei langen Zeiträumen weggelassen, sonst überdecken sie sich
  const steuerMarken = useMemo(() => {
    const m = new Map<string, Ereignis[]>();
    const mitFix = p.tage.length <= 200;
    for (const ev of p.ereignisse) if (ev.art === "steuer" || (mitFix && ev.art === "fix")) m.set(ev.datum, [...(m.get(ev.datum) ?? []), ev]);
    return [...m.entries()];
  }, [p]);
  // Aktions-Eingänge (ein Eintrag pro Tag) im Terminkalender zu einer Zeile zusammenfassen
  const aktionEv = p.ereignisse.filter((x) => x.art === "aktion");
  const manuellRaten = p.ereignisse.filter((x) => x.art === "manuell" && !x.unterwegs);
  // Größte Abgänge bis zum Tiefpunkt (für den Warnhinweis)
  const ursachen = useMemo(() => {
    const NAMEN: Record<string, string> = { lieferant: "Amanda", manuell: "Ebru-Raten", einfuhr: "Einfuhrabgaben", steuer: "Steuern", nachbestellung: "Amanda-Nachbestellungen", einzel: "Geplante Einzelzahlungen", fix: "Gehälter, Krankenkassen, Miete" };
    const sum = new Map<string, number>();
    for (const x of p.ereignisse) {
      if (x.datum > p.tiefpunkt.datum || x.betrag >= 0 || !NAMEN[x.art]) continue;
      sum.set(NAMEN[x.art], (sum.get(NAMEN[x.art]) ?? 0) - x.betrag);
    }
    return [...sum.entries()].sort((a, b) => b[1] - a[1]);
  }, [p]);

  // Ein Klick trifft selten genau den Tag mit der Stufe → nächsten Tag mit Terminen in der Nähe nehmen
  function diagrammKlick(state: { activeTooltipIndex?: unknown; activeCoordinate?: { x: number } }) {
    // Klick, der ein Verschieben begonnen/beendet hat, öffnet keine Tagesliste
    if (zugKlickSperre.current) {
      zugKlickSperre.current = false;
      return;
    }
    if (zug?.phase === "waehlen" || zug?.phase === "ziehen") return zugAblegen(tagAus(state));
    const idx = Number(state.activeTooltipIndex);
    if (!Number.isInteger(idx) || !chartData[idx]) return setPin(null);
    const toleranz = Math.max(2, Math.round(chartData.length / 40));
    const hatInhalt = (t: DiagrammTag | undefined) => !!t && (t.ev.length > 0 || !!t.buchungen?.length);
    let tag = chartData[idx];
    for (let d = 1; !hatInhalt(tag) && d <= toleranz; d++) {
      tag = hatInhalt(chartData[idx + d]) ? chartData[idx + d] : hatInhalt(chartData[idx - d]) ? chartData[idx - d] : tag;
    }
    if (!hatInhalt(tag) || pin?.datum === tag.datum) return setPin(null);
    setPin({ datum: tag.datum, x: state.activeCoordinate?.x ?? 0 });
  }

  // ── Verschieben im Diagramm ──
  const vorschauEnde = p.tage.at(-1)?.datum ?? p.start;
  const tagAus = (state: { activeTooltipIndex?: unknown }): string | null => {
    const t = chartData[Number(state.activeTooltipIndex)];
    if (!t) return null;
    return t.datum < p.start ? p.start : t.datum > vorschauEnde ? vorschauEnde : t.datum;
  };
  /** Verschiebbare Zahlungen eines Tages in einer Gruppe: Amanda-Bestellung (ohne Anzahlung/Rest) oder Lieferanten-Rate. */
  const verschiebbar = (tag: DiagrammTag, gruppe: ZahlGruppe): Zug[] =>
    tag.ev
      .filter((ev) => !ev.unterwegs && zahlGruppe(ev) === gruppe)
      .flatMap((ev): Zug[] => {
        if (ev.art === "lieferant" && ev.orderId && !ev.teil) return [{ key: `bestellung:${ev.orderId}`, art: "bestellung", schluessel: ev.orderId, label: ev.label, betrag: -ev.betrag, von: tag.datum, ziel: tag.datum, phase: "ziehen", gruppe }];
        if (ev.art === "manuell" && ev.rateTermin) return [{ key: `rate:${ev.rateTermin.schluessel}`, art: "rate", schluessel: ev.rateTermin.schluessel, label: ev.label.split(" · ")[0], betrag: -ev.betrag, von: tag.datum, ziel: tag.datum, phase: "ziehen", gruppe }];
        return [];
      })
      .sort((a, b) => b.betrag - a.betrag);
  function zugStarten(tag: DiagrammTag | undefined, gruppe: ZahlGruppe) {
    if (!tag) return;
    const kandidaten = verschiebbar(tag, gruppe);
    if (!kandidaten.length) {
      setZugFehler(gruppe === "amanda" ? "Dieser Balken ist eine geschätzte Nachbestellung oder Anzahlung/Rest — bitte in der Tabelle verschieben." : "Diese Zahlung lässt sich hier nicht verschieben.");
      return;
    }
    setPin(null);
    setZugFehler(null);
    // Vorschau einer vorher verschobenen, noch nicht gespeicherten Zahlung zurücknehmen
    if (zug && zug.key !== kandidaten[0].key) setEntwuerfe((prev) => { const n = { ...prev }; delete n[zug.key]; return n; });
    setZug({ ...kandidaten[0], alle: kandidaten.length > 1 ? kandidaten : undefined });
  }
  /** Der Klick direkt nach dem Loslassen gehört zum Ziehen — nicht als Tagesauswahl werten (kurz gesperrt). */
  function klickSperren() {
    zugKlickSperre.current = true;
    setTimeout(() => (zugKlickSperre.current = false), 60);
  }
  function zugAblegen(ziel: string | null) {
    if (!zug || !ziel) return;
    if (ziel === zug.von) return setZug({ ...zug, ziel, phase: "waehlen" });
    setZug({ ...zug, ziel, phase: "fertig" });
    setEntwuerfe((prev) => ({ ...prev, [zug.key]: { datum: ziel } }));
  }
  function zugAbbrechen() {
    if (zug) setEntwuerfe((prev) => { const n = { ...prev }; delete n[zug.key]; return n; });
    setZug(null);
    setZugFehler(null);
  }
  async function zugSpeichern() {
    if (!zug || zug.phase !== "fertig") return;
    setZugBusy(true);
    const res = await setZahlTermin({ art: zug.art, schluessel: zug.schluessel, datum: zug.ziel, notiz: `im Diagramm verschoben (vorher ${deDate(zug.von)})` });
    setZugBusy(false);
    if (!res.ok) return setZugFehler(res.error ?? "Fehler beim Speichern");
    setEntwuerfe((prev) => { const n = { ...prev }; delete n[zug.key]; return n; });
    setZug(null);
  }

  /** Wo ein Termin auf der Seite steht und welches Terminfeld sich dabei öffnet. */
  function zielVon(ev: Ereignis): { id: string; oeffnen?: string } {
    if (ev.unterwegs) return { id: `bestellung-${ev.orderId}` };
    if (ev.art === "lieferant") return { id: `bestellung-${ev.orderId}`, oeffnen: `bestellung:${ev.orderId}` };
    if (ev.art === "einfuhr" && ev.orderId) return { id: `bestellung-${ev.orderId}` };
    if (ev.art === "einzel" && ev.einzelIndex !== undefined) return { id: `einzel-${ev.einzelIndex}` };
    if (ev.art === "manuell") {
      const lieferant = ev.ratenLieferant ?? "";
      return { id: `rate-${manuellRaten.indexOf(ev)}`, oeffnen: `rate:${ev.rateTermin?.schluessel ?? lieferant}` };
    }
    return { id: terminId(ev) };
  }

  /** Datum einer geplanten Einzelzahlung direkt im Diagramm ändern — speichert sofort (nur diese Liste, andere
   *  ungespeicherte Annahmen bleiben ungespeichert). User 21.12.2026: „das Datum des Bonus möchte ich verändern können“. */
  async function einzelDatum(index: number, datum: string) {
    const liste = (e.geplanteZahlungen ?? []).map((z, i) => (i === index ? { ...z, datum } : z));
    setE((prev) => ({ ...prev, geplanteZahlungen: liste }));
    setPin(null);
    const res = await saveLiquiditaetEinstellungen({ ...gespeichert, geplanteZahlungen: liste });
    setMsg(res.ok ? { ok: true, text: "Datum der Einzelzahlung gespeichert." } : { ok: false, text: res.error ?? "Fehler beim Speichern" });
  }

  /** Gehälter/Krankenkassen/Miete auf einen anderen Tag legen — speichert sofort, nur diesen Termin. */
  async function fixDatum(key: string, datum: string) {
    const [art, monat] = key.split("|");
    const termine = { ...e.fixTermine };
    if (datum === fixTermin(art as FixArt, monat)) delete termine[key];
    else termine[key] = datum;
    setE((prev) => ({ ...prev, fixTermine: termine }));
    setPin(null);
    const res = await saveLiquiditaetEinstellungen({ ...gespeichert, fixTermine: termine });
    setMsg(res.ok ? { ok: true, text: "Termin gespeichert." } : { ok: false, text: res.error ?? "Fehler beim Speichern" });
  }

  function springeZu(ev: Ereignis) {
    const ziel = zielVon(ev);
    setPin(null);
    setMarkiert(ziel.id);
    if (ziel.oeffnen) setFokus((prev) => ({ key: ziel.oeffnen!, n: (prev?.n ?? 0) + 1 }));
    if (markierTimer.current) clearTimeout(markierTimer.current);
    markierTimer.current = setTimeout(() => setMarkiert(null), 3000);
    requestAnimationFrame(() => document.getElementById(ziel.id)?.scrollIntoView({ behavior: "smooth", block: "center" }));
  }

  const zeileCls = (id: string) => `transition-colors duration-500 ${markiert === id ? "bg-amber-100" : ""}`;
  const pinTag = pin ? chartData.find((d) => d.datum === pin.datum) : undefined;
  // Verbleibende Lieferantenschulden nach einem Tag: heute offen − bis dahin geplante Zahlungen
  const schuldenNach = useMemo(() => {
    // Je Bestellung: noch in Produktion = Zahlung erst bei Versand, also (noch) keine fällige Schuld (User 21.12.2026)
    const amandaJe = p.bestellungen.filter((b) => !b.bezahlt).map((b) => ({ id: b.orderId, eur: b.betragEur, produktion: !istZahlbar(b.status) }));
    const ratenPos = roh.ratenPositionen ?? roh.manuellePositionen ?? [];
    const ratenOffen = ratenPos.reduce((s, x) => s + Math.max(0, x.restUsd), 0) / p.fx;
    // Raten zahlen die ältesten Rechnungen zuerst ab → die geschätzten (in Produktion) bleiben am längsten offen
    const geschaetztOffen = ratenPos.filter((x) => x.geschaetzt).reduce((s, x) => s + Math.max(0, x.restUsd), 0) / p.fx;
    const einfuhrOffen = p.ereignisse.filter((x) => x.art === "einfuhr").reduce((s, x) => s - x.betrag, 0);
    return (datum: string): Schulden | null => {
      if (datum < p.start) return null;
      // Zahlungen "unterwegs" sind schon von der Schuld abgezogen (Rest an der Bestellung) — nicht doppelt
      const bis = (art: Ereignis["art"]) => p.ereignisse.filter((x) => x.art === art && !x.unterwegs && x.datum <= datum).reduce((s, x) => s - x.betrag, 0);
      const lief = p.ereignisse.filter((x) => x.art === "lieferant" && !x.unterwegs && x.datum <= datum);
      let amandaFaellig = 0;
      let amandaProduktion = 0;
      for (const b of amandaJe) {
        const rest = Math.max(0, b.eur - lief.filter((x) => x.orderId === b.id).reduce((s, x) => s - x.betrag, 0));
        if (b.produktion) amandaProduktion += rest;
        else amandaFaellig += rest;
      }
      const amanda = amandaFaellig + amandaProduktion;
      const raten = Math.max(0, ratenOffen - bis("manuell"));
      return { amanda, amandaProduktion, raten, ratenGeschaetzt: Math.min(raten, geschaetztOffen), einfuhr: Math.max(0, einfuhrOffen - bis("einfuhr")), summe: amanda + raten };
    };
  }, [p, roh]);
  const pinSchulden = pin ? schuldenNach(pin.datum) : null;
  const ohneAm = useMemo(() => new Map((pOhne?.tage ?? []).map((t) => [t.datum, t.saldo])), [pOhne]);
  const chartAnzeige = useMemo(
    () =>
      chartData.map((t) => {
        let z: DiagrammTag & { schuld?: number; ohne?: number } = t;
        if (pin && pin.datum >= p.start && t.datum >= pin.datum) z = { ...z, schuld: schuldenNach(t.datum)?.summe };
        if (ohneAm.size && t.saldo !== undefined) z = { ...z, ohne: ohneAm.get(t.datum) };
        return z;
      }),
    [chartData, pin, p.start, schuldenNach, ohneAm],
  );
  const fensterVon = chartData[0]?.datum ?? p.start;
  const fensterBis = chartData.at(-1)?.datum ?? p.start;
  // Termin-Marken stehen in einem eigenen Streifen über der Kurve; der Rand wächst mit der Zahl der Reihen
  const [chartBreite, setChartBreite] = useState(1000);
  // Die Schulden-Achse (erscheint beim Anklicken eines Tages) immer mitrechnen, sonst springt der Chart beim Klick
  const plotBreite = Math.max(100, chartBreite - 16 - 44 - 44 - (zeigen.length ? 44 : 0));
  const marken = markenReihen(
    steuerMarken.filter(([datum]) => datum >= fensterVon && datum <= fensterBis),
    new Map(chartData.map((t, i) => [t.datum, i])),
    plotBreite,
  );
  const obenRand = marken.reihen ? marken.reihen * MARKEN_REIHE + 22 : 16;
  const zahlListe: ZahlZeile[] = zeigen.length
    ? chartData.flatMap((t) => [
        ...(t.zahlungen ?? []).filter((b) => zeigen.includes(b.gruppe)).map((b) => ({ datum: t.datum, gruppe: b.gruppe, label: b.name, betrag: b.betrag, bezahlt: true })),
        ...t.ev.flatMap((ev) => {
          const g = zahlGruppe(ev);
          return g && zeigen.includes(g) ? [{ datum: t.datum, gruppe: g, label: ev.label, betrag: ev.betrag, bezahlt: false, ev }] : [];
        }),
      ])
    : [];
  const umschalten = (g: ZahlGruppe) => setZeigen((prev) => (prev.includes(g) ? prev.filter((x) => x !== g) : [...prev, g]));
  const ebruRegel = e.ratenLieferanten[0] ?? null;
  const setEbru = (patch: Partial<NonNullable<typeof ebruRegel>>) =>
    ebruRegel && set("ratenLieferanten", [{ ...ebruRegel, ...patch }, ...e.ratenLieferanten.slice(1)]);
  const termine = [
    ...p.ereignisse.filter((x) => x.art !== "lieferant" && x.art !== "aktion"),
    ...[...new Set(aktionEv.map((x) => aktionName(x.label)))].map((name): Ereignis => {
      const evs = aktionEv.filter((x) => aktionName(x.label) === name);
      return { datum: evs[0].datum, betrag: evs.reduce((s, x) => s + x.betrag, 0), art: "aktion" as const, label: `${name}: Mehrumsatz-Eingänge bis ${deDate(evs.at(-1)!.datum)}` };
    }),
  ].sort((a, b) => a.datum.localeCompare(b.datum));
  const setAktion = (patch: Partial<NonNullable<LiqEinstellungen["aktion"]>>) =>
    e.aktion && set("aktion", { ...e.aktion, ...patch });
  // Alle Aktionen (Black Friday + weitere) für die Knöpfe und Flächen im Diagramm
  const alleAktionen = [...(e.aktion ? [e.aktion] : []), ...(e.weitereAktionen ?? [])];
  // Flaute nach der Aktion: weniger Einnahmen pro Tag in der Kurve (Fläche + Tooltip)
  const flaute = flauteAbschnitte(e, p.start, p.tage.at(-1)?.datum ?? p.start);
  const flauteAm = (d: string) => flaute.find((f) => f.von <= d && f.bis >= d) ?? null;
  const offenAmanda = p.bestellungen.filter((b) => !b.bezahlt).reduce((s, b) => s + b.betragEur, 0);
  const ebruGeschaetztUsd = (roh.ratenPositionen ?? []).filter((x) => x.geschaetzt).reduce((s, x) => s + x.restUsd, 0);
  const einfuhrAndereSumme = p.einfuhrAndere.reduce((s, b) => s + (b.einfuhr ? b.einfuhr.eust + b.einfuhr.zoll : 0), 0);
  const einfuhrSumme = p.bestellungen.reduce((s, b) => s + (b.einfuhr ? b.einfuhr.eust + b.einfuhr.zoll : 0), 0);

  return (
    <div className="p-4 md:p-8 max-w-6xl mx-auto space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-neutral-900">Liquidität</h1>
        <p className="text-sm text-neutral-500 mt-1">
          Vorschau {e.horizontTage} Tage ab {deDate(p.start)} · Kontostand Sparkasse + Targobank{p.paypal?.eingerechnet ? " + PayPal" : ""}, Buchungen bis {deDate(roh.saldoStand)} ·
          Basis Ø {roh.basis.monate.length ? roh.basis.monate.map(monatLabel).join(", ") : "letzte 30 Tage"}
        </p>
      </div>

      {/* Warnung */}
      {p.tiefpunkt.saldo < e.puffer && (
        <div className={`flex items-start gap-3 rounded-2xl border-2 px-4 py-3 ${p.tiefpunkt.saldo < 0 ? "border-red-300 bg-red-50 text-red-800" : "border-amber-300 bg-amber-50 text-amber-800"}`}>
          <AlertTriangle size={20} className="shrink-0 mt-0.5" />
          <div className="text-sm">
            <div className="font-semibold">
              {p.tiefpunkt.saldo < 0
                ? `Am ${deDate(p.tiefpunkt.datum)} fehlen voraussichtlich ${eur(-p.tiefpunkt.saldo)} auf dem Konto.`
                : `Am ${deDate(p.tiefpunkt.datum)} sinkt das Konto auf ${eur(p.tiefpunkt.saldo)} — unter der Reserve von ${eur(e.puffer)}.`}
            </div>
            {ursachen.length > 0 && (
              <div className="mt-0.5 opacity-90">
                Bis dahin: {ursachen.map(([name, betrag]) => `${name} ${eur(betrag)}`).join(" · ")} (Details unten).
              </div>
            )}
          </div>
        </div>
      )}
      {manuellRaten.length > 0 ? (
        <div className="flex items-start gap-3 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          <AlertTriangle size={18} className="shrink-0 mt-0.5" />
          <div>
            <b>Ebru ist über den Ratenplan eingerechnet:</b> {manuellRaten.length} Raten ({eur(-manuellRaten.reduce((s, x) => s + x.betrag, 0))}) vom{" "}
            {deDate(manuellRaten[0].datum)} bis {deDate(manuellRaten[manuellRaten.length - 1].datum)} für alle offenen Rechnungen
            {ebruGeschaetztUsd > 0 && <> und die Ware in Produktion (≈ {usd(ebruGeschaetztUsd)}, Rechnung geschätzt beim Versand — reiht sich hinten ein)</>}.
            {" "}Einfuhrabgaben der Ebru-Lieferungen stehen einzeln kurz nach dem Versand (Tabelle unten).
            {Object.entries(roh.ratenKommendUsd ?? {}).filter(([, v]) => v > 0).map(([l, v]) => (
              <span key={l}>
                {" "}Noch nicht enthalten: {l.split(" ")[0]}-Ware in Produktion ≈ {usd(v)} — die Rechnung kommt erst beim Versand, dann reiht sie sich automatisch hinten ein.
              </span>
            ))}
            {e.andereLieferantenEinrechnen && (
              <>
                {" "}<b>Achtung:</b> zusätzlich ist der Lieferanten-Ø aus der Bank eingerechnet — Ebru zählt dadurch doppelt.{" "}
                <button onClick={() => set("andereLieferantenEinrechnen", false)} className="underline font-medium">Ø ausschalten</button>
              </>
            )}
          </div>
        </div>
      ) : !e.andereLieferantenEinrechnen && p.andereLieferantenProTag < 0 && (
        <div className="flex items-start gap-3 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          <AlertTriangle size={18} className="shrink-0 mt-0.5" />
          <div>
            <b>Ebru/China und andere Lieferanten sind nicht eingerechnet</b> (keine offenen Rechnungen erfasst). Laut Kontoumsätzen gingen an sie Ø{" "}
            {eur((-p.andereLieferantenProTag * 365) / 12)} pro Monat. Mit diesem Durchschnitt läge der Tiefpunkt bei{" "}
            <b>{eur(p.tiefpunktMitAnderen.saldo)} am {deDate(p.tiefpunktMitAnderen.datum)}</b>.{" "}
            <button onClick={() => set("andereLieferantenEinrechnen", true)} className="underline font-medium">Einrechnen</button>
          </div>
        </div>
      )}

      {vergleich && <VergleichBox v={vergleich} />}

      {/* Kennzahlen — Klick öffnet die Herleitung */}
      <Kennzahlen roh={roh} p={p} e={e} />
      {p.paypal && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-neutral-200 bg-white px-4 py-2 text-sm">
          <span className="text-neutral-600">
            PayPal-Guthaben (noch nicht aufs Konto überwiesen){" "}
            <span className="text-xs text-neutral-400">
              {p.paypal.eingerechnet ? "— als verfügbares Geld im Startstand" : "— nicht eingerechnet"} · PayPal meldet mit bis zu 3 h Verzögerung
            </span>
          </span>
          <span className="flex items-center gap-3">
            <span className="font-semibold tabular-nums">
              {eur(p.paypal.saldo)} <span className="text-xs font-normal text-neutral-400">abgerufen {deDate(p.paypal.abgerufenAm.slice(0, 10))}</span>
            </span>
            <Schalter label="einrechnen" checked={e.paypalEinrechnen} onChange={(v) => set("paypalEinrechnen", v)} />
          </span>
        </div>
      )}
      {roh.bankSalden.filter((b) => b.iban.slice(4, 12) === "30020900").map((b) => (
        <div key={b.iban} className="flex flex-wrap items-baseline justify-between gap-2 rounded-xl border border-neutral-200 bg-white px-4 py-2 text-sm">
          <span className="text-neutral-600">
            Gehaltskonto Targobank …{b.iban.slice(-4)} <span className="text-xs text-neutral-400">(zählt zum Kontostand — Überträge dorthin ändern die Kurve nicht)</span>
            {p.gehaltskonto?.termine.map((t, i, alle) => (
              <span key={t.datum} className="block text-xs text-neutral-500">
                {deDate(t.datum)}: {eur(t.betrag)} gehen dort ab —{" "}
                {t.fehlt >= 1 ? <b className="font-medium text-amber-700">bis dahin {alle.slice(0, i).some((x) => x.fehlt >= 1) ? "weitere " : ""}{eur(t.fehlt)} überweisen</b> : <span className="text-emerald-700">Guthaben reicht</span>}
              </span>
            ))}
          </span>
          <span className="font-semibold tabular-nums">{eur(b.saldo)} <span className="text-xs font-normal text-neutral-400">Stand {deDate(b.stand)}</span></span>
        </div>
      ))}
      {(p.vorgemerkt?.length ?? 0) > 0 && (
        <div className="rounded-xl border border-amber-200 bg-amber-50/40 px-4 py-2 text-sm">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <span className="text-neutral-700">
              Vorgemerkt bei der Bank{" "}
              <span className="text-xs text-neutral-400">(noch nicht gebucht — Steuern &amp; Einfuhrabgaben zählen mit dem echten Betrag statt der Schätzung)</span>
            </span>
            <span className="font-semibold tabular-nums">{eur((p.vorgemerkt ?? []).reduce((s, v) => s + v.betrag, 0))}</span>
          </div>
          <ul className="mt-1 space-y-0.5 text-xs">
            {(p.vorgemerkt ?? []).map((v, i) => (
              <li key={i} className="flex flex-wrap justify-between gap-x-3">
                <span>
                  <span className="tabular-nums text-neutral-500">{deDate(v.datum)}</span> {v.name || "—"}{" "}
                  <span className={v.behandlung === "im_schnitt" ? "text-neutral-400" : "text-amber-800"}>· {v.text}</span>
                </span>
                <span className="tabular-nums">{eur(v.betrag)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Verlauf */}
      <Card title="Kontostand-Verlauf" accent="border-l-blue-500">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs tabular-nums text-neutral-500">
            {deDate(fensterVon)} – {deDate(fensterBis)}
            {fensterVon < p.start && <span className="ml-2 inline-flex items-center gap-1"><span className="inline-block h-2 w-2 rounded-full bg-neutral-500" /> echter Kontostand</span>}
            {fensterBis >= p.start && <span className="ml-2 inline-flex items-center gap-1"><span className="inline-block h-2 w-2 rounded-full bg-blue-600" /> Vorschau</span>}
          </span>
          <span className="flex items-center gap-1">
            <span className="mr-1 flex items-center rounded-md border border-neutral-200 p-0.5" title="Wie weit die Vorschau in die Zukunft rechnet">
              {HORIZONTE.map((h) => (
                <button
                  key={h.tage}
                  onClick={() => {
                    setPin(null);
                    setZurueck(0);
                    set("horizontTage", h.tage);
                  }}
                  aria-pressed={e.horizontTage === h.tage}
                  className={`rounded px-1.5 py-0.5 text-xs font-medium ${e.horizontTage === h.tage ? "bg-neutral-900 text-white" : "text-neutral-600 hover:bg-neutral-100"}`}
                >
                  {h.name}
                </button>
              ))}
            </span>
            {versatz > 0 && (
              <button onClick={() => verschiebe(-versatz)} className="rounded-md px-2 py-1 text-xs font-medium text-neutral-600 hover:bg-neutral-100 hover:text-neutral-900">
                Heute
              </button>
            )}
            <button
              onClick={() => verschiebe(schritt)}
              disabled={versatz >= maxZurueck}
              aria-label={`${schritt} Tage zurück`}
              title={`${schritt} Tage zurück`}
              className="rounded-md border border-neutral-200 p-1 text-neutral-600 hover:bg-neutral-100 hover:text-neutral-900 disabled:opacity-30 disabled:hover:bg-transparent"
            >
              <ChevronLeft size={16} />
            </button>
            <button
              onClick={() => verschiebe(-schritt)}
              disabled={versatz === 0}
              aria-label={`${schritt} Tage vor`}
              title={`${schritt} Tage vor`}
              className="rounded-md border border-neutral-200 p-1 text-neutral-600 hover:bg-neutral-100 hover:text-neutral-900 disabled:opacity-30 disabled:hover:bg-transparent"
            >
              <ChevronRight size={16} />
            </button>
          </span>
        </div>
        <div className="mb-2 flex flex-wrap items-center gap-1.5 text-xs">
          <span className="mr-1 text-neutral-500">Zahlungen einblenden:</span>
          {GRUPPEN.map((g) => {
            const an = zeigen.includes(g.key);
            const farbe = SYMBOLE[g.typ].farbe;
            return (
              <button
                key={g.key}
                onClick={() => umschalten(g.key)}
                aria-pressed={an}
                style={an ? { backgroundColor: farbe, borderColor: farbe } : { borderColor: farbe, color: farbe }}
                className={`rounded-full border px-2.5 py-0.5 font-medium transition-colors ${an ? "text-white" : "bg-white hover:bg-neutral-50"}`}
              >
                {g.name}
              </button>
            );
          })}
          {zeigen.length > 0 && (
            <button onClick={() => setZeigen([])} className="ml-1 text-neutral-500 underline decoration-dotted underline-offset-2 hover:text-neutral-900">
              ausblenden
            </button>
          )}
          {flaute.length > 0 && (
            <button
              onClick={() => setFlauteZeigen((v) => !v)}
              aria-pressed={flauteZeigen}
              title="Zeiträume nach der Aktion, in denen weniger Einnahmen pro Tag in die Kurve kommen (Einstellung bei der Aktion)"
              className={`ml-2 rounded-full border border-amber-500 px-2.5 py-0.5 font-medium transition-colors ${flauteZeigen ? "bg-amber-500 text-white" : "bg-white text-amber-700 hover:bg-amber-50"}`}
            >
              Flaute nach Aktion
            </button>
          )}
        </div>
        <AktionenLeiste
          aktionen={alleAktionen}
          onUmschalten={(i) => (i === 0 && e.aktion ? setAktion({ aktiv: !e.aktion.aktiv }) : set("weitereAktionen", (e.weitereAktionen ?? []).map((a, j) => (j === i - (e.aktion ? 1 : 0) ? { ...a, aktiv: !a.aktiv } : a))))}
          onNeu={() => {
            set("weitereAktionen", [...(e.weitereAktionen ?? []), NEUE_AKTION(e.weitereAktionen ?? [])]);
            requestAnimationFrame(() => document.getElementById("aktionen-karte")?.scrollIntoView({ behavior: "smooth", block: "center" }));
          }}
          eingang={(label) => p.ereignisse.filter((x) => x.art === "aktion" && aktionName(x.label) === label).reduce((s, x) => s + x.betrag, 0)}
        />
        <SzenarioLeiste sz={sz} setSz={setSz} p={p} pOhne={pOhne} puffer={e.puffer} e={e} />
        <NachbestellLeiste e={e} set={set} p={p} roh={roh} geaendert={geaendert} saving={saving} onSpeichern={speichern} />
        {(zeigen.includes("amanda") || zeigen.includes("ebru")) && !zug && !zugFehler && (
          <p className="mb-1 text-[11px] text-neutral-400">Tipp: Kräftige Amanda- oder Ebru-Balken lassen sich auf einen anderen Tag ziehen — oder anklicken und dann den neuen Tag anklicken.</p>
        )}
        {zugFehler && !zug && (
          <div className="mb-2 flex items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-1.5 text-xs text-amber-800">
            <span>{zugFehler}</span>
            <button onClick={() => setZugFehler(null)} aria-label="Schließen"><X size={14} /></button>
          </div>
        )}
        {zug && (
          <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg border border-neutral-300 bg-white px-3 py-2 text-xs shadow-sm">
            <span className="font-medium text-neutral-900">
              {zug.label} · {eur(zug.betrag)}
            </span>
            {zug.alle && (
              <select
                value={zug.key}
                onChange={(ev) => {
                  const neu = zug.alle?.find((k) => k.key === ev.target.value);
                  if (!neu) return;
                  setEntwuerfe((prev) => { const n = { ...prev }; delete n[zug.key]; return n; });
                  setZug({ ...neu, alle: zug.alle, phase: "waehlen" });
                }}
                className="rounded-md border border-neutral-300 px-1.5 py-0.5"
              >
                {zug.alle.map((k) => <option key={k.key} value={k.key}>{k.label} · {eur(k.betrag)}</option>)}
              </select>
            )}
            {zug.phase === "fertig" ? (
              <>
                <span className="text-neutral-600">
                  {deDate(zug.von)} → <b className="text-neutral-900">{deDate(zug.ziel)}</b> · Tiefpunkt jetzt <b className={p.tiefpunkt.saldo < 0 ? "text-red-700" : p.tiefpunkt.saldo < e.puffer ? "text-amber-700" : "text-emerald-700"}>{eur(p.tiefpunkt.saldo)}</b> am {deDate(p.tiefpunkt.datum)}
                </span>
                <button onClick={zugSpeichern} disabled={zugBusy} className="inline-flex items-center gap-1 rounded-md bg-neutral-900 px-2.5 py-1 font-medium text-white disabled:opacity-50">
                  {zugBusy && <Loader2 size={12} className="animate-spin" />} Speichern
                </button>
                <button onClick={() => setZug({ ...zug, phase: "waehlen" })} className="text-neutral-600 hover:underline">anderer Tag</button>
              </>
            ) : (
              <span className="text-neutral-600">{zug.phase === "ziehen" ? "Auf den neuen Tag ziehen — oder dort im Diagramm klicken." : "Jetzt im Diagramm auf den neuen Tag klicken."}</span>
            )}
            <button onClick={zugAbbrechen} className="text-neutral-500 hover:underline">Abbrechen</button>
            {zugFehler && <span className="text-red-700">{zugFehler}</span>}
          </div>
        )}
        <div className="relative cursor-pointer [&_*:focus]:outline-none" style={{ width: "100%", height: 350 + obenRand }}>
          <ResponsiveContainer onResize={(w) => setChartBreite(w)}>
            <ComposedChart
              data={chartAnzeige}
              margin={{ top: obenRand, right: 8, left: 8, bottom: 0 }}
              onClick={diagrammKlick}
              onMouseMove={(state) => {
                if (zug && (zug.phase === "ziehen" || zug.phase === "waehlen")) {
                  const t = tagAus(state);
                  if (t && t !== zug.ziel) setZug({ ...zug, ziel: t });
                }
              }}
              onMouseUp={(state) => {
                if (zug?.phase === "ziehen") {
                  klickSperren();
                  zugAblegen(tagAus(state));
                }
              }}
            >
              <CartesianGrid stroke="#f3f4f6" />
              <XAxis dataKey="datum" tick={{ fontSize: 11, fill: "#737373" }} tickFormatter={(d) => `${String(d).slice(8, 10)}.${String(d).slice(5, 7)}.`} minTickGap={24} />
              <YAxis tick={{ fontSize: 11, fill: "#737373" }} tickFormatter={(v) => `${Math.round(v / 1000)}k`} width={44} />
              {zeigen.length > 0 && (
                <YAxis
                  yAxisId="z"
                  orientation="right"
                  tick={{ fontSize: 10, fill: "#a3a3a3" }}
                  tickFormatter={(v) => `${Math.round(v / 1000)}k`}
                  width={44}
                  label={{ value: "Zahlungen (Balken)", angle: 90, position: "insideRight", fontSize: 10, fill: "#a3a3a3", dx: 6 }}
                />
              )}
              {/* Eigene Achse, damit die Schuldensumme die Kontostand-Kurve nicht flach drückt */}
              {pinSchulden && (
                <YAxis
                  yAxisId="s"
                  orientation="right"
                  domain={[0, "auto"]}
                  tick={{ fontSize: 10, fill: "#7c3aed" }}
                  tickFormatter={(v) => `${Math.round(v / 1000)}k`}
                  width={44}
                  label={{ value: "offene Schulden", angle: 90, position: "insideRight", fontSize: 10, fill: "#7c3aed", dx: 6 }}
                />
              )}
              <Tooltip
                content={({ active, payload }) => {
                  if (pin || !active || !payload?.length) return null;
                  const d = payload[0].payload as DiagrammTag;
                  return (
                    <div className="rounded-lg border border-neutral-200 bg-white px-3 py-2 text-xs shadow-sm max-w-sm space-y-1">
                      <div className="font-semibold">{deDate(d.datum)}: {eur(d.saldo ?? d.ist ?? 0)}</div>
                      {pOhne && ohneAm.has(d.datum) && <div className="text-neutral-500">ohne Was-wäre-wenn: {eur(ohneAm.get(d.datum) ?? 0)}</div>}
                      <TagesBuchungen tag={d} />
                      {d.abgleich ? <TagesRest h={d.abgleich} /> : d.fluss && <TagesFluss f={d.fluss} />}
                      {!d.fluss && !d.abgleich && d.datum >= p.start && flauteAm(d.datum) && (
                        <div className="text-amber-700">
                          Einnahmen heute ≈ {eur(p.einnahmenProTag * (flauteAm(d.datum)?.faktor ?? 1))} statt {eur(p.einnahmenProTag)} (Flaute {Math.round((flauteAm(d.datum)?.faktor ?? 1) * 100)} %)
                          · frei {eur(p.einnahmenProTag * (flauteAm(d.datum)?.faktor ?? 1) + p.laufendProTag)}
                        </div>
                      )}
                      {!!d.buchungen?.length && d.saldo !== undefined && d.ev.length > 0 && (
                        <div className="pt-1 text-[10px] font-semibold uppercase tracking-wide text-neutral-400">Noch geplant · bis Tagesende abgezogen</div>
                      )}
                      {d.ev.map((x, i) => (
                        <div key={i} className="flex items-start gap-1.5 text-neutral-600">
                          <TerminSymbol typ={symbolTyp(x)} schaetzung={x.schaetzung} />
                          <span>
                            <span className={`tabular-nums font-medium ${x.betrag >= 0 ? "text-emerald-700" : "text-neutral-900"}`}>
                              {x.betrag < 0 ? "−" : "+"}{eur(Math.abs(x.betrag))}
                            </span>{" "}
                            {x.label}
                            {x.verschoben && <span className="ml-1 font-medium text-amber-700">verschoben</span>}
                            <EtaPruefen ev={x} />
                          </span>
                        </div>
                      ))}
                    </div>
                  );
                }}
              />
              {/* Aktionszeiträume als grüne Fläche — nur Tage mit Umsatz laut Tagesprofil (Black Week und BF getrennt) */}
              {alleAktionen
                .filter((a) => a.aktiv)
                .flatMap((a, i) => aktionAbschnitte(a).map(([von, bis], k) => ({ a, i, k, von, bis })))
                .filter((x) => x.bis >= fensterVon && x.von <= fensterBis)
                .map(({ a, i, k, von, bis }) => (
                  <ReferenceArea
                    key={`akt-${i}-${k}`}
                    x1={von < fensterVon ? fensterVon : von}
                    x2={bis > fensterBis ? fensterBis : bis}
                    fill="#10b981"
                    fillOpacity={0.12}
                    stroke="#10b981"
                    strokeOpacity={0.3}
                    label={k === 0 ? { value: a.label, position: "insideBottom", fontSize: 10, fill: "#047857" } : undefined}
                  />
                ))}
              {/* Flaute nach der Aktion: gelbe Fläche, Einnahmen pro Tag darunter */}
              {flauteZeigen && flaute
                .filter((f) => f.bis >= fensterVon && f.von <= fensterBis)
                .map((f) => (
                  <ReferenceArea
                    key={`flaute-${f.von}`}
                    x1={f.von < fensterVon ? fensterVon : f.von}
                    x2={f.bis > fensterBis ? fensterBis : f.bis}
                    fill="#f59e0b"
                    fillOpacity={0.08}
                    stroke="#f59e0b"
                    strokeOpacity={0.25}
                    label={(props: { viewBox?: { x?: number; y?: number; width?: number; height?: number } }) => {
                      // Unten statt oben: dort läuft die Kurve selten. Schmale Abschnitte nur mit Prozent oder ohne Text
                      const breite = props.viewBox?.width ?? 0;
                      const prozent = `${Math.round(f.faktor * 100)} %`;
                      return (
                        <text x={(props.viewBox?.x ?? 0) + 4} y={(props.viewBox?.y ?? 0) + (props.viewBox?.height ?? 0) - 22} fontSize={10} fill="#b45309">
                          {breite >= 100 ? `${prozent} · ${eur(p.einnahmenProTag * f.faktor)}/Tag` : breite >= 28 ? prozent : ""}
                        </text>
                      );
                    }}
                  />
                ))}
              <ReferenceLine y={0} stroke="#dc2626" strokeWidth={1.5} />
              {pin && <ReferenceLine x={pin.datum} stroke="#171717" strokeWidth={1.5} />}
              {/* Verschieben: alter Tag blass, Zieltag kräftig */}
              {zug && zug.ziel !== zug.von && zug.von >= fensterVon && zug.von <= fensterBis && <ReferenceLine x={zug.von} stroke={SYMBOLE[GRUPPEN.find((g) => g.key === zug.gruppe)?.typ ?? "manuell"].farbe} strokeOpacity={0.35} strokeDasharray="3 3" />}
              {zug && zug.ziel >= fensterVon && zug.ziel <= fensterBis && (
                <ReferenceLine
                  x={zug.ziel}
                  stroke={SYMBOLE[GRUPPEN.find((g) => g.key === zug.gruppe)?.typ ?? "manuell"].farbe}
                  strokeWidth={2}
                  label={{ value: `→ ${deDate(zug.ziel).slice(0, 6)}`, position: "insideTopLeft", fontSize: 11, fill: "#171717" }}
                />
              )}
              {versatz > 0 && fensterBis >= p.start && (
                <ReferenceLine x={p.start} stroke="#737373" strokeDasharray="4 3" label={{ value: "Heute", position: "insideBottomLeft", fontSize: 10, fill: "#737373" }} />
              )}
              <ReferenceLine y={e.puffer} stroke="#d97706" strokeDasharray="4 4" label={{ value: "Reserve", position: "insideTopRight", fontSize: 10, fill: "#d97706" }} />
              <Area type="stepAfter" dataKey="ist" stroke="#737373" fill="#f5f5f5" strokeWidth={2} isAnimationActive={false} />
              <Area type="stepAfter" dataKey="saldo" stroke="#2563eb" fill="#dbeafe" strokeWidth={2} isAnimationActive={false} />
              {/* Szenario aktiv: Kurve ohne Szenario zum Vergleich */}
              {pOhne && <Line type="stepAfter" dataKey="ohne" stroke="#94a3b8" strokeWidth={1.5} strokeDasharray="5 4" dot={false} activeDot={false} isAnimationActive={false} />}
              {/* Ab dem angeklickten Tag: was an Lieferanten danach noch offen ist */}
              {pinSchulden && <Line yAxisId="s" type="stepAfter" dataKey="schuld" stroke="#7c3aed" strokeWidth={2} strokeDasharray="6 4" dot={false} activeDot={false} isAnimationActive={false} />}
              {/* Zahlungen als Balken (rechte Achse): bezahlt blass, geplant kräftig */}
              {GRUPPEN.filter((g) => zeigen.includes(g.key)).flatMap((g) => [
                <Bar key={`b_${g.key}`} yAxisId="z" dataKey={`b_${g.key}`} stackId="z" fill={SYMBOLE[g.typ].farbe} fillOpacity={0.4} maxBarSize={10} isAnimationActive={false} />,
                <Bar
                  key={`g_${g.key}`}
                  yAxisId="z"
                  dataKey={`g_${g.key}`}
                  stackId="z"
                  fill={SYMBOLE[g.typ].farbe}
                  maxBarSize={10}
                  isAnimationActive={false}
                  // Geplante Amanda-/Ebru-Zahlungen lassen sich auf einen anderen Tag ziehen
                  {...(g.key === "amanda" || g.key === "ebru"
                    ? { style: { cursor: zug ? "grabbing" : "grab" }, onMouseDown: (d: { payload?: DiagrammTag }) => zugStarten(d?.payload, g.key) }
                    : {})}
                />,
              ])}
              {einfuhrIstMarken.filter((m) => m.datum >= fensterVon && m.datum <= fensterBis).map((m) => (
                <ReferenceLine
                  key={`ist-${m.datum}`}
                  x={m.datum}
                  stroke={SYMBOLE.einfuhr.farbe}
                  strokeOpacity={0.5}
                  label={(props: { viewBox?: { x?: number; y?: number; height?: number } }) => (
                    <IstMarke x={props.viewBox?.x ?? 0} y={(props.viewBox?.y ?? 0) + (props.viewBox?.height ?? 0)} posten={m.posten} />
                  )}
                />
              ))}
              {marken.tage.map(({ datum, farbe, reihe }) => (
                <ReferenceLine
                  key={datum}
                  x={datum}
                  stroke={farbe}
                  strokeDasharray="2 3"
                  strokeOpacity={0.6}
                  label={(props: { viewBox?: { x?: number; y?: number } }) => {
                    const x = props.viewBox?.x ?? 0;
                    const y = props.viewBox?.y ?? 0;
                    return <line x1={x} x2={x} y1={markeOben(y, reihe) + 16} y2={y} stroke={farbe} strokeDasharray="2 3" strokeOpacity={0.6} />;
                  }}
                />
              ))}
              {/* Kapseln nach allen Linien zeichnen, damit keine Linie durch eine Beschriftung läuft */}
              {marken.tage.map(({ datum, posten }) => (
                <ReferenceLine
                  key={`m-${datum}`}
                  x={datum}
                  stroke="none"
                  label={(props: { viewBox?: { x?: number; y?: number } }) => <TerminMarken x={props.viewBox?.x ?? 0} y={props.viewBox?.y ?? 0} posten={posten} />}
                />
              ))}
            </ComposedChart>
          </ResponsiveContainer>
          {pin && pinTag && (
            <TagPopup
              oben={obenRand}
              datum={pinTag.datum}
              saldo={pinTag.saldo ?? pinTag.ist ?? 0}
              ereignisse={pinTag.ev}
              tag={pinTag}
              schulden={pinSchulden}
              kommendUsd={roh.ratenKommendUsd}
              x={pin.x}
              onSchliessen={() => setPin(null)}
              onWaehlen={springeZu}
              onEinzelDatum={einzelDatum}
              onFixDatum={fixDatum}
            />
          )}
        </div>
        {zeigen.length > 0 && <ZahlungsListe zeilen={zahlListe} zeigen={zeigen} von={fensterVon} bis={fensterBis} onWaehlen={springeZu} />}
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-xs text-neutral-500">
          {(["ust", "lst", "est", "gewst", "einfuhr", "lieferant", "manuell", "aktion", "gehalt", "kk", "miete", ...(p.ereignisse.some((x) => x.art === "einzel") ? ["einzel"] : [])] as SymbolTyp[]).map((t) => (
            <span key={t} className="inline-flex items-center gap-1">
              <TerminSymbol typ={t} /> {SYMBOLE[t].name}
            </span>
          ))}
          <span className="inline-flex items-center gap-1"><span className="font-semibold">≈</span> = Schätzung</span>
        </div>
        <p className="mt-2 text-xs text-neutral-500">
          Täglich: + Einnahmen (am Wochenende bucht die Bank nichts, montags mehr) − laufende Kosten wie Versand, Material, Software ({eur(-p.laufendProTag)} pro Tag).
          Gehälter, Krankenkassen und Miete gehen an ihrem Termin ab (Gehälter ab dem 27.) — Tag anklicken, um das Datum zu ändern.{" "}
          Stufen = Lieferantenzahlungen, Einfuhrabgaben und Steuertermine; die Marken oben zeigen,
          wann Steuern, Gehälter, Krankenkassen und Miete abgehen (Maus darüber für Details). Ein Klick auf einen Termin im Diagramm hält die Liste fest, von dort springst du zum Eintrag.
          Mit dem Pfeil nach links siehst du die Vergangenheit: echter Kontostand (Sparkasse + Targobank) am Tagesende{verlauf[0] ? ` ab ${deDate(verlauf[0].datum)}` : ""}, ohne PayPal.
          Die lila gestrichelte Linie ab dem angeklickten Tag zeigt die danach noch offenen Lieferantenschulden (Amanda + Ebru/Raten inkl. ≈ Ware in Produktion, ohne künftige Nachbestellungen).
        </p>
      </Card>

      <SchuldenAbbauKarte roh={rohMitEntwurf} e={e} sz={sz} />

      {/* Bestellungen */}
      <Card title={`Amanda-Bestellungen — offen ${eur(offenAmanda)} + Einfuhrabgaben ${eur(einfuhrSumme)}`} accent="border-l-violet-500">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-neutral-200">
                <Th>Bestellung</Th>
                <Th>Status</Th>
                <Th>Ankunft</Th>
                <Th>Zahlung (versandbereit)</Th>
                <Th right>Betrag</Th>
                <Th right>Konto danach</Th>
                <Th>Ampel</Th>
                <Th>Einfuhrabgaben bei Ankunft</Th>
              </tr>
            </thead>
            <tbody>
              {p.bestellungen.map((b) => (
                <tr key={b.orderId} id={`bestellung-${b.orderId}`} className={`border-b border-neutral-100 align-top ${zeileCls(`bestellung-${b.orderId}`)}`}>
                  <td className="py-2 pr-2">
                    <Link href={`/orders/${b.orderId}`} className="font-medium text-neutral-900 hover:underline">{b.label}</Link>
                  </td>
                  <td className="py-2 pr-2 text-xs text-neutral-600">{STATUS[b.status] ?? b.status}</td>
                  <td className="py-2 pr-2 tabular-nums text-neutral-600">
                    {b.eta ? deDate(b.eta) : "—"}
                    {p.ereignisse.some((x) => x.orderId === b.orderId && x.etaPruefen !== undefined) && (
                      <div className="text-[11px] font-medium text-amber-700">⚠ prüfen</div>
                    )}
                  </td>
                  <td className="py-2 pr-2 tabular-nums">
                    {b.bezahlt ? (
                      <span className="text-emerald-700">bezahlt</span>
                    ) : (
                      <ZahlTermin
                        datum={b.zahlDatum}
                        sofort={b.sofort}
                        termin={b.termin}
                        anzahlung={{ offenUsd: b.betragUsd, restTage: e.restNachAnzahlungTage, teilung: b.teilung }}
                        {...terminProps("bestellung", b.orderId)}
                      />
                    )}
                  </td>
                  <td className="py-2 pr-2 text-right tabular-nums whitespace-nowrap">
                    {b.bezahlt ? "—" : <>{eur(b.betragEur)}<div className="text-xs text-neutral-400">{usd(b.betragUsd)}</div></>}
                  </td>
                  <td className={`py-2 pr-2 text-right tabular-nums font-medium ${b.bezahlt ? "text-neutral-400" : b.saldoNachZahlung < 0 ? "text-red-700" : "text-neutral-900"}`}>
                    {b.bezahlt ? "—" : eur(b.saldoNachZahlung)}
                  </td>
                  <td className="py-2 pr-2">
                    {!b.bezahlt && (
                      <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-medium ${AMPEL_STIL[b.ampel].cls}`}>
                        {AMPEL_STIL[b.ampel].text}
                        {b.ampel === "luecke" && ` −${eur(b.fehlbetrag)}`}
                      </span>
                    )}
                  </td>
                  <td className="py-2 pr-2 text-xs tabular-nums">
                    {b.einfuhr ? (
                      <>
                        {deDate(b.einfuhr.datum)}: {eur(b.einfuhr.eust + b.einfuhr.zoll)}
                        <span className="text-neutral-400"> (EUSt {eur(b.einfuhr.eust)}{b.einfuhr.zoll ? ` + Zoll ${eur(b.einfuhr.zoll)}` : ""})</span>
                        <div className={b.einfuhr.saldoDanach < 0 ? "text-red-700 font-medium" : "text-neutral-500"}>Konto danach {eur(b.einfuhr.saldoDanach)}</div>
                      </>
                    ) : b.einfuhrZahlung || b.einfuhrVermutung ? null : "—"}
                    <EinfuhrRechnung orderId={b.orderId} rechnung={b.einfuhrRechnung} zahlung={b.einfuhrZahlung} vermutung={b.einfuhrVermutung} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-3 text-xs text-neutral-500">
          Seit Juni zahlt ihr Amanda komplett, sobald die Ware versandbereit ist (vorher mit Anzahlung). Zahltag hier = Ankunft − {e.zahlungVorAnkunftTage} Tage;
          Status „Versandbereit/Versandt“ ohne Zahlung = sofort. Klick aufs Datum: verschieben oder Anzahlung planen (Rest standardmäßig {e.restNachAnzahlungTage} Tage später) —
          sobald eine Zahlung an der Bestellung eingetragen ist, gilt die Anzahlung als bezahlt. Betrag = offener Rest in USD ÷ {p.fx.toLocaleString("de-DE", { maximumFractionDigits: 4 })} USD/€
          ({p.fxQuelle === "auto" ? `Kurs eurer letzten Auslandsüberweisung${roh.fxAuto ? ` vom ${deDate(roh.fxAuto.datum)}` : ""}` : p.fxQuelle === "manuell" ? "manuell" : "Standard"}).
          Die EUSt holt ihr über die USt-Voranmeldung zurück — das ist unten bei der Umsatzsteuer eingerechnet; der Zoll nicht.
          Einfuhrabgaben sind geschätzt, fällig bei Ankunft (noch nicht versendete Ware mit überholtem Datum: frühestens in {VERSAND_FRUEHESTENS_TAGE} Tagen), und zählen ohne Rechnungsnummer, bis die Ware angekommen ist. Mit DHL-Rechnungsnummer (ZIT…) zählt das Konto:
          Sobald die Nummer im Verwendungszweck einer Abbuchung steht, gelten sie als bezahlt — vorher bleiben sie drin, auch wenn die Ware schon eingelagert ist.
          Ohne Nummer: Bucht DHL nach dem Versand eine ZIT-Rechnung ab, die an keiner Bestellung steht, wird sie mit der ältesten verschickten Bestellung verrechnet
          („wahrscheinlich bezahlt“ — mit „Zuordnen“ bestätigen), damit sie nicht doppelt zählt (schon im Kontostand und noch als Zahlung).
        </p>
      </Card>

      {/* Ebru-Lieferungen: Einfuhrabgaben kurz nach Versand (die Ware selbst läuft über die Raten) */}
      {p.einfuhrAndere.length > 0 && (
        <Card title={`Ebru-Lieferungen — Einfuhrabgaben ${eur(einfuhrAndereSumme)}`} accent="border-l-orange-500">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-neutral-200">
                  <Th>Lieferung</Th>
                  <Th>Status</Th>
                  <Th>Ankunft</Th>
                  <Th right>Warenwert</Th>
                  <Th>Einfuhrabgaben (Ungewitter)</Th>
                </tr>
              </thead>
              <tbody>
                {p.einfuhrAndere.map((b) => (
                  <tr key={b.orderId} id={`bestellung-${b.orderId}`} className={`border-b border-neutral-100 align-top ${zeileCls(`bestellung-${b.orderId}`)}`}>
                    <td className="py-2 pr-2">
                      <Link href={`/orders/${b.orderId}`} className="font-medium text-neutral-900 hover:underline">{b.label}</Link>
                    </td>
                    <td className="py-2 pr-2 text-xs text-neutral-600">{STATUS[b.status] ?? b.status}</td>
                    <td className="py-2 pr-2 tabular-nums text-neutral-600">{b.eta ? deDate(b.eta) : "—"}</td>
                    <td className="py-2 pr-2 text-right tabular-nums whitespace-nowrap">
                      {b.geschaetzt ? "≈ " : ""}{usd(b.warenUsd)}
                      {b.geschaetzt && <div className="text-xs text-neutral-400">noch ohne Rechnung</div>}
                    </td>
                    <td className="py-2 pr-2 text-xs tabular-nums">
                      {b.einfuhr ? (
                        <>
                          {deDate(b.einfuhr.datum)}: {eur(b.einfuhr.eust + b.einfuhr.zoll)}
                          <span className="text-neutral-400"> (EUSt {eur(b.einfuhr.eust)}{b.einfuhr.zoll ? ` + Zoll ${eur(b.einfuhr.zoll)}` : ""})</span>
                          <div className={b.einfuhr.saldoDanach < 0 ? "text-red-700 font-medium" : "text-neutral-500"}>Konto danach {eur(b.einfuhr.saldoDanach)}</div>
                        </>
                      ) : b.einfuhrZahlung || b.einfuhrVermutung ? null : "—"}
                      <EinfuhrRechnung orderId={b.orderId} rechnung={b.einfuhrRechnung} zahlung={b.einfuhrZahlung} vermutung={b.einfuhrVermutung} art="zoll" />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-3 text-xs text-neutral-500">
            Bezahlt wird die Ware über den Ebru-Ratenplan; hier stehen nur Zoll und EUSt, geschätzt aus dem Warenwert (≈ = noch keine Rechnung,
            Warenwert aus der Bestellung). Termin: Die Rechnung von Carl Ungewitter kommt ~{ZOLL_NACH_VERSAND_TAGE} Tage nach dem Versand, Versand = Ankunft − {e.zahlungVorAnkunftTage} Tage.
            Ist die Ankunft vorbei, die Ware aber noch nicht versendet, wird der Versand frühestens in {VERSAND_FRUEHESTENS_TAGE} Tagen angenommen — dann bitte das Ankunftsdatum an der Bestellung aktualisieren. Trag die Rechnungsnummer des Verzollers ein (z.B. Ungewitter „26 33474“ oder DHL „ZIT…“) — sobald sie auf dem Konto
            abgebucht ist, fallen die Abgaben aus der Vorschau.
          </p>
        </Card>
      )}

      {/* Termine */}
      <Card title="Weitere Termine im Zeitraum" accent="border-l-red-500">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <tbody>
              {termine.map((t, i) => (
                <tr key={i} id={terminId(t)} className={`border-b border-neutral-100 ${zeileCls(terminId(t))}`}>
                  <td className="py-1.5 pr-3 tabular-nums text-neutral-600 whitespace-nowrap">{deDate(t.datum)}</td>
                  <td className="py-1.5 pr-2 whitespace-nowrap">
                    <TerminSymbol typ={symbolTyp(t)} schaetzung={"schaetzung" in t ? t.schaetzung : false} />
                  </td>
                  <td className="py-1.5 pr-3 text-neutral-800">
                    {t.label}
                    {t.sofort && <span className="ml-1 text-xs text-red-600">überfällig</span>}
                    {"verschoben" in t && t.verschoben && <span className="ml-1 text-xs font-medium text-amber-700">verschoben</span>}
                    {"etaPruefen" in t && <EtaPruefen ev={t} link />}
                    {t.art === "steuer" && (
                      <Link href="/finances/prepayments" className="ml-2 text-xs text-neutral-500 underline decoration-dotted underline-offset-2 hover:text-neutral-900">
                        in Vorauszahlungen ändern
                      </Link>
                    )}
                  </td>
                  <td className={`py-1.5 text-right tabular-nums font-medium ${t.betrag >= 0 ? "text-emerald-700" : "text-neutral-900"}`}>{t.betrag >= 0 ? "+" : "−"}{eur(Math.abs(t.betrag))}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-3 text-xs text-neutral-500">
          Umsatzsteuer: tatsächlich gezahlt Ø {p.ustIstSchnitt != null ? eur(p.ustIstSchnitt) : "—"} pro Monat ({roh.steuern.ustHistorie.map((h) => monatLabel(h.monat)).join(", ") || "keine Historie"}).
          Vorschau: {eur(p.ustBasis)} vor EUSt-Verrechnung, minus EUSt des Monats — Amanda-Lieferungen einzeln, übrige Lieferanten (Ebru …) Ø {eur(p.eustAndereMonat)};
          mit Dauerfristverlängerung fällig am 10. des übernächsten Monats, Erstattungen ca. 3 Wochen später.
          Lohnsteuer = Ø der letzten Anmeldungen. ESt/GewSt = letzte Vorauszahlung.
        </p>
      </Card>

      <div className="grid md:grid-cols-2 gap-6">
        {/* Einnahmen + laufende Abgänge */}
        <Card title="Einnahmen & laufende Abgänge" accent="border-l-emerald-500">
          <div className="text-xs font-semibold uppercase tracking-wide text-neutral-500 mb-1">Einnahmen pro Tag (Konto)</div>
          {roh.basis.monatsWerte.map((m) => (
            <div key={m.monat} className="flex justify-between text-sm py-0.5">
              <span className="text-neutral-700">{monatLabel(m.monat)}{m.monat === roh.heute.slice(0, 7) && <span className="text-xs text-neutral-400"> (bis {deDate(roh.saldoStand)})</span>}</span>
              <span className="tabular-nums">{eur(m.einnahmen / m.tage)} <span className="text-xs text-neutral-400">· {eur(m.einnahmen)}</span></span>
            </div>
          ))}
          <div className="flex items-baseline justify-between mt-4 mb-1">
            <span className="text-xs font-semibold uppercase tracking-wide text-neutral-500">Laufende Abgänge Ø pro Monat</span>
            <span className="text-[10px] text-neutral-400">fällt weg</span>
          </div>
          {roh.basis.laufend.map((l) => {
            const weg = e.ausgeblendeteKategorien.includes(l.kategorie);
            return (
              <label key={l.kategorie} className="flex items-center justify-between gap-2 text-sm py-0.5 cursor-pointer">
                <span className={weg ? "text-neutral-400 line-through" : "text-neutral-700"}>{roh.festkosten && l.kategorie === "aus_personal" ? "Personal – Firmenrechnungen (z. B. Wellpass)" : KATEGORIE_BY_KEY[l.kategorie]?.label ?? l.kategorie}</span>
                <span className="flex items-center gap-2">
                  <span className={`tabular-nums ${weg ? "text-neutral-400 line-through" : ""}`}>{eur((-l.summe / roh.basis.tage) * (365 / 12))}</span>
                  <input
                    type="checkbox"
                    checked={weg}
                    onChange={(ev) =>
                      set(
                        "ausgeblendeteKategorien",
                        ev.target.checked ? [...e.ausgeblendeteKategorien, l.kategorie] : e.ausgeblendeteKategorien.filter((k) => k !== l.kategorie)
                      )
                    }
                    className="h-3.5 w-3.5 rounded border-neutral-300"
                    title="Fällt ab jetzt weg (z.B. Kredit abbezahlt) — wird nicht mehr eingerechnet"
                  />
                </span>
              </label>
            );
          })}
          <p className="mt-3 text-xs text-neutral-500">
            Aus den <Link href="/finances/bank" className="underline">Kontoumsätzen</Link> (alle Konten). Gehälter, Krankenkassen und Miete stehen nicht hier, sondern
            mit Termin im Chart — genau wie Wareneinkauf und Steuern.
          </p>
        </Card>

        {/* Verbrauch */}
        <Card title="Verbrauch & Bestellrhythmus" accent="border-l-neutral-400">
          {verbrauch?.glatt ? (
            <>
              <div className="text-xs font-semibold uppercase tracking-wide text-neutral-500 mb-1">Russisch glatt (Amanda) — Verkauf laut Shopify</div>
              <Zeile l="Ø letzte 3 Monate" r={`${verbrauch.glatt.avg3mKg.toLocaleString("de-DE", { maximumFractionDigits: 1 })} kg / Monat`} />
              <Zeile l="Ø letzte 12 Monate" r={`${verbrauch.glatt.avg12mKg.toLocaleString("de-DE", { maximumFractionDigits: 1 })} kg / Monat`} />
              <Zeile l="Letzte 30 Tage" r={`${verbrauch.glatt.d30Kg.toLocaleString("de-DE", { maximumFractionDigits: 1 })} kg`} />
            </>
          ) : (
            <p className="text-sm text-neutral-400">Verkaufsanalyse (Stock-Sheet) gerade nicht erreichbar.</p>
          )}
          {verbrauch?.wellig && (
            <>
              <div className="text-xs font-semibold uppercase tracking-wide text-neutral-500 mt-3 mb-1">Usbekisch wellig (Ebru) — Verkauf laut Shopify</div>
              <Zeile l="Ø letzte 3 Monate" r={`${verbrauch.wellig.avg3mKg.toLocaleString("de-DE", { maximumFractionDigits: 1 })} kg / Monat`} />
            </>
          )}
          <div className="text-xs font-semibold uppercase tracking-wide text-neutral-500 mt-3 mb-1">Amanda-Bestellungen</div>
          <Zeile l="Bestellt Ø letzte 3 Monate (inkl. Black-Friday-Vorrat)" r={`${roh.nachbestellung.kgProMonatAuto.toLocaleString("de-DE")} kg / Monat`} />
          <Zeile l="Für Nachbestellungen gerechnet" r={`${p.nachbestellKgMonat.toLocaleString("de-DE", { maximumFractionDigits: 1 })} kg / Monat${e.nachbestellKgMonat ? " (manuell)" : roh.nachbestellung.kgVerbrauchMonat ? " (= Verbrauch)" : ""}`} />
          <Zeile l="Ø Einkaufspreis" r={`${usd(roh.nachbestellung.usdProKgAuto)} / kg`} />
          <Zeile l="Lieferzeit" r={`${roh.nachbestellung.leadWochen} Wochen`} />
          {roh.nachbestellung.letzteBestellung && <Zeile l="Letzte Bestellung" r={`${deDate(roh.nachbestellung.letzteBestellung)} · nächste ${deDate(bestellTage(roh.nachbestellung.letzteBestellung, p.start, "9999-12-31", e.nachbestellAbstandTage).slice(0, 1)[0] ?? p.start)}`} />}
          {roh.ebruNachbestellung && (
            <>
              <div className="text-xs font-semibold uppercase tracking-wide text-neutral-500 mt-3 mb-1">Ebru-Bestellungen</div>
              <Zeile l="Bestellt Ø letzte 6 Monate" r={`${roh.ebruNachbestellung.kgProMonatAuto.toLocaleString("de-DE")} kg / Monat`} />
              {roh.ebruNachbestellung.kgVerbrauchMonat != null && (
                <Zeile l="Verkauf Usbekisch wellig Ø 3 Monate" r={`${roh.ebruNachbestellung.kgVerbrauchMonat.toLocaleString("de-DE")} kg / Monat`} />
              )}
              <Zeile
                l="Für Nachbestellungen gerechnet"
                r={`${p.ebruNachbestellKgMonat.toLocaleString("de-DE", { maximumFractionDigits: 1 })} kg / Monat${e.ebruNachbestellKgMonat ? " (manuell)" : roh.ebruNachbestellung.kgVerbrauchMonat ? " (= Verbrauch)" : ""}`}
              />
              <Zeile l="Ø Einkaufspreis" r={`${usd(roh.ebruNachbestellung.usdProKgAuto)} / kg`} />
              <Zeile l="Lieferzeit" r={`${roh.ebruNachbestellung.leadWochen} Wochen`} />
              {roh.ebruNachbestellung.letzteBestellung && (
                <Zeile l="Letzte Bestellung" r={`${deDate(roh.ebruNachbestellung.letzteBestellung)} · nächste ${deDate(bestellTage(roh.ebruNachbestellung.letzteBestellung, p.start, "9999-12-31", e.nachbestellAbstandTage).slice(0, 1)[0] ?? p.start)}`} />
              )}
            </>
          )}
          {verbrauch?.stand && <p className="mt-2 text-xs text-neutral-400">Verkaufsanalyse: {verbrauch.stand}</p>}
        </Card>
      </div>

      {/* Verkaufsaktion */}
      {e.aktion && (
        <Card title={`${e.aktion.label} ${deDate(e.aktion.von)}–${deDate(e.aktion.bis)}`} accent="border-l-emerald-500">
          <div className="grid sm:grid-cols-2 md:grid-cols-4 gap-4">
            <div className="pt-5">
              <Schalter label="Mehrumsatz einrechnen" checked={e.aktion.aktiv} onChange={(v) => setAktion({ aktiv: v })} />
            </div>
            <Feld label="Mehrumsatz gesamt brutto (€)" value={e.aktion.mehrumsatzBrutto} onChange={(v) => setAktion({ mehrumsatzBrutto: v ?? 0 })} />
            <Feld label="Werktage bis Geld auf dem Konto" value={e.aktion.verzugTage} onChange={(v) => setAktion({ verzugTage: v ?? 0 })} />
            <Feld label="Ankommender Anteil nach Gebühren (%)" value={e.aktion.auszahlungProzent} step={0.5} onChange={(v) => setAktion({ auszahlungProzent: v ?? 100 })} />
          </div>
          <p className="mt-3 text-xs text-neutral-500">
            {e.aktion.quelle}. Verteilt nach dem Tagesverlauf des Vorjahres (Spitzen rund um Black Friday). Eingang auf dem Konto {e.aktion.verzugTage} Werktage
            später (Stripe/PayPal-Auszahlung), abzüglich Gebühren. Die Umsatzsteuer auf den Mehrumsatz ({eur((e.aktion.mehrumsatzBrutto * 19) / 119)}) ist in der
            USt-Voranmeldung des Aktionsmonats eingerechnet.
          </p>
          {e.aktion.nachlauf && (
            <div className="mt-4 border-t border-neutral-100 pt-4">
              <Schalter
                label={`Flaute nach der Aktion einrechnen${p.nachlaufSumme ? ` (${eur(-p.nachlaufSumme)} weniger Einnahmen in der Vorschau)` : ""}`}
                checked={e.aktion.nachlauf.aktiv}
                onChange={(v) => e.aktion?.nachlauf && setAktion({ nachlauf: { ...e.aktion.nachlauf, aktiv: v } })}
              />
              <div className="mt-3 grid gap-2">
                {e.aktion.nachlauf.abschnitte.map((ab, i) => {
                  const setAb = (patch: Partial<typeof ab>) =>
                    e.aktion?.nachlauf &&
                    setAktion({ nachlauf: { ...e.aktion.nachlauf, abschnitte: e.aktion.nachlauf.abschnitte.map((x, j) => (j === i ? { ...x, ...patch } : x)) } });
                  return (
                    <div key={i} className="flex flex-wrap items-end gap-2 text-sm">
                      <input type="date" value={ab.von} onChange={(ev) => ev.target.value && setAb({ von: ev.target.value })} className="rounded-lg border border-neutral-300 px-2 py-1.5 text-sm" />
                      <span className="pb-2 text-neutral-500">bis</span>
                      <input type="date" value={ab.bis} onChange={(ev) => ev.target.value && setAb({ bis: ev.target.value })} className="rounded-lg border border-neutral-300 px-2 py-1.5 text-sm" />
                      <input
                        type="number"
                        step={1}
                        value={Math.round(ab.faktor * 100)}
                        onChange={(ev) => setAb({ faktor: Math.max(0, Number(ev.target.value.replace(",", ".")) || 0) / 100 })}
                        className="w-20 rounded-lg border border-neutral-300 px-2 py-1.5 text-sm"
                      />
                      <span className="pb-2 text-neutral-500">% der normalen Einnahmen</span>
                    </div>
                  );
                })}
              </div>
              <p className="mt-2 text-xs text-neutral-500">
                {e.aktion.nachlauf.quelle} Weniger Umsatz heißt auch weniger Umsatzsteuer — das ist in der USt-Voranmeldung der Monate eingerechnet.
              </p>
            </div>
          )}
        </Card>
      )}

      <WeitereAktionen liste={e.weitereAktionen ?? []} onChange={(l) => set("weitereAktionen", l)} p={p} />
      <SteuerNachzahlungKarte liste={e.steuerNachzahlungen ?? []} sp={roh.steuerPrognose ?? null} onChange={(v) => set("steuerNachzahlungen", v)} p={p} />

      {manuellRaten.length > 0 && (
        <Card title="Ratenplan offene Rechnungen" accent="border-l-amber-400">
          <div className="text-xs text-neutral-500 mb-3 space-y-1">
            {ebruRegel && (
              <p>
                <b>{ebruRegel.name}:</b> alle offenen Rechnungen in Raten à {usd(ebruRegel.rateUsd)} — erste Rate {ebruRegel.fristTage} Tage nach
                Rechnungseingang (= Datum der Position), danach alle {ebruRegel.abstandTage} Tage ab der letzten Zahlung
                {ebruRegel.wechselAb && ebruRegel.abstandTageAb ? `, ab ${deDate(ebruRegel.wechselAb)} alle ${ebruRegel.abstandTageAb} Tage` : ""}
                {Object.entries(roh.letzteZahlung ?? {}).filter(([l]) => l.toLowerCase().includes(ebruRegel.name.toLowerCase())).map(([, d]) => ` (letzte laut Bank: ${deDate(d)})`)}.
              </p>
            )}
            <p>
              Manuelle Positionen anderer Lieferanten: Raten à {usd(e.manuellRateUsd)}, erste {e.manuellFristTage} Tage nach Datum, dann alle {e.manuellAbstandTage} Tage.
              Älteste Rechnung zuerst; eine Rate kann den Rest der einen und den Anfang der nächsten abdecken.
            </p>
            <p>
              Klick aufs Datum einer Rate verschiebt sie, die folgenden Raten rechnen ab ihr weiter. Mit jeder Bankzahlung rücken verschobene Raten
              eins vor (aus Rate 3 wird Rate 2) — ist die verschobene Rate selbst bezahlt, ist die Verschiebung erledigt.
            </p>
          </div>
          <div className="divide-y divide-neutral-100">
            {manuellRaten.map((r, i) => (
              <div key={i} id={`rate-${i}`} className={`flex items-center justify-between gap-3 py-1.5 text-sm ${zeileCls(`rate-${i}`)}`}>
                <span className="text-neutral-500 min-w-24 shrink-0">
                  {r.rateTermin ? (
                    <ZahlTermin datum={r.datum} sofort={!!r.sofort} termin={r.rateTermin} {...terminProps("rate", r.rateTermin.schluessel)} />
                  ) : (
                    deDate(r.datum)
                  )}
                </span>
                <span className="flex-1 min-w-0 truncate text-neutral-800">{r.label}</span>
                <span className="font-medium text-neutral-900">{eur(-r.betrag)}</span>
              </div>
            ))}
          </div>
        </Card>
      )}

      {/* Einstellungen */}
      <Card title="Annahmen (anpassbar)" accent="border-l-neutral-400">
        <div className="grid sm:grid-cols-2 md:grid-cols-3 gap-4">
          <Feld label="Zahlung an Amanda (Tage vor Ankunft)" value={e.zahlungVorAnkunftTage} onChange={(v) => set("zahlungVorAnkunftTage", v ?? LIQ_DEFAULTS.zahlungVorAnkunftTage)} />
          <Feld label="Reserve / Puffer (€)" value={e.puffer} onChange={(v) => set("puffer", v ?? 0)} />
          <Feld label="Amanda: Rest nach Anzahlung (Tage)" value={e.restNachAnzahlungTage} onChange={(v) => set("restNachAnzahlungTage", Math.max(1, Math.min(180, v ?? LIQ_DEFAULTS.restNachAnzahlungTage)))} />
          {ebruRegel && (
            <>
              <Feld label={`${ebruRegel.name}: Rate (USD)`} value={ebruRegel.rateUsd} step={1000} onChange={(v) => setEbru({ rateUsd: Math.max(1000, v ?? 40_000) })} />
              <Feld label={`${ebruRegel.name}: erste Rate nach Rechnungseingang (Tage)`} value={ebruRegel.fristTage} onChange={(v) => setEbru({ fristTage: Math.max(0, v ?? 14) })} />
              <Feld label={`${ebruRegel.name}: Abstand der Raten (Tage)`} value={ebruRegel.abstandTage} onChange={(v) => setEbru({ abstandTage: Math.max(1, v ?? 14) })} />
              <label className="block">
                <span className="text-xs font-medium text-neutral-600">{ebruRegel.name}: neuer Rhythmus ab (leer = keiner)</span>
                <input
                  type="date"
                  value={ebruRegel.wechselAb ?? ""}
                  onChange={(ev) => setEbru({ wechselAb: ev.target.value || null, abstandTageAb: ev.target.value ? (ebruRegel.abstandTageAb ?? 7) : null })}
                  className="mt-1 w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm focus:ring-2 focus:ring-neutral-900 focus:outline-none"
                />
              </label>
              {ebruRegel.wechselAb && (
                <Feld label={`${ebruRegel.name}: Abstand ab ${deDate(ebruRegel.wechselAb)} (Tage)`} value={ebruRegel.abstandTageAb ?? 7} onChange={(v) => setEbru({ abstandTageAb: Math.max(1, v ?? 7) })} />
              )}
            </>
          )}
          <Feld label="Manuelle Positionen: Rate (USD)" value={e.manuellRateUsd} step={1000} onChange={(v) => set("manuellRateUsd", Math.max(1000, v ?? LIQ_DEFAULTS.manuellRateUsd))} />
          <Feld label="Manuelle Positionen: Zahlungsfrist (Tage)" value={e.manuellFristTage} onChange={(v) => set("manuellFristTage", Math.max(0, v ?? LIQ_DEFAULTS.manuellFristTage))} />
          <Feld label="Manuelle Positionen: Abstand der Raten (Tage)" value={e.manuellAbstandTage} onChange={(v) => set("manuellAbstandTage", Math.max(1, v ?? LIQ_DEFAULTS.manuellAbstandTage))} />
          <Feld label="Vorschau (Tage, max. 548)" value={e.horizontTage} onChange={(v) => set("horizontTage", Math.max(14, Math.min(548, v ?? 90)))} />
          <Feld label={`Wechselkurs USD/€ (leer = aus Bank: ${roh.fxAuto?.kurs ?? "—"})`} value={e.fxUsdProEur} step={0.0001} optional onChange={(v) => set("fxUsdProEur", v)} />
          <Feld label="EUSt-Satz (%)" value={e.eustSatz} step={0.1} onChange={(v) => set("eustSatz", v ?? 19)} />
          <Feld label="Zollsatz (%) — Extensions 2,2" value={e.zollSatz} step={0.1} onChange={(v) => set("zollSatz", v ?? 0)} />
          <Feld label="Fracht-Aufschlag auf Zollwert (%)" value={e.frachtProzent} step={0.5} onChange={(v) => set("frachtProzent", v ?? 0)} />
          <Feld label={`USt pro Monat vor EUSt (leer = Ø ${eur(p.ustBasis)})`} value={e.ustBasisMonat} optional onChange={(v) => set("ustBasisMonat", v)} />
          <div className="space-y-2 pt-5">
            <Schalter label="Ebru/andere Lieferanten (Ø aus Bank)" checked={e.andereLieferantenEinrechnen} onChange={(v) => set("andereLieferantenEinrechnen", v)} />
            <Schalter label="Künftige Amanda-Nachbestellungen (Schätzung)" checked={e.nachbestellungenEinrechnen} onChange={(v) => set("nachbestellungenEinrechnen", v)} />
            <Schalter label="Künftige Ebru-Nachbestellungen (Schätzung)" checked={e.ebruNachbestellungenEinrechnen} onChange={(v) => set("ebruNachbestellungenEinrechnen", v)} />
            <Schalter label="Nicht zugeordnete DHL-/Ungewitter-Abbuchungen nach Versand verrechnen" checked={e.zollAbbuchungenVerrechnen} onChange={(v) => set("zollAbbuchungenVerrechnen", v)} />
          </div>
          {(e.nachbestellungenEinrechnen || e.ebruNachbestellungenEinrechnen) && (
            <Feld
              label="Nachbestellungen alle … Tage (ab der letzten echten Bestellung)"
              value={e.nachbestellAbstandTage}
              onChange={(v) => set("nachbestellAbstandTage", Math.max(1, Math.min(90, v ?? LIQ_DEFAULTS.nachbestellAbstandTage)))}
            />
          )}
          {e.nachbestellungenEinrechnen && (
            <>
              <Feld
                label={`Amanda kg/Monat (leer = ${roh.nachbestellung.kgVerbrauchMonat != null ? `Verbrauch ${roh.nachbestellung.kgVerbrauchMonat}` : `Ø Bestellungen ${roh.nachbestellung.kgProMonatAuto}`})`}
                value={e.nachbestellKgMonat}
                optional
                onChange={(v) => set("nachbestellKgMonat", v)}
              />
              <Feld label={`USD pro kg (leer = ${roh.nachbestellung.usdProKgAuto})`} value={e.usdProKg} optional onChange={(v) => set("usdProKg", v)} />
            </>
          )}
          {e.ebruNachbestellungenEinrechnen && (
            <>
              <Feld
                label={`Ebru kg/Monat (leer = ${roh.ebruNachbestellung?.kgVerbrauchMonat != null ? `Verbrauch ${roh.ebruNachbestellung.kgVerbrauchMonat}` : `Ø Bestellungen ${roh.ebruNachbestellung?.kgProMonatAuto ?? 0}`})`}
                value={e.ebruNachbestellKgMonat}
                optional
                onChange={(v) => set("ebruNachbestellKgMonat", v)}
              />
              <Feld label={`Ebru USD pro kg (leer = ${roh.ebruNachbestellung?.usdProKgAuto ?? 0})`} value={e.ebruUsdProKg} optional onChange={(v) => set("ebruUsdProKg", v)} />
            </>
          )}
        </div>
        <EinmaligeKosten liste={e.einmaligeKosten ?? []} monate={roh.basis.monate} onChange={(l) => set("einmaligeKosten", l)} />
        <PersonalAenderungen liste={e.personalAenderungen ?? []} onChange={(l) => set("personalAenderungen", l)} />
        <GeplanteZahlungen liste={e.geplanteZahlungen ?? []} start={p.start} onChange={(l) => set("geplanteZahlungen", l)} zeileCls={zeileCls} />
        <div className="mt-4 flex items-center gap-3">
          <button
            onClick={speichern}
            disabled={saving || !geaendert}
            className="flex items-center gap-1.5 bg-neutral-900 text-white font-medium rounded-lg px-4 py-2 text-sm disabled:opacity-40"
          >
            {saving ? <Loader2 size={14} className="animate-spin" /> : msg?.ok ? <Check size={14} /> : null}
            Speichern
          </button>
          <button onClick={() => setE({ ...LIQ_DEFAULTS, aktion: e.aktion, weitereAktionen: e.weitereAktionen, steuerNachzahlungen: e.steuerNachzahlungen, einmaligeKosten: e.einmaligeKosten, personalAenderungen: e.personalAenderungen, geplanteZahlungen: e.geplanteZahlungen, fixTermine: e.fixTermine })} className="text-sm text-neutral-500 hover:text-neutral-900">Standardwerte</button>
          {geaendert && !saving && <span className="text-xs text-amber-700">Vorschau zeigt ungespeicherte Annahmen</span>}
          {msg && <span className={`text-xs ${msg.ok ? "text-emerald-700" : "text-red-700"}`}>{msg.text}</span>}
        </div>
        {p.hinweise.length > 0 && (
          <ul className="mt-3 list-disc pl-5 text-xs text-amber-700">{p.hinweise.map((h, i) => <li key={i}>{h}</li>)}</ul>
        )}
      </Card>
    </div>
  );
}

/** Zeitraum-Knöpfe am Diagramm. */
const HORIZONTE = [
  { name: "3 M", tage: 91 },
  { name: "6 M", tage: 183 },
  { name: "12 M", tage: 365 },
  { name: "18 M", tage: 548 },
];

const SZENARIO_START: LiqSzenario = SZENARIO_STANDARD;

const kurzDatum = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(2, 4)}`;
const euro = (n: number) => Math.round(n).toLocaleString("de-DE") + " €";

function SzenarioLeiste({
  sz, setSz, p, pOhne, puffer, e,
}: {
  sz: LiqSzenario;
  setSz: (f: (prev: LiqSzenario) => LiqSzenario) => void;
  p: ReturnType<typeof prognose>;
  pOhne: ReturnType<typeof prognose> | null;
  puffer: number;
  e: LiqEinstellungen;
}) {
  const chip = (an: boolean) =>
    `rounded-full border px-2.5 py-0.5 font-medium transition-colors ${an ? "border-neutral-900 bg-neutral-900 text-white" : "border-neutral-300 bg-white text-neutral-700 hover:bg-neutral-50"}`;
  const zahl = (v: number, f: (n: number) => void, w = "w-20") => (
    <input
      type="number"
      value={v}
      onChange={(ev) => f(Math.max(0, Number(ev.target.value.replace(",", ".")) || 0))}
      className={`${w} rounded-md border border-neutral-300 px-1.5 py-0.5 text-xs tabular-nums`}
    />
  );
  const g = p.glaettung;
  const ende = p.tage.at(-1);
  const endeOhne = pOhne?.tage.at(-1);
  const nbAus = !e.nachbestellungenEinrechnen && !e.ebruNachbestellungenEinrechnen;
  return (
    <div className="mb-2 rounded-xl border border-dashed border-neutral-300 bg-neutral-50/60 px-3 py-2 text-xs">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="mr-1 text-neutral-500">Was wäre wenn:</span>
        <button onClick={() => setSz((x) => ({ ...x, glaetten: !x.glaetten }))} aria-pressed={sz.glaetten} className={chip(sz.glaetten)}>
          Lieferanten ohne Engpass zahlen
        </button>
        <button onClick={() => setSz((x) => ({ ...x, nurNoetigstes: !x.nurNoetigstes }))} aria-pressed={sz.nurNoetigstes} className={chip(sz.nurNoetigstes)}>
          Nur das Nötigste nachbestellen
        </button>
        {(sz.glaetten || sz.nurNoetigstes) && (
          <button onClick={() => setSz((x) => ({ ...x, glaetten: false, nurNoetigstes: false }))} className="ml-1 text-neutral-500 underline decoration-dotted underline-offset-2 hover:text-neutral-900">
            zurücksetzen
          </button>
        )}
      </div>
      {sz.glaetten && (
        <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-neutral-600">
          <span>
            Amanda, Ebru-Raten und Nachbestellungen gehen erst raus, wenn das Konto dabei bis zum Ende der Vorschau über der Reserve ({euro(puffer)}) bleibt —
            nie früher als geplant, älteste zuerst. Teilzahlungen ab
          </span>
          {zahl(sz.minTeilEur, (v) => setSz((x) => ({ ...x, minTeilEur: v })))}
          <span>€.</span>
          {g && (
            <span className="font-medium text-neutral-800">
              {g.verschoben || g.geteilt
                ? `${g.verschoben} Zahlung${g.verschoben === 1 ? "" : "en"} später (Ø ${g.verzugTageSchnitt} Tage)${g.geteilt ? `, ${g.geteilt} in Teilzahlungen` : ""}`
                : "Kein Engpass — nichts verschoben"}
              {g.offenAmEnde > 0 && <span className="text-amber-700"> · {euro(g.offenAmEnde)} passen nicht mehr in den Zeitraum (bleiben offen)</span>}
            </span>
          )}
        </div>
      )}
      {sz.nurNoetigstes && (
        <div className="mt-2 space-y-1.5 text-neutral-600">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span>Mindestbedarf (Topseller, die ausgehen): Amanda</span>
            {zahl(sz.amandaKgMonat, (v) => setSz((x) => ({ ...x, amandaKgMonat: v })), "w-14")}
            <span>kg/Monat, Ebru</span>
            {zahl(sz.ebruKgMonat, (v) => setSz((x) => ({ ...x, ebruKgMonat: v })), "w-14")}
            <span>kg/Monat · Ladenhüter (zählen nicht als Bestand): glatt</span>
            {zahl(sz.ladenhueterGlattKg, (v) => setSz((x) => ({ ...x, ladenhueterGlattKg: v })), "w-14")}
            <span>kg, wellig</span>
            {zahl(sz.ladenhueterWelligKg, (v) => setSz((x) => ({ ...x, ladenhueterWelligKg: v })), "w-14")}
            <span>kg · ab Reichweite unter</span>
            {zahl(sz.zielMonate, (v) => setSz((x) => ({ ...x, zielMonate: v })), "w-12")}
            <span>Monaten wieder nach Verbrauch.</span>
          </div>
          {(["glatt", "wellig"] as const).map((q) => {
            const b = p.bedarf?.[q];
            if (!b) return null;
            const name = q === "glatt" ? "Glatt (Amanda)" : "Wellig (Ebru)";
            const reichweite = b.verbrauchKgMonat > 0 ? b.verkaufbarKg / b.verbrauchKgMonat : 0;
            const kgVorUmstieg = b.mengen.filter((m) => !b.umstieg || m.datum < b.umstieg).reduce((s2, m) => s2 + m.kg, 0);
            const nVorUmstieg = b.mengen.filter((m) => !b.umstieg || m.datum < b.umstieg).length;
            return (
              <div key={q}>
                <b className="text-neutral-800">{name}:</b> verkaufbar {Math.round(b.verkaufbarKg)} kg (Lager {Math.round(b.lagerKg)} + unterwegs {Math.round(b.unterwegsKg)} − Ladenhüter {Math.round(b.ladenhueterKg)})
                {" "}= {reichweite.toLocaleString("de-DE", { maximumFractionDigits: 1 })} Monate bei {b.verbrauchKgMonat.toLocaleString("de-DE", { maximumFractionDigits: 1 })} kg Verbrauch/Monat.{" "}
                {b.umstieg ? (
                  <>
                    Bis {kurzDatum(b.umstieg)} nur Mindestbedarf: {b.mindestKgMonat.toLocaleString("de-DE", { maximumFractionDigits: 1 })} kg/Monat ({nVorUmstieg} Bestellungen, zusammen {Math.round(kgVorUmstieg)} kg).{" "}
                    <b className="text-neutral-800">Ab der Bestellung am {kurzDatum(b.umstieg)} wieder nach Verbrauch</b> ({b.verbrauchKgMonat.toLocaleString("de-DE", { maximumFractionDigits: 1 })} kg/Monat), dann ist der Bestand auf {Math.round(b.zielKg)} kg (= {sz.zielMonate} Monate Verbrauch) abgebaut.
                  </>
                ) : (
                  <>Im ganzen Zeitraum reicht der Mindestbedarf — Bestand bleibt über dem Ziel ({Math.round(b.zielKg)} kg).</>
                )}
              </div>
            );
          })}
          {nbAus && <span className="text-amber-700">Nachbestellungen sind in den Annahmen ausgeschaltet — das Szenario wirkt erst, wenn sie eingerechnet sind.</span>}
        </div>
      )}
      {pOhne && ende && endeOhne && (
        <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 border-t border-neutral-200 pt-2">
          <span>
            Tiefpunkt <b className={p.tiefpunkt.saldo < 0 ? "text-red-700" : p.tiefpunkt.saldo < puffer ? "text-amber-700" : "text-emerald-700"}>{euro(p.tiefpunkt.saldo)}</b> am {kurzDatum(p.tiefpunkt.datum)}
            <span className="text-neutral-500"> (ohne: {euro(pOhne.tiefpunkt.saldo)} am {kurzDatum(pOhne.tiefpunkt.datum)})</span>
          </span>
          <span>
            Kontostand {kurzDatum(ende.datum)}: <b>{euro(ende.saldo)}</b>
            <span className="text-neutral-500"> (ohne: {euro(endeOhne.saldo)}, {ende.saldo >= endeOhne.saldo ? "+" : "−"}{euro(Math.abs(ende.saldo - endeOhne.saldo))})</span>
          </span>
          <span className="text-neutral-400">Graue gestrichelte Linie = ohne Was-wäre-wenn. Nur Anzeige: wird nicht gespeichert, die Ampel an den Bestellungen rechnet ohne.</span>
        </div>
      )}
    </div>
  );
}

const NEUE_AKTION = (liste: LiqAktion[]): LiqAktion => ({
  aktiv: true,
  // User 18.11.2026: am 12.01.2027 Sale 30–40 % auf die Ladenhüter, 4 Tage
  label: liste.length ? "Aktion" : "Ladenhüter-Sale 30–40 %",
  von: liste.length ? new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10) : "2027-01-12",
  bis: liste.length ? new Date(Date.now() + 33 * 86_400_000).toISOString().slice(0, 10) : "2027-01-15",
  mehrumsatzBrutto: 30_000,
  profil: [],
  verzugTage: 3,
  auszahlungProzent: 97,
  quelle: "Annahme",
  nachlauf: null,
});

/** Zusammenhängende Verkaufstage einer Aktion: Tage mit Anteil 0 im Tagesprofil (Lücke zwischen Black Week und BF) fallen raus. */
function aktionAbschnitte(a: LiqAktion): Array<[string, string]> {
  const tage = Math.round((Date.parse(`${a.bis}T12:00:00Z`) - Date.parse(`${a.von}T12:00:00Z`)) / 86_400_000) + 1;
  if (tage < 1) return [];
  if (a.profil.length !== tage || !a.profil.some((x) => x > 0)) return [[a.von, a.bis]];
  const tag = (i: number) => new Date(Date.parse(`${a.von}T12:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10);
  const out: Array<[string, string]> = [];
  let anfang = -1;
  for (let i = 0; i <= tage; i++) {
    const an = i < tage && a.profil[i] > 0;
    if (an && anfang < 0) anfang = i;
    if (!an && anfang >= 0) {
      out.push([tag(anfang), tag(i - 1)]);
      anfang = -1;
    }
  }
  return out;
}

/**
 * Schuldenabbau (User 11.12.2026: „Komme ich jemals aus den Schulden und Steuernachzahlungen raus?“):
 * 3 Jahre, Monatsende: Konto − Lieferantenschulden − offene Steuernachzahlungen = Netto. Zwei Wege.
 */
function SchuldenAbbauKarte({ roh, e, sz }: { roh: LiqRohdaten; e: LiqEinstellungen; sz: LiqSzenario }) {
  const r = useMemo(() => schuldenAbbau(roh, e, sz), [roh, e, sz]);
  const mon = (m: string) => `${MONATE[Number(m.slice(5, 7)) - 1]} ${m.slice(2, 4)}`;
  const daten = r.geplant.monate.map((g, i) => ({ monat: g.monat, geplant: g.netto, noetig: r.noetigstes.monate[i]?.netto, g, n: r.noetigstes.monate[i] }));
  const frei = (pf: SchuldenPfad) => (pf.freiAb ? <b className="text-emerald-700">{mon(pf.freiAb)}</b> : <b className="text-red-700">nicht in 3 Jahren</b>);
  const zeilen = (pf: SchuldenPfad) => [pf.heute, ...[12, 24, 35].map((i) => pf.monate[i]).filter(Boolean)];
  const k = (n: number) => `${Math.round(n / 1000).toLocaleString("de-DE")}k`;
  const tabelle = (titel: string, pf: SchuldenPfad) => (
    <div className="min-w-0 flex-1">
      <div className="mb-1 text-xs font-semibold text-neutral-700">{titel}: schuldenfrei ab {frei(pf)}</div>
      <table className="w-full text-xs tabular-nums">
        <thead>
          <tr className="text-neutral-400">
            <th className="text-left font-normal"></th>
            {zeilen(pf).map((z) => <th key={z.monat} className="text-right font-normal">{z.monat === "heute" ? "heute" : mon(z.monat)}</th>)}
          </tr>
        </thead>
        <tbody className="text-neutral-700">
          {([["Konto", "konto", 1], ["Lieferanten", "lieferanten", -1], ["Steuer-Nachz.", "steuern", -1]] as const).map(([name, key, vz]) => (
            <tr key={key}>
              <td className="pr-2 text-neutral-500">{name}</td>
              {zeilen(pf).map((z) => <td key={z.monat} className="text-right">{vz < 0 && z[key] > 0 ? "−" : ""}{k(Math.abs(z[key]))}</td>)}
            </tr>
          ))}
          <tr className="border-t border-neutral-200 font-semibold">
            <td className="pr-2">Netto</td>
            {zeilen(pf).map((z) => <td key={z.monat} className={`text-right ${z.netto < 0 ? "text-red-700" : "text-emerald-700"}`}>{k(z.netto)}</td>)}
          </tr>
          <tr className="text-neutral-400">
            <td className="pr-2">Lagerwert</td>
            {zeilen(pf).map((z) => <td key={z.monat} className="text-right">{k(z.lagerwert)}</td>)}
          </tr>
        </tbody>
      </table>
    </div>
  );
  return (
    <Card title="Schuldenabbau — wann seid ihr raus?" accent="border-l-emerald-600">
      <p className="mb-3 text-sm text-neutral-600">
        Netto = Konto − offene Lieferantenschulden (Amanda, Ebru) − noch offene Steuernachzahlungen, jeweils am Monatsende. Ab dem Monat, in dem Netto dauerhaft über 0 bleibt,
        könntet ihr alles bezahlen. Wie eingestellt: {frei(r.geplant)} · nur das Nötigste nachbestellen: {frei(r.noetigstes)}.
      </p>
      <div style={{ width: "100%", height: 240 }}>
        <ResponsiveContainer>
          <ComposedChart data={daten} margin={{ top: 8, right: 8, left: 8, bottom: 0 }}>
            <CartesianGrid stroke="#f3f4f6" />
            <XAxis dataKey="monat" tick={{ fontSize: 11, fill: "#737373" }} tickFormatter={mon} minTickGap={20} />
            <YAxis tick={{ fontSize: 11, fill: "#737373" }} tickFormatter={(v) => `${Math.round(v / 1000)}k`} width={48} />
            <ReferenceLine y={0} stroke="#dc2626" strokeWidth={1.5} />
            <Tooltip
              content={({ active, payload }) => {
                if (!active || !payload?.length) return null;
                const d = payload[0].payload as (typeof daten)[number];
                const z = (t: string, x: typeof d.g | undefined) =>
                  x && (
                    <div>
                      <b>{t}</b>: Konto {eur(x.konto)} − Lieferanten {eur(x.lieferanten)} − Steuern {eur(x.steuern)} = <b>{eur(x.netto)}</b> · Lager {eur(x.lagerwert)}
                    </div>
                  );
                return (
                  <div className="max-w-md space-y-1 rounded-lg border border-neutral-200 bg-white px-3 py-2 text-xs shadow-sm">
                    <div className="font-semibold">Ende {mon(d.monat)}</div>
                    {z("Wie eingestellt", d.g)}
                    {z("Nur das Nötigste", d.n)}
                  </div>
                );
              }}
            />
            <Line type="monotone" dataKey="geplant" name="Wie eingestellt" stroke="#2563eb" strokeWidth={2} dot={false} isAnimationActive={false} />
            <Line type="monotone" dataKey="noetig" name="Nur das Nötigste" stroke="#059669" strokeWidth={2} strokeDasharray="6 3" dot={false} isAnimationActive={false} />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      <div className="mt-1 flex flex-wrap gap-x-4 text-xs text-neutral-500">
        <span className="inline-flex items-center gap-1"><span className="inline-block h-0.5 w-5 bg-blue-600" /> Wie eingestellt (Nachbestellung laut „Nachbestellen pro Monat“)</span>
        <span className="inline-flex items-center gap-1"><span className="inline-block h-0.5 w-5 border-t-2 border-dashed border-emerald-600" /> Nur das Nötigste (Lager auf {sz.zielMonate} Monate abbauen)</span>
      </div>
      <div className="mt-4 flex flex-col gap-4 md:flex-row">
        {tabelle("Wie eingestellt", r.geplant)}
        {tabelle("Nur das Nötigste", r.noetigstes)}
      </div>
      <p className="mt-3 text-xs text-neutral-400">
        Annahmen: Einnahmen und laufende Kosten bleiben auf dem heutigen Ø, Ebru-Raten nach eurer Regel ({e.ratenLieferanten[0] ? `${Math.round(e.ratenLieferanten[0].rateUsd / 1000)}k $ alle ${e.ratenLieferanten[0].abstandTage} Tage` : "—"}),
        Steuern wie in der Vorschau (Nachzahlungen + angehobene Vorauszahlungen). Lagerwert = verkaufbares Lager zum Einkaufspreis, Ladenhüter nicht mitgezählt — er ist Vermögen, aber kein Geld.
        Kein Wachstum, keine neuen Aktionen über die eingetragenen hinaus.
      </p>
    </Card>
  );
}

/** „Seit … geändert“: Vergleich mit dem letzten gespeicherten Stand der Vorschau (vor heute). */
function VergleichBox({ v }: { v: VorschauVergleich | { erster: true; neueRechnung?: boolean } }) {
  const [offen, setOffen] = useState(false);
  if ("erster" in v) {
    return <div className="rounded-xl border border-neutral-200 bg-white px-4 py-2 text-xs text-neutral-500">{v.neueRechnung ? "Neue Rechnung: Das Gehaltskonto zählt jetzt mit, Gehälter, Krankenkassen und Miete gehen am Termin ab — mit früheren Ständen nicht vergleichbar. " : ""}Ab morgen steht hier, was sich seit heute an der Vorschau geändert hat — und warum.</div>;
  }
  const d = v.tiefpunkt.neu.saldo - v.tiefpunkt.alt.saldo;
  const mitBetrag = v.punkte.filter((x) => x.eur !== null);
  const ohne = v.punkte.filter((x) => x.eur === null);
  return (
    <div className="rounded-xl border border-neutral-200 bg-white px-4 py-2.5 text-sm">
      <button onClick={() => setOffen(!offen)} className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 text-left">
        {offen ? <ChevronDown size={15} className="text-neutral-400" /> : <ChevronRight size={15} className="text-neutral-400" />}
        <span className="font-semibold text-neutral-900">Seit {deDate(v.seit)} geändert</span>
        <span className="text-neutral-600">
          Tiefpunkt {eur(v.tiefpunkt.alt.saldo)} ({deDate(v.tiefpunkt.alt.datum)}) → <b className={d < 0 ? "text-red-700" : "text-emerald-700"}>{eur(v.tiefpunkt.neu.saldo)}</b> ({deDate(v.tiefpunkt.neu.datum)})
          {Math.abs(d) >= 1 && <span className={`ml-1 ${d < 0 ? "text-red-700" : "text-emerald-700"}`}>{d >= 0 ? "+" : "−"}{eur(Math.abs(d))}</span>}
        </span>
        {!offen && <span className="text-xs text-neutral-400">{v.punkte.length ? `${v.punkte.length} Gründe — aufklappen` : "keine wesentlichen Änderungen"}</span>}
      </button>
      {offen && (
        <div className="mt-2 space-y-1 text-xs">
          {v.punkte.length === 0 && <div className="text-neutral-500">Keine wesentlichen Änderungen — die Kurve hat sich nur durch den neuen Tag verschoben.</div>}
          {[...mitBetrag, ...ohne].map((x, i) => (
            <div key={i} className="flex items-baseline justify-between gap-3">
              <span className="text-neutral-700">{x.text}</span>
              {x.eur !== null && (
                <span className={`shrink-0 tabular-nums font-medium ${x.eur >= 0 ? "text-emerald-700" : "text-red-700"}`}>
                  {x.eur >= 0 ? "+" : "−"}{eur(Math.abs(x.eur))}
                </span>
              )}
            </div>
          ))}
          <p className="pt-1 text-[11px] text-neutral-400">
            Vergleich mit dem letzten Stand vor heute (gespeicherte Annahmen, 120 Tage, bis {deDate(v.bis)}). Beträge = Wirkung aufs Konto in diesem Zeitraum: + besser, − schlechter.
            Einzelposten können sich überschneiden (z.B. eine Zahlung, die heute gebucht wurde und deshalb im Plan entfällt).
          </p>
        </div>
      )}
    </div>
  );
}

/** Einmalige Kosten im Basiszeitraum (Bonus o.ä.) — kommen nicht wieder, also nicht im Ø laufender Abgänge. */
function EinmaligeKosten({ liste, monate, onChange }: { liste: LiqEinstellungen["einmaligeKosten"]; monate: string[]; onChange: (l: LiqEinstellungen["einmaligeKosten"]) => void }) {
  const set = (i: number, patch: Partial<LiqEinstellungen["einmaligeKosten"][number]>) => onChange(liste.map((k, j) => (j === i ? { ...k, ...patch } : k)));
  const inp = "rounded-lg border border-neutral-300 px-2 py-1 text-sm";
  return (
    <div className="mt-4 border-t border-neutral-100 pt-3">
      <div className="text-xs font-medium text-neutral-600">Einmalige Kosten im Basiszeitraum (kommen nicht wieder, z. B. Bonus) — werden aus dem Ø laufender Abgänge herausgerechnet</div>
      <div className="mt-2 space-y-1.5">
        {liste.map((k, i) => (
          <div key={i} className="flex flex-wrap items-center gap-2 text-sm">
            <input type="month" value={k.monat} onChange={(ev) => ev.target.value && set(i, { monat: ev.target.value })} className={inp} />
            <input type="number" min={0} step={100} value={k.betrag} onChange={(ev) => set(i, { betrag: Math.max(0, Number(ev.target.value) || 0) })} className={`${inp} w-28`} />
            <span className="text-neutral-500">€</span>
            <input value={k.notiz} placeholder="wofür" onChange={(ev) => set(i, { notiz: ev.target.value })} className={`${inp} flex-1 min-w-32`} />
            {!monate.includes(k.monat) && <span className="text-xs text-neutral-400">liegt nicht im Basiszeitraum — wirkt nicht</span>}
            <button onClick={() => onChange(liste.filter((_, j) => j !== i))} className="text-xs text-neutral-500 underline decoration-dotted underline-offset-2 hover:text-red-700">entfernen</button>
          </div>
        ))}
      </div>
      <button
        onClick={() => onChange([...liste, { monat: monate.at(-1) ?? new Date().toISOString().slice(0, 7), betrag: 0, notiz: "" }])}
        className="mt-2 rounded-lg border border-neutral-300 px-3 py-1 text-xs font-medium text-neutral-700 hover:bg-neutral-50"
      >
        + einmalige Kosten
      </button>
    </div>
  );
}

/** Amanda noch in Produktion, Ankunftsdatum vorbei/fehlt: Zahlung frühestens in 7 Tagen angenommen — Datum prüfen. */
function EtaPruefen({ ev, link }: { ev: { etaPruefen?: string; orderId?: string }; link?: boolean }) {
  if (ev.etaPruefen === undefined) return null;
  const text = !ev.etaPruefen
    ? "noch in Produktion, kein Ankunftsdatum — Zahlung frühestens in 7 Tagen angenommen, bitte Datum eintragen"
    : `Ankunft ${deDate(ev.etaPruefen)} erreicht, aber noch in Produktion — Zahlung frühestens in 7 Tagen angenommen, bitte Ankunftsdatum prüfen`;
  return (
    <span className="ml-1 block text-[11px] font-medium text-amber-700">
      ⚠ {text}
      {link && ev.orderId && (
        <Link href={`/orders/${ev.orderId}`} className="ml-1 underline decoration-dotted underline-offset-2 hover:text-amber-900">
          zur Bestellung
        </Link>
      )}
    </span>
  );
}

function GeplanteZahlungen({ liste, start, onChange, zeileCls }: { liste: LiqEinstellungen["geplanteZahlungen"]; start: string; onChange: (l: LiqEinstellungen["geplanteZahlungen"]) => void; zeileCls: (id: string) => string }) {
  const set = (i: number, patch: Partial<LiqEinstellungen["geplanteZahlungen"][number]>) => onChange(liste.map((k, j) => (j === i ? { ...k, ...patch } : k)));
  const inp = "rounded-lg border border-neutral-300 px-2 py-1 text-sm";
  return (
    <div className="mt-4 border-t border-neutral-100 pt-3">
      <div className="text-xs font-medium text-neutral-600">
        Geplante Einzelzahlungen (z. B. Bonus, Anschaffung, Jahresabschluss) — kommen zusätzlich zum Ø an diesem Tag in die Kurve
      </div>
      <div className="mt-2 space-y-1.5">
        {liste.map((k, i) => (
          <div key={i} id={`einzel-${i}`} className={`flex flex-wrap items-center gap-2 rounded-md text-sm ${zeileCls(`einzel-${i}`)}`}>
            <input type="date" value={k.datum} onChange={(ev) => ev.target.value && set(i, { datum: ev.target.value })} className={inp} />
            <select value={k.einnahme ? "ein" : "aus"} onChange={(ev) => set(i, { einnahme: ev.target.value === "ein" || undefined })} className={inp}>
              <option value="aus">Ausgabe</option>
              <option value="ein">Eingang</option>
            </select>
            <input type="number" min={0} step={100} value={k.betrag} onChange={(ev) => set(i, { betrag: Math.max(0, Number(ev.target.value) || 0) })} className={`${inp} w-28`} />
            <span className="text-neutral-500">€</span>
            <input value={k.notiz} placeholder="wofür" onChange={(ev) => set(i, { notiz: ev.target.value })} className={`${inp} flex-1 min-w-32`} />
            {k.datum < start && <span className="text-xs text-amber-700">liegt vor heute — zählt nicht mehr (schon im Kontostand)</span>}
            <button onClick={() => onChange(liste.filter((_, j) => j !== i))} className="text-xs text-neutral-500 underline decoration-dotted underline-offset-2 hover:text-red-700">entfernen</button>
          </div>
        ))}
      </div>
      <button
        onClick={() => onChange([...liste, { datum: start, betrag: 0, notiz: "" }])}
        className="mt-2 rounded-lg border border-neutral-300 px-3 py-1 text-xs font-medium text-neutral-700 hover:bg-neutral-50"
      >
        + Einzelzahlung
      </button>
    </div>
  );
}

function PersonalAenderungen({ liste, onChange }: { liste: LiqEinstellungen["personalAenderungen"]; onChange: (l: LiqEinstellungen["personalAenderungen"]) => void }) {
  const set = (i: number, patch: Partial<LiqEinstellungen["personalAenderungen"][number]>) => onChange(liste.map((k, j) => (j === i ? { ...k, ...patch } : k)));
  const inp = "rounded-lg border border-neutral-300 px-2 py-1 text-sm";
  return (
    <div className="mt-4 border-t border-neutral-100 pt-3">
      <div className="text-xs font-medium text-neutral-600">
        Gehaltsänderungen (Brutto pro Monat: + Erhöhung / Neueinstellung, − Kündigung) — ändern Gehälter und Krankenkassen ab dem Tag um Brutto × {AG_FAKTOR.toLocaleString("de-DE")} (Arbeitgeberkosten). Steckt die Änderung schon in einer Lohnabrechnung, zählt die Abrechnung.
      </div>
      <div className="mt-2 space-y-1.5">
        {liste.map((k, i) => {
          const kosten = k.bruttoMonat * AG_FAKTOR;
          return (
            <div key={i} className="flex flex-wrap items-center gap-2 text-sm">
              <span className="text-xs text-neutral-500">ab</span>
              <input type="date" value={k.ab} onChange={(ev) => ev.target.value && set(i, { ab: ev.target.value })} className={inp} />
              <input type="number" step={100} value={k.bruttoMonat} onChange={(ev) => set(i, { bruttoMonat: Number(ev.target.value) || 0 })} className={`${inp} w-28`} />
              <span className="text-neutral-500">€ brutto/Monat</span>
              <input value={k.notiz} placeholder="wer / was" onChange={(ev) => set(i, { notiz: ev.target.value })} className={`${inp} flex-1 min-w-32`} />
              {k.bruttoMonat !== 0 && <span className="text-xs text-neutral-500">= {kosten > 0 ? "+" : "−"}{eur(Math.abs(kosten))} Kosten/Monat</span>}
              <button onClick={() => onChange(liste.filter((_, j) => j !== i))} className="text-xs text-neutral-500 underline decoration-dotted underline-offset-2 hover:text-red-700">entfernen</button>
            </div>
          );
        })}
      </div>
      <button
        onClick={() => onChange([...liste, { ab: new Date().toISOString().slice(0, 10), bruttoMonat: 0, notiz: "" }])}
        className="mt-2 rounded-lg border border-neutral-300 px-3 py-1 text-xs font-medium text-neutral-700 hover:bg-neutral-50"
      >
        + Gehaltsänderung
      </button>
    </div>
  );
}

/**
 * kg/Monat für Amanda und Ebru direkt am Diagramm einstellen (gleiche Einstellung wie in den Annahmen) —
 * darunter je Qualität, ob und wann das Lager eng wird.
 */
function NachbestellLeiste({
  e, set, p, roh, geaendert, saving, onSpeichern,
}: {
  e: LiqEinstellungen;
  set: <K extends keyof LiqEinstellungen>(k: K, v: LiqEinstellungen[K]) => void;
  p: ReturnType<typeof prognose>;
  roh: LiqRohdaten;
  geaendert: boolean;
  saving: boolean;
  onSpeichern: () => void;
}) {
  const [offen, setOffen] = useState(false);
  const verbrauchGlatt = roh.nachbestellung.kgVerbrauchMonat ?? roh.nachbestellung.kgProMonatAuto;
  const verbrauchWellig = roh.ebruNachbestellung?.kgVerbrauchMonat ?? roh.ebruNachbestellung?.kgProMonatAuto ?? 0;
  const kg = (n: number) => n.toLocaleString("de-DE", { maximumFractionDigits: 1 });
  const feld = (wert: number | null, platzhalter: number, onChange: (v: number | null) => void) => (
    <input
      type="number"
      min={0}
      step={1}
      value={wert ?? ""}
      placeholder={kg(platzhalter)}
      onChange={(ev) => {
        const raw = ev.target.value.replace(",", ".");
        onChange(raw === "" ? null : Math.max(0, Number(raw)));
      }}
      className="w-16 rounded-md border border-neutral-300 px-1.5 py-0.5 text-xs tabular-nums"
    />
  );
  const zeile = (q: "glatt" | "wellig", name: string, aktiv: boolean) => {
    const l = p.lager[q];
    if (!l) return <div key={q} className="text-neutral-400">{name}: Lagerbestand nicht verfügbar (Inventar-Sheet) — kein Engpass-Check.</div>;
    const reichweite = l.verbrauchKgMonat > 0 ? l.endeKg / l.verbrauchKgMonat : 0;
    const ende = p.tage.at(-1)?.datum ?? p.start;
    return (
      <div key={q} className="flex flex-wrap items-baseline gap-x-1.5">
        <b className="text-neutral-800">{name}:</b>
        <span className="text-neutral-500">
          heute verkaufbar {Math.round(l.verkaufbarKg)} kg (Lager {Math.round(l.lagerKg)} + unterwegs {Math.round(l.unterwegsKg)} − Ladenhüter {Math.round(l.ladenhueterKg)}),
          {" "}{aktiv ? `bestellt Ø ${kg(l.bestellKgMonat)}` : "keine Nachbestellungen eingerechnet"} bei {kg(l.verbrauchKgMonat)} kg Verbrauch/Monat →
        </span>
        {l.leerAb ? (
          <span className="font-semibold text-red-700">
            Engpass ab {deDate(l.engpassAb ?? l.leerAb)}, leer ab {deDate(l.leerAb)}
          </span>
        ) : l.engpassAb ? (
          <span className="font-semibold text-amber-700">
            Engpass ab {deDate(l.engpassAb)} (unter {Math.round(l.mindestKg)} kg = Lieferzeit {Math.round(l.leadTage / 7)} Wo. + {e.nachbestellAbstandTage} Tage Rhythmus — danach kommt Nachschub zu spät)
          </span>
        ) : (
          <span className="font-semibold text-emerald-700">
            kein Engpass bis {deDate(ende)} — dann noch {Math.round(l.endeKg)} kg ({kg(reichweite)} Monate)
          </span>
        )}
      </div>
    );
  };
  // Standard zugeklappt (User 28.11.2026) — Kopfzeile zeigt Mengen + Engpass-Kurzfassung
  if (!offen) {
    const kurz = (q: "glatt" | "wellig", name: string) => {
      const l = p.lager[q];
      if (!l) return null;
      return (
        <span key={q} className={l.leerAb ? "text-red-700" : l.engpassAb ? "text-amber-700" : "text-neutral-500"}>
          {name} {kg(l.bestellKgMonat || (q === "glatt" ? e.nachbestellKgMonat ?? verbrauchGlatt : e.ebruNachbestellKgMonat ?? verbrauchWellig))} kg
          {l.leerAb ? ` · leer ab ${deDate(l.leerAb)}` : l.engpassAb ? ` · Engpass ab ${deDate(l.engpassAb)}` : ""}
        </span>
      );
    };
    return (
      <button onClick={() => setOffen(true)} className="mb-2 flex w-full flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-neutral-200 bg-white px-3 py-1.5 text-left text-xs hover:bg-neutral-50">
        <ChevronRight size={14} className="text-neutral-400" />
        <span className="text-neutral-500">Nachbestellen pro Monat:</span>
        {kurz("glatt", "Amanda")}
        {kurz("wellig", "Ebru")}
        {(e.nachbestellKgMonat !== null || e.ebruNachbestellKgMonat !== null) && <span className="text-neutral-400">(eigene Menge)</span>}
      </button>
    );
  }
  return (
    <div className="mb-2 rounded-xl border border-neutral-200 bg-white px-3 py-2 text-xs">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <button onClick={() => setOffen(false)} aria-label="Zuklappen" className="text-neutral-400 hover:text-neutral-900">
          <ChevronDown size={14} />
        </button>
        <span className="text-neutral-500">Nachbestellen pro Monat:</span>
        <span className="text-neutral-700">Amanda</span>
        {feld(e.nachbestellKgMonat, verbrauchGlatt, (v) => set("nachbestellKgMonat", v))}
        <span className="text-neutral-500">kg (Verbrauch {kg(verbrauchGlatt)})</span>
        <span className="ml-2 text-neutral-700">Ebru</span>
        {feld(e.ebruNachbestellKgMonat, verbrauchWellig, (v) => set("ebruNachbestellKgMonat", v))}
        <span className="text-neutral-500">kg (Verbrauch {kg(verbrauchWellig)})</span>
        {roh.nachbestellung.verbrauchQuelle && <span className="text-neutral-400">· Verbrauch = {roh.nachbestellung.verbrauchQuelle}</span>}
        {(e.nachbestellKgMonat !== null || e.ebruNachbestellKgMonat !== null) && (
          <button
            onClick={() => {
              set("nachbestellKgMonat", null);
              set("ebruNachbestellKgMonat", null);
            }}
            className="text-neutral-500 underline decoration-dotted underline-offset-2 hover:text-neutral-900"
          >
            wieder nach Verbrauch
          </button>
        )}
        {geaendert && (
          <button onClick={onSpeichern} disabled={saving} className="ml-auto inline-flex items-center gap-1 rounded-md bg-neutral-900 px-2.5 py-1 font-medium text-white disabled:opacity-50">
            {saving && <Loader2 size={12} className="animate-spin" />} Speichern
          </button>
        )}
      </div>
      <div className="mt-1.5 space-y-0.5">
        {zeile("glatt", "Glatt (Amanda)", e.nachbestellungenEinrechnen)}
        {zeile("wellig", "Wellig (Ebru)", e.ebruNachbestellungenEinrechnen)}
      </div>
      {roh.lagerKg?.ersatz && <p className="mt-1 text-[11px] font-medium text-amber-700">⚠ {roh.lagerKg.ersatz}.</p>}
      <p className="mt-1 text-[11px] text-neutral-400">
        Summe über alle Produkte einer Qualität: einzelne Topseller können früher ausgehen, Ladenhüter zählen nicht als Vorrat. Leer = alle Nachbestellungen dieser Menge eingerechnet.
        {p.bedarf && " Mit „Nur das Nötigste“ gilt dessen Bestellplan."}
      </p>
    </div>
  );
}

/** Knöpfe am Diagramm: jede Aktion ein-/ausschalten, neue Aktion anlegen. */
function AktionenLeiste({ aktionen, onUmschalten, onNeu, eingang }: { aktionen: LiqAktion[]; onUmschalten: (i: number) => void; onNeu: () => void; eingang: (label: string) => number }) {
  return (
    <div className="mb-2 flex flex-wrap items-center gap-1.5 text-xs">
      <span className="mr-1 text-neutral-500">Aktionen:</span>
      {aktionen.map((a, i) => {
        const plus = eingang(a.label);
        return (
          <button
            key={i}
            onClick={() => onUmschalten(i)}
            aria-pressed={a.aktiv}
            title={`${a.label}: ${kurzDatum(a.von)}–${kurzDatum(a.bis)}, Mehrumsatz ${euro(a.mehrumsatzBrutto)} brutto${a.aktiv ? "" : " (ausgeschaltet)"}`}
            className={`rounded-full border px-2.5 py-0.5 font-medium transition-colors ${a.aktiv ? "border-emerald-600 bg-emerald-600 text-white" : "border-emerald-600 bg-white text-emerald-700 hover:bg-emerald-50"}`}
          >
            {a.label} · {kurzDatum(a.von).slice(0, 6)}
            {a.aktiv && plus > 0 && <span className="ml-1 opacity-80">+{Math.round(plus / 1000)}k</span>}
          </button>
        );
      })}
      <button onClick={onNeu} className="rounded-full border border-dashed border-emerald-600 px-2.5 py-0.5 font-medium text-emerald-700 hover:bg-emerald-50">
        + Aktion
      </button>
    </div>
  );
}

function WeitereAktionen({ liste, onChange, p }: { liste: LiqAktion[]; onChange: (l: LiqAktion[]) => void; p: ReturnType<typeof prognose> }) {
  const setA = (i: number, patch: Partial<LiqAktion>) => onChange(liste.map((a, j) => (j === i ? { ...a, ...patch } : a)));
  const eingang = (label: string) => p.ereignisse.filter((x) => x.art === "aktion" && aktionName(x.label) === label).reduce((s, x) => s + x.betrag, 0);
  const inp = "mt-1 w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm focus:ring-2 focus:ring-neutral-900 focus:outline-none";
  return (
    <div id="aktionen-karte">
    <Card title="Geplante Aktionen (Sales)" accent="border-l-emerald-500">
      {liste.length === 0 && <p className="text-sm text-neutral-500">Noch keine weitere Aktion eingeplant.</p>}
      <div className="space-y-4">
        {liste.map((a, i) => (
          <div key={i} className="rounded-xl border border-neutral-200 p-3">
            <div className="grid gap-3 sm:grid-cols-2 md:grid-cols-6">
              <label className="block md:col-span-2">
                <span className="text-xs font-medium text-neutral-600">Name</span>
                <input value={a.label} onChange={(ev) => setA(i, { label: ev.target.value })} className={inp} />
              </label>
              <label className="block">
                <span className="text-xs font-medium text-neutral-600">von</span>
                <input type="date" value={a.von} onChange={(ev) => ev.target.value && setA(i, { von: ev.target.value, profil: [] })} className={inp} />
              </label>
              <label className="block">
                <span className="text-xs font-medium text-neutral-600">bis</span>
                <input type="date" value={a.bis} onChange={(ev) => ev.target.value && setA(i, { bis: ev.target.value, profil: [] })} className={inp} />
              </label>
              <Feld label="Mehrumsatz brutto (€)" value={a.mehrumsatzBrutto} step={1000} onChange={(v) => setA(i, { mehrumsatzBrutto: Math.max(0, v ?? 0) })} />
              <Feld label="Werktage bis Geld da" value={a.verzugTage} onChange={(v) => setA(i, { verzugTage: Math.max(0, Math.min(30, v ?? 0)) })} />
            </div>
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-neutral-500">
              <span className="flex flex-wrap items-center gap-3">
                <Schalter label="einrechnen" checked={a.aktiv} onChange={(v) => setA(i, { aktiv: v })} />
                <span>
                  Umsatz zusätzlich zum normalen Tagesumsatz, gleichmäßig auf {Math.max(1, Math.round((Date.parse(a.bis) - Date.parse(a.von)) / 86_400_000) + 1)} Tage verteilt,
                  {` ${a.auszahlungProzent} % kommen nach Gebühren an.`} Davon gehen {euro((a.mehrumsatzBrutto * 19) / 119)} USt mit der Voranmeldung ans Finanzamt.
                  {a.aktiv && eingang(a.label) > 0 && <b className="text-emerald-700"> In der Vorschau: +{euro(eingang(a.label))}</b>}
                  {a.aktiv && a.mehrumsatzBrutto > 0 && eingang(a.label) === 0 && <span className="text-amber-700"> Liegt außerhalb des Vorschau-Zeitraums.</span>}
                </span>
              </span>
              <button onClick={() => onChange(liste.filter((_, j) => j !== i))} className="text-neutral-500 underline decoration-dotted underline-offset-2 hover:text-red-700">
                entfernen
              </button>
            </div>
          </div>
        ))}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <button onClick={() => onChange([...liste, NEUE_AKTION(liste)])} className="rounded-lg border border-neutral-300 px-3 py-1.5 text-sm font-medium text-neutral-700 hover:bg-neutral-50">
          + Aktion hinzufügen
        </button>
        <span className="text-xs text-neutral-500">
          Mehrumsatz = was zusätzlich zum normalen Umsatz reinkommt. Bei einem Ladenhüter-Sale ist die Ware schon bezahlt — das Geld fließt komplett aufs Konto.
          Mit „Speichern“ unten übernehmen.
        </span>
      </div>
    </Card>
    </div>
  );
}

function SteuerNachzahlungKarte({
  liste, sp, onChange, p,
}: {
  liste: LiqEinstellungen["steuerNachzahlungen"];
  sp: NonNullable<LiqRohdaten["steuerPrognose"]> | null;
  onChange: (v: LiqEinstellungen["steuerNachzahlungen"]) => void;
  p: ReturnType<typeof prognose>;
}) {
  const setN = (i: number, patch: Partial<LiqEinstellungen["steuerNachzahlungen"][number]>) => onChange(liste.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const ende = p.tage.at(-1)?.datum ?? "";
  const jahre = new Set(liste.map((x) => x.jahr));
  const vorschlag = sp && !jahre.has(sp.jahr) ? sp.jahr : Math.min(...[...jahre, new Date().getFullYear()]) - 1;
  const inp = "mt-1 w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm focus:ring-2 focus:ring-neutral-900 focus:outline-none";
  const sortiert = liste.map((x, i) => ({ x, i })).sort((a, b) => a.x.jahr - b.x.jahr);
  return (
    <Card title="Erwartete Nachzahlungen Einkommen- und Gewerbesteuer" accent="border-l-red-500">
      {liste.length === 0 && <p className="text-sm text-neutral-500">Noch keine Nachzahlung eingeplant.</p>}
      <div className="space-y-4">
        {sortiert.map(({ x: nz, i }) => {
          const hr = sp && sp.jahr === nz.jahr ? sp : null;
          const evs = p.ereignisse.filter((ev) => ev.art === "steuer" && (ev.label.includes(`Nachzahlung ${nz.jahr}`) || ev.label.includes(`nach Bescheid ${nz.jahr}`)));
          const estJahr = hr ? (nz.estEur ?? hr.nachEst) + hr.vzEst : null;
          const gewJahr = hr ? (nz.gewstEur ?? hr.nachGewst) + hr.vzGewst : null;
          return (
            <div key={i} className="rounded-xl border border-neutral-200 p-3">
              <div className="grid gap-3 sm:grid-cols-2 md:grid-cols-5">
                <Feld label="Steuerjahr" value={nz.jahr} onChange={(v) => setN(i, { jahr: Math.round(v ?? nz.jahr) })} />
                <label className="block">
                  <span className="text-xs font-medium text-neutral-600">Fällig am</span>
                  <input type="date" value={nz.datum} onChange={(ev) => ev.target.value && setN(i, { datum: ev.target.value })} className={inp} />
                </label>
                <Feld label={`ESt-Nachzahlung (${hr ? `leer = Hochrechnung ${euro(hr.nachEst)}` : "€"})`} value={nz.estEur} optional={!!hr} step={1000} onChange={(v) => setN(i, { estEur: v })} />
                <Feld label={`GewSt-Nachzahlung (${hr ? `leer = Hochrechnung ${euro(hr.nachGewst)}` : "€"})`} value={nz.gewstEur} optional={!!hr} step={1000} onChange={(v) => setN(i, { gewstEur: v })} />
                <div className="space-y-2 pt-5">
                  <Schalter label="einrechnen" checked={nz.aktiv} onChange={(v) => setN(i, { aktiv: v })} />
                  {hr && <Schalter label="Vorauszahlungen anheben" checked={nz.vzAnpassen} onChange={(v) => setN(i, { vzAnpassen: v })} />}
                </div>
              </div>
              {hr && (
                <p className="mt-2 text-xs text-neutral-600">
                  Hochrechnung aus „Einnahmen &amp; Ausgaben“ ({hr.monate} Monate): Gewinn {nz.jahr} ≈ {euro(hr.gewinnJahr)} → ESt inkl. Soli {euro(hr.est)}, GewSt {euro(hr.gewst)};
                  Vorauszahlungen {nz.jahr}: ESt {euro(hr.vzEst)}, GewSt {euro(hr.vzGewst)}.
                  {nz.vzAnpassen && estJahr != null && gewJahr != null && (
                    <> Mit dem Bescheid setzt das Finanzamt die Vorauszahlungen der Folgejahre meist auf ein Viertel der Jahressteuer: ESt {euro(estJahr / 4)} + GewSt {euro(gewJahr / 4)} pro Quartal.
                    Quartale, die vor dem Bescheid schon fällig waren, fordert es mit dem Bescheid nach — das steckt in der Nachzahlung unten.</>
                  )}
                </p>
              )}
              {!hr && (nz.estEur ?? 0) + (nz.gewstEur ?? 0) === 0 && (
                <p className="mt-2 text-xs text-amber-700">Für {nz.jahr} gibt es keine Hochrechnung — Betrag eintragen, sobald der Steuerberater ihn kennt.</p>
              )}
              {evs.length > 0 ? (
                <div className="mt-2 divide-y divide-neutral-100 text-sm">
                  {evs.map((ev, k) => (
                    <div key={k} className="flex items-center justify-between gap-3 py-1">
                      <span className="tabular-nums text-neutral-500 w-20 shrink-0">{kurzDatum(ev.datum)}</span>
                      <span className="flex-1 min-w-0 truncate text-neutral-800">{ev.label}</span>
                      <span className="font-medium tabular-nums">{euro(-ev.betrag)}</span>
                    </div>
                  ))}
                </div>
              ) : (
                nz.aktiv && nz.datum > ende && (hr || (nz.estEur ?? 0) + (nz.gewstEur ?? 0) > 0) && <p className="mt-2 text-xs text-amber-700">Liegt nach dem Vorschau-Zeitraum (bis {kurzDatum(ende)}) — oben am Diagramm „18 M“ wählen.</p>
              )}
              <div className="mt-2 text-right">
                <button onClick={() => onChange(liste.filter((_, j) => j !== i))} className="text-xs text-neutral-500 underline decoration-dotted underline-offset-2 hover:text-red-700">entfernen</button>
              </div>
            </div>
          );
        })}
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <button
          onClick={() => onChange([...liste, { aktiv: true, jahr: vorschlag, datum: `${vorschlag + 2}-03-31`, estEur: sp && sp.jahr === vorschlag ? null : 0, gewstEur: sp && sp.jahr === vorschlag ? null : 0, vzAnpassen: !!sp && sp.jahr === vorschlag }])}
          className="rounded-lg border border-neutral-300 px-3 py-1.5 text-sm font-medium text-neutral-700 hover:bg-neutral-50"
        >
          + Steuerjahr hinzufügen
        </button>
        <span className="text-xs text-neutral-500">
          Fällig, wenn der Bescheid nach dem Jahresabschluss kommt (2025 → März 2027, 2026 → März 2028). Steht eine Nachzahlung schon bei den Vorauszahlungen (Soll), zählt nur diese.
          Die Hochrechnung kennt die richtige Buchung des Kaufvertrags (Ware statt Firmenwert) noch nicht. Mit „Speichern“ unten übernehmen.
        </span>
      </div>
    </Card>
  );
}

/** Tatsächlich abgebuchte Einfuhrabgaben eines Tages: Marke unten im Diagramm mit Betrag, Hover = wofür. */
function IstMarke({ x, y, posten }: { x: number; y: number; posten: Array<{ name: string; betrag: number }> }) {
  const s = SYMBOLE.einfuhr;
  const summe = posten.reduce((a, z) => a - z.betrag, 0);
  const text = `✓ EUSt ${(summe / 1000).toLocaleString("de-DE", { maximumFractionDigits: 1 })}k`;
  const w = 18 + text.length * 5.6;
  const top = y - 20;
  // Am ersten Tag (heute) läge die halbe Marke links außerhalb der Fläche → nicht über die Achse hinaus
  const links = Math.max(x - w / 2, 54);
  return (
    <g>
      <title>{posten.map((z) => `−${eur(-z.betrag)} ${z.name}`).join("\n") + "\n(bezahlt laut Konto)"}</title>
      <rect x={links} y={top} width={w} height={16} rx={8} fill={s.farbe} />
      <s.Icon x={links + 4} y={top + 3} width={10} height={10} color="#fff" strokeWidth={2.5} />
      <text x={links + 16} y={top + 11.5} fontSize={9.5} fontWeight={600} fill="#fff">
        {text}
      </text>
    </g>
  );
}

const MARKEN_REIHE = 22;
/** Oberkante einer Marken-Reihe; Reihe 0 liegt direkt über der Zeichenfläche (y = deren Oberkante). */
const markeOben = (y: number, reihe: number) => y - 28 - reihe * MARKEN_REIHE;
type Marke = { ev: Ereignis; text: string; breite: number; reihe: number; dx: number };

/**
 * Termin-Marken auf Reihen verteilen: jede in die unterste Reihe, in der sie keine andere berührt.
 * Reicht der Platz nicht (Handy, lange Zeiträume), bleiben nur die Symbole.
 */
function markenReihen(tage: Array<[string, Ereignis[]]>, index: Map<string, number>, plotBreite: number) {
  const verteile = (nurSymbol: boolean) => {
    const ende: number[] = [];
    const out = [...tage]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([datum, evs]) => {
        const mitte = (((index.get(datum) ?? 0) + 0.5) / Math.max(1, index.size)) * plotBreite;
        const posten = evs.map((ev): Marke => {
          const text = nurSymbol ? "" : `${ev.schaetzung ? "≈" : ""}${SYMBOLE[symbolTyp(ev)].kurz}`;
          const breite = nurSymbol ? 18 : 22 + text.length * 6;
          // Am Rand nach innen rücken, damit nichts abgeschnitten wird
          const links = Math.min(Math.max(mitte - breite / 2, 0), plotBreite - breite);
          let reihe = ende.findIndex((x) => x + 6 <= links);
          if (reihe < 0) reihe = ende.length;
          ende[reihe] = links + breite;
          return { ev, text, breite, reihe, dx: links - mitte };
        });
        return { datum, posten, reihe: Math.min(...posten.map((m) => m.reihe)), farbe: SYMBOLE[symbolTyp(evs[0])].farbe };
      });
    return { tage: out, reihen: ende.length };
  };
  const voll = verteile(false);
  return voll.reihen > 4 ? verteile(true) : voll;
}

/** Marken eines Tages über dem Diagramm: farbige Kapsel mit Symbol + Kürzel. */
function TerminMarken({ x, y, posten }: { x: number; y: number; posten: Marke[] }) {
  return (
    <g>
      {posten.map((m, i) => {
        const s = SYMBOLE[symbolTyp(m.ev)];
        const top = markeOben(y, m.reihe);
        const links = x + m.dx;
        return (
          <g key={i}>
            <title>{`${m.ev.label}: ${eur(Math.abs(m.ev.betrag))}`}</title>
            <rect x={links} y={top} width={m.breite} height={16} rx={8} fill="#fff" stroke={s.farbe} strokeWidth={1.2} />
            <s.Icon x={links + 4} y={top + 3} width={10} height={10} color={s.farbe} strokeWidth={2.5} />
            {m.text && (
              <text x={links + 16} y={top + 11.5} fontSize={9.5} fontWeight={600} fill={s.farbe}>
                {m.text}
              </text>
            )}
          </g>
        );
      })}
    </g>
  );
}

function Zeile({ l, r }: { l: string; r: string }) {
  return (
    <div className="flex justify-between text-sm py-0.5">
      <span className="text-neutral-700">{l}</span>
      <span className="tabular-nums">{r}</span>
    </div>
  );
}

function Feld({ label, value, onChange, step = 1, optional }: { label: string; value: number | null; onChange: (v: number | null) => void; step?: number; optional?: boolean }) {
  return (
    <label className="block">
      <span className="text-xs font-medium text-neutral-600">{label}</span>
      <input
        type="number"
        step={step}
        value={value ?? ""}
        placeholder={optional ? "automatisch" : undefined}
        onChange={(ev) => {
          const raw = ev.target.value.replace(",", ".");
          onChange(raw === "" ? null : Number(raw));
        }}
        className="mt-1 w-full rounded-lg border border-neutral-300 px-3 py-2 text-sm focus:ring-2 focus:ring-neutral-900 focus:outline-none"
      />
    </label>
  );
}

function Schalter({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex items-center gap-2 text-sm text-neutral-700 cursor-pointer">
      <input type="checkbox" checked={checked} onChange={(ev) => onChange(ev.target.checked)} className="h-4 w-4 rounded border-neutral-300" />
      {label}
    </label>
  );
}

/** "Ladenhüter-Sale Mehrumsatz 12.01." / "Sale: Mehrumsatz-Eingänge bis …" → "Ladenhüter-Sale". */
function aktionName(label: string) {
  return label.replace(/:? Mehrumsatz.*$/, "");
}

/** Anker einer Zeile in „Weitere Termine“; die Aktion ist dort eine Sammelzeile. */
function terminId(ev: Pick<Ereignis, "art" | "datum" | "label">) {
  return ev.art === "aktion" ? `termin-aktion-${aktionName(ev.label)}` : `termin-${ev.art}-${ev.datum}-${ev.label}`;
}

const ZIEL_TEXT: Partial<Record<Ereignis["art"], string>> = { lieferant: "Termin ändern", manuell: "Termin ändern", einzel: "In den Annahmen" };

/** Eingeblendete Zahlungen im sichtbaren Zeitraum: Summen je Art + Liste (bezahlt = Bank, geplant = Vorschau). */
function ZahlungsListe({ zeilen, zeigen, von, bis, onWaehlen }: { zeilen: ZahlZeile[]; zeigen: ZahlGruppe[]; von: string; bis: string; onWaehlen: (ev: Ereignis) => void }) {
  const summe = (g: ZahlGruppe, bezahlt: boolean) => {
    const z = zeilen.filter((x) => x.gruppe === g && x.bezahlt === bezahlt);
    return { betrag: -z.reduce((s, x) => s + x.betrag, 0), n: z.length };
  };
  return (
    <div className="mt-3 rounded-xl border border-neutral-200">
      <div className="grid gap-px overflow-hidden rounded-t-xl bg-neutral-200 sm:grid-cols-2 lg:grid-cols-4">
        {GRUPPEN.filter((g) => zeigen.includes(g.key)).map((g) => {
          const b = summe(g.key, true);
          const v = summe(g.key, false);
          return (
            <div key={g.key} className="bg-neutral-50 px-3 py-2 text-xs">
              <div className="flex items-center gap-1.5 font-semibold text-neutral-800">
                <TerminSymbol typ={g.typ} /> {g.name}
              </div>
              <div className="mt-1 flex justify-between text-neutral-500">
                <span>bezahlt ({b.n})</span>
                <span className="tabular-nums text-neutral-700">{eur(b.betrag)}</span>
              </div>
              <div className="flex justify-between text-neutral-500">
                <span>geplant ({v.n})</span>
                <span className="tabular-nums font-semibold text-neutral-900">{eur(v.betrag)}</span>
              </div>
            </div>
          );
        })}
      </div>
      <div className="px-3 pt-2 text-[11px] text-neutral-400">
        {deDate(von)} – {deDate(bis)} · mit den Pfeilen oben verschieben · bezahlt = laut Kontoumsätzen, geplant = Vorschau
      </div>
      {zeilen.length === 0 ? (
        <p className="px-3 py-3 text-sm text-neutral-400">Keine Zahlungen in diesem Zeitraum.</p>
      ) : (
        <div className="max-h-80 overflow-y-auto px-3 pb-2">
          <table className="w-full text-sm">
            <tbody>
              {zeilen.map((z, i) => {
                const typ = GRUPPEN.find((g) => g.key === z.gruppe)!.typ;
                return (
                  <tr key={i} className="border-b border-neutral-100 last:border-0">
                    <td className="py-1.5 pr-3 tabular-nums text-neutral-600 whitespace-nowrap">{deDate(z.datum)}</td>
                    <td className="py-1.5 pr-2 whitespace-nowrap">
                      <TerminSymbol typ={z.ev ? symbolTyp(z.ev) : typ} schaetzung={z.ev?.schaetzung} />
                    </td>
                    <td className="py-1.5 pr-3 text-neutral-800">
                      {z.ev ? (
                        <button onClick={() => onWaehlen(z.ev!)} className="text-left hover:underline">
                          {z.label}
                          {z.ev.verschoben && <span className="ml-1 text-xs font-medium text-amber-700">verschoben</span>}
                          <EtaPruefen ev={z.ev} />
                        </button>
                      ) : (
                        z.label
                      )}
                    </td>
                    <td className="py-1.5 pr-3 text-xs whitespace-nowrap">
                      {z.bezahlt ? <span className="text-emerald-700">bezahlt</span> : <span className="text-neutral-500">geplant</span>}
                    </td>
                    <td className={`py-1.5 text-right tabular-nums font-medium whitespace-nowrap ${z.betrag >= 0 ? "text-emerald-700" : z.bezahlt ? "text-neutral-500" : "text-neutral-900"}`}>
                      {z.betrag >= 0 ? "+" : "−"}{eur(Math.abs(z.betrag))}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

/** Geschätzter Tag: Einnahmen nach Wochentag, laufende Kosten im Ø. */
function TagesFluss({ f }: { f: TagesFlussTag }) {
  const kosten = f.abgaenge.reduce((s, a) => s + a.betrag, 0);
  return (
    <div className="space-y-0.5 border-t border-neutral-100 pt-1 text-neutral-600">
      <div className="text-[10px] font-semibold uppercase tracking-wide text-neutral-400">Laufend (geschätzt)</div>
      <div><span className="tabular-nums font-medium text-emerald-700">+{eur(f.einnahmen)}</span> Einnahmen{f.einnahmen < 1 ? " (Wochenende — Bank bucht nicht)" : f.korrektur ? " (normal)" : ""}</div>
      {!!f.korrektur && Math.abs(f.korrektur) >= 1 && (
        <div className="text-amber-800">
          <span className="tabular-nums font-medium">{f.korrektur < 0 ? "−" : "+"}{eur(Math.abs(f.korrektur))}</span> Flaute nach der Aktion
          <span className="text-neutral-500"> → Einnahmen netto {eur(f.einnahmen + f.korrektur)}</span>
        </div>
      )}
      {kosten < -1 && <div><span className="tabular-nums font-medium text-neutral-900">−{eur(-kosten)}</span> laufende Kosten (Ø Versand, Material, Software …)</div>}
    </div>
  );
}

/** Heute: nur was zusätzlich zum schon Gebuchten noch erwartet wird. */
function TagesRest({ h }: { h: HeuteAbgleich }) {
  const kosten = h.abgaengeRest.reduce((s, a) => s + a.betrag, 0);
  return (
    <div className="space-y-0.5 border-t border-neutral-100 pt-1 text-neutral-600">
      <div className="text-[10px] font-semibold uppercase tracking-wide text-neutral-400">Heute noch erwartet (geschätzt)</div>
      {h.eingaengeDurch
        ? <div>{h.einnahmenGebucht > 0 ? `Eingänge sind da (${eur(h.einnahmenGebucht)})` : "Heute keine Eingänge"} — keine weiteren geschätzt</div>
        : <div><span className="tabular-nums font-medium text-emerald-700">+{eur(h.einnahmenRest)}</span> Einnahmen</div>}
      {kosten < -1 && <div><span className="tabular-nums font-medium text-neutral-900">−{eur(-kosten)}</span> laufende Kosten (Ø)</div>}
    </div>
  );
}

/** Größte Buchungen eines vergangenen Tages. */
function TagesBuchungen({ tag }: { tag: DiagrammTag }) {
  if (!tag.buchungen?.length) return null;
  // Erster Vorschau-Tag (heute): diese Buchungen sind schon passiert und stecken im Startstand — nicht nochmal abgezogen
  const heute = tag.saldo !== undefined;
  return (
    <div className="space-y-0.5">
      {heute && <div className="pt-0.5 text-[10px] font-semibold uppercase tracking-wide text-neutral-400">Heute schon gebucht · im Kontostand enthalten</div>}
      {tag.buchungen.map((b, i) => (
        <div key={i} className="flex items-baseline justify-between gap-3 text-neutral-600">
          <span className="min-w-0 truncate">{b.name}</span>
          <span className={`shrink-0 tabular-nums font-medium ${b.betrag >= 0 ? "text-emerald-700" : "text-neutral-900"}`}>
            {b.betrag < 0 ? "−" : "+"}{eur(Math.abs(b.betrag))}
          </span>
        </div>
      ))}
      {!!tag.weitere && <div className="text-neutral-400">+ {tag.weitere} kleinere Buchungen</div>}
    </div>
  );
}

/** Festgehaltene Tagesliste im Diagramm; jeder Eintrag springt zu seiner Zeile auf der Seite. */
function TagPopup({
  datum,
  saldo,
  ereignisse,
  tag,
  schulden,
  kommendUsd = {},
  x,
  onSchliessen,
  onWaehlen,
  onEinzelDatum,
  onFixDatum,
  oben,
}: {
  /** Oberkante der Zeichenfläche — das Fenster verdeckt so die Termin-Marken nicht. */
  oben: number;
  datum: string;
  saldo: number;
  ereignisse: Ereignis[];
  tag: DiagrammTag;
  schulden: Schulden | null;
  /** Geplante Einzelzahlung auf einen anderen Tag legen (speichert sofort). */
  onEinzelDatum?: (index: number, datum: string) => void;
  /** Gehälter/Krankenkassen/Miete auf einen anderen Tag legen (speichert sofort). */
  onFixDatum?: (key: string, datum: string) => void;
  /** Ratenlieferanten: Ware in Produktion ohne Rechnung (USD) — noch nicht in den Schulden. */
  kommendUsd?: Record<string, number>;
  x: number;
  onSchliessen: () => void;
  onWaehlen: (ev: Ereignis) => void;
}) {
  const links = x > 340;
  return (
    <div
      onClick={(ev) => ev.stopPropagation()}
      style={{ top: oben, ...(links ? { right: `calc(100% - ${x - 8}px)` } : { left: `max(0px, min(${x + 8}px, 100% - 20rem))` }) }}
      className="absolute z-10 max-h-80 w-80 max-w-full cursor-default overflow-y-auto rounded-lg border border-neutral-300 bg-white p-2 text-xs shadow-lg"
    >
      <div className="flex items-center justify-between gap-2 px-1 pb-1">
        <span className="font-semibold text-neutral-900">{deDate(datum)}: {eur(saldo)}</span>
        <button onClick={onSchliessen} aria-label="Schließen" className="text-neutral-400 hover:text-neutral-900">
          <X size={14} />
        </button>
      </div>
      <div className="px-1">
        <TagesBuchungen tag={tag} />
        {tag.abgleich ? <TagesRest h={tag.abgleich} /> : tag.fluss && <TagesFluss f={tag.fluss} />}
        {!!tag.buchungen?.length && (
          <Link href="/finances/bank" className="mt-1 inline-block text-neutral-500 underline decoration-dotted underline-offset-2 hover:text-neutral-900">
            Alle Kontoumsätze
          </Link>
        )}
      </div>
      <div className="space-y-0.5">
        {!!tag.buchungen?.length && tag.saldo !== undefined && ereignisse.length > 0 && (
          <div className="px-1 pt-1 text-[10px] font-semibold uppercase tracking-wide text-neutral-400">Noch geplant · bis Tagesende abgezogen</div>
        )}
        {ereignisse.map((x2, i) =>
          (x2.art === "einzel" && x2.einzelIndex !== undefined && onEinzelDatum) || (x2.art === "fix" && x2.fixKey && onFixDatum) ? (
            <div key={i} className="flex w-full items-start gap-1.5 rounded-md px-1 py-1 text-left text-neutral-600">
              <TerminSymbol typ={symbolTyp(x2)} schaetzung={x2.schaetzung} />
              <span className="min-w-0 flex-1">
                <span className={`tabular-nums font-medium ${x2.betrag >= 0 ? "text-emerald-700" : "text-neutral-900"}`}>
                  {x2.betrag < 0 ? "−" : "+"}{eur(Math.abs(x2.betrag))}
                </span>{" "}
                {x2.label}
                {x2.verschoben && <span className="ml-1 font-medium text-amber-700">verschoben</span>}
                <span className="mt-1 flex items-center gap-1.5">
                  <span className="text-neutral-500">Datum:</span>
                  <input
                    type="date"
                    defaultValue={x2.datum}
                    onChange={(ev) => {
                      const v = ev.target.value;
                      if (/^\d{4}-\d{2}-\d{2}$/.test(v) && v !== x2.datum) {
                        if (x2.art === "fix") onFixDatum?.(x2.fixKey!, v);
                        else onEinzelDatum?.(x2.einzelIndex!, v);
                      }
                    }}
                    className="rounded border border-neutral-300 px-1 py-0.5 text-xs"
                    aria-label="Datum der Zahlung"
                  />
                  <button onClick={() => onWaehlen(x2)} className="text-neutral-500 underline decoration-dotted underline-offset-2 hover:text-neutral-900">
                    {x2.art === "fix" ? "zum Eintrag" : "in den Annahmen"}
                  </button>
                </span>
              </span>
            </div>
          ) : (
          <button
            key={i}
            onClick={() => onWaehlen(x2)}
            className="flex w-full items-start gap-1.5 rounded-md px-1 py-1 text-left text-neutral-600 hover:bg-neutral-100"
          >
            <TerminSymbol typ={symbolTyp(x2)} schaetzung={x2.schaetzung} />
            <span className="min-w-0 flex-1">
              <span className={`tabular-nums font-medium ${x2.betrag >= 0 ? "text-emerald-700" : "text-neutral-900"}`}>
                {x2.betrag < 0 ? "−" : "+"}{eur(Math.abs(x2.betrag))}
              </span>{" "}
              {x2.label}
              {x2.verschoben && <span className="ml-1 font-medium text-amber-700">verschoben</span>}
              <EtaPruefen ev={x2} />
            </span>
            <span className="inline-flex shrink-0 items-center whitespace-nowrap font-medium text-neutral-900">
              {ZIEL_TEXT[x2.art] ?? "Zum Eintrag"}
              <ChevronRight size={12} />
            </span>
          </button>
          ),
        )}
      </div>
      {schulden && (
        <div className="mt-1 border-t border-neutral-100 px-1 pt-1.5">
          <div className="flex justify-between font-semibold text-violet-800">
            <span>Danach noch offen</span>
            <span className="tabular-nums">{eur(schulden.summe)}</span>
          </div>
          <div className="flex justify-between text-neutral-600">
            <span>Amanda</span>
            <span className="tabular-nums">{eur(schulden.amanda)}</span>
          </div>
          {schulden.amandaProduktion > 0.5 && (
            <>
              <div className="flex justify-between text-neutral-400">
                <span>davon fällig (geliefert / versandbereit)</span>
                <span className="tabular-nums">{eur(schulden.amanda - schulden.amandaProduktion)}</span>
              </div>
              <div className="flex justify-between text-neutral-400">
                <span>davon in Produktion (erst bei Versand)</span>
                <span className="tabular-nums">{eur(schulden.amandaProduktion)}</span>
              </div>
            </>
          )}
          <div className="flex justify-between text-neutral-600">
            <span>Ebru / Raten</span>
            <span className="tabular-nums">{eur(schulden.raten)}</span>
          </div>
          {schulden.ratenGeschaetzt > 0.5 && (
            <div className="flex justify-between text-neutral-400">
              <span>davon ≈ Ware in Produktion (noch ohne Rechnung)</span>
              <span className="tabular-nums">{eur(schulden.ratenGeschaetzt)}</span>
            </div>
          )}
          {Object.entries(kommendUsd).filter(([, v]) => v > 0).map(([l, v]) => (
            <div key={l} className="text-neutral-400">
              noch ohne Rechnung: {l.split(" ")[0]}-Ware in Produktion ≈ {usd(v)}
            </div>
          ))}
          {schulden.einfuhr > 0.5 && (
            <div className="flex justify-between text-neutral-400">
              <span>dazu Einfuhrabgaben (geschätzt)</span>
              <span className="tabular-nums">{eur(schulden.einfuhr)}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function Card({ title, accent, children }: { title: string; accent: string; children: React.ReactNode }) {
  return (
    <div className={`bg-white rounded-2xl border border-neutral-200 shadow-sm overflow-hidden border-l-4 ${accent}`}>
      <div className="px-4 md:px-6 py-3 bg-neutral-50 border-b border-neutral-200">
        <h2 className="text-sm font-semibold text-neutral-900 uppercase tracking-wide">{title}</h2>
      </div>
      <div className="px-4 md:px-6 py-4">{children}</div>
    </div>
  );
}

function Th({ children, right }: { children: React.ReactNode; right?: boolean }) {
  return <th className={`py-2 pr-2 text-xs font-medium text-neutral-500 uppercase tracking-wide ${right ? "text-right" : "text-left"}`}>{children}</th>;
}
