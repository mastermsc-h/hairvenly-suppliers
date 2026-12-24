// Liquiditätsvorschau — Rohdaten sammeln (server-only, service_role).
// Aufrufer prüfen vorher requireFeature("finances") und role !== "supplier".
import { alleSeiten } from "@/lib/supabase/alle-seiten";
import { cache } from "react";
import { unstable_cache } from "next/cache";
import { readVerkaufsanalyse } from "@/lib/stock-sheets";
import { createServiceClient } from "@/lib/supabase/server";
import { KATEGORIE_BY_KEY, kategorisiere, type SteuerSplit } from "@/lib/bank/kategorien";
import { loadRegeln } from "@/lib/bank/kategorien-engine";
import {
  einfuhrZahlungen,
  offeneZollBuchungen,
  zahlungenOhneAbbuchung,
  rechnungsNummern,
  type EinfuhrZahlung,
  kontoVerlauf,
  mitDefaults,
  parseFxKurs,
  parseKontostand,
  plusTage,
  WARE_DA,
  AMANDA_ZOLL_NACHLAUF_TAGE,
  prognose,
  tageZwischen,
  type LiqBestellung,
  type LiqEinfuhrPosten,
  type LiqEinstellungen,
  type LiqManuellePosition,
  type LiqRohdaten,
  type LiqVerschiebungen,
  type LiqVorgemerkt,
  type Festkosten,
  type PrognoseErgebnis,
  type VerlaufTag,
  type ZahlGruppe,
  ratenRegelFuer,
  ratenplan,
} from "./rechnung";
import { debtBucket } from "@/lib/order-debt";
import { ladeLohnabrechnungen } from "@/lib/lohn/laden";
import { gehaltsMonat, svMonat } from "@/lib/staff/personalkosten";
import type { OrderStatus } from "@/lib/types";
import { SALON_KONTO, SALON_NICHT_GEMELDET, eustZeitraum, ladeUstMonate } from "@/lib/steuer/ust-monate";

type Sb = ReturnType<typeof createServiceClient>;

/**
 * Verkauf Russisch glatt (= Amanda-Ware) laut Verkaufsanalyse, Ø 3 Monate in kg/Monat.
 * 1 h zwischengespeichert — die Bestellliste soll nicht bei jedem Aufruf das Sheet lesen.
 */
const verbrauchKgMonat = unstable_cache(
  async (): Promise<{ glatt: number | null; wellig: number | null; glatt12: number | null; wellig12: number | null }> => {
    try {
      const { rows } = await readVerkaufsanalyse();
      const kg = (q: string, f: "avg3mKg" | "avg12mKg") => {
        const r = rows.find((x) => x.quality === q && x.isSummary);
        return r && r[f] > 0 ? Math.round(r[f] * 10) / 10 : null;
      };
      return { glatt: kg("Russisch Glatt", "avg3mKg"), wellig: kg("Usbekisch Wellig", "avg3mKg"), glatt12: kg("Russisch Glatt", "avg12mKg"), wellig12: kg("Usbekisch Wellig", "avg12mKg") };
    } catch {
      return { glatt: null, wellig: null, glatt12: null, wellig12: null };
    }
  },
  ["liquiditaet-verbrauch-glatt-wellig-12m"],
  { revalidate: 3600 }
);

/** Targobank = Gehaltskonto: dessen Ausgaben stecken schon im Übertrag von der Sparkasse. */
const GEHALTSKONTO_BLZ = "30020900";
const istGeschaeftskonto = (iban: string | null) => !!iban && iban.slice(4, 12) !== GEHALTSKONTO_BLZ;
/** Amanda wird an "YW BEAUTY LINK" bezahlt (Rechnungsnummern AMANDAGRM…). */
const istAmandaZahlung = (name: string | null, purpose: string | null) =>
  /yw\s*beauty/i.test(name ?? "") || /AMANDA/i.test(purpose ?? "");
/** Laufende Abgänge: alle Ausgaben außer Wareneinkauf (läuft über die Bestellungen) + Privat. Überträge zwischen eigenen Konten zählen nicht. */
const istLaufend = (k: string) => (k.startsWith("aus_") && k !== "aus_wareneinkauf") || k === "privat";
/** Gehaltskonto: diese Kategorien stehen als eigene Posten am Termin in der Vorschau (rechnung.ts festkostenPlan). */
const FIX_KATEGORIEN = ["aus_personal", "aus_sozialversicherung", "aus_miete"];
/** Rechnung einer Firma (EGYM Wellpass …) unter „Personal“ ist kein Gehalt → laufende Kosten. */
const istFirma = (t: Pick<Tx, "counterparty_name">) => /\b(gmbh|ag|kg|mbh|ug|se|ltd|inc|co)\b/i.test(t.counterparty_name ?? "");

interface Tx {
  account_iban: string | null;
  booking_date: string;
  amount: number;
  kategorie: string | null;
  counterparty_name: string | null;
  purpose: string | null;
  steuer_split?: SteuerSplit[] | null;
}

// Seiten parallel laden (gleiches Ergebnis wie früher nacheinander, deutlich schneller)
const selectAll = alleSeiten;

function heuteBerlin(): string {
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(new Date());
}

function monatsEnde(m: string): string {
  const [y, mo] = m.split("-").map(Number);
  return new Date(Date.UTC(y, mo, 0)).toISOString().slice(0, 10);
}

/** Vormerkungen älter als das gelten als veraltet (Cloud-Abruf steht, z.B. wartet auf TAN-Freigabe). */
const VORGEMERKT_MAX_ALTER_STD = 36;

/**
 * Vorgemerkte Umsätze der Geschäftskonten (Cloud-FinTS), kategorisiert wie gebuchte. Schon gebuchte fallen
 * raus: gleiches Konto + gleicher Cent-Betrag, gebucht ab 5 Tage vor der Vormerkung (jede Buchung deckt nur
 * eine Vormerkung) — so zählt nichts doppelt, falls Buchung und nächster Abruf auseinanderliegen.
 */
async function ladeVorgemerkt(sb: Sb, gebucht: Tx[]): Promise<LiqVorgemerkt[]> {
  const grenze = new Date(Date.now() - VORGEMERKT_MAX_ALTER_STD * 3600_000).toISOString();
  const { data, error } = await sb
    .from("bank_vorgemerkt")
    .select("account_iban, booking_date, amount, currency, counterparty_name, counterparty_iban, purpose, posting_text")
    .gte("abgerufen_am", grenze)
    .order("booking_date", { ascending: true })
    .order("id", { ascending: true });
  if (error) {
    console.error("[liquiditaet] vorgemerkt", error.message);
    return [];
  }
  const rows = ((data ?? []) as Array<{ account_iban: string; booking_date: string; amount: number; currency: string; counterparty_name: string | null; counterparty_iban: string | null; purpose: string | null; posting_text: string | null }>)
    .filter((r) => istGeschaeftskonto(r.account_iban) && (r.currency ?? "EUR") === "EUR" && Number(r.amount) !== 0);
  if (!rows.length) return [];
  const verbraucht = new Set<number>();
  const regeln = await loadRegeln(sb).catch(() => []);
  const out: LiqVorgemerkt[] = [];
  for (const r of rows) {
    const cent = Math.round(Number(r.amount) * 100);
    const ab = plusTage(r.booking_date, -5);
    const i = gebucht.findIndex((t, j) => !verbraucht.has(j) && t.account_iban === r.account_iban && Math.round(t.amount * 100) === cent && t.booking_date >= ab);
    if (i >= 0) {
      verbraucht.add(i);
      continue;
    }
    const k = kategorisiere(
      { amount: Number(r.amount), booking_date: r.booking_date, counterparty_name: r.counterparty_name, counterparty_iban: r.counterparty_iban, purpose: r.purpose, posting_text: r.posting_text, match_status: "none" },
      regeln,
    );
    out.push({
      datum: r.booking_date,
      betrag: Math.round(Number(r.amount) * 100) / 100,
      name: r.counterparty_name ?? r.posting_text ?? "",
      zweck: r.purpose,
      kategorie: k.kategorie,
    });
  }
  return out;
}

