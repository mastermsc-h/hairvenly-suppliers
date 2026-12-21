"use client";

import { Fragment, useEffect, useMemo, useState, useTransition } from "react";
import { t, type Locale } from "@/lib/i18n";
import { AlertTriangle, Check, ChevronDown, ChevronLeft, ChevronRight, Loader2, Pencil, Plus, RefreshCw, Trash2, Users } from "lucide-react";
import type { EustMonat, FinanzInput, FinanzMitarbeiter, FinanzMonatsdaten, MitarbeiterGehaltsVerlauf, SalonUmsatzMonat, ShopifyUmsatzMonat, SteuerArt, SteuerPosten } from "@/lib/types";
import { aktualisiereShopifyUmsatz, fetchEustJahr, fetchUstJahr, fetchFinanzJahr, fetchSalonUmsatzJahr, fetchShopifyUmsatzJahr, saveFinanzMonat } from "@/lib/actions/finanzen";
import { fetchSteuerPosten, upsertSteuerIst } from "@/lib/actions/steuer";
import { compute, gewinnStand, safeDiv, schaetzeOffeneMonate, taxChain, vorjahrText } from "@/lib/finanzen/steuerrechnung";
import type { UstMonat } from "@/lib/steuer/ust-monate";

/** Status-Text des einheitlichen USt-Stands (wie UST_STATUS_TEXT, hier ohne Server-Import). */
const UST_STAND_TEXT: Record<UstMonat["stand"]["status"], string> = {
  bezahlt: "bezahlt laut Konto",
  erstattet: "erstattet laut Konto",
  gemeldet: "gemeldet (Steuerberater)",
  berechnet: "berechnet — noch nicht gemeldet",
  laufend: "bisher — Monat läuft noch",
};

// Gespeichert wird Netto; eingegeben wird (wie im Sheet) der Brutto-Rechnungsbetrag.
function fromBrutto(label: string, brutto: number, ustRate: number) {
  return { label, netto: brutto / (1 + ustRate / 100), ustRate };
}

// ---- Standardwerte für neue Monate (bisherige Demo-Werte als Startpunkt) ----
const DEFAULTS: FinanzInput = {
  salonBrutto: 58_000,
  salonMaterialRate: 30,
  shopBrutto: 182_000,
  shopMaterialRate: 60,
  shopFeeRate: 4,
  ustRate: 19,
  // Mitarbeiter kommen aus dem Mitarbeiter-Bereich (staff_members/staff_salary_changes),
  // nicht aus dem Code — echte Gehälter gehören nicht ins Client-Bundle.
  employees: [],
  agRate: 25,
  shopifyPlan: 105,
  shopifyPos: 79,
  shopifyApps: 80,
  shippingCount: 900,
  shippingPrice: 3.9,
  otherExpenses: [
    fromBrutto("Marketing", 3_500, 0),
    fromBrutto("Miete", 3_500, 19),
    fromBrutto("SWB (Strom)", 550, 0),
    fromBrutto("Amazon Bestellungen", 1_000, 19),
    fromBrutto("Steuerberater", 1_200, 19),
    fromBrutto("Extra Material", 1_700, 19),
    fromBrutto("Handyverträge", 150, 19),
    fromBrutto("Lagerkosten", 180, 19),
    fromBrutto("Wasserspender, Cafe etc.", 250, 19),
    fromBrutto("Obstkorb", 120, 7),
    // Versicherungsbeiträge sind umsatzsteuerfrei (§ 4 Nr. 10 UStG); die enthaltene
    // Versicherungsteuer ist keine abziehbare Vorsteuer.
    fromBrutto("Versicherungen Arag + VHV", 250, 0),
  ],
  gewstHebesatz: 460,
  gewstFreibetrag: 24_500,
};

// ---- Helper ----
function fmt(n: number) {
  return n.toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " €";
}
function pct(n: number) {
  return (n * 100).toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + "%";
}
const LOCALE_TAG: Record<Locale, string> = { de: "de-DE", en: "en-US", tr: "tr-TR" };
function monthName(locale: Locale, monat: number) {
  return new Date(2000, monat - 1, 1).toLocaleDateString(LOCALE_TAG[locale], { month: "long" });
}

const keyOf = (jahr: number, monat: number) => `${jahr}-${monat}`;
const ymOf = (jahr: number, monat: number) => `${jahr}-${String(monat).padStart(2, "0")}`;

type Props = {
  locale: Locale;
  initialJahr: number;
  initialMonat: number;
  initialRows: FinanzMonatsdaten[];
  initialSteuerPosten: SteuerPosten[];
  initialShopify: ShopifyUmsatzMonat[];
  initialSalon: SalonUmsatzMonat[];
  staffEmployees: FinanzMitarbeiter[];
  staffVerlauf?: MitarbeiterGehaltsVerlauf[];
  /** Echte EUSt je Monat; null = nicht geladen → angenommene Vorsteuer auf Ware. */
  initialEust?: EustMonat[] | null;
  /** Einheitlicher USt-Stand je Monat (ladeUstMonate). Fehlt er, gilt die Rechnung des Monatsrechners. */
  initialUst?: UstMonat[] | null;
  /** Exakte Personalkosten je Monat „YYYY-MM“ aus importierten Lohnabrechnungen (Vorbefüllung + Hochrechnung). */
  lohnKosten?: Record<string, FinanzMitarbeiter[]>;
  /** Umsatz der Vorjahresmonate (Hochrechnung offener Monate); leer → Ø. */
  vorjahrUmsatz?: Array<{ monat: number; shopBrutto: number | null; salonBrutto: number | null }>;
};

