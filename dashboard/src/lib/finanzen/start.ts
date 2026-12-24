import { createServiceClient } from "@/lib/supabase/server";
import { ladeKontoVerlauf, ladePrognose } from "@/lib/liquiditaet/daten";
import { ladeHy, ladeSteuerKasse } from "@/lib/cockpit/daten";
import type { SteuerKasseDaten } from "@/lib/cockpit/typen";
import { ladeUstMonate, SALON_NACHMELDUNG_ZEITRAUM, ustFaelligkeit, type UstMonat } from "@/lib/steuer/ust-monate";
import { KATEGORIE_BY_KEY } from "@/lib/bank/kategorien";
import { kontoZweck } from "@/lib/bank/konten";

export type Ampel = "gruen" | "gelb" | "rot" | "info";

/**
 * Stand einer USt-Voranmeldung:
 * bezahlt/erstattet = Geld ist geflossen (Ist im Ledger) · gemeldet = Voranmeldung abgegeben, Geld noch nicht da ·
 * geschaetzt = noch keine Voranmeldung, aus den Umsätzen gerechnet · laufend = aktueller Monat, hochgerechnet.
 */
export type UstStatus = "bezahlt" | "erstattet" | "gemeldet" | "geschaetzt" | "laufend";
/** Woraus eine geschätzte Zahllast besteht: USt auf Umsätze − Vorsteuer − Einfuhrumsatzsteuer. */
export interface UstDetail { ust: number; vorsteuer: number; eust: number }

export interface FinanzStart {
  stand: string;
  konten: { gesamt: number; liste: Array<{ name: string; saldo: number; stand: string }> };
  liquiditaet: { tiefpunkt: { datum: string; saldo: number }; puffer: number; ende: { datum: string; saldo: number } | null };
  umsatz: { monat: string; shop: number; salon: number; jahrShop: number; jahrSalon: number; vorjahrMonatShop: number | null };
  ust: {
    monate: UstMonat[];
    abgerechnet: number;
    offen: number;
    offeneMonate: Array<{ monat: string; betrag: number; faellig: string }>;
    /** USt auf Salon-Umsätze, die in abgegebenen Voranmeldungen fehlen (offene Nachzahlung). */
    salonNachmeldung: { von: string; bis: string; betrag: number } | null;
  };
  /** USt je Monat mit Zahlungsstand + was noch kommt (+ = ans Finanzamt, − = Erstattung). */
  ustPlan: {
    jahr: number;
    monate: Array<{ monat: string; betrag: number; status: UstStatus; faellig: string; datum: string | null; bisher: number | null; detail: UstDetail | null }>;
    bezahlt: number;
    erstattet: number;
    offen: Array<{ label: string; betrag: number; faellig: string; status: UstStatus; detail: UstDetail | null }>;
    offenSumme: number;
  };
  /** Kontostand (Sparkasse + Gehaltskonto) der letzten 60 Tage + Vorschau. */
  kontoKurve: Array<{ datum: string; ist: number | null; prognose: number | null }>;
  /** Umsatz je Monat (Shop + Salon, inkl. USt nach Erstattungen) mit Shop-Vorjahr. */
  umsatzMonate: Array<{ monat: string; shop: number; salon: number; vorjahr: number | null }>;
  steuerTermine: Array<{ datum: string; label: string; betrag: number; geschaetzt: boolean }>;
  fixkosten: { summe: number; posten: Array<{ label: string; monat: number; gruppe: "gehalt" | "betrieb" }> };
  /** Gewinn je Monat des laufenden Jahres — gleiche Rechnung und Zahlen wie Einnahmen & Ausgaben (netto). */
  gewinnMonate: Array<{ monat: string; umsatz: number; ware: number; kosten: number; gewinn: number; laufend: boolean }>;
  checks: Array<{ titel: string; wert: string; text: string; ampel: Ampel; href: string }>;
  hy: { score: number; delta30: number | null; kg: number; schulden: number } | null;
  /** Einkommen- und Gewerbesteuer des Jahres: gezahlt, offen, Prognose aus dem Gewinn (gleiche Rechnung wie die Steuerkasse). */
  estGewst: SteuerKasseDaten["jahr"] | null;
}

const r0 = (n: number) => Math.round(n);
const plusMonate = (ym: string, n: number) => {
  const [y, m] = ym.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
};
const eurKurz = (n: number) => `${Math.round(n).toLocaleString("de-DE")} €`;
const MONATE_LANG = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];
const mNameLang = (ym: string) => MONATE_LANG[Number(ym.slice(5, 7)) - 1] ?? ym;