export async function ladeEinstellungen(sb: Sb = createServiceClient()): Promise<LiqEinstellungen> {
  const { data } = await sb.from("liquiditaet_einstellungen").select("daten").eq("id", 1).maybeSingle();
  return mitDefaults((data?.daten ?? {}) as Partial<LiqEinstellungen>);
}

export async function ladeRohdaten(sb: Sb = createServiceClient()): Promise<LiqRohdaten> {
  const heute = heuteBerlin();
  const seit = plusTage(heute, -200);

  const { data: lieferant } = await sb.from("suppliers").select("id, default_lead_weeks").eq("name", "Amanda").maybeSingle();
  const amandaId = lieferant?.id ?? "00000000-0000-0000-0000-000000000000";

  const [alleTx, posten, { data: orders }, { data: amanda }, verbrauch, { data: salden }, { data: amandaAnkuenfte }, { data: einfuhrNr }] = await Promise.all([
    selectAll<Tx>((from, to) =>
      sb.from("bank_transactions")
        .select("account_iban, booking_date, amount, kategorie, counterparty_name, purpose, steuer_split")
        .gte("booking_date", seit)
        .order("booking_date", { ascending: true })
        .order("id", { ascending: true })
        .range(from, to)
    ),
    selectAll<{ art: string; zeitraum: string; richtung: string; ist_betrag: number; soll_betrag: number; soll_schaetzung: boolean; faellig_am: string | null }>((from, to) =>
      sb.from("steuer_posten").select("art, zeitraum, richtung, ist_betrag, soll_betrag, soll_schaetzung, faellig_am").gte("jahr", Number(heute.slice(0, 4)) - 1).range(from, to)
    ),
    sb.from("orders_with_totals")
      .select("id, label, status, eta, invoice_total, remaining_balance, import_vat, weight_kg")
      .eq("supplier_id", amandaId)
      .not("status", "in", "(cancelled,hidden,manual,draft)"),
    sb.from("orders")
      .select("order_date, invoice_total, weight_kg")
      .eq("supplier_id", amandaId)
      .gte("order_date", plusTage(heute, -180))
      .not("status", "in", "(hidden,manual)")
      .gt("weight_kg", 1),
    verbrauchKgMonat(),
    sb.from("bank_salden").select("account_iban, saldo, stand, abgerufen_am"),
    // Amanda-Ankünfte der letzten 13 Monate (für den Amanda-Anteil an der historischen EUSt)
    sb.from("orders")
      .select("eta, invoice_total")
      .eq("supplier_id", amandaId)
      .not("status", "in", "(cancelled,hidden,manual,draft)")
      .gte("eta", plusTage(heute, -400))
      .lt("eta", heute),
    // DHL-/Zoll-Rechnungsnummern (nicht in orders_with_totals)
    sb.from("orders").select("id, einfuhr_rechnung").not("einfuhr_rechnung", "is", null),
  ]);

  const tx = alleTx.map((t) => ({ ...t, amount: Number(t.amount) })).filter((t) => istGeschaeftskonto(t.account_iban));
  // Vorgemerkte Umsätze (noch nicht gebucht): nicht im Kontostand, aber als echte Zahlungen in der Vorschau
  const vorgemerkt = await ladeVorgemerkt(sb, tx);

  // ── Kontostand je Konto: letzter Monatsabschluss + Buchungen danach ──
  const konten: LiqRohdaten["konten"] = [];
  let saldoStand = seit;
  for (const iban of [...new Set(tx.map((t) => t.account_iban as string))]) {
    const kt = tx.filter((t) => t.account_iban === iban);
    let anker: { am: string; betrag: number } | null = null;
    for (const t of kt) {
      const k = parseKontostand(t.purpose);
      if (k && (!anker || k.am > anker.am)) anker = k;
    }
    if (!anker) continue;
    const a = anker;
    const saldo = a.betrag + kt.filter((t) => t.booking_date > a.am).reduce((s, t) => s + t.amount, 0);
    konten.push({ iban, saldo: Math.round(saldo * 100) / 100, anker: a.am });
    const last = kt.at(-1)?.booking_date ?? a.am;
    if (last > saldoStand) saldoStand = last;
  }
  // Gehaltskonto (Targobank): zählt zum Kontostand (User 24.12.2026) — so ändert ein Übertrag dorthin die Kurve nicht.
  // Kein Monatsabschluss im Verwendungszweck → Stand direkt von der Bank.
  const gehaltTx = alleTx.map((t) => ({ ...t, amount: Number(t.amount) })).filter((t) => t.account_iban && !istGeschaeftskonto(t.account_iban));
  const targo = ((salden ?? []) as Array<{ account_iban: string; saldo: number; stand: string }>).find((b) => b.account_iban.slice(4, 12) === GEHALTSKONTO_BLZ);
  let unterwegs = 0;
  if (targo) {
    konten.push({ iban: targo.account_iban, saldo: Number(targo.saldo), anker: String(targo.stand).slice(0, 10), vonBank: true });
    // Übertrag von der Sparkasse schon abgebucht, drüben noch nicht gutgeschrieben → nicht verlieren
    const eingaenge = gehaltTx.filter((t) => t.amount > 0 && t.booking_date >= plusTage(heute, -6)).map((t) => ({ datum: t.booking_date, cent: Math.round(t.amount * 100), frei: true }));
    for (const t of tx) {
      if (t.kategorie !== "umbuchung_gehalt" || t.amount >= 0 || t.booking_date < plusTage(heute, -4)) continue;
      const da = eingaenge.find((x) => x.frei && x.cent === Math.round(-t.amount * 100) && x.datum >= plusTage(t.booking_date, -2));
      if (da) da.frei = false;
      else unterwegs -= t.amount;
    }
  }
  const startSaldo = Math.round((konten.reduce((s, k) => s + k.saldo, 0) + unterwegs) * 100) / 100;

  // ── Basiszeitraum: letzte bis zu 3 volle Kalendermonate mit vollständigen Daten ──
  const datenAb = tx[0]?.booking_date ?? heute;
  const aktMonat = heute.slice(0, 7);
  const monate: string[] = [];
  for (let m = aktMonat, i = 0; i < 12 && monate.length < 3; i++) {
    const [y, mo] = m.split("-").map(Number);
    m = mo === 1 ? `${y - 1}-12` : `${y}-${String(mo - 1).padStart(2, "0")}`;
    if (`${m}-01` < datenAb) break;
    monate.unshift(m);
  }
  let basisVon: string, basisBis: string;
  if (monate.length) {
    basisVon = `${monate[0]}-01`;
    basisBis = monatsEnde(monate.at(-1) as string);
  } else {
    basisBis = saldoStand;
    basisVon = plusTage(saldoStand, -29);
  }
  // Kleine Kosten auf dem Gehaltskonto (Strom, Versicherung, Privat …) laufen im Ø mit
  const gehaltLaufend = gehaltTx.filter((t) => {
    const k = t.kategorie ?? "unklar";
    return istLaufend(k) && (!FIX_KATEGORIEN.includes(k) || (k === "aus_personal" && istFirma(t)));
  });
  const laufTx = [...tx.filter((t) => istLaufend(t.kategorie ?? "unklar")), ...gehaltLaufend];
  const zeitraum = (t: Tx) => t.booking_date >= basisVon && t.booking_date <= basisBis;
  const imBasis = tx.filter(zeitraum);
  const gruppe = (k: string | null) => KATEGORIE_BY_KEY[k ?? "unklar"]?.gruppe;

  // ── Ab heute Gebuchtes: steckt im Startstand, darf nicht nochmal geschätzt werden (rechnung.ts heuteAbgleich) ──
  const berlin = (iso: string) => new Date(iso).toLocaleString("sv-SE", { timeZone: "Europe/Berlin" }); // "2026-12-23 10:15:25"
  const abrufNachmittag = ((salden ?? []) as Array<{ account_iban: string; abgerufen_am: string }>)
    .filter((s) => istGeschaeftskonto(s.account_iban) && s.abgerufen_am)
    .some((s) => berlin(s.abgerufen_am) >= `${heute} 12:00`);
  const tagGebucht = [...new Set([heute, ...tx.filter((t) => t.booking_date > heute).map((t) => t.booking_date)])].map((datum) => {
    const am = tx.filter((t) => t.booking_date === datum);
    const ein = am.filter((t) => gruppe(t.kategorie) === "einnahmen");
    const laufendAm = new Map<string, number>();
    for (const t of laufTx) if (t.booking_date === datum) laufendAm.set(t.kategorie as string, (laufendAm.get(t.kategorie as string) ?? 0) + t.amount);
    return {
      datum,
      einnahmen: Math.round(ein.reduce((s, t) => s + t.amount, 0) * 100) / 100,
      laufend: [...laufendAm.entries()].map(([kategorie, betrag]) => ({ kategorie, betrag: Math.round(betrag * 100) / 100 })),
      // „STRIPE TECHNOLOGY …“ = Shop-Auszahlung; „STRIPE“ allein sind Treatwell-/Kleinbeträge
      eingaengeDurch: ein.some((t) => t.amount > 0 && /^stripe technology/i.test(t.counterparty_name ?? "")) || (datum === heute && abrufNachmittag),
    };
  });
  const laufendMap = new Map<string, number>();
  let einnahmen = 0;
  let andereLieferanten = 0;
  // Aufschlüsselung je Kategorie + Konto (für die Info-Fenster der Kennzahlen)
  const einnahmenDetailMap = new Map<string, number>();
  const laufendDetailMap = new Map<string, number>();
  const plus = (m: Map<string, number>, key: string, v: number) => m.set(key, (m.get(key) ?? 0) + v);
  for (const t of imBasis) {
    const k = t.kategorie ?? "unklar";
    if (gruppe(k) === "einnahmen") {
      einnahmen += t.amount;
      plus(einnahmenDetailMap, `${k}|${t.account_iban}`, t.amount);
    } else if (k === "aus_wareneinkauf" && !istAmandaZahlung(t.counterparty_name, t.purpose)) andereLieferanten += t.amount;
  }
  for (const t of laufTx.filter(zeitraum)) {
    const k = t.kategorie as string;
    plus(laufendMap, k, t.amount);
    plus(laufendDetailMap, `${k}|${t.account_iban}`, t.amount);
  }
  // Einnahmen je Wochentag (am Wochenende bucht die Bank nichts, montags mehr)
  const wtSumme = [0, 0, 0, 0, 0, 0, 0];
  const wtTage = [0, 0, 0, 0, 0, 0, 0];
  for (let d = basisVon; d <= basisBis; d = plusTage(d, 1)) wtTage[new Date(`${d}T00:00:00Z`).getUTCDay()]++;
  for (const t of imBasis) if (gruppe(t.kategorie) === "einnahmen") wtSumme[new Date(`${t.booking_date}T00:00:00Z`).getUTCDay()] += t.amount;
  const detail = (m: Map<string, number>) =>
    [...m.entries()].map(([key, summe]) => {
      const [kategorie, iban] = key.split("|");
      return { kategorie, iban, summe: Math.round(summe * 100) / 100 };
    });
  const tagesMuster = { einnahmenWochentag: wtSumme.map((summe, i) => ({ summe: Math.round(summe * 100) / 100, tage: wtTage[i] })) };

  // ── Gehälter, Krankenkassen, Miete: gebucht je Lohnmonat bzw. Mietmonat (Gehaltskonto) ──
  const lohnabrechnungenVoll = await ladeLohnabrechnungen(sb, plusTage(`${heute.slice(0, 7)}-01`, -1).slice(0, 7));
  const fixMonate = new Map<string, { gehalt: number; kk: number; kkAbgang: number }>();
  const mieteMonate = new Map<string, number>();
  for (const t of gehaltTx) {
    const k = t.kategorie ?? "unklar";
    if (!FIX_KATEGORIEN.includes(k) || (k === "aus_personal" && istFirma(t))) continue;
    if (k === "aus_miete") {
      // Dauerauftrag am 1.; Ende des Monats abgebucht = Miete des Folgemonats. Gutschriften (Betriebskosten) zählen nicht
      const m = Number(t.booking_date.slice(8, 10)) >= 27 ? plusTage(`${t.booking_date.slice(0, 7)}-28`, 5).slice(0, 7) : t.booking_date.slice(0, 7);
      if (t.amount < 0) plus(mieteMonate, m, -t.amount);
      continue;
    }
    const m = k === "aus_personal" ? gehaltsMonat(t) : svMonat(t);
    const x = fixMonate.get(m) ?? { gehalt: 0, kk: 0, kkAbgang: 0 };
    if (k === "aus_personal") x.gehalt -= t.amount;
    else {
      x.kk -= t.amount;
      if (t.amount < 0) x.kkAbgang -= t.amount;
    }
    fixMonate.set(m, x);
  }
  const cent = (n: number) => Math.round(n * 100) / 100;
  const mieten = [...mieteMonate.entries()].filter(([m]) => m < aktMonat).sort((a, b) => b[0].localeCompare(a[0])).slice(0, 3).map(([, b]) => b).sort((a, b) => a - b);
  // Erster Monat der Kontodaten ist angeschnitten → nicht als üblicher Monat nehmen
  const ersterVoll = plusTage(`${(gehaltTx[0]?.booking_date ?? heute).slice(0, 7)}-28`, 5).slice(0, 7);
  const festkosten: Festkosten | null = fixMonate.size
    ? {
        monate: [...fixMonate.entries()].filter(([m]) => m >= ersterVoll).map(([monat, x]) => ({ monat, gehalt: cent(x.gehalt), kk: cent(x.kk), kkAbgang: cent(x.kkAbgang) })).sort((a, b) => a.monat.localeCompare(b.monat)),
        lohn: lohnabrechnungenVoll.map((a) => ({ monat: a.monat, gehalt: a.netto_summe, kk: a.kk_summe })),
        mieteMonat: cent(mieten[Math.floor((mieten.length - 1) / 2)] ?? 0),
        mieteGebucht: [...mieteMonate.entries()].map(([monat, betrag]) => ({ monat, betrag: cent(betrag) })),
        unterwegs: cent(unterwegs),
      }
    : null;
  const monatsWerte = [...monate, aktMonat].map((m) => {
    const bis = m === aktMonat ? saldoStand : monatsEnde(m);
    const von = `${m}-01` < datenAb ? datenAb : `${m}-01`;
    return {
      monat: m,
      einnahmen: Math.round(tx.filter((t) => t.booking_date >= von && t.booking_date <= bis && gruppe(t.kategorie) === "einnahmen").reduce((s, t) => s + t.amount, 0)),
      tage: Math.max(1, tageZwischen(von, bis) + 1),
    };
  });

  // ── Wechselkurs: letzte Auslandsüberweisung ──
  let fxAuto: LiqRohdaten["fxAuto"] = null;
  for (const t of tx) {
    const k = parseFxKurs(t.purpose);
    if (k) fxAuto = { kurs: k, datum: t.booking_date };
  }

  // ── Steuern ──
  // Einheitlicher USt-Stand (dieselbe Quelle wie Startseite/Vorauszahlungen); Fehler → Ø-Modell wie bisher
  const ustJahre = [Number(heute.slice(0, 4))];
  if (Number(heute.slice(5, 7)) <= 2) ustJahre.unshift(ustJahre[0] - 1);
  const ustStand: Record<string, { betrag: number; status: string }> = {};
  for (const j of ustJahre) {
    const monate = await ladeUstMonate(j, sb).catch((err) => {
      console.error("[liquiditaet] USt-Stand", err);
      return [];
    });
    for (const m of monate) ustStand[m.monat] = { betrag: m.stand.betrag, status: m.stand.status };
  }
  const eustBezahlt: Record<string, number> = {};
  // Je USt-Monat der Zollrechnung (wie der Steuerberater bucht), nicht je Abbuchungsmonat
  for (const t of tx) if (t.kategorie === "st_eust") { const m = eustZeitraum({ booking_date: t.booking_date, steuer_split: t.steuer_split ?? null }); eustBezahlt[m] = (eustBezahlt[m] ?? 0) - t.amount; }
  const salonUstMonat = (m: string) =>
    (tx.filter((t) => t.account_iban === SALON_KONTO && (t.kategorie ?? "").startsWith("ein_") && t.booking_date.startsWith(m)).reduce((x, t) => x + t.amount, 0) * 19) / 119;
  const istSigned = (p: { richtung: string; ist_betrag: number }) => (p.richtung === "erstattung" ? -1 : 1) * Number(p.ist_betrag || 0);
  const erledigt = posten.filter((p) => Number(p.ist_betrag) !== 0);
  const ustPosten = erledigt.filter((p) => p.art === "ust_va" && /^\d{4}-\d{2}$/.test(p.zeitraum)).sort((a, b) => a.zeitraum.localeCompare(b.zeitraum));
  // Alle Monats-Voranmeldungen der letzten 12 Monate mit vollständigen Kontodaten (2025 war quartalsweise)
  const ustHistorie = ustPosten
    .filter((p) => p.zeitraum >= datenAb.slice(0, 7) && p.zeitraum >= plusTage(heute, -366).slice(0, 7))
    .map((p) => ({
      monat: p.zeitraum,
      // Ohne Salon gemeldete Monate um die fehlende Salon-USt ergänzen — sonst rechnet die Vorschau künftige
      // (korrekt gemeldete) Monate zu niedrig. Die Nachzahlung selbst steht als eigener Ledger-Posten drin.
      ust: istSigned(p) + (SALON_NICHT_GEMELDET.includes(p.zeitraum) ? salonUstMonat(p.zeitraum) : 0),
      eust: eustBezahlt[p.zeitraum] ?? 0,
    }));
  const amandaImportUsd: Record<string, number> = {};
  for (const o of (amandaAnkuenfte ?? []) as Array<{ eta: string | null; invoice_total: number | null }>) {
    if (!o.eta || !(Number(o.invoice_total) > 0)) continue;
    amandaImportUsd[o.eta.slice(0, 7)] = (amandaImportUsd[o.eta.slice(0, 7)] ?? 0) + Number(o.invoice_total);
  }
  const lst = erledigt.filter((p) => p.art === "lst_anmeldung" && /^\d{4}-\d{2}$/.test(p.zeitraum)).sort((a, b) => a.zeitraum.localeCompare(b.zeitraum));
  // "Q4 2025" sortiert als Text HINTER "Q3 2026" → chronologischer Schlüssel nötig
  const zeitKey = (z: string) => {
    const q = z.match(/^Q([1-4]) (\d{4})$/);
    return q ? `${q[2]}-${String(Number(q[1]) * 3).padStart(2, "0")}` : z;
  };
  const letzte = (art: string) => {
    const r = erledigt.filter((p) => p.art === art).sort((a, b) => zeitKey(a.zeitraum).localeCompare(zeitKey(b.zeitraum))).at(-1);
    return r ? istSigned(r) : null;
  };

  // ── Bestellungen ──
  const nrVon = new Map(((einfuhrNr ?? []) as Array<{ id: string; einfuhr_rechnung: string | null }>).map((o) => [o.id, o.einfuhr_rechnung]));
  const ezVon = einfuhrZahlungen(
    [...nrVon].map(([id, rechnung]) => ({ id, rechnung })),
    [
      ...alleTx.map((t) => ({ datum: t.booking_date, betrag: Number(t.amount), zweck: t.purpose })),
      // Vorgemerkte DHL-/Zoll-Abbuchung mit eingetragener Nummer → Schätzung der Lieferung entfällt (Vormerkung zählt selbst)
      ...vorgemerkt.map((v) => ({ datum: v.datum, betrag: v.betrag, zweck: v.zweck })),
    ],
  );
  const bestellungen: LiqBestellung[] = ((orders ?? []) as Array<Record<string, unknown>>)
    .map((o) => ({
      id: String(o.id),
      label: String(o.label ?? ""),
      status: String(o.status),
      eta: (o.eta as string | null) ?? null,
      invoiceUsd: o.invoice_total == null ? null : Number(o.invoice_total),
      restUsd: Math.max(0, Number(o.remaining_balance ?? 0)),
      importVatEur: o.import_vat == null ? null : Number(o.import_vat),
      kg: o.weight_kg == null ? null : Number(o.weight_kg),
      einfuhrRechnung: nrVon.get(String(o.id)) ?? null,
      einfuhrZahlung: ezVon.get(String(o.id)) ?? null,
    }))
    // Angekommen/eingelagert + bezahlt = erledigt; unbezahlte Ware bleibt eine offene Schuld.
    // Mit Rechnungsnummer bleibt sie, bis die Abgaben abgebucht sind (Umsätze reichen 200 Tage zurück,
    // ältere Ankünfte gelten deshalb als erledigt).
    .filter((b) => {
      if (!(WARE_DA.includes(b.status) && b.restUsd <= 0.01)) return true;
      const ez = b.einfuhrZahlung;
      if (ez) return ez.gefunden.length < ez.rechnungen.length && !!b.eta && b.eta.slice(0, 10) >= plusTage(heute, -60);
      // Ohne ZIT-Nummer: frisch angekommen → DHL bucht gesammelt später ab, Einfuhr noch offen (Abgleich in der Rechnung)
      return !!b.eta && b.eta.slice(0, 10) >= plusTage(heute, -AMANDA_ZOLL_NACHLAUF_TAGE);
    })
    .sort((a, b) => (a.eta ?? "").localeCompare(b.eta ?? ""));

  // ── Ratenzahlung: Ebru komplett, sonst nur manuelle Positionen ──
  const einst = await ladeEinstellungen(sb);
  // Verbrauch: Ø 3 Monate — liegt darin eine Aktion (Black Friday), ist er aufgebläht (11.12.2026: glatt 40,2 statt
  // ~30, wellig 68 statt ~60 kg) und die Vorschau bestellt dauerhaft zu viel nach → dann der kleinere Wert aus Ø 3 / Ø 12 M.
  const aktionKuerzlich = [einst.aktion, ...(einst.weitereAktionen ?? [])].some((a) => !!a && a.mehrumsatzBrutto > 0 && a.von <= heute && a.bis >= plusTage(heute, -90));
  const verbrauchWahl = (m3: number | null, m12: number | null) => (m3 == null ? m12 : aktionKuerzlich && m12 != null ? Math.min(m3, m12) : m3);
  const vGlatt = verbrauchWahl(verbrauch.glatt, verbrauch.glatt12);
  const vWellig = verbrauchWahl(verbrauch.wellig, verbrauch.wellig12);
  const verbrauchQuelle = aktionKuerzlich && ((vGlatt ?? 0) < (verbrauch.glatt ?? 0) || (vWellig ?? 0) < (verbrauch.wellig ?? 0)) ? "Ø 12 Monate (im Ø 3 Monate steckt eine Aktion)" : "Ø 3 Monate";
  const [{ ratenPositionen, letzteZahlung, ratenZahlTage, ratenKommendUsd, lieferungen, ebruNachbestellung }, verschiebungen] = await Promise.all([
    ladeRatenDaten(sb, einst),
    ladeVerschiebungen(sb),
  ]);
  // Ebru-Lieferungen: Einfuhrabgaben bis zur Ankunft bzw. bis die eingetragene Rechnung abgebucht ist
  const einfuhrAndere: LiqEinfuhrPosten[] = lieferungen
    .map((b) => ({ ...b, einfuhrRechnung: nrVon.get(b.id) ?? null, einfuhrZahlung: ezVon.get(b.id) ?? null }))
    .filter((b) => {
      if (!WARE_DA.includes(b.status)) return true;
      const ez = b.einfuhrZahlung;
      return !!ez && ez.gefunden.length < ez.rechnungen.length && !!b.eta && b.eta >= plusTage(heute, -60);
    })
    .sort((a, b) => (a.eta ?? "").localeCompare(b.eta ?? ""));

  // ── Versandtag verschickter Ware (Statusverlauf) + Verzoller-Abbuchungen ohne zugeordnete Bestellung ──
  const unterwegsIds = [...bestellungen, ...einfuhrAndere].filter((b) => ["shipped", "in_customs", ...WARE_DA].includes(b.status)).map((b) => b.id);
  if (unterwegsIds.length) {
    const { data: ev } = await sb
      .from("order_events")
      .select("order_id, created_at, meta")
      .eq("event_type", "status_change")
      .in("order_id", unterwegsIds)
      .order("created_at", { ascending: true });
    // Erster Wechsel auf "versendet" bzw. "beim Zoll" (deutsche Zeit). Wurde der Schritt übersprungen
    // (direkt auf angekommen/eingelagert), gilt der erste Wechsel dorthin — Abbuchungen danach können dazugehören.
    const versandAm = new Map<string, string>();
    const ankunftAm = new Map<string, string>();
    const zollAm = new Map<string, string>();
    for (const x of (ev ?? []) as Array<{ order_id: string; created_at: string; meta: { to?: string } | null }>) {
      const tag = new Date(x.created_at).toLocaleDateString("sv-SE", { timeZone: "Europe/Berlin" });
      const to = x.meta?.to ?? "";
      if (["shipped", "in_customs"].includes(to) && !versandAm.has(x.order_id)) versandAm.set(x.order_id, tag);
      // "Auf Verzollung" gedrückt → EUSt + Zoll erscheinen ab diesem Tag im Diagramm (einfuhrDatum)
      if (to === "in_customs" && !zollAm.has(x.order_id)) zollAm.set(x.order_id, tag);
      if (WARE_DA.includes(to) && !ankunftAm.has(x.order_id)) ankunftAm.set(x.order_id, tag);
    }
    for (const [id, tag] of ankunftAm) if (!versandAm.has(id)) versandAm.set(id, tag);
    for (const b of [...bestellungen, ...einfuhrAndere]) {
      b.versandAm = versandAm.get(b.id) ?? null;
      b.zollAm = zollAm.get(b.id) ?? null;
    }
  }
  const zollBuchungen = offeneZollBuchungen(
    alleTx
      .filter((t) => t.booking_date >= plusTage(heute, -60))
      .map((t) => ({ datum: t.booking_date, betrag: Number(t.amount), zweck: t.purpose, gegenpartei: t.counterparty_name, kategorie: t.kategorie }))
      // Vorgemerkte ohne eingetragene Nummer: werden wie gebuchte gegen verschickte Ware verrechnet (ersetzt deren Schätzung)
      .concat(vorgemerkt.map((v) => ({ datum: v.datum, betrag: v.betrag, zweck: v.zweck, gegenpartei: v.name, kategorie: v.kategorie }))),
    [...nrVon.values()],
  );

  // ── Eingetragene Lieferanten-Zahlungen, die noch nicht auf dem Konto stehen (Amanda + Ratenlieferanten) ──
  const { data: zahlRows } = await sb
    .from("payments")
    .select("id, order_id, amount, paid_at, method, orders!inner(label, supplier_id, suppliers(name))")
    .gte("paid_at", plusTage(heute, -10));
  const ratenNamen = (await ladeEinstellungen(sb)).ratenLieferanten.map((r) => r.name.toLowerCase()).filter(Boolean);
  const zahlungenUnterwegs = zahlungenOhneAbbuchung(
    ((zahlRows ?? []) as unknown as Array<{ id: string; order_id: string; amount: number; paid_at: string; method: string | null; orders: { label: string | null; supplier_id: string; suppliers: { name: string } | null } }>)
      // Nur Überweisungen vom Geschäftskonto — PayPal/bar/Karte erscheinen nie als Auslandsüberweisung
      .filter((z) => !/paypal|bar\b|cash|wise|karte|kredit/i.test(z.method ?? ""))
      .map((z) => {
        const lieferant = z.orders.suppliers?.name ?? "";
        const art = z.orders.supplier_id === amandaId ? "amanda" : ratenNamen.some((n) => lieferant.toLowerCase().includes(n)) ? "raten" : null;
        return { id: z.id, orderId: z.order_id, label: String(z.orders.label ?? ""), lieferant, datum: String(z.paid_at).slice(0, 10), usd: Number(z.amount), art };
      })
      .filter((z): z is typeof z & { art: "amanda" | "raten" } => z.art !== null),
    alleTx.map((t) => ({ datum: t.booking_date, betrag: Number(t.amount), zweck: t.purpose, kategorie: t.kategorie })),
    heute,
  );

  // ── Nachbestellung (Schätzung aus dem eigenen Bestellrhythmus) ──
  const hist = (amanda ?? []) as Array<{ order_date: string | null; invoice_total: number | null; weight_kg: number | null }>;
  const kg90 = hist.filter((h) => (h.order_date ?? "") >= plusTage(heute, -90)).reduce((s, h) => s + Number(h.weight_kg ?? 0), 0);
  const mitPreis = hist.filter((h) => Number(h.invoice_total) > 0);
  const kgPreis = mitPreis.reduce((s, h) => s + Number(h.weight_kg ?? 0), 0);
  const leadWochen = Number(lieferant?.default_lead_weeks ?? 6);

  // Exakte Personalkosten importierter Lohnabrechnungen (nur Summen) — ersetzen geplante Bonus-Posten
  // Ab dem Vormonat: Krankenkassen/Bonus-Nachzahlungen laufen bis Mitte des Folgemonats (ersetzte Bonus-Posten)
  const lohnabrechnungen = lohnabrechnungenVoll.map((a) => ({ monat: a.monat, netto_summe: a.netto_summe, kk_summe: a.kk_summe }));
  return {
    lohnabrechnungen,
    heute,
    startSaldo,
    saldoStand,
    konten,
    bankSalden: ((salden ?? []) as Array<{ account_iban: string; saldo: number; stand: string; abgerufen_am: string }>).map((b) => ({
      iban: b.account_iban,
      saldo: Number(b.saldo),
      stand: b.stand,
      abgerufenAm: b.abgerufen_am,
    })),
    tagGebucht,
    festkosten,
    basis: {
      monate,
      tage: tageZwischen(basisVon, basisBis) + 1,
      einnahmen: Math.round(einnahmen * 100) / 100,
      laufend: [...laufendMap.entries()].map(([kategorie, summe]) => ({ kategorie, summe: Math.round(summe * 100) / 100 })).sort((a, b) => a.summe - b.summe),
      andereLieferanten: Math.round(andereLieferanten * 100) / 100,
      monatsWerte,
      von: basisVon,
      bis: basisBis,
      einnahmenDetail: detail(einnahmenDetailMap),
      laufendDetail: detail(laufendDetailMap),
      tagesMuster,
    },
    fxAuto,
    bestellungen,
    ratenPositionen,
    letzteZahlung,
    ratenZahlTage,
    ratenKommendUsd,
    einfuhrAndere,
    // Nachbestellen nach Verbrauch (User 12.11.2026): Ebru-Ware = Usbekisch wellig
    ebruNachbestellung: ebruNachbestellung && { ...ebruNachbestellung, kgVerbrauchMonat: vWellig },
    zollBuchungen,
    vorgemerkt,
    zahlungenUnterwegs,
    verschiebungen,
    steuern: {
      ustStand,
      ustHistorie,
      ustErledigtBis: ustPosten.at(-1)?.zeitraum ?? null,
      eustBezahlt,
      lstLetzte: lst.slice(-3).map((p) => istSigned(p)),
      lstErledigtBis: lst.at(-1)?.zeitraum ?? null,
      estLetzte: letzte("est_vz"),
      gewstLetzte: letzte("gewst_vz"),
      quartaleErledigt: erledigt.filter((p) => p.art === "est_vz" || p.art === "gewst_vz").map((p) => `${p.art}|${p.zeitraum}`),
      amandaImportUsd,
      // Eingetragenes Soll offener Posten (noch kein Ist) — z.B. USt-VA vom Steuerberater
      sollGeschaetzt: posten
        .filter((p) => Number(p.ist_betrag) === 0 && Number(p.soll_betrag) > 0 && p.soll_schaetzung)
        .map((p) => `${p.art}|${p.zeitraum}`),
      sollFaellig: Object.fromEntries(
        posten
          .filter((p) => Number(p.ist_betrag) === 0 && Number(p.soll_betrag) > 0 && p.faellig_am)
          .map((p) => [`${p.art}|${p.zeitraum}`, String(p.faellig_am).slice(0, 10)])
      ),
      sollOffen: Object.fromEntries(
        posten
          .filter((p) => Number(p.ist_betrag) === 0 && Number(p.soll_betrag) > 0)
          .map((p) => [`${p.art}|${p.zeitraum}`, (p.richtung === "erstattung" ? -1 : 1) * Number(p.soll_betrag)])
      ),
    },
    nachbestellung: {
      kgProMonatAuto: Math.round((kg90 / 3) * 10) / 10,
      kgVerbrauchMonat: vGlatt,
      verbrauchQuelle,
      usdProKgAuto: kgPreis > 0 ? Math.round(mitPreis.reduce((s, h) => s + Number(h.invoice_total), 0) / kgPreis) : 0,
      leadWochen,
      letzteBestellung: hist.map((h) => String(h.order_date ?? "").slice(0, 10)).filter(Boolean).sort().at(-1) ?? null,
    },
  };
}