export default function FinanceOverview({ locale, initialJahr, initialMonat, initialRows, initialSteuerPosten, initialShopify, initialSalon, staffEmployees, staffVerlauf = [], initialEust = null, initialUst = null, vorjahrUmsatz = [], lohnKosten = {} }: Props) {
  const [personalOffen, setPersonalOffen] = useState(false);
  const [jahr, setJahr] = useState(initialJahr);
  const [monat, setMonat] = useState(initialMonat);
  const [view, setView] = useState<"month" | "year">("month");
  const [saved, setSaved] = useState<Record<string, FinanzInput>>(() =>
    Object.fromEntries(initialRows.map((r) => [keyOf(r.jahr, r.monat), r.daten]))
  );
  const [loadedYears, setLoadedYears] = useState<number[]>([initialJahr]);
  const [steuerPosten, setSteuerPosten] = useState<Record<number, SteuerPosten[]>>({
    [initialJahr]: initialSteuerPosten,
  });
  // Shop-Umsatz je Monat direkt aus Shopify (Schlüssel YYYY-MM)
  const [shopify, setShopify] = useState<Record<string, ShopifyUmsatzMonat>>(() =>
    Object.fromEntries(initialShopify.map((u) => [u.monat, u]))
  );
  // Salon-Umsatz je Monat aus dem Treatwell-Konto (Schlüssel YYYY-MM)
  // Echte EUSt je Jahr → Monat. Fehlt ein Jahr, rechnet es mit der angenommenen Vorsteuer auf Ware.
  const [eust, setEust] = useState<Record<number, Record<string, EustMonat>>>(() =>
    initialEust ? { [initialJahr]: Object.fromEntries(initialEust.map((e) => [e.monat, e])) } : {}
  );
  // Einheitlicher USt-Stand je Jahr → Monat (YYYY-MM): ersetzt die Zahllast des Rechners, damit diese
  // Seite dieselben USt-Beträge zeigt wie Startseite, Vorauszahlungen und Liquidität.
  const [ustStand, setUstStand] = useState<Record<number, Record<string, UstMonat>>>(() =>
    initialUst ? { [initialJahr]: Object.fromEntries(initialUst.map((u) => [u.monat, u])) } : {}
  );
  const ustFuer = (j: number, m: number): UstMonat | undefined => ustStand[j]?.[`${j}-${String(m).padStart(2, "0")}`];
  /** Rechnerergebnis mit der einheitlichen USt-Zahllast; ustRechner = eigene Schätzung des Rechners. */
  const mitUst = (j: number, m: number, calc: ReturnType<typeof compute>) => {
    const u = ustFuer(j, m);
    return u ? { ...calc, ustRechner: calc.ustZahllast, ustZahllast: u.stand.betrag } : { ...calc, ustRechner: calc.ustZahllast };
  };
  const [salon, setSalon] = useState<Record<string, SalonUmsatzMonat>>(() =>
    Object.fromEntries(initialSalon.map((u) => [u.monat, u]))
  );
  const [shopifyLaedt, setShopifyLaedt] = useState(false);
  const [shopifyFehler, setShopifyFehler] = useState<string | null>(null);
  const [edits, setEdits] = useState<Record<string, FinanzInput>>({});
  const [saving, setSaving] = useState(false);
  const [savedFlash, setSavedFlash] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [yearLoading, startYearLoad] = useTransition();

  const dirtyCount = Object.keys(edits).length;

  // Ungespeicherte Änderungen nicht stillschweigend verlieren
  useEffect(() => {
    if (dirtyCount === 0) return;
    const handler = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [dirtyCount]);

  function changeYear(next: number) {
    setJahr(next);
    if (!loadedYears.includes(next)) {
      startYearLoad(async () => {
        const [rows, posten, umsatz, salonJahr, eustJahr, ustJahr] = await Promise.all([
          fetchFinanzJahr(next),
          fetchSteuerPosten(next),
          fetchShopifyUmsatzJahr(next),
          fetchSalonUmsatzJahr(next),
          fetchEustJahr(next).catch(() => null),
          fetchUstJahr(next).catch(() => null),
        ]);
        if (ustJahr) setUstStand((prev) => ({ ...prev, [next]: Object.fromEntries(ustJahr.map((u) => [u.monat, u])) }));
        if (eustJahr) setEust((prev) => ({ ...prev, [next]: Object.fromEntries(eustJahr.map((e) => [e.monat, e])) }));
        setShopify((prev) => ({ ...prev, ...Object.fromEntries(umsatz.map((u) => [u.monat, u])) }));
        setSalon((prev) => ({ ...prev, ...Object.fromEntries(salonJahr.map((u) => [u.monat, u])) }));
        setSaved((prev) => ({
          ...prev,
          ...Object.fromEntries(rows.map((r) => [keyOf(r.jahr, r.monat), r.daten])),
        }));
        setSteuerPosten((prev) => ({ ...prev, [next]: posten }));
        setLoadedYears((prev) => [...prev, next]);
      });
    }
  }

  // Shop-Umsatz kommt aus Shopify (nach Erstattungen), Salon-Umsatz aus dem Treatwell-Konto —
  // außer er wurde bewusst von Hand eingetragen
  function mitShopify<T extends FinanzInput | null>(j: number, m: number, input: T): T {
    if (!input) return input;
    const u = shopify[ymOf(j, m)];
    const sa = salon[ymOf(j, m)];
    let out = input;
    if (!input.shopManuell && u) out = { ...out, shopBrutto: u.netto };
    if (!input.salonManuell && sa) out = { ...out, salonBrutto: sa.brutto };
    // Echte EUSt des Monats (0 = in dem Monat keine Einfuhr). Jahr nicht geladen → Annahme bleibt.
    const ej = eust[j];
    if (ej) out = { ...out, eustKonto: ej[ymOf(j, m)]?.eust ?? 0 };
    else if (out.eustKonto !== undefined) out = { ...out, eustKonto: undefined };
    return out;
  }

  // Effektive Eingaben eines Monats: lokale Edits > gespeichert > nichts
  const effective = (j: number, m: number): FinanzInput | null =>
    mitShopify(j, m, edits[keyOf(j, m)] ?? saved[keyOf(j, m)] ?? null);

  // Vorbefüllung für einen leeren Monat: letzter erfasster Monat davor, sonst Vorjahres-Dezember,
  // sonst Defaults mit den aktuellen Gehältern aus dem Mitarbeiter-Bereich
  function prefillFor(j: number, m: number): FinanzInput {
    // Liegt die Lohnabrechnung des Monats vor, gelten ihre exakten Personalkosten (wie Steuerkasse/Mitarbeiter)
    const lohn = lohnKosten[`${j}-${String(m).padStart(2, "0")}`];
    const mitLohn = (x: FinanzInput): FinanzInput => (lohn ? { ...x, employees: lohn, agRate: 0 } : x);
    for (let p = m - 1; p >= 1; p--) {
      const hit = effective(j, p);
      if (hit) return mitLohn(hit);
    }
    return mitLohn(effective(j - 1, 12) ?? { ...DEFAULTS, employees: staffEmployees });
  }

  const k = keyOf(jahr, monat);
  const isSaved = k in saved && !(k in edits);
  const isEdited = k in edits;
  const current: FinanzInput = mitShopify(jahr, monat, edits[k] ?? saved[k] ?? prefillFor(jahr, monat));
  const shopifyMonat = shopify[ymOf(jahr, monat)] ?? null;
  const shopAusShopify = !!shopifyMonat && !current.shopManuell;
  const salonMonat = salon[ymOf(jahr, monat)] ?? null;
  const salonAusKonto = !!salonMonat && !current.salonManuell;
  const eustMonat = eust[jahr]?.[ymOf(jahr, monat)] ?? null;
  const isPrefilled = !isSaved && !isEdited;

  const ustAkt = ustFuer(jahr, monat);
  const c = useMemo(() => mitUst(jahr, monat, compute(current, jahr)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [current, jahr, monat, ustStand]);

  function update(patch: Partial<FinanzInput>) {
    setEdits((prev) => ({ ...prev, [k]: { ...current, ...patch } }));
    setSavedFlash(false);
  }

  async function shopifyAktualisieren() {
    setShopifyLaedt(true);
    setShopifyFehler(null);
    const res = await aktualisiereShopifyUmsatz(jahr, monat);
    if (res.ok) setShopify((prev) => ({ ...prev, [res.umsatz.monat]: res.umsatz }));
    else setShopifyFehler(res.error);
    setShopifyLaedt(false);
  }

  async function handleSave() {
    setSaving(true);
    setSaveError(null);
    // Edits speichern; wenn keine da sind, den aktuell angezeigten (vorbefüllten) Monat anlegen
    const toSave: Array<[string, FinanzInput]> =
      dirtyCount > 0 ? Object.entries(edits) : [[k, current]];
    for (const [kk, input] of toSave) {
      const [j, m] = kk.split("-").map(Number);
      const res = await saveFinanzMonat(j, m, input);
      if (!res.ok) {
        setSaveError(res.error ?? "Fehler");
        setSaving(false);
        return;
      }
      setSaved((prev) => ({ ...prev, [kk]: input }));
      setEdits((prev) => {
        const next = { ...prev };
        delete next[kk];
        return next;
      });
    }
    setSaving(false);
    setSavedFlash(true);
  }

  // ---- Jahresansicht: echte Summen über erfasste Monate ----
  const yearMonths = useMemo(
    () =>
      Array.from({ length: 12 }, (_, i) => {
        const m = i + 1;
        const input = effective(jahr, m);
        return { monat: m, input, calc: input ? mitUst(jahr, m, compute(input, jahr)) : null };
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [jahr, saved, edits, shopify, salon, eust, ustStand]
  );
  // Jahressummen = nur ABGESCHLOSSENE Monate (gewinnStand) — dieselbe Zahl wie Steuerkasse, Startseite,
  // Steuertipps und Hi. Ein schon erfasster laufender Monat steht in der Tabelle, zählt aber erst danach.
  const aktMonatJahr = jahr === initialJahr ? initialMonat : jahr < initialJahr ? null : 0;
  // Offene Monate aus dem Umsatz des Vorjahresmonats (gleiche Rechnung wie Steuerkasse) — nur fürs laufende Jahr
  const offenSchaetzung =
    jahr === initialJahr && aktMonatJahr
      ? schaetzeOffeneMonate(yearMonths.filter((r) => r.input && r.monat < aktMonatJahr).map((r) => ({ monat: r.monat, input: r.input! })), vorjahrUmsatz, jahr, lohnKosten)
      : [];
  const gStand = gewinnStand(
    yearMonths.filter((r) => r.calc).map((r) => ({ monat: r.monat, gewinn: r.calc!.gewinnVorSteuern })),
    aktMonatJahr,
    offenSchaetzung,
  );
  const hochVorjahr = vorjahrText(gStand.offen, jahr);
  const istFertig = (m: number) => aktMonatJahr === null || m < aktMonatJahr;
  const recorded = yearMonths.filter((r) => r.calc && istFertig(r.monat));
  const yrNetto = recorded.reduce((s, r) => s + r.calc!.totalNetto, 0);
  const yrAusgaben = recorded.reduce((s, r) => s + r.calc!.totalExpensesNetto, 0);
  const yrUst = recorded.reduce((s, r) => s + r.calc!.ustZahllast, 0);
  const yrGewinn = recorded.reduce((s, r) => s + r.calc!.gewinnVorSteuern, 0);
  const lastRecorded = recorded.length ? recorded[recorded.length - 1].input! : DEFAULTS;
  const yrTax = taxChain(yrGewinn, lastRecorded.gewstHebesatz, lastRecorded.gewstFreibetrag, jahr);
  const yrNettoGewinn = yrGewinn - yrTax.steuerGesamt;

  // ---- Monatsansicht: neben dem Monat steht "kumuliert" = echte Summe Jan bis zum Monat (kein ×12) ----
  // Der angezeigte Monat zählt mit seinen aktuellen Werten (auch vorbefüllt oder ungespeichert).
  const jahrMonate = yearMonths
    .map((r) => (r.monat === monat ? { monat, input: current, calc: c } : r))
    .filter((r) => r.calc);
  const jahrGewinn = jahrMonate.reduce((s, r) => s + r.calc!.gewinnVorSteuern, 0);
  // Jahressteuer auf den Gewinn ALLER erfassten Monate → daraus der effektive Steuersatz des Jahres.
  // Monat und Kumuliert tragen je ihren Anteil (Gewinn × Satz); zusammen ergibt das genau die Jahressteuer.
  const jahrTax = taxChain(jahrGewinn, current.gewstHebesatz, current.gewstFreibetrag, jahr);
  const jahrSatz = (betrag: number) => safeDiv(betrag, jahrGewinn > 0 ? jahrGewinn : 0);
  const satz = { est: jahrSatz(jahrTax.estGesamt), gewst: jahrSatz(jahrTax.gewstJahr), gesamt: jahrSatz(jahrTax.steuerGesamt) };
  const jsMonate = jahrMonate.filter((r) => r.monat <= monat);
  const jsSumme = (f: (x: ReturnType<typeof mitUst>) => number) => jsMonate.reduce((s, r) => s + f(r.calc!), 0);
  const js = {
    netto: jsSumme((x) => x.totalNetto),
    ausgaben: jsSumme((x) => x.totalExpensesNetto),
    ust: jsSumme((x) => x.ustZahllast),
    gewinn: jsSumme((x) => x.gewinnVorSteuern),
  };
  const anteilVon = (gewinn: number) => ({
    est: gewinn * satz.est,
    gewst: gewinn * satz.gewst,
    steuer: gewinn * satz.gesamt,
    nettoGewinn: gewinn * (1 - satz.gesamt),
  });
  const anteil = anteilVon(c.gewinnVorSteuern);
  const kum = anteilVon(js.gewinn);
  const kurzMonat = (m: number) => new Date(2000, m - 1, 1).toLocaleDateString(LOCALE_TAG[locale], { month: "short" }).replace(".", "");
  const labelFuer = (liste: typeof jsMonate) => {
    if (!liste.length) return "";
    if (liste.length === 1) return kurzMonat(liste[0].monat);
    const luecken = liste[liste.length - 1].monat - liste[0].monat + 1 !== liste.length;
    return `${kurzMonat(liste[0].monat)}–${kurzMonat(liste[liste.length - 1].monat)}${luecken ? ` · ${liste.length} Monate` : ""}`;
  };
  const jahrLabel = labelFuer(jahrMonate);
  const jsLabel = labelFuer(jsMonate);
  const jahrKopf = `${jsLabel} ${jahr} kumuliert`;

  // Finanzamt-Ist des Jahres (aus dem Steuer-Ledger): Zahlungen minus Erstattungen.
  // Lohnsteuer und EUSt laufen separat: die Lohnsteuer steckt im Bruttolohn (Personalkosten),
  // die EUSt im Material-Brutto (wird über die USt-VA als Vorsteuer verrechnet). Im Vergleich
  // mit der berechneten Steuerlast würden beide eine falsche Abweichung erzeugen.
  const jahrPosten = steuerPosten[jahr] ?? [];
  const signedIst = (p: SteuerPosten) => (p.richtung === "erstattung" ? -1 : 1) * (Number(p.ist_betrag) || 0);
  const istJahr = jahrPosten
    .filter((p) => p.art !== "lst_anmeldung" && p.art !== "eust")
    .reduce((s, p) => s + signedIst(p), 0);
  const lstJahr = jahrPosten.filter((p) => p.art === "lst_anmeldung").reduce((s, p) => s + signedIst(p), 0);
  const eustJahr = jahrPosten.filter((p) => p.art === "eust").reduce((s, p) => s + signedIst(p), 0);
  // ESt-/GewSt-Vorauszahlungen, die bis Ende des angezeigten Monats bezahlt (bzw. fällig) waren
  const monatsEnde = `${jahr}-${String(monat).padStart(2, "0")}-31`;
  const vzBis = (art: "est" | "gewst") =>
    jahrPosten
      .filter((p) => (p.art === `${art}_vz` || p.art === `${art}_nachzahlung`) && (p.bezahlt_am ?? p.faellig_am ?? "9999") <= monatsEnde)
      .reduce((s, p) => s + signedIst(p), 0);
  const vzBisMonat = { est: vzBis("est"), gewst: vzBis("gewst") };

  function updatePosten(j: number, p: SteuerPosten) {
    setSteuerPosten((prev) => {
      const list = prev[j] ?? [];
      const exists = list.some((x) => x.id === p.id);
      return { ...prev, [j]: exists ? list.map((x) => (x.id === p.id ? p : x)) : [...list, p] };
    });
  }

  const inputCls =
    "rounded-lg border border-neutral-300 px-2 py-1 text-sm text-right tabular-nums focus:ring-2 focus:ring-neutral-900 focus:outline-none bg-white";

  return (
    <div className="p-4 md:p-8 max-w-5xl mx-auto space-y-6">
      {/* Header + Steuerung */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold text-neutral-900">{t(locale, "finance.title")}</h1>
          <p className="text-sm text-neutral-500 mt-1">
            {view === "month" ? `${monthName(locale, monat)} ${jahr}` : jahr} — Bremen (Einzelunternehmen)
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {/* Jahr */}
          <div className="flex items-center rounded-lg border border-neutral-300 bg-white">
            <button onClick={() => changeYear(jahr - 1)} className="px-2 py-1.5 text-neutral-500 hover:text-neutral-900" aria-label="prev">
              <ChevronLeft size={16} />
            </button>
            <span className="px-1 text-sm font-semibold tabular-nums">
              {yearLoading ? <Loader2 size={14} className="animate-spin inline" /> : jahr}
            </span>
            <button onClick={() => changeYear(jahr + 1)} className="px-2 py-1.5 text-neutral-500 hover:text-neutral-900" aria-label="next">
              <ChevronRight size={16} />
            </button>
          </div>
          {/* Monat */}
          {view === "month" && (
            <select
              value={monat}
              onChange={(e) => setMonat(Number(e.target.value))}
              className="rounded-lg border border-neutral-300 px-3 py-1.5 text-sm bg-white focus:ring-2 focus:ring-neutral-900 focus:outline-none"
            >
              {Array.from({ length: 12 }, (_, i) => i + 1).map((m) => {
                const kk = keyOf(jahr, m);
                const marker = kk in edits ? " ✎" : kk in saved ? " ●" : "";
                return (
                  <option key={m} value={m}>
                    {monthName(locale, m)}{marker}
                  </option>
                );
              })}
            </select>
          )}
          {/* Ansicht */}
          <div className="flex rounded-lg border border-neutral-300 overflow-hidden text-sm">
            <button
              onClick={() => setView("month")}
              className={`px-3 py-1.5 ${view === "month" ? "bg-neutral-900 text-white" : "bg-white text-neutral-600"}`}
            >
              {t(locale, "finance.month")}
            </button>
            <button
              onClick={() => setView("year")}
              className={`px-3 py-1.5 ${view === "year" ? "bg-neutral-900 text-white" : "bg-white text-neutral-600"}`}
            >
              {t(locale, "finance.year")}
            </button>
          </div>
          {/* Speichern */}
          <button
            onClick={handleSave}
            disabled={saving}
            className="flex items-center gap-1.5 bg-neutral-900 text-white font-medium rounded-lg px-4 py-1.5 text-sm disabled:opacity-50"
          >
            {saving ? <Loader2 size={14} className="animate-spin" /> : savedFlash && dirtyCount === 0 ? <Check size={14} /> : null}
            {saving
              ? t(locale, "finance.saving")
              : dirtyCount > 1
                ? `${t(locale, "finance.save")} (${dirtyCount})`
                : t(locale, "finance.save")}
          </button>
        </div>
      </div>

      {/* Status */}
      {saveError && (
        <div className="bg-red-50 text-red-700 text-xs rounded-lg px-3 py-2 border border-red-200">{saveError}</div>
      )}
      {view === "month" && isPrefilled && (
        <div className="flex items-start gap-2 bg-amber-50 text-amber-800 text-xs rounded-lg px-3 py-2 border border-amber-200">
          <AlertTriangle size={14} className="shrink-0 mt-0.5" />
          {t(locale, "finance.month.prefilled")}
        </div>
      )}
      {view === "month" && isEdited && (
        <div className="bg-amber-50 text-amber-800 text-xs rounded-lg px-3 py-2 border border-amber-200">
          ✎ {t(locale, "finance.unsaved")}
        </div>
      )}

      {view === "year" ? (
        <YearView
          locale={locale}
          jahr={jahr}
          months={yearMonths}
          sums={{ yrNetto, yrAusgaben, yrUst, yrGewinn, yrNettoGewinn }}
          hochrechnung={gStand.hochrechnung !== null && gStand.abgeschlossen < 12 ? gStand.hochrechnung : null}
          hochVorjahr={hochVorjahr}
          laufendMonat={gStand.laufend?.monat ?? null}
          istJahr={istJahr}
          lstJahr={lstJahr}
          eustJahr={eustJahr}
          tax={yrTax}
          posten={jahrPosten}
          hebesatz={lastRecorded.gewstHebesatz}
          freibetrag={lastRecorded.gewstFreibetrag}
          recordedCount={recorded.length}
          onOpenMonth={(m) => {
            setMonat(m);
            setView("month");
          }}
        />
      ) : (
        <div key={k} className="space-y-6">
          {/* EINNAHMEN */}
          <SectionCard title={t(locale, "finance.revenue")} color="blue">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-neutral-200">
                  <Th>{""}</Th>
                  <Th right>{t(locale, "finance.revenue.brutto")}</Th>
                  <Th right>{t(locale, "finance.revenue.netto")}</Th>
                  <Th right>{t(locale, "finance.revenue.ust")}</Th>
                </tr>
              </thead>
              <tbody>
                <tr className="border-b border-neutral-100">
                  <td className="py-1.5 text-neutral-700">{t(locale, "finance.revenue.salon")}</td>
                  <td className="py-1.5 text-right">
                    {salonAusKonto ? (
                      <span
                        className="inline-block w-28 rounded-lg border border-emerald-200 bg-emerald-50 px-2 py-1 text-sm text-right tabular-nums text-emerald-900"
                        title="Automatisch aus dem Treatwell-Konto (alle Salon-Eingänge)"
                      >
                        {current.salonBrutto.toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </span>
                    ) : (
                      <NumField value={current.salonBrutto} onCommit={(v) => update({ salonBrutto: v })} className={`${inputCls} w-28`} />
                    )}
                  </td>
                  <td className="py-1.5 text-right tabular-nums">{fmt(c.salonNetto)}</td>
                  <td className="py-1.5 text-right tabular-nums">{fmt(c.salonUst)}</td>
                </tr>
                {salonMonat && (
                  <tr className="border-b border-neutral-100">
                    <td colSpan={4} className="pb-2">
                      <SalonHinweis
                        umsatz={salonMonat}
                        aktiv={salonAusKonto}
                        laufend={ymOf(jahr, monat) === ymOf(new Date().getFullYear(), new Date().getMonth() + 1)}
                        onManuell={() => update({ salonManuell: true })}
                        onKonto={() => update({ salonManuell: false, salonBrutto: salonMonat.brutto })}
                      />
                    </td>
                  </tr>
                )}
                <tr className={shopifyMonat ? "" : "border-b border-neutral-100"}>
                  <td className="py-1.5 text-neutral-700">{t(locale, "finance.revenue.shop")}</td>
                  <td className="py-1.5 text-right">
                    {shopAusShopify ? (
                      <span
                        className="inline-block w-28 rounded-lg border border-emerald-200 bg-emerald-50 px-2 py-1 text-sm text-right tabular-nums text-emerald-900"
                        title="Automatisch aus Shopify (nach Erstattungen)"
                      >
                        {current.shopBrutto.toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </span>
                    ) : (
                      <NumField value={current.shopBrutto} onCommit={(v) => update({ shopBrutto: v })} className={`${inputCls} w-28`} />
                    )}
                  </td>
                  <td className="py-1.5 text-right tabular-nums">{fmt(c.shopNetto)}</td>
                  <td className="py-1.5 text-right tabular-nums">{fmt(c.shopUst)}</td>
                </tr>
                {shopifyMonat && (
                  <tr className="border-b border-neutral-100">
                    <td colSpan={4} className="pb-2">
                      <ShopifyHinweis
                        umsatz={shopifyMonat}
                        aktiv={shopAusShopify}
                        laufend={ymOf(jahr, monat) === ymOf(new Date().getFullYear(), new Date().getMonth() + 1)}
                        laedt={shopifyLaedt}
                        fehler={shopifyFehler}
                        onAktualisieren={shopifyAktualisieren}
                        onManuell={() => update({ shopManuell: true })}
                        onShopify={() => update({ shopManuell: false, shopBrutto: shopifyMonat.netto })}
                      />
                    </td>
                  </tr>
                )}
                <tr className="bg-green-50 font-semibold text-green-800">
                  <td className="py-2">{t(locale, "finance.revenue.total")}</td>
                  <td className="py-2 text-right tabular-nums">{fmt(c.totalBrutto)}</td>
                  <td className="py-2 text-right tabular-nums">{fmt(c.totalNetto)}</td>
                  <td className="py-2 text-right tabular-nums">{fmt(c.totalUstEinnahmen)}</td>
                </tr>
              </tbody>
            </table>
          </SectionCard>

          {/* AUSGABEN */}
          <SectionCard title={t(locale, "finance.expenses")} color="orange">
            {/* A. Personalkosten */}
            <SubSection
              title={t(locale, "finance.expenses.personnel")}
              right={
                <span className="flex items-center gap-3">
                  {staffEmployees.length > 0 && (
                    <button
                      onClick={() => update({ employees: staffEmployees })}
                      className="flex items-center gap-1 text-xs font-medium text-neutral-600 hover:text-neutral-900 border border-neutral-300 rounded-lg px-2 py-1 bg-white"
                      title={`Aktuelle Gehälter aller aktiven Mitarbeiter aus dem Mitarbeiter-Bereich übernehmen (${staffEmployees.length})`}
                    >
                      <Users size={13} /> Aus Mitarbeiter-Bereich übernehmen
                    </button>
                  )}
                  <span className="flex items-center gap-1 text-xs text-neutral-500">
                    {t(locale, "finance.expenses.personnel.ag2")}
                    <NumField value={current.agRate} onCommit={(v) => update({ agRate: v })} className={`${inputCls} w-14`} />%
                  </span>
                </span>
              }
            >
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-neutral-200">
                    <Th>{t(locale, "finance.expenses.personnel.employee")}</Th>
                    <Th right>{t(locale, "finance.expenses.personnel.brutto")}</Th>
                    <Th right>{`${t(locale, "finance.expenses.personnel.ag2")} (${current.agRate}%)`}</Th>
                    <Th right>{t(locale, "finance.expenses.personnel.total")}</Th>
                    <Th right>{""}</Th>
                  </tr>
                </thead>
                <tbody>
                  {c.personnelRows.map((r, i) => (
                    <tr key={i} className="border-b border-neutral-100">
                      <td className="py-1.5">
                        <input
                          type="text"
                          value={r.name}
                          onChange={(e) => {
                            const employees = current.employees.map((emp, j) => (j === i ? { ...emp, name: e.target.value } : emp));
                            update({ employees });
                          }}
                          className="rounded-lg border border-neutral-300 px-2 py-1 text-sm w-full max-w-[180px] focus:ring-2 focus:ring-neutral-900 focus:outline-none bg-white"
                        />
                      </td>
                      <td className="py-1.5 text-right">
                        <NumField
                          value={r.brutto}
                          onCommit={(v) => {
                            const employees = current.employees.map((emp, j) => (j === i ? { ...emp, brutto: v } : emp));
                            update({ employees });
                          }}
                          className={`${inputCls} w-24`}
                        />
                      </td>
                      <td className="py-1.5 text-right text-neutral-500 tabular-nums">{fmt(r.ag)}</td>
                      <td className="py-1.5 text-right text-neutral-700 tabular-nums">{fmt(r.total)}</td>
                      <td className="py-1.5 text-right">
                        <button
                          onClick={() => update({ employees: current.employees.filter((_, j) => j !== i) })}
                          className="text-neutral-400 hover:text-red-600"
                          title={t(locale, "finance.remove")}
                        >
                          <Trash2 size={14} />
                        </button>
                      </td>
                    </tr>
                  ))}
                  <tr
                    className="bg-yellow-50 font-semibold text-yellow-800 cursor-pointer select-none hover:bg-yellow-100"
                    onClick={() => setPersonalOffen((o) => !o)}
                    title="Alle Mitarbeiter mit Bruttogehalt anzeigen"
                  >
                    <td className="py-2">
                      <span className="inline-flex items-center gap-1">
                        {personalOffen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                        {t(locale, "finance.expenses.personnel.sum")}
                      </span>
                    </td>
                    <td className="py-2 text-right tabular-nums">{fmt(c.personnelBrutto)}</td>
                    <td className="py-2 text-right tabular-nums">{fmt(c.personnelAg)}</td>
                    <td className="py-2 text-right tabular-nums">{fmt(c.personnelTotal)}</td>
                    <td />
                  </tr>
                </tbody>
              </table>
              {personalOffen && (
                <PersonalAbgleich verlauf={staffVerlauf} jahr={jahr} monat={monat} kontoGesamt={c.personnelTotal} monatLabel={`${monthName(locale, monat)} ${jahr}`} />
              )}
              <button
                onClick={() => update({ employees: [...current.employees, { name: "", brutto: 0 }] })}
                className="mt-2 flex items-center gap-1 text-xs font-medium text-neutral-600 hover:text-neutral-900"
              >
                <Plus size={14} /> {t(locale, "finance.add_employee")}
              </button>
              <p className="mt-2 text-xs text-neutral-400">
                Im Bruttolohn stecken Lohnsteuer und Arbeitnehmer-Sozialversicherung — beides wird einbehalten und abgeführt,
                ist also kein Zusatzaufwand. Die Lohnsteuer-Zahlung wird unten im Finanzamt-Abgleich erfasst.
              </p>
            </SubSection>

            {/* B. Materialkosten */}
            <SubSection title={t(locale, "finance.expenses.material")}>
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-neutral-200">
                    <Th>{""}</Th>
                    <Th right>{t(locale, "finance.param.of_revenue")}</Th>
                    <Th right>{t(locale, "finance.expenses.material.brutto")}</Th>
                    <Th right>{t(locale, "finance.expenses.material.netto")}</Th>
                    <Th right>{t(locale, "finance.expenses.material.vorsteuer")}</Th>
                  </tr>
                </thead>
                <tbody>
                  <tr className="border-b border-neutral-100">
                    <td className="py-1.5 text-neutral-700">{t(locale, "finance.expenses.material.salon2")}</td>
                    <td className="py-1.5 text-right">
                      <NumField value={current.salonMaterialRate} onCommit={(v) => update({ salonMaterialRate: v })} className={`${inputCls} w-16`} />
                      <span className="text-neutral-500 ml-1">%</span>
                    </td>
                    <td className="py-1.5 text-right tabular-nums">{fmt(c.matSalonBrutto)}</td>
                    <td className="py-1.5 text-right tabular-nums">{fmt(c.matSalonNetto)}</td>
                    <td className="py-1.5 text-right tabular-nums">{fmt(c.matSalonVst)}</td>
                  </tr>
                  <tr className="border-b border-neutral-100">
                    <td className="py-1.5 text-neutral-700">{t(locale, "finance.expenses.material.shop2")}</td>
                    <td className="py-1.5 text-right">
                      <NumField value={current.shopMaterialRate} onCommit={(v) => update({ shopMaterialRate: v })} className={`${inputCls} w-16`} />
                      <span className="text-neutral-500 ml-1">%</span>
                    </td>
                    <td className="py-1.5 text-right tabular-nums">{c.eustAusKonto ? <span className="text-neutral-400">—</span> : fmt(c.matShopBrutto)}</td>
                    <td className="py-1.5 text-right tabular-nums">{fmt(c.matShopNetto)}</td>
                    <td className="py-1.5 text-right tabular-nums">{c.eustAusKonto ? <span className="text-neutral-400">—</span> : fmt(c.matShopVst)}</td>
                  </tr>
                  {c.eustAusKonto && (
                    <tr className="border-b border-neutral-100">
                      <td className="py-1.5 text-neutral-700">
                        Einfuhrumsatzsteuer <span className="text-xs text-neutral-500">laut Zoll-Abbuchungen</span>
                      </td>
                      <td />
                      <td className="py-1.5 text-right tabular-nums">{fmt(c.vstWare)}</td>
                      <td className="py-1.5 text-right text-xs text-neutral-400">kein Aufwand</td>
                      <td className="py-1.5 text-right tabular-nums">{fmt(c.vstWare)}</td>
                    </tr>
                  )}
                  <tr className="bg-yellow-50 font-semibold text-yellow-800">
                    <td className="py-2">{t(locale, "finance.expenses.material.sum")}</td>
                    <td />
                    <td className="py-2 text-right tabular-nums">{fmt(c.eustAusKonto ? c.matSalonBrutto + c.matShopNetto + c.vstWare : c.matTotalBrutto)}</td>
                    <td className="py-2 text-right tabular-nums">{fmt(c.matTotalNetto)}</td>
                    <td className="py-2 text-right tabular-nums">{fmt(c.matTotalVst)}</td>
                  </tr>
                </tbody>
              </table>
              <p className="mt-2 text-xs text-neutral-500">
                Online-Shop: verkaufte kg (ohne zurückgeschickte Ware, die wieder ins Lager geht) × Einkaufspreis
                (Amanda Ø 1.218 $/kg, Ebru 1.125 $/kg) ÷ Dollarkurs des Monats + 2,2 % Zoll, dazu Zubehör.
                Der Einkaufspreis ist netto — „Netto“ ist der echte Aufwand. Die Einfuhrumsatzsteuer (19 %) wird beim Zoll
                gezahlt und als Vorsteuer zurückgeholt; sie ist kein Aufwand.
                Der Prozentsatz ist Wareneinsatz ÷ Shop-Umsatz (netto zu netto).
              </p>
              <p className="mt-1 text-xs text-neutral-500">
                {c.eustAusKonto
                  ? eustMonat
                    ? `Vorsteuer auf Ware = echte Einfuhrumsatzsteuer dieses Monats: ${eustMonat.anzahl} Zoll-Abbuchung${eustMonat.anzahl === 1 ? "" : "en"} über ${fmt(eustMonat.abbuchung)}, davon EUSt ${fmt(eustMonat.eust)} (Rest 2,2 % Zoll steckt im Wareneinsatz). Zugeordnet zum Monat der Zollrechnung. Die EUSt richtet sich nach den Lieferungen, nicht nach dem Verkauf.`
                    : "Vorsteuer auf Ware: in diesem Monat keine Einfuhr verzollt — keine Einfuhrumsatzsteuer."
                  : "Vorsteuer auf Ware ist hier eine Annahme (19 % auf den Wareneinsatz) — die Zoll-Abbuchungen konnten nicht geladen werden."}
              </p>
            </SubSection>

            {/* C. Shopify-Kosten */}
            <SubSection title={t(locale, "finance.expenses.shopify")}>
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-neutral-200">
                    <Th>{""}</Th>
                    <Th right>Betrag/Basis</Th>
                    <Th right>Netto</Th>
                  </tr>
                </thead>
                <tbody>
                  {(
                    [
                      ["finance.expenses.shopify.plan", "shopifyPlan"],
                      ["finance.expenses.shopify.pos", "shopifyPos"],
                      ["finance.expenses.shopify.apps", "shopifyApps"],
                    ] as const
                  ).map(([label, field]) => (
                    <tr key={field} className="border-b border-neutral-100">
                      <td className="py-1.5 text-neutral-700">{t(locale, label)}</td>
                      <td className="py-1.5 text-right">
                        <NumField value={current[field]} onCommit={(v) => update({ [field]: v })} className={`${inputCls} w-24`} />
                      </td>
                      <td className="py-1.5 text-right tabular-nums">{fmt(current[field])}</td>
                    </tr>
                  ))}
                  <tr className="border-b border-neutral-100">
                    <td className="py-1.5 text-neutral-700">
                      {t(locale, "finance.expenses.shopify.fees2")}{" "}
                      <span className="whitespace-nowrap">
                        <NumField value={current.shopFeeRate} onCommit={(v) => update({ shopFeeRate: v })} className={`${inputCls} w-14`} />
                        <span className="text-neutral-500 ml-1 text-xs">{t(locale, "finance.param.of_net")}</span>
                      </span>
                    </td>
                    <td className="py-1.5 text-right tabular-nums">{fmt(c.shopNetto)}</td>
                    <td className="py-1.5 text-right tabular-nums">{fmt(c.shopifyFees)}</td>
                  </tr>
                  <tr className="bg-yellow-50 font-semibold">
                    <td className="py-2 text-neutral-900">{t(locale, "finance.expenses.shopify.sum")}</td>
                    <td className="py-2 text-right text-yellow-700 text-xs font-semibold">keine USt!</td>
                    <td className="py-2 text-right tabular-nums text-yellow-700">{fmt(c.shopifyTotal)}</td>
                  </tr>
                </tbody>
              </table>
            </SubSection>

            {/* D. Versandkosten */}
            <SubSection title={t(locale, "finance.expenses.shipping")}>
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-neutral-200">
                    <Th>{""}</Th>
                    <Th right>Anzahl/Preis</Th>
                    <Th right>Netto</Th>
                    <Th right>{t(locale, "finance.expenses.material.vorsteuer")}</Th>
                  </tr>
                </thead>
                <tbody>
                  <tr className="border-b border-neutral-100">
                    <td className="py-1.5 text-neutral-700">{t(locale, "finance.expenses.shipping.count")}</td>
                    <td className="py-1.5 text-right">
                      <NumField value={current.shippingCount} onCommit={(v) => update({ shippingCount: v })} className={`${inputCls} w-24`} />
                    </td>
                    <td className="py-1.5" />
                    <td className="py-1.5" />
                  </tr>
                  <tr className="border-b border-neutral-100">
                    <td className="py-1.5 text-neutral-700">{t(locale, "finance.expenses.shipping.price")}</td>
                    <td className="py-1.5 text-right">
                      <NumField value={current.shippingPrice} onCommit={(v) => update({ shippingPrice: v })} className={`${inputCls} w-24`} />
                    </td>
                    <td className="py-1.5" />
                    <td className="py-1.5" />
                  </tr>
                  <tr className="bg-yellow-50 font-semibold">
                    <td className="py-2 text-neutral-900">{t(locale, "finance.expenses.shipping.total")}</td>
                    <td className="py-2 text-right tabular-nums">{fmt(c.shippingBrutto)}</td>
                    <td className="py-2 text-right tabular-nums text-yellow-700">{fmt(c.shippingNetto)}</td>
                    <td className="py-2 text-right tabular-nums text-green-700">{fmt(c.shippingVst)}</td>
                  </tr>
                </tbody>
              </table>
            </SubSection>

            {/* E. Sonstige */}
            <SubSection title={t(locale, "finance.expenses.other")}>
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-neutral-200">
                    <Th>Kategorie</Th>
                    <Th right>Brutto</Th>
                    <Th right>USt %</Th>
                    <Th right>Netto</Th>
                    <Th right>{t(locale, "finance.expenses.material.vorsteuer")}</Th>
                    <Th right>{""}</Th>
                  </tr>
                </thead>
                <tbody>
                  {current.otherExpenses.map((e, i) => {
                    const brutto = e.netto * (1 + e.ustRate / 100);
                    const vst = e.netto * (e.ustRate / 100);
                    const setExpense = (patch: Partial<typeof e>) =>
                      update({ otherExpenses: current.otherExpenses.map((x, j) => (j === i ? { ...x, ...patch } : x)) });
                    return (
                      <tr key={i} className="border-b border-neutral-100">
                        <td className="py-1.5">
                          <input
                            type="text"
                            value={e.label}
                            onChange={(ev) => setExpense({ label: ev.target.value })}
                            className="rounded-lg border border-neutral-300 px-2 py-1 text-sm w-full max-w-[200px] focus:ring-2 focus:ring-neutral-900 focus:outline-none bg-white"
                          />
                        </td>
                        <td className="py-1.5 text-right">
                          <NumField
                            value={brutto}
                            onCommit={(v) => setExpense({ netto: v / (1 + e.ustRate / 100) })}
                            className={`${inputCls} w-24`}
                          />
                        </td>
                        <td className="py-1.5 text-right">
                          <select
                            value={e.ustRate}
                            onChange={(ev) => {
                              // Brutto (Rechnungsbetrag) bleibt fest, Netto/Vorsteuer werden neu aufgeteilt
                              const rate = Number(ev.target.value);
                              setExpense({ ustRate: rate, netto: brutto / (1 + rate / 100) });
                            }}
                            className="rounded-lg border border-neutral-300 px-2 py-1 text-sm bg-white focus:ring-2 focus:ring-neutral-900 focus:outline-none"
                          >
                            <option value={0}>0%</option>
                            <option value={7}>7%</option>
                            <option value={19}>19%</option>
                          </select>
                        </td>
                        <td className="py-1.5 text-right tabular-nums">{fmt(e.netto)}</td>
                        <td className="py-1.5 text-right tabular-nums">{fmt(vst)}</td>
                        <td className="py-1.5 text-right">
                          <button
                            onClick={() => update({ otherExpenses: current.otherExpenses.filter((_, j) => j !== i) })}
                            className="text-neutral-400 hover:text-red-600"
                            title={t(locale, "finance.remove")}
                          >
                            <Trash2 size={14} />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                  <tr className="bg-yellow-50 font-semibold text-yellow-800">
                    <td className="py-2">{t(locale, "finance.expenses.other.sum")}</td>
                    <td className="py-2 text-right tabular-nums">{fmt(c.otherBrutto)}</td>
                    <td />
                    <td className="py-2 text-right tabular-nums">{fmt(c.otherTotal)}</td>
                    <td className="py-2 text-right tabular-nums">{fmt(c.otherVst)}</td>
                    <td />
                  </tr>
                </tbody>
              </table>
              <button
                onClick={() => update({ otherExpenses: [...current.otherExpenses, { label: "", netto: 0, ustRate: 19 }] })}
                className="mt-2 flex items-center gap-1 text-xs font-medium text-neutral-600 hover:text-neutral-900"
              >
                <Plus size={14} /> {t(locale, "finance.add_expense")}
              </button>
            </SubSection>

            {/* Summen */}
            <div className="mt-4 space-y-2">
              <div className="flex justify-between items-center bg-neutral-100 rounded-lg px-4 py-2 font-semibold text-sm">
                <span>{t(locale, "finance.expenses.total")}</span>
                <span className="tabular-nums">{fmt(c.totalExpensesNetto)}</span>
              </div>
              <div className="flex justify-between items-center bg-green-50 rounded-lg px-4 py-2 font-semibold text-sm text-green-800">
                <span>{t(locale, "finance.expenses.vorsteuer_total")}</span>
                <span className="tabular-nums">{fmt(c.totalVorsteuer)}</span>
              </div>
            </div>
          </SectionCard>

          {/* UMSATZSTEUER */}
          <SectionCard title={t(locale, "finance.vat")} color="red">
            <div className="space-y-2 text-sm">
              {ustAkt ? (
                <>
                  <div className="flex justify-between">
                    <span className="text-neutral-600">USt auf Umsätze (Shop Deutschland + Salon)</span>
                    <span className="tabular-nums">{fmt(ustAkt.ust)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-neutral-600">Vorsteuer Inland (laut Konto)</span>
                    <span className="tabular-nums text-red-600">-{fmt(ustAkt.vorsteuer)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-neutral-600">Einfuhrumsatzsteuer (Zollrechnungen)</span>
                    <span className="tabular-nums text-red-600">-{fmt(ustAkt.eust)}</span>
                  </div>
                  {ustAkt.stand.status !== "berechnet" && ustAkt.stand.status !== "laufend" && ustAkt.stand.betrag !== ustAkt.berechnet && (
                    <div className="flex justify-between text-xs text-neutral-500">
                      <span>Gerechnet {fmt(ustAkt.berechnet)} — es gilt der Betrag laut Finanzamt</span>
                    </div>
                  )}
                </>
              ) : (
                <>
                  <div className="flex justify-between">
                    <span className="text-neutral-600">{t(locale, "finance.vat.from_revenue")}</span>
                    <span className="tabular-nums">{fmt(c.totalUstEinnahmen)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-neutral-600">{t(locale, "finance.vat.input_tax")}</span>
                    <span className="tabular-nums text-red-600">-{fmt(c.totalVorsteuer)}</span>
                  </div>
                </>
              )}
              <div className="flex justify-between items-center bg-red-50 rounded-lg px-4 py-2 font-bold text-red-800">
                <span>
                  {t(locale, "finance.vat.liability")}
                  {ustAkt && (
                    <span className="block text-xs font-normal text-red-600">
                      {ustAkt.stand.status === "laufend" && ustAkt.stand.bisher !== undefined
                        ? `Prognose ganzer Monat — bisher ${fmt(ustAkt.stand.bisher)}`
                        : UST_STAND_TEXT[ustAkt.stand.status]}
                    </span>
                  )}
                </span>
                <div className="text-right">
                  <div className="tabular-nums">{fmt(c.ustZahllast)}</div>
                  <div className="text-xs font-normal text-red-600 tabular-nums">{fmt(js.ust)} kumuliert ({jsLabel})</div>
                </div>
              </div>
            </div>
            <div className="mt-3 flex items-start gap-2 bg-amber-50 text-amber-800 text-xs rounded-lg px-3 py-2">
              <AlertTriangle size={14} className="shrink-0 mt-0.5" />
              {t(locale, "finance.vat.warning")}
            </div>
          </SectionCard>

          {/* GEWINN & VERLUST */}
          <SectionCard title={t(locale, "finance.pnl")} color="blue">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-neutral-200">
                  <Th>{""}</Th>
                  <Th right>{t(locale, "finance.pnl.monthly")}</Th>
                  <Th right>{jahrKopf}</Th>
                </tr>
              </thead>
              <tbody>
                <tr className="border-b border-neutral-100">
                  <td className="py-1.5 text-neutral-700">{t(locale, "finance.pnl.revenue")}</td>
                  <td className="py-1.5 text-right tabular-nums">{fmt(c.totalNetto)}</td>
                  <td className="py-1.5 text-right tabular-nums">{fmt(js.netto)}</td>
                </tr>
                <tr className="border-b border-neutral-100">
                  <td className="py-1.5 text-neutral-700">{t(locale, "finance.pnl.expenses")}</td>
                  <td className="py-1.5 text-right tabular-nums text-red-600">-{fmt(c.totalExpensesNetto)}</td>
                  <td className="py-1.5 text-right tabular-nums text-red-600">-{fmt(js.ausgaben)}</td>
                </tr>
                <tr className="bg-green-50 font-bold text-green-800">
                  <td className="py-2">{t(locale, "finance.pnl.profit")}</td>
                  <td className="py-2 text-right tabular-nums">{fmt(c.gewinnVorSteuern)}</td>
                  <td className="py-2 text-right tabular-nums">{fmt(js.gewinn)}</td>
                </tr>
              </tbody>
            </table>
          </SectionCard>

          {/* STEUERN */}
          <SectionCard title={t(locale, "finance.tax")} color="red">
            <SteuerMonatKumuliert
              monatLabel={monthName(locale, monat)}
              kumLabel={`${jsLabel} kumuliert`}
              gewinnMonat={c.gewinnVorSteuern}
              gewinnKum={js.gewinn}
              monat={anteil}
              kum={kum}
              satz={satz}
              vz={vzBisMonat}
              jahrLabel={`${jahrLabel} ${jahr}`}
              jahrGewinn={jahrGewinn}
            />
            <details className="group mt-4 rounded-xl border border-neutral-200">
              <summary className="cursor-pointer select-none list-none px-4 py-3 text-sm font-medium text-neutral-700 flex items-center justify-between">
                <span>So entsteht der Steuersatz: Jahressteuer auf {fmt(jahrGewinn)} Gewinn ({jahrLabel} {jahr})</span>
                <span className="text-xs text-neutral-400 group-open:hidden">anzeigen</span>
                <span className="text-xs text-neutral-400 hidden group-open:inline">ausblenden</span>
              </summary>
              <div className="px-4 pb-4">
            <SubSection title={t(locale, "finance.tax.gewst")}>
              <div className="grid grid-cols-3 gap-y-1 text-sm items-center">
                <span className="text-neutral-600">{t(locale, "finance.tax.gewst.profit")}</span>
                <span className="text-right tabular-nums">{fmt(jahrGewinn)}</span>
                <span />
                <span className="text-neutral-600">{t(locale, "finance.tax.gewst.freibetrag")}</span>
                <span className="text-right">
                  <NumField value={current.gewstFreibetrag} onCommit={(v) => update({ gewstFreibetrag: v })} className={`${inputCls} w-24`} />
                </span>
                <span className="text-xs text-neutral-400 pl-2">Einzelunternehmen</span>
                <span className="text-neutral-600">{t(locale, "finance.tax.gewst.basis")}</span>
                <span className="text-right tabular-nums font-medium">{fmt(jahrTax.gewstBasis)}</span>
                <span />
                <span className="text-neutral-600">{t(locale, "finance.tax.gewst.messbetrag")}</span>
                <span className="text-right tabular-nums">{fmt(jahrTax.gewstMessbetrag)}</span>
                <span />
                <span className="text-neutral-600">{t(locale, "finance.tax.gewst.hebesatz")}</span>
                <span className="text-right">
                  <NumField value={current.gewstHebesatz} onCommit={(v) => update({ gewstHebesatz: v })} className={`${inputCls} w-20`} />
                </span>
                <span className="text-xs text-neutral-400 pl-2">Bremen: 460</span>
                <span className="font-semibold text-neutral-900">{t(locale, "finance.tax.gewst.amount2")}</span>
                <span className="text-right tabular-nums font-semibold">{fmt(jahrTax.gewstJahr)}</span>
                <span />
              </div>
            </SubSection>

            <SubSection title={t(locale, "finance.tax.est")}>
              <div className="grid grid-cols-3 gap-y-1 text-sm">
                <span className="text-neutral-600">{t(locale, "finance.tax.est.after_gewst")}</span>
                <span className="text-right tabular-nums">{fmt(jahrTax.zvE)}</span>
                <span />
                <span className="text-neutral-600">{t(locale, "finance.tax.est.tariff")}</span>
                <span className="text-right tabular-nums">{fmt(jahrTax.estRoh)}</span>
                <span className="text-xs text-neutral-400 pl-2">Grundtarif, ohne Sonderausgaben</span>
                <span className="text-neutral-600">{t(locale, "finance.tax.est.anrechnung")}</span>
                <span className="text-right tabular-nums text-red-600">-{fmt(jahrTax.gewstAnrechnung)}</span>
                <span className="text-xs text-neutral-400 pl-2">4,0 × Messbetrag (§ 35 EStG)</span>
                <span className="text-neutral-600">{t(locale, "finance.tax.est.reduced")}</span>
                <span className="text-right tabular-nums">{fmt(jahrTax.estGekuerzt)}</span>
                <span className="text-xs text-neutral-400 pl-2">Nach Anrechnung</span>
                <span className="text-neutral-600">{t(locale, "finance.tax.est.soli")}</span>
                <span className="text-right tabular-nums">{fmt(jahrTax.soli)}</span>
                <span className="text-xs text-neutral-400 pl-2">5,5% auf ESt (nach Freigrenze)</span>
                <span className="font-semibold text-neutral-900">{t(locale, "finance.tax.est.total")}</span>
                <span className="text-right tabular-nums font-semibold">{fmt(jahrTax.estGesamt)}</span>
                <span />
              </div>
            </SubSection>

            <div className="flex justify-between items-center bg-neutral-100 rounded-lg px-4 py-3 font-semibold text-neutral-800 mt-2">
              <span>Jahressteuer ({jahrLabel} {jahr})</span>
              <div className="text-right">
                <div className="tabular-nums">{fmt(jahrTax.steuerGesamt)}</div>
                <div className="text-xs font-normal text-neutral-500 tabular-nums">= {pct(satz.gesamt)} vom Gewinn</div>
              </div>
            </div>
              </div>
            </details>
          </SectionCard>

          {/* FINANZAMT SOLL/IST */}
          <FinanzamtAbgleich
            locale={locale}
            jahr={jahr}
            monat={monat}
            posten={jahrPosten}
            ustBerechnet={ustAkt?.berechnet ?? c.ustRechner}
            berechnetGrob={isPrefilled}
            personnelBrutto={c.personnelBrutto}
            onPostenSaved={(p) => updatePosten(jahr, p)}
          />

          {/* NETTOGEWINN */}
          <SectionCard title={t(locale, "finance.net_profit")} color="green">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-neutral-200">
                  <Th>{""}</Th>
                  <Th right>{t(locale, "finance.pnl.monthly")}</Th>
                  <Th right>{jahrKopf}</Th>
                </tr>
              </thead>
              <tbody>
                <tr className="border-b border-neutral-100">
                  <td className="py-1.5 text-neutral-700">{t(locale, "finance.net_profit.before_tax")}</td>
                  <td className="py-1.5 text-right tabular-nums">{fmt(c.gewinnVorSteuern)}</td>
                  <td className="py-1.5 text-right tabular-nums">{fmt(js.gewinn)}</td>
                </tr>
                <tr className="border-b border-neutral-100">
                  <td className="py-1.5 text-neutral-700">{t(locale, "finance.net_profit.taxes")}</td>
                  <td className="py-1.5 text-right tabular-nums text-red-600">-{fmt(anteil.steuer)}</td>
                  <td className="py-1.5 text-right tabular-nums text-red-600">-{fmt(kum.steuer)}</td>
                </tr>
                <tr className="bg-green-100 font-bold text-green-900">
                  <td className="py-2">
                    <span className="flex items-center gap-2">
                      {t(locale, "finance.net_profit.amount")}
                      <span className="text-xs font-normal text-green-700">{t(locale, "finance.net_profit.after_all")}</span>
                    </span>
                  </td>
                  <td className="py-2 text-right tabular-nums text-lg">{fmt(anteil.nettoGewinn)}</td>
                  <td className="py-2 text-right tabular-nums text-lg">{fmt(kum.nettoGewinn)}</td>
                </tr>
              </tbody>
            </table>
          </SectionCard>

          {/* KENNZAHLEN */}
          <SectionCard title={t(locale, "finance.kpi")} color="blue">
            <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
              <KpiCard label={t(locale, "finance.kpi.gross_margin")} value={pct(c.bruttoMarge)} desc="Gewinn vor Steuern / Umsatz" />
              <KpiCard label={t(locale, "finance.kpi.net_margin")} value={pct(safeDiv(anteil.nettoGewinn, c.totalNetto))} desc="Nettogewinn / Umsatz" />
              <KpiCard label={t(locale, "finance.kpi.personnel_ratio")} value={pct(c.personalQuote)} desc="Personalkosten / Umsatz" />
              <KpiCard label={t(locale, "finance.kpi.material_ratio")} value={pct(c.materialQuote)} desc="Materialkosten / Umsatz" />
              <KpiCard label={t(locale, "finance.kpi.effective_tax_rate")} value={pct(satz.gesamt)} desc="Steuern / Gewinn vor Steuern" />
            </div>
          </SectionCard>

          {/* RÜCKLAGE: für Steuern beiseitelegen */}
          <RuecklageBox
            monatLabel={`${monthName(locale, monat)} ${jahr}`}
            ust={c.ustZahllast}
            est={anteil.est}
            gewst={anteil.gewst}
            lst={lstFor(jahrPosten, `${jahr}-${String(monat).padStart(2, "0")}`)}
          />
        </div>
      )}
    </div>
  );
}

// ---- Jahresansicht ----
function YearView({
  locale,
  jahr,
  months,
  sums,
  istJahr,
  lstJahr,
  eustJahr,
  tax,
  posten,
  hebesatz,
  freibetrag,
  recordedCount,
  hochrechnung = null,
  hochVorjahr = null,
  laufendMonat = null,
  onOpenMonth,
}: {
  locale: Locale;
  jahr: number;
  months: Array<{ monat: number; input: FinanzInput | null; calc: ReturnType<typeof compute> | null }>;
  sums: { yrNetto: number; yrAusgaben: number; yrUst: number; yrGewinn: number; yrNettoGewinn: number };
  istJahr: number;
  lstJahr: number;
  eustJahr: number;
  tax: ReturnType<typeof taxChain>;
  posten: SteuerPosten[];
  hebesatz: number;
  freibetrag: number;
  recordedCount: number;
  /** Gewinn aufs Jahr hochgerechnet (gewinnStand) — gleiche Zahl wie die Steuerkasse. */
  hochrechnung?: number | null;
  /** Herleitung offener Monate aus dem Vorjahr („Dezember wie Dezember 2025 …“). */
  hochVorjahr?: string | null;
  /** Erfasster, noch laufender Monat: steht in der Tabelle, zählt nicht in die Summe. */
  laufendMonat?: number | null;
  onOpenMonth: (m: number) => void;
}) {
  const aufteilung = steuerAufteilung(locale, jahr, months, posten, tax);
  return (
    <div className="space-y-6">
      {/* Steuern Jahr: zu zahlen / bezahlt / offen */}
      <JahresSteuerBox
        jahr={jahr}
        berechnet={sums.yrUst + tax.steuerGesamt}
        bezahlt={istJahr}
        recordedCount={recordedCount}
        aufteilung={aufteilung}
      />

      {/* KPI-Kacheln Jahr */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <KpiCard label={t(locale, "finance.pnl.revenue")} value={fmt(sums.yrNetto)} desc={`${jahr}`} />
        <KpiCard label={t(locale, "finance.pnl.expenses")} value={fmt(sums.yrAusgaben)} desc={`${jahr}`} />
        <KpiCard
          label={t(locale, "finance.pnl.profit")}
          value={fmt(sums.yrGewinn)}
          desc={hochrechnung !== null ? `${jahr} bisher (${recordedCount} Monate) · aufs Jahr hochgerechnet ${fmt(hochrechnung)}${hochVorjahr ? ` (${hochVorjahr})` : ""}` : `${jahr}`}
        />
        <KpiCard label={t(locale, "finance.net_profit.amount")} value={fmt(sums.yrNettoGewinn)} desc={t(locale, "finance.net_profit.after_all")} />
      </div>

      {/* Monats-Tabelle */}
      <SectionCard title={`${t(locale, "finance.year.overview")} ${jahr}`} color="blue">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-neutral-200">
              <Th>{t(locale, "finance.month")}</Th>
              <Th right>{t(locale, "finance.pnl.revenue")}</Th>
              <Th right>{t(locale, "finance.pnl.expenses")}</Th>
              <Th right>{t(locale, "finance.year.ust")}</Th>
              <Th right>{t(locale, "finance.pnl.profit")}</Th>
            </tr>
          </thead>
          <tbody>
            {months.map(({ monat, calc }) => (
              <tr
                key={monat}
                onClick={() => onOpenMonth(monat)}
                className="border-b border-neutral-100 cursor-pointer hover:bg-neutral-50"
                title={monthName(locale, monat)}
              >
                <td className="py-1.5 text-neutral-700">
                  {monthName(locale, monat)}
                  {monat === laufendMonat && calc && <span className="ml-1.5 text-[10px] text-amber-700">läuft · nicht in der Summe</span>}
                </td>
                {calc ? (
                  <>
                    <td className="py-1.5 text-right tabular-nums">{fmt(calc.totalNetto)}</td>
                    <td className="py-1.5 text-right tabular-nums text-red-600">-{fmt(calc.totalExpensesNetto)}</td>
                    <td className="py-1.5 text-right tabular-nums">{fmt(calc.ustZahllast)}</td>
                    <td className={`py-1.5 text-right tabular-nums font-medium ${calc.gewinnVorSteuern >= 0 ? "text-green-700" : "text-red-600"}`}>
                      {fmt(calc.gewinnVorSteuern)}
                    </td>
                  </>
                ) : (
                  <td colSpan={4} className="py-1.5 text-right text-xs text-neutral-400">
                    {t(locale, "finance.year.no_data")}
                  </td>
                )}
              </tr>
            ))}
            <tr className="bg-green-50 font-bold text-green-800">
              <td className="py-2">
                {t(locale, "finance.year.sum")}{" "}
                <span className="text-xs font-normal">
                  ({recordedCount} {t(locale, "finance.year.months_recorded")})
                </span>
              </td>
              <td className="py-2 text-right tabular-nums">{fmt(sums.yrNetto)}</td>
              <td className="py-2 text-right tabular-nums">-{fmt(sums.yrAusgaben)}</td>
              <td className="py-2 text-right tabular-nums">{fmt(sums.yrUst)}</td>
              <td className="py-2 text-right tabular-nums">{fmt(sums.yrGewinn)}</td>
            </tr>
          </tbody>
        </table>
      </SectionCard>

      {/* Steuern auf die echte Jahres-Summe */}
      <SectionCard title={t(locale, "finance.tax")} color="red">
        <p className="text-xs text-neutral-500 mb-3">{t(locale, "finance.year.taxes_hint")}</p>
        <div className="grid grid-cols-3 gap-y-1 text-sm">
          <span className="text-neutral-600">{t(locale, "finance.year.profit_sum")}</span>
          <span className="text-right tabular-nums font-medium">{fmt(sums.yrGewinn)}</span>
          <span />
          <span className="text-neutral-600">{t(locale, "finance.tax.gewst.freibetrag")}</span>
          <span className="text-right tabular-nums text-red-600">-{fmt(freibetrag)}</span>
          <span />
          <span className="text-neutral-600">{`${t(locale, "finance.tax.gewst.amount2")} (${hebesatz}%)`}</span>
          <span className="text-right tabular-nums">{fmt(tax.gewstJahr)}</span>
          <span />
          <span className="text-neutral-600">{t(locale, "finance.tax.est.total")}</span>
          <span className="text-right tabular-nums">{fmt(tax.estGesamt)}</span>
          <span className="text-xs text-neutral-400 pl-2">inkl. Soli</span>
        </div>
        <div className="flex justify-between items-center bg-red-50 rounded-lg px-4 py-3 font-bold text-red-800 mt-3">
          <span>{t(locale, "finance.tax.total")}</span>
          <span className="tabular-nums">{fmt(tax.steuerGesamt)}</span>
        </div>
        {/* Berechnet vs. tatsächlich ans Finanzamt gezahlt (Ist aus dem Steuer-Ledger) */}
        <div className="mt-3 space-y-1 text-sm border-t border-neutral-100 pt-3">
          <div className="flex justify-between">
            <span className="text-neutral-600">{t(locale, "finance.fa.year_calc")}</span>
            <span className="tabular-nums">{fmt(sums.yrUst + tax.steuerGesamt)}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-neutral-600">{t(locale, "finance.fa.year_ist")}</span>
            <span className="tabular-nums">{fmt(istJahr)}</span>
          </div>
          <div className="flex justify-between font-semibold">
            <span className="text-neutral-700">{t(locale, "finance.fa.diff")}</span>
            <span className={`tabular-nums ${Math.abs(istJahr - (sums.yrUst + tax.steuerGesamt)) > 100 ? "text-amber-600" : "text-neutral-700"}`}>
              {fmt(istJahr - (sums.yrUst + tax.steuerGesamt))}
            </span>
          </div>
        </div>
        {/* Separat abgeführt — nicht Teil der Abweichung oben */}
        <div className="mt-3 space-y-1 text-sm border-t border-neutral-100 pt-3">
          <div className="text-xs font-medium text-neutral-500 uppercase tracking-wide mb-1">
            Zusätzlich ans Finanzamt / den Zoll abgeführt
          </div>
          <div className="flex justify-between">
            <span className="text-neutral-600">
              Lohnsteuer <span className="text-xs text-neutral-400">(im Bruttolohn enthalten, kein Zusatzaufwand)</span>
            </span>
            <span className="tabular-nums">{fmt(lstJahr)}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-neutral-600">
              Einfuhrumsatzsteuer <span className="text-xs text-neutral-400">(im Material-Brutto enthalten, wird als Vorsteuer verrechnet)</span>
            </span>
            <span className="tabular-nums">{fmt(eustJahr)}</span>
          </div>
          <div className="flex justify-between font-semibold border-t border-neutral-100 pt-1">
            <span className="text-neutral-700">Gesamt tatsächlich abgeführt</span>
            <span className="tabular-nums">{fmt(istJahr + lstJahr + eustJahr)}</span>
          </div>
        </div>
        <div className="flex justify-between items-center bg-green-100 rounded-lg px-4 py-3 font-bold text-green-900 mt-2">
          <span>
            {t(locale, "finance.net_profit.amount")}{" "}
            <span className="text-xs font-normal text-green-700">{t(locale, "finance.net_profit.after_all")}</span>
          </span>
          <span className="tabular-nums text-lg">{fmt(sums.yrNettoGewinn)}</span>
        </div>
      </SectionCard>
    </div>
  );
}

// ---- Rücklage: was diesen Monat für Steuern beiseitegelegt werden muss ----
type LstInfo = { amount: number; source: "ist" | "soll" | null; schaetzung?: boolean };

// Lohnsteuer wird nicht berechnet — Ist aus der Lohnabrechnung, sonst Soll, sonst unbekannt.
function lstFor(posten: SteuerPosten[], zeitraum: string): LstInfo {
  const row = posten.find((p) => p.art === "lst_anmeldung" && p.zeitraum === zeitraum);
  const ist = Number(row?.ist_betrag) || 0;
  if (ist > 0) return { amount: ist, source: "ist" };
  const soll = Number(row?.soll_betrag) || 0;
  if (soll > 0) return { amount: soll, source: "soll", schaetzung: !!row?.soll_schaetzung };
  return { amount: 0, source: null };
}

// ---- Steuern auf den Gewinn: dieser Monat | kumuliert Jan bis Monat ----
// Jeder Monat trägt seinen Anteil der Jahressteuer (Monatsgewinn × effektiver Steuersatz des Jahres).
// So addieren sich die Monate genau zur Jahressteuer — kein "Monat × 12".
type SteuerAnteil = { est: number; gewst: number; steuer: number; nettoGewinn: number };
function SteuerMonatKumuliert({
  monatLabel,
  kumLabel,
  gewinnMonat,
  gewinnKum,
  monat,
  kum,
  satz,
  vz,
  jahrLabel,
  jahrGewinn,
}: {
  monatLabel: string;
  kumLabel: string;
  gewinnMonat: number;
  gewinnKum: number;
  monat: SteuerAnteil;
  kum: SteuerAnteil;
  satz: { est: number; gewst: number; gesamt: number };
  vz: { est: number; gewst: number };
  jahrLabel: string;
  jahrGewinn: number;
}) {
  const vzSumme = vz.est + vz.gewst;
  const offen = kum.steuer - vzSumme;
  const zeile = "border-b border-neutral-100";
  return (
    <div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-neutral-200 text-xs uppercase tracking-wide text-neutral-500">
              <th className="py-2 text-left font-medium" />
              <th className="py-2 text-right font-medium">{monatLabel}</th>
              <th className="py-2 pl-3 text-right font-medium">
                <span className="rounded-full bg-neutral-100 px-2.5 py-1 text-neutral-700">{kumLabel}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            <tr className={zeile}>
              <td className="py-1.5 text-neutral-700">Gewinn vor Steuern</td>
              <td className="py-1.5 text-right tabular-nums">{fmt(gewinnMonat)}</td>
              <td className="py-1.5 text-right tabular-nums">{fmt(gewinnKum)}</td>
            </tr>
            <tr className={zeile}>
              <td className="py-1.5 text-neutral-700">
                Gewerbesteuer <span className="text-xs text-neutral-400">{pct(satz.gewst)}</span>
              </td>
              <td className="py-1.5 text-right tabular-nums">{fmt(monat.gewst)}</td>
              <td className="py-1.5 text-right tabular-nums">{fmt(kum.gewst)}</td>
            </tr>
            <tr className={zeile}>
              <td className="py-1.5 text-neutral-700">
                Einkommensteuer inkl. Soli <span className="text-xs text-neutral-400">{pct(satz.est)}</span>
              </td>
              <td className="py-1.5 text-right tabular-nums">{fmt(monat.est)}</td>
              <td className="py-1.5 text-right tabular-nums">{fmt(kum.est)}</td>
            </tr>
            <tr className="bg-red-50 font-bold text-red-800">
              <td className="py-2 pl-2 rounded-l-lg">Steuern auf den Gewinn</td>
              <td className="py-2 text-right tabular-nums">{fmt(monat.steuer)}</td>
              <td className="py-2 pr-2 text-right tabular-nums rounded-r-lg">{fmt(kum.steuer)}</td>
            </tr>
            <tr className={zeile}>
              <td className="py-1.5 text-neutral-700">
                − schon vorausgezahlt <span className="text-xs text-neutral-400">ESt {fmt(vz.est)} · GewSt {fmt(vz.gewst)}</span>
              </td>
              <td className="py-1.5 text-right text-neutral-300">–</td>
              <td className="py-1.5 text-right tabular-nums text-green-700">−{fmt(vzSumme)}</td>
            </tr>
            <tr className="font-semibold text-neutral-900">
              <td className="py-2">= noch offen (Nachzahlung, zurücklegen)</td>
              <td className="py-2 text-right text-neutral-300">–</td>
              <td className={`py-2 text-right tabular-nums ${offen > 0 ? "text-red-700" : "text-green-700"}`}>{fmt(offen)}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-xs text-neutral-500">
        Steuersatz {pct(satz.gesamt)} vom Gewinn — aus der Jahressteuer auf {fmt(jahrGewinn)} Gewinn ({jahrLabel}, nicht hochgerechnet).
        Jeder Monat trägt seinen Anteil; alle Monate zusammen ergeben genau die Jahressteuer.
        Annahme: Einzelunternehmen, ledig, keine Sonderausgaben/Kirchensteuer.
      </p>
    </div>
  );
}

// ---- Personalkosten: Mitarbeiterliste (Bereich Mitarbeiter) gegen die Kosten laut Konto ----
// Gehalt des Monats = letzte Gehaltsänderung bis Monatsende. AG-Anteil ist eine Näherung
// (KV, RV, AV, PV ≈ 21 % + Umlagen U1–U3 ≈ 2 %).
const AG_ANTEIL_CA = 0.23;
function PersonalAbgleich({
  verlauf,
  jahr,
  monat,
  kontoGesamt,
  monatLabel,
}: {
  verlauf: MitarbeiterGehaltsVerlauf[];
  jahr: number;
  monat: number;
  kontoGesamt: number;
  monatLabel: string;
}) {
  if (!verlauf.length) {
    return <p className="mt-3 text-xs text-neutral-500">Keine Mitarbeiter-Gehälter sichtbar (nur für Admins).</p>;
  }
  const letzterTag = new Date(Date.UTC(jahr, monat, 0)).toISOString().slice(0, 10);
  const datum = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;
  const zeilen = verlauf
    .filter((m) => !m.start || m.start <= letzterTag)
    .map((m) => {
      const gueltig = m.gehaelter.filter((g) => g.ab <= letzterTag);
      const akt = gueltig.length ? gueltig[gueltig.length - 1] : null;
      const spaeter = !akt && m.gehaelter.length ? m.gehaelter[0] : null;
      return { ...m, brutto: akt?.brutto ?? 0, ab: akt?.ab ?? null, spaeter };
    })
    .sort((a, b) => b.brutto - a.brutto);
  const brutto = zeilen.reduce((s, z) => s + z.brutto, 0);
  const ag = brutto * AG_ANTEIL_CA;
  const gesamt = brutto + ag;
  const diff = kontoGesamt - gesamt;
  const ohneGehalt = zeilen.filter((z) => z.spaeter);
  return (
    <div className="mt-3 rounded-xl border border-neutral-200 bg-neutral-50 p-3 md:p-4">
      <div className="mb-2 text-xs font-medium uppercase tracking-wide text-neutral-500">
        Mitarbeiter laut Bereich „Mitarbeiter“ · {monatLabel}
      </div>
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-neutral-200 text-xs text-neutral-500">
              <th className="py-1.5 text-left font-medium">Mitarbeiter</th>
              <th className="py-1.5 text-left font-medium">Team</th>
              <th className="py-1.5 text-right font-medium">Bruttogehalt</th>
              <th className="py-1.5 text-right font-medium">+ AG-Anteil ca. {Math.round(AG_ANTEIL_CA * 100)} %</th>
              <th className="py-1.5 text-right font-medium">Kosten</th>
            </tr>
          </thead>
          <tbody>
            {zeilen.map((z) => (
              <tr key={z.name} className="border-b border-neutral-100">
                <td className="py-1.5 text-neutral-800">
                  {z.name}
                  {z.azubi && <span className="ml-1 text-xs text-neutral-400">(Azubi)</span>}
                  {z.spaeter && <span className="ml-1 text-xs text-amber-600">Gehalt erst ab {datum(z.spaeter.ab)} hinterlegt</span>}
                  {z.ab && z.ab.slice(0, 7) === letzterTag.slice(0, 7) && (
                    <span className="ml-1 text-xs text-neutral-400">neu ab {datum(z.ab)}</span>
                  )}
                </td>
                <td className="py-1.5 text-xs text-neutral-500 capitalize">{z.team ?? "–"}</td>
                <td className="py-1.5 text-right tabular-nums">{fmt(z.brutto)}</td>
                <td className="py-1.5 text-right tabular-nums text-neutral-500">{fmt(z.brutto * AG_ANTEIL_CA)}</td>
                <td className="py-1.5 text-right tabular-nums">{fmt(z.brutto * (1 + AG_ANTEIL_CA))}</td>
              </tr>
            ))}
            <tr className="font-semibold text-neutral-900">
              <td className="py-2" colSpan={2}>
                Summe laut Mitarbeiterliste ({zeilen.length})
              </td>
              <td className="py-2 text-right tabular-nums">{fmt(brutto)}</td>
              <td className="py-2 text-right tabular-nums">{fmt(ag)}</td>
              <td className="py-2 text-right tabular-nums">{fmt(gesamt)}</td>
            </tr>
            <tr className="text-neutral-700">
              <td className="py-1" colSpan={4}>Personalkosten laut Konto (oben)</td>
              <td className="py-1 text-right tabular-nums">{fmt(kontoGesamt)}</td>
            </tr>
            <tr className={Math.abs(diff) > gesamt * 0.05 ? "font-semibold text-amber-700" : "text-neutral-500"}>
              <td className="py-1" colSpan={4}>
                Unterschied {diff > 0 ? "(Konto höher)" : "(Liste höher)"}
              </td>
              <td className="py-1 text-right tabular-nums">{fmt(diff)}</td>
            </tr>
          </tbody>
        </table>
      </div>
      <p className="mt-2 text-xs text-neutral-500">
        Gehalt je Monat = letzte Gehaltsänderung bis Monatsende. Unterschiede entstehen z. B. durch Mitarbeiter, die in der Liste
        fehlen oder schon ausgeschieden sind, Minijobs, Nachzahlungen, Krankengeld-Erstattungen (AAG) oder Abbuchungen der
        Krankenkassen für einen anderen Monat.
        {ohneGehalt.length > 0 && ` ${ohneGehalt.length} Mitarbeiter haben für diesen Monat noch kein Gehalt hinterlegt.`}
      </p>
    </div>
  );
}

function RuecklageBox({
  monatLabel,
  ust,
  est,
  gewst,
  lst,
}: {
  monatLabel: string;
  ust: number;
  est: number;
  gewst: number;
  lst: LstInfo;
}) {
  // Aufs Steuer-Extrakonto: alle Steuern außer der Umsatzsteuer (die geht laufend per USt-VA vom Geschäftskonto ab).
  const gesamt = Math.max(0, est + gewst + lst.amount);
  const lines: Array<{ label: string; hint: string; value: number | null }> = [
    { label: "Einkommensteuer inkl. Soli", hint: "Monatsanteil der Jahressteuer (Steuersatz aus der Summe der erfassten Monate)", value: est },
    { label: "Gewerbesteuer", hint: "Monatsanteil der Jahressteuer (Steuersatz aus der Summe der erfassten Monate)", value: gewst },
    {
      label: "Lohnsteuer",
      hint:
        lst.source === "ist"
          ? "laut Lohnabrechnung, im Bruttolohn enthalten"
          : lst.source === "soll"
            ? lst.schaetzung
              ? "≈ Schätzung aus den Vorauszahlungen, im Bruttolohn enthalten"
              : "Soll-Betrag, im Bruttolohn enthalten"
            : "noch nicht erfasst — Betrag aus der Lohnabrechnung im Finanzamt-Abgleich eintragen",
      value: lst.source ? lst.amount : null,
    },
  ];

  return (
    <div className="rounded-2xl border-2 border-red-300 bg-red-50 shadow-sm overflow-hidden">
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 md:px-6 py-4">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-red-600 text-white">
            <AlertTriangle size={22} />
          </div>
          <div>
            <div className="text-xs font-semibold uppercase tracking-wide text-red-700">
              Aufs Steuerkonto legen — {monatLabel}
            </div>
            <div className="text-xs text-red-600/80">Alle Steuern außer der Umsatzsteuer. Dieses Geld gehört dem Finanzamt, nicht dem Gewinn.</div>
          </div>
        </div>
        <div className="text-3xl font-bold tabular-nums text-red-800">{fmt(gesamt)}</div>
      </div>
      <div className="border-t border-red-200 bg-white/60 px-4 md:px-6 py-3">
        <div className="space-y-1 text-sm">
          {lines.map((l) => (
            <div key={l.label} className="flex items-baseline justify-between gap-3">
              <span className="text-neutral-700">
                {l.label} <span className="text-xs text-neutral-400">({l.hint})</span>
              </span>
              <span className={`tabular-nums ${l.value === null ? "text-amber-600 text-xs font-medium" : "text-neutral-900"}`}>
                {l.value === null ? "fehlt" : fmt(l.value)}
              </span>
            </div>
          ))}
        </div>
        <p className="mt-3 border-t border-red-100 pt-2 text-xs text-neutral-500">
          Randnotiz, nicht in der Summe: Umsatzsteuer-Zahllast {monatLabel}{" "}
          <span className="tabular-nums font-medium text-neutral-700">{fmt(ust)}</span>
          {ust < 0 ? " (Erstattung vom Finanzamt)" : ""} — geht per USt-Voranmeldung direkt vom Geschäftskonto ab,
          mit Dauerfristverlängerung am 10. des übernächsten Monats.
        </p>
      </div>
    </div>
  );
}

// ---- „Noch offen“ aufschlüsseln: je Steuerart berechnet / bezahlt / offen + woraus der offene Betrag besteht ----
type AufteilungZeile = { label: string; betrag: number; hinweis?: string };
type AufteilungArt = { key: string; label: string; berechnet: number; bezahlt: number; offen: number; zeilen: AufteilungZeile[] };

function steuerAufteilung(
  locale: Locale,
  jahr: number,
  months: Array<{ monat: number; calc: ReturnType<typeof compute> | null }>,
  posten: SteuerPosten[],
  tax: ReturnType<typeof taxChain>
): AufteilungArt[] {
  const signed = (p: SteuerPosten) => (p.richtung === "erstattung" ? -1 : 1) * (Number(p.ist_betrag) || 0);
  const istBezahlt = (p: SteuerPosten) => (Number(p.ist_betrag) || 0) > 0 || !!p.bezahlt_am;
  const bezahltVon = (arts: SteuerArt[]) => posten.filter((p) => arts.includes(p.art)).reduce((s, p) => s + signed(p), 0);
  const faellig = (iso: string | null | undefined) => (iso ? `fällig ${fmtDate(iso)}` : undefined);
  const recorded = months.filter((r) => r.calc);
  const fehlend = 12 - recorded.length;
  const nochNichtErfasst = fehlend > 0 ? ` — ${fehlend === 1 ? "1 Monat fehlt" : `${fehlend} Monate fehlen`} noch` : "";

  // Umsatzsteuer: Zahllast der erfassten Monate + Nachmeldungen gegen das, was schon bezahlt/erstattet ist.
  // Die Monats-Zahllast kommt aus dem einheitlichen USt-Stand: abgerechnete Monate = gemeldeter Betrag.
  // Was in diesen Meldungen fehlte (Salon, nicht abgezogene EUSt), steht nur in den Nachmeldungen —
  // deshalb gehören sie zur Zahllast. Ohne sie hob die Restzeile die Nachmeldungen wieder auf.
  const nachmeldungBetrag = (p: SteuerPosten) =>
    (p.richtung === "erstattung" ? -1 : 1) * ((Number(p.soll_betrag) || 0) > 0 ? Number(p.soll_betrag) : Number(p.ist_betrag) || 0);
  const ustBerechnet =
    recorded.reduce((s, r) => {
      // Abgerechneter Monat: exakt der gezahlte/erstattete Betrag (der USt-Stand ist auf ganze Euro gerundet).
      const va = posten.find((x) => x.art === "ust_va" && x.zeitraum === `${jahr}-${String(r.monat).padStart(2, "0")}`);
      return s + (va && istBezahlt(va) ? signed(va) : r.calc!.ustZahllast);
    }, 0) +
    posten.filter((x) => x.art === "ust_nachzahlung").reduce((s, p) => s + nachmeldungBetrag(p), 0);
  const ustBezahlt = bezahltVon(["ust_va", "ust_nachzahlung"]);
  const ustZeilen: AufteilungZeile[] = [];
  for (const r of recorded) {
    const zeitraum = `${jahr}-${String(r.monat).padStart(2, "0")}`;
    const p = posten.find((x) => x.art === "ust_va" && x.zeitraum === zeitraum);
    if (p && istBezahlt(p)) continue;
    const fallback = new Date(Date.UTC(jahr, r.monat + 1, 10)).toISOString().slice(0, 10); // 10. des übernächsten Monats
    ustZeilen.push({
      label: `Voranmeldung ${monthName(locale, r.monat)} — noch nicht abgerechnet`,
      betrag: r.calc!.ustZahllast,
      hinweis: faellig(p?.faellig_am ?? fallback),
    });
  }
  for (const p of posten.filter((x) => x.art === "ust_nachzahlung" && !istBezahlt(x))) {
    ustZeilen.push({
      label: `Nachmeldung ${p.zeitraum}`,
      betrag: (p.richtung === "erstattung" ? -1 : 1) * (Number(p.soll_betrag) || 0),
      hinweis: [faellig(p.faellig_am), p.soll_schaetzung ? "Betrag geschätzt" : null].filter(Boolean).join(" · ") || undefined,
    });
  }
  const ustRest = ustBerechnet - ustBezahlt - ustZeilen.reduce((s, z) => s + z.betrag, 0);
  // Rest = nur noch Soll ≠ Zahlung bei einer bereits bezahlten Nachmeldung.
  if (Math.abs(ustRest) >= 1) {
    ustZeilen.push({
      label: ustRest > 0 ? "Nachmeldung: weniger bezahlt als angesetzt" : "Nachmeldung: mehr bezahlt als angesetzt",
      betrag: ustRest,
      hinweis: "Unterschied zwischen angesetztem Betrag und tatsächlicher Zahlung bei bereits bezahlten Nachmeldungen",
    });
  }

  // ESt / GewSt: Jahressteuer auf den Gewinn der erfassten Monate gegen die Vorauszahlungen
  const ertragsteuer = (art: "est" | "gewst", label: string, berechnet: number): AufteilungArt => {
    const vz = posten.filter((p) => p.art === `${art}_vz`);
    const bezahlt = bezahltVon([`${art}_vz`, `${art}_nachzahlung`] as SteuerArt[]);
    const letzteVz = [...vz].filter(istBezahlt).sort((a, b) => (a.bezahlt_am ?? "").localeCompare(b.bezahlt_am ?? "")).pop();
    const zeilen: AufteilungZeile[] = [];
    for (const p of vz.filter((x) => !istBezahlt(x))) {
      const betrag = (Number(p.soll_betrag) || 0) > 0 ? Number(p.soll_betrag) : Number(letzteVz?.ist_betrag) || 0;
      if (betrag > 0) zeilen.push({ label: `Vorauszahlung ${p.zeitraum}`, betrag, hinweis: faellig(p.faellig_am) });
    }
    const rest = berechnet - bezahlt - zeilen.reduce((s, z) => s + z.betrag, 0);
    if (Math.abs(rest) >= 1) {
      zeilen.push({
        label: rest > 0 ? `Nachzahlung mit dem Steuerbescheid ${jahr}` : `Erstattung mit dem Steuerbescheid ${jahr}`,
        betrag: rest,
        hinweis: `kommt nach der Steuererklärung, meist im Folgejahr${nochNichtErfasst}`,
      });
    }
    return { key: art, label, berechnet, bezahlt, offen: berechnet - bezahlt, zeilen };
  };

  const arten: AufteilungArt[] = [
    { key: "ust", label: "Umsatzsteuer", berechnet: ustBerechnet, bezahlt: ustBezahlt, offen: ustBerechnet - ustBezahlt, zeilen: ustZeilen },
    ertragsteuer("est", "Einkommensteuer inkl. Soli", tax.estGesamt),
    ertragsteuer("gewst", "Gewerbesteuer", tax.gewstJahr),
  ];
  const sonstige = bezahltVon(["sonstige"]);
  if (Math.abs(sonstige) >= 1) {
    arten.push({ key: "sonstige", label: "Sonstige Steuern", berechnet: 0, bezahlt: sonstige, offen: -sonstige, zeilen: [] });
  }
  return arten;
}

function JahresSteuerBox({
  jahr,
  berechnet,
  bezahlt,
  recordedCount,
  aufteilung,
}: {
  jahr: number;
  berechnet: number;
  bezahlt: number;
  recordedCount: number;
  aufteilung: AufteilungArt[];
}) {
  const offen = berechnet - bezahlt;
  const signedFmt = (n: number) => (n < 0 ? `−${fmt(Math.abs(n))}` : fmt(n));
  return (
    <div className="rounded-2xl border-2 border-red-300 bg-red-50 shadow-sm px-4 md:px-6 py-4">
      <div className="flex items-center gap-3 mb-3">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-red-600 text-white">
          <AlertTriangle size={22} />
        </div>
        <div>
          <div className="text-xs font-semibold uppercase tracking-wide text-red-700">Steuern {jahr} — noch offen</div>
          <div className="text-xs text-red-600/80">
            USt + ESt + GewSt auf {recordedCount} erfasste Monate, abzüglich der im Finanzamt-Abgleich erfassten Zahlungen
            (ohne Lohnsteuer/EUSt)
          </div>
        </div>
      </div>
      <div className="grid grid-cols-3 gap-3 text-center">
        <div className="rounded-xl bg-white/70 p-3">
          <div className="text-xs font-medium uppercase tracking-wide text-neutral-500">Zu zahlen</div>
          <div className="text-lg font-bold tabular-nums text-neutral-900">{fmt(berechnet)}</div>
        </div>
        <div className="rounded-xl bg-white/70 p-3">
          <div className="text-xs font-medium uppercase tracking-wide text-neutral-500">Bezahlt</div>
          <div className="text-lg font-bold tabular-nums text-emerald-700">{fmt(bezahlt)}</div>
        </div>
        <div className="rounded-xl bg-white p-3 ring-2 ring-red-300">
          <div className="text-xs font-semibold uppercase tracking-wide text-red-700">
            {offen >= 0 ? "Noch offen" : "Zu viel gezahlt"}
          </div>
          <div className={`text-2xl font-bold tabular-nums ${offen >= 0 ? "text-red-800" : "text-blue-700"}`}>{fmt(Math.abs(offen))}</div>
        </div>
      </div>

      {/* Aufschlüsselung: je Steuerart, darunter woraus der offene Betrag besteht */}
      <div className="mt-4 overflow-x-auto rounded-xl bg-white/80">
        <table className="w-full min-w-[560px] text-sm">
          <thead>
            <tr className="border-b border-red-100 text-xs uppercase tracking-wide text-neutral-500">
              <th className="px-3 py-2 text-left font-medium">Steuer</th>
              <th className="px-3 py-2 text-right font-medium whitespace-nowrap">Zu zahlen</th>
              <th className="px-3 py-2 text-right font-medium whitespace-nowrap">Bezahlt</th>
              <th className="px-3 py-2 text-right font-semibold text-red-700 whitespace-nowrap">Noch offen</th>
            </tr>
          </thead>
          <tbody>
            {aufteilung.map((a) => (
              <Fragment key={a.key}>
                <tr className="border-t border-red-100">
                  <td className="px-3 pt-2.5 pb-1 font-semibold text-neutral-900">{a.label}</td>
                  <td className="px-3 pt-2.5 pb-1 text-right tabular-nums whitespace-nowrap">{signedFmt(a.berechnet)}</td>
                  <td className="px-3 pt-2.5 pb-1 text-right tabular-nums whitespace-nowrap text-emerald-700">{signedFmt(a.bezahlt)}</td>
                  <td className={`px-3 pt-2.5 pb-1 text-right font-bold tabular-nums whitespace-nowrap ${a.offen >= 0 ? "text-red-800" : "text-blue-700"}`}>
                    {signedFmt(a.offen)}
                  </td>
                </tr>
                {a.zeilen.map((z, i) => (
                  <tr key={i} className="text-xs text-neutral-600">
                    <td className="py-1 pl-6 pr-3" colSpan={3}>
                      <span className="text-neutral-400">└ </span>
                      {z.label}
                      {z.hinweis && <span className="ml-1.5 text-neutral-400">· {z.hinweis}</span>}
                    </td>
                    <td className={`px-3 py-1 text-right tabular-nums whitespace-nowrap ${z.betrag >= 0 ? "text-neutral-700" : "text-blue-700"}`}>{signedFmt(z.betrag)}</td>
                  </tr>
                ))}
              </Fragment>
            ))}
            <tr className="border-t-2 border-red-200 font-bold">
              <td className="px-3 py-2">Summe</td>
              <td className="px-3 py-2 text-right tabular-nums whitespace-nowrap">{signedFmt(berechnet)}</td>
              <td className="px-3 py-2 text-right tabular-nums whitespace-nowrap text-emerald-700">{signedFmt(bezahlt)}</td>
              <td className={`px-3 py-2 text-right tabular-nums whitespace-nowrap ${offen >= 0 ? "text-red-800" : "text-blue-700"}`}>{signedFmt(offen)}</td>
            </tr>
          </tbody>
        </table>
        <p className="px-3 pb-2 pt-1 text-xs text-neutral-500">
          Negative Beträge (blau) = zurück vom Finanzamt bzw. zu viel gezahlt. Einkommen- und Gewerbesteuer sind auf den Gewinn
          der erfassten Monate gerechnet (ledig, ohne Sonderausgaben — eher Obergrenze).
        </p>
      </div>
    </div>
  );
}

// ---- Finanzamt Soll/Ist-Abgleich (Monat) ----
// Monatliche Steuerarten werden ihrem Zeitraum zugeordnet, nicht dem Fälligkeitsmonat.
const MONTHLY_ARTS: SteuerArt[] = ["ust_va", "eust", "lst_anmeldung"];

// Fälligkeit Lohnsteuer-Anmeldung: 10. des Folgemonats, Wochenende → nächster Montag.
function lstDueDate(jahr: number, monat: number): string {
  const d = new Date(Date.UTC(monat === 12 ? jahr + 1 : jahr, monat === 12 ? 0 : monat, 10));
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6) d.setUTCDate(d.getUTCDate() + 1);
  return d.toISOString().slice(0, 10);
}

function fmtDate(iso: string | null) {
  if (!iso) return "—";
  const [y, m, d] = iso.split("-");
  return `${d}.${m}.${y}`;
}

function FinanzamtAbgleich({
  locale,
  jahr,
  monat,
  posten,
  ustBerechnet,
  berechnetGrob = false,
  personnelBrutto,
  onPostenSaved,
}: {
  locale: Locale;
  jahr: number;
  monat: number;
  posten: SteuerPosten[];
  ustBerechnet: number;
  /** Monat ist nicht erfasst — Rechner läuft mit übernommenen Werten eines anderen Monats. */
  berechnetGrob?: boolean;
  personnelBrutto: number;
  onPostenSaved: (p: SteuerPosten) => void;
}) {
  const zeitraum = `${jahr}-${String(monat).padStart(2, "0")}`;
  const artLabel = (a: SteuerArt) => t(locale, `finance.tax_ledger.art.${a}`);

  const ustRow = posten.find((p) => p.art === "ust_va" && p.zeitraum === zeitraum) ?? null;
  const eustRow = posten.find((p) => p.art === "eust" && p.zeitraum === zeitraum) ?? null;
  const lstRow = posten.find((p) => p.art === "lst_anmeldung" && p.zeitraum === zeitraum) ?? null;

  // Weitere Posten, die in diesem Monat fällig sind (ESt-VZ, GewSt-VZ, Nachzahlungen, …).
  // Monatliche Arten stehen nur in ihrem eigenen Zeitraum — sonst erschiene z.B. die
  // USt-VA/Lohnsteuer des Vormonats (fällig am 10.) hier ein zweites Mal.
  const monthStart = `${zeitraum}-01`;
  const monthEnd = `${jahr}-${String(monat).padStart(2, "0")}-31`;
  const dueRows = posten.filter(
    (p) =>
      !MONTHLY_ARTS.includes(p.art) &&
      p.faellig_am &&
      p.faellig_am >= monthStart &&
      p.faellig_am <= monthEnd
  );

  // ---- Hinweise (Abweichungen & Auffälligkeiten) ----
  const hints: Array<{ tone: "warn" | "info"; text: string }> = [];
  // Erstattungen mit Minus: + = Zahlung ans Finanzamt, − = Erstattung (16.11.2026: Sep-Erstattung stand ohne Vorzeichen da)
  const ustIst = (ustRow?.richtung === "erstattung" ? -1 : 1) * (Number(ustRow?.ist_betrag) || 0);
  if (!berechnetGrob && ustIst !== 0 && Math.abs(ustIst - ustBerechnet) > Math.max(50, Math.abs(ustBerechnet) * 0.05)) {
    hints.push({
      tone: "warn",
      text: `${t(locale, "finance.fa.ust_diff_warn")} (${t(locale, "finance.fa.calculated")}: ${fmt(ustBerechnet)}, ${t(locale, "finance.fa.ist")}: ${fmt(ustIst)}, ${t(locale, "finance.fa.diff")}: ${fmt(ustIst - ustBerechnet)})`,
    });
  }
  const now = new Date();
  const currentYm = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  if (zeitraum < currentYm && (!eustRow || (Number(eustRow.ist_betrag) || 0) <= 0)) {
    hints.push({ tone: "info", text: t(locale, "finance.fa.eust_missing") });
  }

  // Lohnsteuer: fehlt sie nach Fälligkeit, obwohl Löhne gezahlt wurden? Quote plausibel?
  const lstIst = Number(lstRow?.ist_betrag) || 0;
  const lstDue = lstRow?.faellig_am ?? lstDueDate(jahr, monat);
  const todayIso = now.toISOString().slice(0, 10);
  if (personnelBrutto > 0 && lstIst <= 0 && lstDue < todayIso) {
    hints.push({ tone: "warn", text: `Lohnsteuer für ${zeitraum} ist seit ${fmtDate(lstDue)} fällig, aber noch nicht erfasst — Betrag aus der Lohnabrechnung eintragen.` });
  }
  if (lstIst > 0 && personnelBrutto > 0) {
    const quote = lstIst / personnelBrutto;
    if (quote > 0.35) {
      hints.push({ tone: "warn", text: `Lohnsteuer ungewöhnlich hoch: ${pct(quote)} der Bruttolöhne (${fmt(personnelBrutto)}). Üblich sind ca. 5–25 % — Betrag oder Mitarbeiterliste prüfen.` });
    } else if (quote < 0.02) {
      hints.push({ tone: "info", text: `Lohnsteuer sehr niedrig: ${pct(quote)} der Bruttolöhne (${fmt(personnelBrutto)}). Plausibel nur bei vielen Minijobs/Azubis — sonst prüfen.` });
    }
  }

  for (const p of [ustRow, eustRow, lstRow, ...dueRows]) {
    if (!p) continue;
    // Von Hand eingetragen, aber das Konto sagt etwas anderes
    if (p.bank_betrag !== null && p.ist_quelle === "manuell" && Math.abs(Math.abs(Number(p.bank_betrag)) - (Number(p.ist_betrag) || 0)) > 0.01) {
      hints.push({
        tone: "warn",
        text: `${artLabel(p.art)} ${p.zeitraum}: eingetragen ${fmt(Number(p.ist_betrag) || 0)}, laut Kontoumsätzen ${fmt(Math.abs(Number(p.bank_betrag)))}${Number(p.bank_betrag) < 0 ? " (Erstattung)" : ""} — bitte prüfen.`,
      });
    }
    if (p.bezahlt_am && p.faellig_am) {
      const late = (new Date(p.bezahlt_am).getTime() - new Date(p.faellig_am).getTime()) / 86_400_000;
      if (late > 14) {
        hints.push({
          tone: "warn",
          text: `${artLabel(p.art)} ${p.zeitraum}: ${t(locale, "finance.fa.late")} (fällig ${fmtDate(p.faellig_am)}, gezahlt ${fmtDate(p.bezahlt_am)})`,
        });
      }
    }
    if (p.richtung === "erstattung" && Number(p.soll_betrag) > 0 && (Number(p.ist_betrag) || 0) <= 0) {
      hints.push({ tone: "info", text: `${artLabel(p.art)} ${p.zeitraum}: ${t(locale, "finance.fa.refund_open")} (${fmt(Number(p.soll_betrag))})` });
    }
  }

  const rows: Array<{
    key: string;
    label: string;
    row: SteuerPosten | null;
    art: SteuerArt;
    zeitraum: string;
    berechnet: number | null;
  }> = [
    { key: "ust", label: artLabel("ust_va"), row: ustRow, art: "ust_va", zeitraum, berechnet: ustBerechnet },
    { key: "eust", label: artLabel("eust"), row: eustRow, art: "eust", zeitraum, berechnet: null },
    { key: "lst", label: artLabel("lst_anmeldung"), row: lstRow, art: "lst_anmeldung", zeitraum, berechnet: null },
    ...dueRows.map((p) => ({
      key: p.id,
      label: `${artLabel(p.art)} (${p.zeitraum})`,
      row: p as SteuerPosten | null,
      art: p.art,
      zeitraum: p.zeitraum,
      berechnet: null,
    })),
  ];

  return (
    <SectionCard title={t(locale, "finance.fa.title")} color="red">
      <p className="text-xs text-neutral-500 mb-3">{t(locale, "finance.fa.subtitle")}</p>
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-neutral-200">
            <Th>{t(locale, "finance.fa.posten")}</Th>
            <Th right>{t(locale, "finance.fa.calculated")}</Th>
            <Th right>{t(locale, "finance.fa.soll")}</Th>
            <Th right>{t(locale, "finance.fa.ist")}</Th>
            <Th right>{t(locale, "finance.fa.diff")}</Th>
            <Th right>Bezahlt am</Th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ key, label, row, art, zeitraum: zr, berechnet }) => {
            const vz = row?.richtung === "erstattung" ? -1 : 1;
            const ist = vz * (Number(row?.ist_betrag) || 0);
            const soll = vz * (Number(row?.soll_betrag) || 0);
            const vergleich = berechnet ?? soll;
            const diff = ist !== 0 && vergleich !== 0 && !(berechnet !== null && berechnetGrob) ? ist - vergleich : null;
            const diffWarn = diff !== null && Math.abs(diff) > Math.max(50, Math.abs(vergleich) * 0.05);
            return (
              <tr key={key} className="border-b border-neutral-100">
                <td className="py-1.5 text-neutral-700">{label}</td>
                <td className="py-1.5 text-right tabular-nums">
                  {berechnet !== null ? <BetragMitRichtung wert={berechnet} /> : "—"}
                  {berechnet !== null && berechnetGrob && (
                    <span className="block text-[10px] font-medium text-amber-700" title="Für diesen Monat sind keine eigenen Werte erfasst — der Rechner nutzt übernommene Werte. Nur grobe Orientierung.">
                      ≈ grob, Monat nicht erfasst
                    </span>
                  )}
                </td>
                <td className="py-1.5 text-right tabular-nums text-neutral-500">
                  {row && soll !== 0 ? <BetragMitRichtung wert={soll} /> : "—"}
                  {row && Number(row.soll_betrag) !== 0 && row.soll_schaetzung && (
                    <span className="block text-[10px] font-medium text-amber-700" title="Nur eine Schätzung — echten Wert in den Vorauszahlungen eintragen">
                      ≈ Schätzung
                    </span>
                  )}
                </td>
                <td className="py-1.5 text-right whitespace-nowrap">
                  {row?.ist_quelle === "bank" && (
                    <span className="mr-1 text-[10px] font-medium rounded px-1.5 py-0.5 bg-blue-50 text-blue-700" title="Aus den Kontoumsätzen übernommen">
                      Bank
                    </span>
                  )}
                  <IstField
                    row={row}
                    art={art}
                    zeitraum={zr}
                    jahr={jahr}
                    onSaved={onPostenSaved}
                  />
                </td>
                <td className={`py-1.5 text-right tabular-nums ${diff === null ? "text-neutral-400" : diffWarn ? "text-amber-600 font-semibold" : "text-neutral-600"}`}>
                  {diff !== null ? fmt(diff) : "—"}
                </td>
                <td className="py-1.5 text-right tabular-nums text-neutral-500 text-xs">{fmtDate(row?.bezahlt_am ?? null)}</td>
              </tr>
            );
          })}
          {dueRows.length === 0 && (
            <tr>
              <td colSpan={6} className="py-2 text-xs text-neutral-400">{t(locale, "finance.fa.none")}</td>
            </tr>
          )}
        </tbody>
      </table>
      {hints.length > 0 && (
        <div className="mt-3 space-y-1.5">
          {hints.map((h, i) => (
            <div
              key={i}
              className={`flex items-start gap-2 text-xs rounded-lg px-3 py-2 ${h.tone === "warn" ? "bg-amber-50 text-amber-800" : "bg-blue-50 text-blue-800"}`}
            >
              <AlertTriangle size={14} className="shrink-0 mt-0.5" />
              {h.text}
            </div>
          ))}
        </div>
      )}
      <p className="text-xs text-neutral-400 mt-3">{t(locale, "finance.fa.ledger_hint")}</p>
    </SectionCard>
  );
}

/** Betrag mit Richtung: positiv = Zahlung ans Finanzamt, negativ = Erstattung (grün, mit Minus). */
function BetragMitRichtung({ wert }: { wert: number }) {
  if (wert >= 0) return <>{fmt(wert)}</>;
  return (
    <span className="text-emerald-700" title="Erstattung vom Finanzamt">
      −{fmt(-wert)} <span className="text-[10px] font-medium">Erstattung</span>
    </span>
  );
}

// Ist-Betrag-Feld: speichert beim Verlassen direkt in den Steuer-Ledger (steuer_posten)
function IstField({
  row,
  art,
  zeitraum,
  jahr,
  onSaved,
}: {
  row: SteuerPosten | null;
  art: SteuerArt;
  zeitraum: string;
  jahr: number;
  onSaved: (p: SteuerPosten) => void;
}) {
  const value = Number(row?.ist_betrag) || 0;
  const [text, setText] = useState(() => fmtEdit(value));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(false);
  useEffect(() => {
    setText(fmtEdit(Number(row?.ist_betrag) || 0));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [row?.id, row?.ist_betrag]);

  async function commit() {
    const n = parseNum(text);
    setText(fmtEdit(n));
    if (n === value) return;
    setBusy(true);
    setErr(false);
    const res = await upsertSteuerIst({ id: row?.id ?? null, art, zeitraum, jahr, ist_betrag: n });
    setBusy(false);
    if (res.ok && res.posten) onSaved(res.posten);
    else setErr(true);
  }

  return (
    <span className="inline-flex items-center gap-1">
      {busy && <Loader2 size={12} className="animate-spin text-neutral-400" />}
      <input
        type="text"
        inputMode="decimal"
        value={text}
        disabled={busy}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        }}
        className={`rounded-lg border px-2 py-1 text-sm text-right tabular-nums w-24 focus:ring-2 focus:ring-neutral-900 focus:outline-none bg-white ${err ? "border-red-400" : "border-neutral-300"}`}
      />
    </span>
  );
}

// ---- Editierbares Zahlenfeld (deutsches Format: Komma als Dezimaltrenner) ----
function parseNum(s: string): number {
  const v = s.trim();
  if (!v) return 0;
  const norm = v.includes(",") ? v.replace(/\./g, "").replace(",", ".") : v;
  const x = Number(norm);
  return Number.isFinite(x) ? x : 0;
}
function fmtEdit(n: number): string {
  return String(Math.round(n * 100) / 100).replace(".", ",");
}

function NumField({ value, onCommit, className }: { value: number; onCommit: (n: number) => void; className?: string }) {
  const [text, setText] = useState(() => fmtEdit(value));
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (!focused) setText(fmtEdit(value));
  }, [value, focused]);
  return (
    <input
      type="text"
      inputMode="decimal"
      value={text}
      onFocus={() => setFocused(true)}
      onBlur={() => {
        setFocused(false);
        setText(fmtEdit(parseNum(text)));
      }}
      onChange={(e) => {
        setText(e.target.value);
        onCommit(parseNum(e.target.value));
      }}
      className={className}
    />
  );
}

// ---- Sub-components ----

function SectionCard({ title, color, children }: { title: string; color: "blue" | "orange" | "red" | "green"; children: React.ReactNode }) {
  const colorMap = {
    blue: "border-l-blue-500",
    orange: "border-l-amber-500",
    red: "border-l-red-500",
    green: "border-l-emerald-500",
  };
  return (
    <div className={`bg-white rounded-2xl border border-neutral-200 shadow-sm overflow-hidden border-l-4 ${colorMap[color]}`}>
      <div className="px-4 md:px-6 py-3 bg-neutral-50 border-b border-neutral-200">
        <h2 className="text-sm font-semibold text-neutral-900 uppercase tracking-wide">{title}</h2>
      </div>
      <div className="px-4 md:px-6 py-4">{children}</div>
    </div>
  );
}

function SubSection({ title, right, children }: { title: string; right?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="mb-6 last:mb-0">
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-neutral-800">{title}</h3>
        {right}
      </div>
      {children}
    </div>
  );
}

function Th({ children, right }: { children: React.ReactNode; right?: boolean }) {
  return (
    <th className={`py-2 text-xs font-medium text-neutral-500 uppercase tracking-wide ${right ? "text-right" : "text-left"}`}>
      {children}
    </th>
  );
}

function KpiCard({ label, value, desc }: { label: string; value: string; desc: string }) {
  return (
    <div className="bg-neutral-50 rounded-xl p-3 text-center">
      <div className="text-xs font-medium text-neutral-500 uppercase tracking-wide">{label}</div>
      <div className="text-lg font-bold text-neutral-900 mt-1 tabular-nums">{value}</div>
      <div className="text-xs text-neutral-400 mt-0.5">{desc}</div>
    </div>
  );
}

// Herkunft des Shop-Umsatzes: aus Shopify (Standard) oder von Hand überschrieben
function SalonHinweis({
  umsatz,
  aktiv,
  laufend,
  onManuell,
  onKonto,
}: {
  umsatz: SalonUmsatzMonat;
  aktiv: boolean;
  laufend: boolean;
  onManuell: () => void;
  onKonto: () => void;
}) {
  const e = (n: number) => n.toLocaleString("de-DE", { maximumFractionDigits: 0 }) + " €";
  const teile = [
    { l: "Karte (Nexi)", w: umsatz.karte },
    { l: "Treatwell online", w: umsatz.online },
    { l: "Bareinzahlungen", w: umsatz.bar },
    { l: "Sonstige", w: umsatz.sonstige },
  ].filter((t) => Math.abs(t.w) >= 1);
  return (
    <div className={`rounded-lg px-3 py-2 text-xs ${aktiv ? "bg-neutral-50 text-neutral-800" : "bg-neutral-50 text-neutral-600"}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span>
          {aktiv ? "Automatisch aus dem Treatwell-Konto" : "Von Hand eingetragen — Treatwell-Konto zeigt"}:{" "}
          {teile.map((t, i) => (
            <span key={t.l}>
              {i > 0 && " + "}
              {t.l} <b className="tabular-nums">{e(t.w)}</b>
            </span>
          ))}{" "}
          = <b className="tabular-nums">{e(umsatz.brutto)}</b>
          {laufend && " · Monat läuft noch"}
        </span>
        <button onClick={aktiv ? onManuell : onKonto} className="font-medium underline-offset-2 hover:underline">
          {aktiv ? "Von Hand eintragen" : "Aus dem Konto übernehmen"}
        </button>
      </div>
      <div className="mt-1 opacity-70">
        Eingänge nach Buchungstag. Bargeld zählt nur, soweit es eingezahlt wurde; Kartenzahlungen kommen 1–2 Tage später aufs Konto.
      </div>
    </div>
  );
}

function ShopifyHinweis({
  umsatz,
  aktiv,
  laufend,
  laedt,
  fehler,
  onAktualisieren,
  onManuell,
  onShopify,
}: {
  umsatz: ShopifyUmsatzMonat;
  aktiv: boolean;
  laufend: boolean;
  laedt: boolean;
  fehler: string | null;
  onAktualisieren: () => void;
  onManuell: () => void;
  onShopify: () => void;
}) {
  const e = (n: number) => n.toLocaleString("de-DE", { maximumFractionDigits: 0 }) + " €";
  const stand = new Date(umsatz.stand).toLocaleString("de-DE", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Europe/Berlin",
  });
  const kanaele = Object.entries(umsatz.kanaele).sort((a, b) => b[1] - a[1]);
  return (
    <div className={`rounded-lg px-3 py-2 text-xs ${aktiv ? "bg-neutral-50 text-neutral-800" : "bg-neutral-50 text-neutral-600"}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span>
          {aktiv ? "Automatisch aus Shopify" : "Von Hand eingetragen — Shopify meldet"}:{" "}
          <b className="tabular-nums">{e(umsatz.brutto)}</b> Bestellungen − <b className="tabular-nums">{e(umsatz.erstattet)}</b>{" "}
          <span title="Nach Erstattungsdatum gebucht, auch auf ältere Bestellungen — wie in Shopify-Analytics und für die USt (§ 17 UStG)">
            im Monat gebuchte Erstattungen
          </span>{" "}
          = <b className="tabular-nums">{e(umsatz.netto)}</b> · {umsatz.bestellungen.toLocaleString("de-DE")} Bestellungen ·
          Stand {stand}
          {laufend && " · Monat läuft noch"}
        </span>
        <span className="flex items-center gap-3">
          <button onClick={onAktualisieren} disabled={laedt} className="flex items-center gap-1 font-medium hover:underline disabled:opacity-50">
            <RefreshCw size={12} className={laedt ? "animate-spin" : ""} />
            Aktualisieren
          </button>
          {aktiv ? (
            <button onClick={onManuell} className="flex items-center gap-1 font-medium hover:underline">
              <Pencil size={12} />
              Manuell eintragen
            </button>
          ) : (
            <button onClick={onShopify} className="font-medium hover:underline">
              Shopify-Wert übernehmen
            </button>
          )}
        </span>
      </div>
      {kanaele.length > 0 && (
        <div className="mt-1 text-[11px] opacity-80">
          Davon {kanaele.map(([k, v]) => `${k} ${e(v)}`).join(" · ")} (brutto vor Erstattungen, ohne Stornos)
        </div>
      )}
      {fehler && <div className="mt-1 text-red-700">{fehler}</div>}
    </div>
  );
}