async function alle<T>(q: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; from < 50_000; from += 1000) {
    const { data, error } = await q(from, from + 999);
    if (error) throw new Error(error.message);
    out.push(...(data ?? []));
    if (!data || data.length < 1000) break;
  }
  return out;
}

/** Alles für die Finanz-Startseite — aus denselben Quellen wie Liquidität, HY-Score und USt-Übersicht. */
export async function ladeFinanzStart(): Promise<FinanzStart> {
  const sb = createServiceClient();
  const heute = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Berlin" });
  const jahr = Number(heute.slice(0, 4));
  const aktMonat = heute.slice(0, 7);
  const cfVon = `${plusMonate(aktMonat, -6)}-01`;

  const [{ roh, einstellungen: e, ergebnis: p }, hy, ustMonate, tx, shop, kasse, ustPosten] = await Promise.all([
    ladePrognose(),
    ladeHy(),
    ladeUstMonate(jahr, sb),
    alle<{ account_iban: string | null; booking_date: string; amount: number; kategorie: string | null; steuer_split: Array<{ art: string; betrag: number }> | null }>((from, to) =>
      sb.from("bank_transactions").select("account_iban, booking_date, amount, kategorie, steuer_split").gte("booking_date", cfVon).order("booking_date").order("id").range(from, to),
    ),
    sb.from("shopify_umsatz_monat").select("monat, netto").gte("monat", `${jahr - 1}-01`).then((r) => (r.data ?? []) as Array<{ monat: string; netto: number }>),
    // ESt/GewSt-Jahr aus der Steuerkasse (ladePrognose ist per Request gecacht, kein Doppel-Laden)
    ladeSteuerKasse().catch((err) => {
      console.error("[finanzen/start] Steuerkasse", err);
      return null;
    }),
    sb.from("steuer_posten").select("art, zeitraum, richtung, soll_betrag, soll_schaetzung, faellig_am, ist_betrag, bezahlt_am")
      .eq("jahr", jahr).in("art", ["ust_va", "ust_nachzahlung"])
      .then((r) => (r.data ?? []) as Array<{ art: string; zeitraum: string; richtung: string; soll_betrag: number; soll_schaetzung: boolean | null; faellig_am: string | null; ist_betrag: number; bezahlt_am: string | null }>),
  ]);
  const verlauf = await ladeKontoVerlauf(sb, roh, e).catch((err) => {
    console.error("[finanzen/start] Kontoverlauf", err);
    return [];
  });

  // ── Konten ──
  const liste = roh.bankSalden.map((b) => ({
    name: b.iban === "PAYPAL" ? "PayPal" : kontoZweck(b.iban) ?? `Konto …${b.iban.slice(-4)}`,
    saldo: r0(b.saldo),
    stand: b.stand,
  }));
  const konten = { gesamt: r0(liste.reduce((s, k) => s + k.saldo, 0)), liste: liste.sort((a, b) => b.saldo - a.saldo) };

  // ── Umsatz ──
  const shopBy = new Map(shop.map((r) => [r.monat, Number(r.netto)]));
  const SALON = "DE56290501010084626001";
  const salonMonat = tx.filter((t) => t.account_iban === SALON && (t.kategorie ?? "").startsWith("ein_") && t.booking_date.startsWith(aktMonat)).reduce((s, t) => s + Number(t.amount), 0);
  const jahrShop = [...shopBy.entries()].filter(([m]) => m.startsWith(String(jahr))).reduce((s, [, v]) => s + v, 0);
  const jahrSalon = ustMonate.reduce((s, m) => s + m.salon, 0);
  const umsatz = {
    monat: aktMonat,
    shop: r0(shopBy.get(aktMonat) ?? 0),
    salon: r0(salonMonat),
    jahrShop: r0(jahrShop),
    jahrSalon: r0(jahrSalon),
    vorjahrMonatShop: shopBy.has(`${jahr - 1}-${aktMonat.slice(5)}`) ? r0(shopBy.get(`${jahr - 1}-${aktMonat.slice(5)}`)!) : null,
  };

  // ── Umsatzsteuer ──
  const fest = (m: UstMonat) => m.finanzamt !== null && m.quelle !== "schaetzung";
  const faellig = ustFaelligkeit;
  const offeneMonate = ustMonate.filter((m) => !fest(m)).map((m) => ({ monat: m.monat, betrag: m.berechnet, faellig: faellig(m.monat) }));
  // Ohne Salon gemeldete Monate: USt auf den Salon ist eine offene Nachzahlung (siehe SALON_NICHT_GEMELDET)
  const salonLuecke = ustMonate.filter((m) => m.salonFehlt && !m.salonNachgemeldet);
  const salonNachmeldung = salonLuecke.length
    ? { von: salonLuecke[0].monat, bis: salonLuecke[salonLuecke.length - 1].monat, betrag: r0(salonLuecke.reduce((s, m) => s + m.salonUst, 0)) }
    : null;
  const ust = {
    monate: ustMonate,
    abgerechnet: r0(ustMonate.filter(fest).reduce((s, m) => s + (m.finanzamt ?? 0), 0)),
    offen: r0(
      offeneMonate.reduce((s, m) => s + m.betrag, 0) +
        (salonNachmeldung?.betrag ?? 0) +
        // weitere offene USt-Posten (z.B. nicht abgezogene EUSt → Erstattung, negativ)
        ustPosten
          .filter((x) => x.art === "ust_nachzahlung" && x.zeitraum !== SALON_NACHMELDUNG_ZEITRAUM && Number(x.ist_betrag) === 0)
          .reduce((s, x) => s + (x.richtung === "erstattung" ? -1 : 1) * Number(x.soll_betrag), 0),
    ),
    offeneMonate,
    salonNachmeldung,
  };

  // ── USt-Plan: je Monat bezahlt / gemeldet / berechnet, dazu was noch offen ist ──
  // Einheitlicher Stand aus ladeUstMonate (m.stand) — dieselben Werte wie Vorauszahlungen, Liquidität,
  // Einnahmen & Ausgaben. Laufender Monat: Prognose der Liquiditätsvorschau (gleicher Betrag wie dort),
  // nur ohne Prognose-Event die Hochrechnung des bisherigen Monats.
  const tagHeute = Number(heute.slice(8, 10));
  const tageImMonat = new Date(Date.UTC(jahr, Number(aktMonat.slice(5)), 0)).getUTCDate();
  const prognoseUst = new Map(p.ereignisse.filter((x) => x.steuer === "ust" && x.ustMonat).map((x) => [x.ustMonat!, -x.betrag]));
  const planMonate: FinanzStart["ustPlan"]["monate"] = ustMonate.map((m) => {
    const st = m.stand;
    if (st.status === "bezahlt" || st.status === "erstattet")
      return { monat: m.monat, betrag: st.betrag, status: st.status, faellig: st.faellig, datum: st.datum, bisher: null, detail: null };
    if (st.status === "gemeldet")
      return { monat: m.monat, betrag: st.betrag, status: "gemeldet", faellig: st.faellig, datum: null, bisher: null, detail: null };
    if (st.status === "laufend") {
      const prog = prognoseUst.get(m.monat);
      if (prog !== undefined) return { monat: m.monat, betrag: r0(prog), status: "laufend", faellig: st.faellig, datum: null, bisher: m.berechnet, detail: null };
      // Umsatz-USt auf den ganzen Monat hochrechnen; Vorsteuer/EUSt wie bisher gebucht (vorsichtig = eher zu hoch)
      const ustHoch = r0((m.ust * tageImMonat) / Math.max(1, tagHeute));
      return { monat: m.monat, betrag: ustHoch - m.vorsteuer - m.eust, status: "laufend", faellig: st.faellig, datum: null, bisher: m.berechnet, detail: { ust: ustHoch, vorsteuer: m.vorsteuer, eust: m.eust } };
    }
    return { monat: m.monat, betrag: st.betrag, status: "geschaetzt", faellig: st.faellig, datum: null, bisher: null, detail: { ust: m.ust, vorsteuer: m.vorsteuer, eust: m.eust } };
  });
  const salonPosten = ustPosten.find((x) => x.art === "ust_nachzahlung" && x.zeitraum === SALON_NACHMELDUNG_ZEITRAUM);
  const offenPlan: FinanzStart["ustPlan"]["offen"] = planMonate
    .filter((m) => m.status !== "bezahlt" && m.status !== "erstattet")
    .map((m) => ({ label: `USt ${mNameLang(m.monat)}`, betrag: m.betrag, faellig: m.faellig, status: m.status, detail: m.detail }));
  if (salonPosten ? Number(salonPosten.ist_betrag) === 0 : !!salonNachmeldung) {
    offenPlan.push({
      label: `Nachmeldung Salon ${salonNachmeldung ? `${mNameLang(salonNachmeldung.von)}–${mNameLang(salonNachmeldung.bis)}` : "Jul–Okt"}`,
      betrag: r0(salonPosten && Number(salonPosten.soll_betrag) ? Number(salonPosten.soll_betrag) : salonNachmeldung?.betrag ?? 0),
      faellig: salonPosten?.faellig_am?.slice(0, 10) ?? faellig(aktMonat),
      status: salonPosten && !salonPosten.soll_schaetzung ? "gemeldet" : "geschaetzt",
      detail: null,
    });
  }
  // Weitere offene USt-Posten (z.B. nicht abgezogene EUSt als erwartete Erstattung): + Zahlung, − Erstattung
  for (const x of ustPosten) {
    if (x.art !== "ust_nachzahlung" || x.zeitraum === SALON_NACHMELDUNG_ZEITRAUM || Number(x.ist_betrag) !== 0 || !Number(x.soll_betrag)) continue;
    offenPlan.push({
      label: x.richtung === "erstattung" ? `Erstattung ${x.zeitraum}` : `Nachmeldung ${x.zeitraum}`,
      betrag: r0((x.richtung === "erstattung" ? -1 : 1) * Number(x.soll_betrag)),
      faellig: x.faellig_am?.slice(0, 10) ?? faellig(aktMonat),
      status: x.soll_schaetzung ? "geschaetzt" : "gemeldet",
      detail: null,
    });
  }
  offenPlan.sort((a, b) => a.faellig.localeCompare(b.faellig));
  const ustPlan: FinanzStart["ustPlan"] = {
    jahr,
    monate: planMonate,
    bezahlt: r0(planMonate.filter((m) => m.status === "bezahlt").reduce((s, m) => s + m.betrag, 0)),
    erstattet: r0(-planMonate.filter((m) => m.status === "erstattet").reduce((s, m) => s + m.betrag, 0)),
    offen: offenPlan,
    offenSumme: r0(offenPlan.reduce((s, x) => s + x.betrag, 0)),
  };

  // ── Kontostand: letzte 60 Tage (Buchungen) + Vorschau ──
  const kurveVon = new Date(Date.parse(`${heute}T12:00:00Z`) - 60 * 864e5).toISOString().slice(0, 10);
  const kontoKurve: FinanzStart["kontoKurve"] = [
    ...verlauf.filter((v) => v.datum >= kurveVon && v.datum < p.start).map((v) => ({ datum: v.datum, ist: r0(v.saldo), prognose: null })),
    ...p.tage.map((t, i) => ({ datum: t.datum, ist: i === 0 ? r0(t.saldo) : null, prognose: r0(t.saldo) })),
  ];

  // ── Umsatz je Monat (dieses Jahr) mit Vorjahr ──
  const salonBy = new Map(ustMonate.map((m) => [m.monat, m.salon]));
  const umsatzMonate = Array.from({ length: Number(aktMonat.slice(5)) }, (_, i) => `${jahr}-${String(i + 1).padStart(2, "0")}`).map((m) => {
    const vj = `${jahr - 1}-${m.slice(5)}`;
    return { monat: m, shop: r0(shopBy.get(m) ?? 0), salon: r0(m === aktMonat ? salonMonat : salonBy.get(m) ?? 0), vorjahr: shopBy.has(vj) ? r0(shopBy.get(vj)!) : null };
  });

  // ── Steuertermine (aus der Liquiditätsvorschau, nächste 60 Tage) ──
  const bis60 = new Date(Date.parse(`${p.start}T12:00:00Z`) + 60 * 864e5).toISOString().slice(0, 10);
  const steuerTermine = p.ereignisse
    .filter((x) => x.art === "steuer" && x.datum <= bis60)
    .map((x) => ({ datum: x.datum, label: x.label.replace(/\s*\((Schätzung|Soll) laut Vorauszahlungen\)/, ""), betrag: r0(x.betrag), geschaetzt: !!x.schaetzung }));

  // ── Fixkosten pro Monat (Ø der Basis-Monate der Liquidität; Gehaltskonto aufgeschlüsselt) ──
  const proMonat = (summe: number) => (summe / Math.max(1, roh.basis.tage)) * (365 / 12);
  const aus = new Set(e.ausgeblendeteKategorien);
  const basisVon = `${roh.basis.monate[0] ?? aktMonat}-01`;
  const basisBis = `${plusMonate(roh.basis.monate.at(-1) ?? aktMonat, 1)}-01`;
  const gehaltTx = tx.filter((t) => (t.account_iban ?? "").slice(4, 12) === "30020900" && Number(t.amount) < 0 && t.booking_date >= basisVon && t.booking_date < basisBis);
  const gehaltKat = new Map<string, number>();
  for (const t of gehaltTx) gehaltKat.set(t.kategorie ?? "unklar", (gehaltKat.get(t.kategorie ?? "unklar") ?? 0) + Number(t.amount));
  const GEHALT_LABEL: Record<string, string> = { aus_personal: "Gehälter (netto)", aus_sozialversicherung: "Krankenkassen / Sozialversicherung", aus_miete: "Miete + Lager", privat: "Privatentnahmen (kein Betriebsaufwand)", aus_versicherung: "Versicherungen" };
  const posten: FinanzStart["fixkosten"]["posten"] = [];
  for (const [k, summe] of gehaltKat) {
    if (k === "umbuchung" || k === "umbuchung_gehalt") continue;
    posten.push({ label: GEHALT_LABEL[k] ?? KATEGORIE_BY_KEY[k]?.label ?? k, monat: r0(proMonat(-summe)), gruppe: "gehalt" });
  }
  // Lohnsteuer läuft vom Shopify-Konto, gehört aber zu den Personalkosten
  // inkl. Lohnsteuer-Anteil aus Sammel-Abbuchungen des Finanzamts (steuer_split)
  const lst = tx.filter((t) => t.booking_date >= basisVon && t.booking_date < basisBis).reduce((s, t) => {
    if (t.kategorie === "st_lohnsteuer") return s - Number(t.amount);
    const teil = (t.steuer_split ?? []).filter((x) => x.art === "lst_anmeldung").reduce((a2, x) => a2 + Number(x.betrag), 0);
    return teil ? s + teil * (Number(t.amount) < 0 ? 1 : -1) : s;
  }, 0);
  if (lst > 0) posten.push({ label: "Lohnsteuer", monat: r0(proMonat(lst)), gruppe: "gehalt" });
  // Kleine Kosten auf dem Gehaltskonto stehen schon oben → hier nur die übrigen Konten
  for (const x of (roh.basis.laufendDetail ?? []).filter((d) => d.iban.slice(4, 12) !== "30020900").reduce((m, d) => {
    const alt = m.find((y) => y.kategorie === d.kategorie);
    if (alt) alt.summe += d.summe;
    else m.push({ kategorie: d.kategorie, summe: d.summe });
    return m;
  }, [] as Array<{ kategorie: string; summe: number }>)) {
    if (aus.has(x.kategorie)) continue;
    posten.push({ label: KATEGORIE_BY_KEY[x.kategorie]?.label ?? x.kategorie, monat: r0(proMonat(-x.summe)), gruppe: "betrieb" });
  }
  const fixPosten = posten.filter((x) => x.monat >= 50).sort((a, b) => b.monat - a.monat);
  const fixkosten = { summe: r0(fixPosten.reduce((s, x) => s + x.monat, 0)), posten: fixPosten };

  // ── Gewinn je Monat: dieselbe Rechnung wie Einnahmen & Ausgaben (über die Steuerkasse, gewinnStand) ──
  // Früher stand hier der Geldfluss laut Konto — der wich vom Gewinn ab (Ware wird Monate vor dem Verkauf
  // bezahlt, Steuern zeitversetzt) und wurde als Gewinn gelesen. Geldfluss/Kontostand: Liquiditätsvorschau.
  const gewinnMonate = (kasse?.jahr.prognose?.monatsGewinne ?? []).map((m) => ({
    monat: m.monat,
    umsatz: m.umsatz,
    ware: m.ware,
    kosten: m.kosten,
    gewinn: m.gewinn,
    laufend: m.laufend,
  }));

  // ── Gesundheits-Check ──
  const checks: FinanzStart["checks"] = [];
  const tief = p.tiefpunkt;
  checks.push({
    titel: "Liquidität",
    wert: eurKurz(tief.saldo),
    text: `Tiefster Kontostand in den nächsten ${e.horizontTage} Tagen (${tief.datum.slice(8, 10)}.${tief.datum.slice(5, 7)}.) — Reserve ${eurKurz(e.puffer)}`,
    ampel: tief.saldo < 0 ? "rot" : tief.saldo < e.puffer ? "gelb" : "gruen",
    href: "/finances/liquiditaet",
  });
  const fertigeMonate = gewinnMonate.filter((m) => !m.laufend).slice(-6);
  if (fertigeMonate.length) {
    const ue = fertigeMonate.reduce((s, m) => s + m.gewinn, 0) / fertigeMonate.length;
    checks.push({
      titel: "Gewinn im Monat",
      wert: `${ue >= 0 ? "+" : "−"}${eurKurz(Math.abs(ue))}`,
      text: `Ø der letzten ${fertigeMonate.length} abgeschlossenen Monate vor Steuern — wie in Einnahmen & Ausgaben`,
      ampel: ue < 0 ? "rot" : ue < 10_000 ? "gelb" : "gruen",
      href: "/finances/overview",
    });
  }
  if (hy) {
    checks.push({
      titel: "Lieferantenschulden",
      wert: eurKurz(hy.schuldenEur),
      text: hy.delta30 != null ? `HY-Score ${hy.score.toLocaleString("de-DE")} (${hy.delta30 >= 0 ? "+" : ""}${hy.delta30.toLocaleString("de-DE")} in 30 Tagen) — Lager + Konten minus Schulden` : `HY-Score ${hy.score.toLocaleString("de-DE")}`,
      ampel: hy.delta30 == null ? "gelb" : hy.delta30 >= 0 ? "gruen" : "gelb",
      href: "/health",
    });
    const verbrauch = (roh.nachbestellung.kgVerbrauchMonat ?? 0) + (roh.ebruNachbestellung?.kgVerbrauchMonat ?? 0);
    if (verbrauch > 0) {
      const reichweite = hy.kg / verbrauch;
      checks.push({
        titel: "Lager-Reichweite",
        wert: `${reichweite.toLocaleString("de-DE", { maximumFractionDigits: 1 })} Monate`,
        text: `${Math.round(hy.kg).toLocaleString("de-DE")} kg im Lager bei ${verbrauch.toLocaleString("de-DE", { maximumFractionDigits: 1 })} kg Verkauf/Monat — viel Lager bindet Geld`,
        ampel: reichweite > 12 ? "rot" : reichweite > 6 ? "gelb" : "gruen",
        href: "/stock/deadstock",
      });
    }
  }
  const personal = fixPosten.filter((x) => x.gruppe === "gehalt" && x.label !== "Miete + Lager" && !x.label.startsWith("Privatentnahmen") && x.label !== "Versicherungen").reduce((s, x) => s + x.monat, 0);
  const einnahmenMonat = p.einnahmenProTag * (365 / 12);
  if (einnahmenMonat > 0 && personal > 0) {
    const quote = personal / einnahmenMonat;
    checks.push({
      titel: "Personalquote",
      wert: `${(quote * 100).toLocaleString("de-DE", { maximumFractionDigits: 0 })} %`,
      text: `${eurKurz(personal)} Personal pro Monat (Gehälter, Sozialversicherung, Lohnsteuer) von ${eurKurz(einnahmenMonat)} Einnahmen`,
      ampel: quote > 0.35 ? "rot" : quote > 0.25 ? "gelb" : "gruen",
      href: "/staff",
    });
  }
  checks.push({
    titel: "Umsatzsteuer offen",
    wert: `${ustPlan.offenSumme >= 0 ? "" : "−"}${eurKurz(Math.abs(ustPlan.offenSumme))}`,
    text: `${ustPlan.offen.length} offene Posten (gemeldet, nachzumelden oder hochgerechnet) — ${ustPlan.offenSumme >= 0 ? "unterm Strich noch zu zahlen" : "unterm Strich kommt noch zurück"}`,
    ampel: "info",
    href: "/finances/prepayments",
  });

  return {
    stand: new Date().toISOString(),
    konten,
    liquiditaet: { tiefpunkt: tief, puffer: e.puffer, ende: p.tage.at(-1) ?? null },
    umsatz,
    ust,
    ustPlan,
    kontoKurve,
    umsatzMonate,
    steuerTermine,
    fixkosten,
    gewinnMonate,
    checks,
    hy: hy ? { score: hy.score, delta30: hy.delta30, kg: hy.kg, schulden: hy.schuldenEur } : null,
    estGewst: kasse?.jahr ?? null,
  };
}