/**
 * Offene Rechnungen mit Ratenzahlung + letzte echte Zahlung je Lieferant.
 * Ebru (Regel in den Einstellungen): alle offenen Rechnungen mit echter Schuld; andere Lieferanten:
 * nur manuelle Positionen. Ware in Produktion hat noch keine Rechnung → nicht im Plan.
 */
export async function ladeRatenDaten(
  sb: Sb,
  einstellungen: LiqEinstellungen,
): Promise<{
  ratenPositionen: LiqManuellePosition[];
  letzteZahlung: Record<string, string>;
  /** Zahltage laut Bank je Lieferant, neueste zuerst (für das Vorrücken verschobener Raten). */
  ratenZahlTage: Record<string, string[]>;
  ratenKommendUsd: Record<string, number>;
  lieferungen: Array<Omit<LiqEinfuhrPosten, "einfuhrRechnung" | "einfuhrZahlung">>;
  ebruNachbestellung: LiqRohdaten["ebruNachbestellung"];
}> {
  const heute = heuteBerlin();
  const [{ data: offeneRows }, { data: alleSup }, { data: lieferRows }] = await Promise.all([
    sb.from("orders_with_totals")
      .select("id, label, status, tracking_number, order_date, created_at, eta, remaining_balance, supplier_id")
      .not("status", "in", "(draft,cancelled,hidden)")
      .gt("remaining_balance", 0.01),
    sb.from("suppliers").select("id, name, default_lead_weeks"),
    // Lieferungen der letzten 12 Monate: Einfuhrabgaben + Bestellrhythmus/Preis für die Nachbestell-Schätzung
    sb.from("orders_with_totals")
      .select("id, label, status, order_date, eta, invoice_effective, invoice_is_estimated, import_vat, weight_kg, supplier_id")
      .not("status", "in", "(draft,cancelled,manual)")
      .gte("order_date", plusTage(heute, -365)),
  ]);
  const supName = new Map((alleSup ?? []).map((x) => [x.id as string, String(x.name)]));
  const istRaten = (name: string) => einstellungen.ratenLieferanten.some((r) => r.name && name.toLowerCase().includes(r.name.toLowerCase()));
  const ratenPositionen: LiqManuellePosition[] = [];
  const ratenKommendUsd: Record<string, number> = {};
  for (const m of (offeneRows ?? []) as Array<Record<string, unknown>>) {
    const lieferantName = supName.get(m.supplier_id as string) ?? "Lieferant";
    const hatRegel = istRaten(lieferantName);
    const bucket = debtBucket({ status: m.status as OrderStatus });
    const eta = m.eta ? String(m.eta).slice(0, 10) : null;
    // Ware in Produktion: Rechnung kommt beim Versand (≈ Ankunft − X Tage) → geschätzt hinten in die Raten
    if (hatRegel && bucket === "upcoming" && !eta) {
      ratenKommendUsd[lieferantName] = (ratenKommendUsd[lieferantName] ?? 0) + Number(m.remaining_balance ?? 0);
      continue;
    }
    const geschaetzt = hatRegel && bucket === "upcoming";
    if (!(m.status === "manual" || (hatRegel && bucket === "due") || geschaetzt)) continue;
    ratenPositionen.push({
      id: String(m.id),
      label: String(m.label ?? ""),
      lieferant: lieferantName,
      datum: geschaetzt ? plusTage(eta as string, -einstellungen.zahlungVorAnkunftTage) : String(m.order_date ?? String(m.created_at).slice(0, 10)),
      restUsd: Number(m.remaining_balance ?? 0),
      ...(geschaetzt ? { geschaetzt: true } : {}),
    });
  }

  type Lief = { id: string; label: string | null; status: string; order_date: string | null; eta: string | null; invoice_effective: number | null; invoice_is_estimated: boolean | null; import_vat: number | null; weight_kg: number | null; supplier_id: string };
  const ratenLief = ((lieferRows ?? []) as Lief[]).filter((o) => istRaten(supName.get(o.supplier_id) ?? ""));
  const lieferungen = ratenLief
    .filter((o) => o.status !== "hidden" && Number(o.invoice_effective ?? 0) > 0)
    .map((o) => ({
      id: o.id,
      label: String(o.label ?? ""),
      lieferant: supName.get(o.supplier_id) ?? "Lieferant",
      status: o.status,
      eta: o.eta ? String(o.eta).slice(0, 10) : null,
      warenUsd: Number(o.invoice_effective),
      importVatEur: o.import_vat == null ? null : Number(o.import_vat),
      geschaetzt: debtBucket({ status: o.status as OrderStatus }) === "upcoming",
    }));
  // Rhythmus: Bestellungen (auch ausgeblendete, die in Sammelrechnungen aufgegangen sind) der letzten
  // 6 Monate — 6 statt 3 Monate, damit der Black-Friday-Vorrat die Schätzung nicht aufbläht
  const erste = einstellungen.ratenLieferanten[0];
  const ebruSup = erste ? (alleSup ?? []).find((x) => String(x.name).toLowerCase().includes(erste.name.toLowerCase())) : undefined;
  let ebruNachbestellung: LiqRohdaten["ebruNachbestellung"] = null;
  if (ebruSup) {
    const eigene = ratenLief.filter((o) => o.supplier_id === ebruSup.id && Number(o.weight_kg ?? 0) > 0);
    const kg180 = eigene.filter((o) => (o.order_date ?? "") >= plusTage(heute, -182)).reduce((s, o) => s + Number(o.weight_kg), 0);
    const mitPreis = eigene.filter((o) => o.status !== "hidden" && Number(o.invoice_effective ?? 0) > 0);
    const kgPreis = mitPreis.reduce((s, o) => s + Number(o.weight_kg), 0);
    ebruNachbestellung = {
      lieferant: String(ebruSup.name),
      kgProMonatAuto: Math.round((kg180 / 6) * 10) / 10,
      usdProKgAuto: kgPreis > 0 ? Math.round(mitPreis.reduce((s, o) => s + Number(o.invoice_effective), 0) / kgPreis) : 0,
      leadWochen: Number(ebruSup.default_lead_weeks ?? 8),
      letzteBestellung: eigene.map((o) => String(o.order_date ?? "").slice(0, 10)).filter(Boolean).sort().at(-1) ?? null,
    };
  }
  // Letzte echte Zahlung je Lieferant: jüngste Abbuchung an den Empfänger laut Kontoumsätzen
  const letzteZahlung: Record<string, string> = {};
  const ratenZahlTage: Record<string, string[]> = {};
  await Promise.all(
    [...new Set(ratenPositionen.map((x) => x.lieferant))].map(async (lieferantName) => {
      const muster = ratenRegelFuer(lieferantName, einstellungen).bankMuster.trim();
      if (!muster) return;
      const { data } = await sb
        .from("bank_transactions")
        .select("booking_date")
        .lt("amount", 0)
        .ilike("counterparty_name", `%${muster}%`)
        .order("booking_date", { ascending: false })
        .limit(60);
      const tage = [...new Set(((data ?? []) as Array<{ booking_date: string }>).map((x) => String(x.booking_date).slice(0, 10)))];
      if (tage.length) {
        letzteZahlung[lieferantName] = tage[0];
        ratenZahlTage[lieferantName] = tage;
      }
    }),
  );
  return { ratenPositionen, letzteZahlung, ratenZahlTage, ratenKommendUsd, lieferungen, ebruNachbestellung };
}

/** Von Hand verschobene Zahltermine (Tabelle liquiditaet_verschiebung). */
export async function ladeVerschiebungen(sb: Sb): Promise<LiqVerschiebungen> {
  const { data, error } = await sb.from("liquiditaet_verschiebung").select("art, schluessel, datum, notiz, letzte_zahlung, anzahlung_usd, rest_datum, rest_basis_usd");
  if (error) throw new Error(error.message);
  const out: LiqVerschiebungen = { bestellungen: {}, raten: {} };
  type Zeile = { art: string; schluessel: string; datum: string; notiz: string | null; letzte_zahlung: string | null; anzahlung_usd: number | null; rest_datum: string | null; rest_basis_usd: number | null };
  for (const v of (data ?? []) as Zeile[]) {
    const eintrag = {
      datum: v.datum,
      notiz: v.notiz,
      basisZahlung: v.letzte_zahlung,
      anzahlungUsd: v.anzahlung_usd == null ? null : Number(v.anzahlung_usd),
      restDatum: v.rest_datum,
      restBasisUsd: v.rest_basis_usd == null ? null : Number(v.rest_basis_usd),
    };
    if (v.art === "bestellung") out.bestellungen[v.schluessel] = eintrag;
    else out.raten[v.schluessel] = eintrag;
  }
  return out;
}

/** Geplante Ratentermine je Bestellung (für "nächste Rate" in Übersicht/Bestellliste). */
export const ladeRatenTermine = cache(async (): Promise<Record<string, string[]>> => {
  const sb = createServiceClient();
  const e = await ladeEinstellungen(sb);
  const [{ ratenPositionen, letzteZahlung, ratenZahlTage }, verschiebungen] = await Promise.all([ladeRatenDaten(sb, e), ladeVerschiebungen(sb)]);
  const termine: Record<string, string[]> = {};
  for (const r of ratenplan(ratenPositionen, letzteZahlung, e, heuteBerlin(), verschiebungen.raten, ratenZahlTage)) {
    for (const p of r.positionen) (termine[p.id] ??= []).push(r.datum);
  }
  return termine;
});

/**
 * Echter Kontostand je Tag für das Diagramm — nur die Liquiditätsseite braucht ihn,
 * deshalb nicht in ladeRohdaten (das läuft auch bei jeder Bestellliste).
 */
/** Schlüssel einer Verzoller-Abbuchung für die Zuordnung zu Lieferungen: Buchungstag + Betrag in Cent. */
export const einfuhrBuchungsSchluessel = (datum: string, betragEur: number) => `${datum}|${Math.round(Math.abs(betragEur) * 100)}`;

/**
 * Text einer EUSt-/Zoll-Abbuchung: wofür (Lieferungen) und von wem (Verzoller + Rechnungsnummer).
 * `fuer` = Lieferungen mit eingetragener Nummer (sicher) bzw. vermutet zugeordnet (≈).
 */
export function einfuhrBuchungsText(t: { counterparty_name: string | null; purpose: string | null }, fuer: { labels: string[]; vermutet: boolean } | null): string {
  const zweck = t.purpose ?? "";
  const zits = [...new Set(zweck.match(/ZIT\d{5,}/gi) ?? [])].map((z) => z.toUpperCase());
  const rg = zweck.match(/RG\.?-?\s*NR\.*\s*([\d][\d ]{3,}\d)/i)?.[1]?.trim();
  const verzoller = /ungewitter/i.test(t.counterparty_name ?? "")
    ? `Carl Ungewitter${rg ? ` RG ${rg}` : ""}`
    : zits.length
      ? `DHL ${zits.slice(0, 2).join(", ")}${zits.length > 2 ? ` +${zits.length - 2}` : ""}`
      : t.counterparty_name?.trim() || "Verzoller";
  if (!fuer?.labels.length) return `EUSt + Zoll · ${verzoller}`;
  return `EUSt + Zoll für ${fuer.labels.join(", ")}${fuer.vermutet ? " (≈ zugeordnet)" : ""} · ${verzoller}`;
}

export async function ladeKontoVerlauf(
  sb: Sb,
  roh: Pick<LiqRohdaten, "konten" | "heute">,
  e: LiqEinstellungen,
  /** Vermutete Zuordnung Verzoller-Abbuchung → Lieferungen (aus der Prognose), Schlüssel einfuhrBuchungsSchluessel. */
  einfuhrVermutet: Map<string, string[]> = new Map(),
): Promise<VerlaufTag[]> {
  const ibans = roh.konten.map((k) => k.iban);
  if (!ibans.length) return [];
  // Eingetragene DHL-/Zoll-Rechnungsnummern aller Bestellungen (sichere Zuordnung, auch für längst eingelagerte Ware)
  const { data: nrRows } = await sb.from("orders").select("label, einfuhr_rechnung").not("einfuhr_rechnung", "is", null);
  const mitNummer = ((nrRows ?? []) as Array<{ label: string | null; einfuhr_rechnung: string | null }>)
    .map((o) => ({ label: String(o.label ?? ""), nr: rechnungsNummern(o.einfuhr_rechnung) }))
    .filter((o) => o.nr.length);
  const einfuhrFuer = (t: Pick<Tx, "booking_date" | "amount" | "purpose">): { labels: string[]; vermutet: boolean } | null => {
    const z = (t.purpose ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
    const sicher = mitNummer.filter((o) => o.nr.some((n) => z.includes(n))).map((o) => o.label);
    if (sicher.length) return { labels: [...new Set(sicher)], vermutet: false };
    const v = einfuhrVermutet.get(einfuhrBuchungsSchluessel(t.booking_date, Number(t.amount)));
    return v?.length ? { labels: v, vermutet: true } : null;
  };
  const ratenMuster = e.ratenLieferanten.map((r) => r.bankMuster.trim().toLowerCase()).filter(Boolean);
  // Gleiche Gruppen wie die Termine der Vorschau, damit Vergangenheit und Plan zusammenpassen
  const gruppeVon = (t: Pick<Tx, "account_iban" | "amount" | "kategorie" | "counterparty_name" | "purpose">): ZahlGruppe | null => {
    const k = t.kategorie ?? "";
    if (k === "st_eust") return "einfuhr";
    if (k.startsWith("st_")) return "steuern";
    if (t.amount >= 0) return null;
    if (!istGeschaeftskonto(t.account_iban) && FIX_KATEGORIEN.includes(k) && !(k === "aus_personal" && istFirma(t))) return "fix";
    if (istAmandaZahlung(t.counterparty_name, t.purpose)) return "amanda";
    const name = (t.counterparty_name ?? "").toLowerCase();
    return ratenMuster.some((m) => name.includes(m)) ? "ebru" : null;
  };
  // Amanda/Ebru: Rechnungsnummer aus dem Verwendungszweck ist aussagekräftiger als der Empfänger
  const nameVon = (t: Pick<Tx, "kategorie" | "counterparty_name" | "purpose">, gruppe: ZahlGruppe | null) => {
    const basis = t.counterparty_name?.trim() || KATEGORIE_BY_KEY[t.kategorie ?? "unklar"]?.label || "Buchung";
    const nr = gruppe === "amanda" || gruppe === "ebru" ? (t.purpose ?? "").match(/AMANDAGRM[\w-]+|EHL\d{6,}/i)?.[0] : null;
    if (gruppe === "amanda") return nr ? `Amanda · ${nr}` : "Amanda";
    if (gruppe === "ebru") return nr ? `Ebru · ${nr}` : `Ebru · ${basis}`;
    // Festkosten nach Art, nicht nach Person/Kasse (viele Einzelbuchungen am selben Tag)
    if (gruppe === "fix") return t.kategorie === "aus_personal" ? "Gehälter" : t.kategorie === "aus_miete" ? "Miete" : "Krankenkassen";
    return basis;
  };
  const tx = await selectAll<Pick<Tx, "account_iban" | "booking_date" | "amount" | "kategorie" | "counterparty_name" | "purpose">>((from, to) =>
    sb.from("bank_transactions")
      .select("account_iban, booking_date, amount, kategorie, counterparty_name, purpose")
      .in("account_iban", ibans)
      .order("booking_date", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to)
  );
  // Gehälter/Krankenkassen eines Tages zu einer Zeile zusammenfassen (sonst je Person und Kasse eine)
  const proTag = new Map<string, (typeof tx)[number]>();
  const zeilen = tx.flatMap((t) => {
    if (gruppeVon({ ...t, amount: Number(t.amount) }) !== "fix") return [t];
    const key = `${t.account_iban}|${t.booking_date}|${t.kategorie}`;
    const alt = proTag.get(key);
    if (alt) {
      alt.amount = Math.round((Number(alt.amount) + Number(t.amount)) * 100) / 100;
      return [];
    }
    const neu = { ...t, amount: Number(t.amount) };
    proTag.set(key, neu);
    return [neu];
  });
  return kontoVerlauf(
    zeilen.map((t) => {
      const betrag = Number(t.amount);
      const gruppe = gruppeVon({ ...t, amount: betrag });
      return {
        iban: t.account_iban as string,
        datum: t.booking_date,
        betrag,
        name:
          gruppe === "einfuhr" && betrag < 0
            ? einfuhrBuchungsText(t, einfuhrFuer(t))
            : gruppe
              ? nameVon(t, gruppe)
              : t.counterparty_name?.trim() || KATEGORIE_BY_KEY[t.kategorie ?? "unklar"]?.label || "Buchung",
        intern: t.kategorie === "umbuchung" || t.kategorie === "umbuchung_gehalt" || t.kategorie === "info",
        gruppe,
      };
    }),
    roh.konten,
    roh.heute,
  );
}

/** Einmal pro Request (Bestellliste + Detailseite rufen es ggf. mehrfach). */
export const ladePrognose = cache(async (): Promise<{ roh: LiqRohdaten; einstellungen: LiqEinstellungen; ergebnis: PrognoseErgebnis }> => {
  const sb = createServiceClient();
  const [roh, einstellungen] = await Promise.all([ladeRohdaten(sb), ladeEinstellungen(sb)]);
  return { roh, einstellungen, ergebnis: prognose(roh, einstellungen) };
});

/** DHL-/Zoll-Rechnungsnummer einer Bestellung + Abgleich mit dem Konto (für die Bestellseite). */
export async function ladeEinfuhrRechnung(orderId: string, sb: Sb = createServiceClient()): Promise<{ rechnung: string | null; zahlung: EinfuhrZahlung | null }> {
  const { data } = await sb.from("orders").select("einfuhr_rechnung").eq("id", orderId).maybeSingle();
  const rechnung = (data?.einfuhr_rechnung as string | null | undefined) ?? null;
  const nr = rechnungsNummern(rechnung);
  if (!nr.length) return { rechnung, zahlung: null };
  // Nummern bestehen nur aus A-Z/0-9 → sicher im or()-Filter
  const { data: tx, error } = await sb
    .from("bank_transactions")
    .select("booking_date, amount, purpose")
    .lt("amount", 0)
    .or(nr.map((n) => `purpose.ilike.%${n}%`).join(","));
  if (error) throw new Error(error.message);
  const buchungen = (tx ?? []).map((t) => ({ datum: t.booking_date as string, betrag: Number(t.amount), zweck: t.purpose as string | null }));
  return { rechnung, zahlung: einfuhrZahlungen([{ id: orderId, rechnung }], buchungen).get(orderId) ?? null };
}
