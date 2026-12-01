/**
 * Schutz gegen falsch beschriftete / doppelte Überweisungen an Auslandslieferanten.
 *
 * Auslöser (02.12.2026): Im Sept. 2026 gingen 40.000 $ mit „EHL20250825 Teil 2/2" und 28.625 $ mit
 * „EHL20260324 Teil 1/2" an Ebru — beide Rechnungen waren längst bezahlt. Niemand hat es gemerkt,
 * die echte Rechnung stand im Dashboard weiter als offen.
 *
 * Geprüft werden ALLE Überweisungen an die Lieferanten (nicht nur ab LZ_AB), rein aus den
 * Kontoumsätzen. Regeln pro Rechnungsnummer (in Buchungsreihenfolge):
 *  - teil_doppelt:     derselbe „Teil k/n" kommt ein zweites Mal
 *  - nach_vollzahlung: Rechnung war laut Teilen schon komplett (1..n bzw. 1/1), trotzdem weitere Zahlung
 *  - teil1_spaet:      „Teil 1/n", obwohl auf die Rechnung schon vorher gezahlt wurde
 *  - ueberzahlt:       Summe der Zahlungen > Rechnungsbetrag der Dashboard-Position mit dieser Nummer
 *  - doppelzahlung:    gleicher Betrag, gleiche Rechnung (oder keine), ohne unterscheidenden Teil, ≤ 45 Tage
 *  - unklar:           automatische Zuordnung (lieferanten-zahlungen.ts) hat keine Position gefunden
 * Jede Warnung kann abgehakt werden (zahlungs_warnungen_quittiert) und verschwindet dann.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { parseUsd } from "./lieferanten-zahlungen";

export type WarnRegel = "teil_doppelt" | "nach_vollzahlung" | "teil1_spaet" | "ueberzahlt" | "doppelzahlung" | "unklar";

export interface ZpTx {
  id: string;
  booking_date: string; // YYYY-MM-DD
  amount: number; // EUR, negativ
  counterparty_name: string | null;
  purpose: string | null;
}

export interface ZpRechnungsPosition {
  label: string;
  invoice_total: number | null;
}

export interface FruehereZahlung {
  datum: string;
  usd: number | null;
  teil: string | null;
}

export interface ZahlungsWarnung {
  schluessel: string; // "<regel>:<txId>"
  regel: WarnRegel;
  txId: string;
  datum: string;
  lieferant: string;
  usd: number | null;
  eur: number;
  rechnung: string | null;
  teil: string | null;
  titel: string;
  text: string;
  frueher: FruehereZahlung[];
}

export const ZP_LIEFERANTEN: Array<{ name: string; bank: RegExp }> = [
  { name: "Ebru", bank: /JUANCHENG/i },
  { name: "Ebru (TR)", bank: /MEY\s*SAC/i },
  { name: "Amanda", bank: /YW\s*BEAUTY/i },
  { name: "Sunny", bank: /BEAUTYMAX/i },
];

export function zpLieferant(counterparty: string | null): string | null {
  return ZP_LIEFERANTEN.find((l) => l.bank.test(counterparty ?? ""))?.name ?? null;
}

/** Alle Rechnungsnummern im Verwendungszweck (Amanda „-PART 2" = eigene Rechnung). */
export function zpRechnungen(purpose: string | null): string[] {
  const p = (purpose ?? "").toUpperCase().replace(/\s+/g, "");
  const out = new Set<string>();
  for (const m of p.matchAll(/(EHL\d{8}|AMANDAGRM\d{8}(?:-?PART\d)?|SUNNYGEM\d{8,9}|MYS\d{13})/g)) {
    out.add(m[1].replace(/-?PART(\d)$/, "-PART$1"));
  }
  return [...out];
}

/** „TEIL 2/3" / „PART 1/2" / „PART2/2" → {k:2, n:3} */
export function zpTeil(purpose: string | null): { k: number; n: number } | null {
  const p = (purpose ?? "").toUpperCase().replace(/\s+/g, " ");
  const m = p.match(/(?:TEIL|PART)\s*(\d{1,2})\s*(?:\/|VON|OF)\s*(\d{1,2})/);
  if (!m) return null;
  const k = Number(m[1]);
  const n = Number(m[2]);
  return k >= 1 && n >= 1 && k <= n ? { k, n } : null;
}

const tage = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86_400_000);
const fmtUsd = (n: number) => n.toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " $";
const fmtDatum = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;

interface Info {
  tx: ZpTx;
  lieferant: string;
  usd: number | null;
  teil: { k: number; n: number } | null;
}

/** Reine Prüfung (ohne DB) — testbar. txs = Überweisungen an Lieferanten, beliebige Reihenfolge. */
export function pruefeZahlungen(txs: ZpTx[], positionen: ZpRechnungsPosition[] = []): ZahlungsWarnung[] {
  const warnungen: ZahlungsWarnung[] = [];
  const sortiert = [...txs].sort((a, b) => a.booking_date.localeCompare(b.booking_date) || a.id.localeCompare(b.id));
  const proRechnung = new Map<string, Info[]>();

  const neu = (regel: WarnRegel, i: Info, rechnung: string | null, titel: string, text: string, frueher: Info[]) => {
    warnungen.push({
      schluessel: `${regel}:${i.tx.id}`,
      regel,
      txId: i.tx.id,
      datum: i.tx.booking_date,
      lieferant: i.lieferant,
      usd: i.usd,
      eur: Math.abs(Number(i.tx.amount)),
      rechnung,
      teil: i.teil ? `${i.teil.k}/${i.teil.n}` : null,
      titel,
      text,
      frueher: frueher.map((f) => ({ datum: f.tx.booking_date, usd: f.usd, teil: f.teil ? `${f.teil.k}/${f.teil.n}` : null })),
    });
  };

  for (const tx of sortiert) {
    const lieferant = zpLieferant(tx.counterparty_name);
    if (!lieferant || Number(tx.amount) >= 0) continue;
    const i: Info = { tx, lieferant, usd: parseUsd(tx.purpose), teil: zpTeil(tx.purpose) };
    const nrn = zpRechnungen(tx.purpose);
    // Sammelzahlung über mehrere Rechnungen: keine Teil-Logik möglich
    const nr = nrn.length === 1 ? nrn[0] : null;
    const vorher = nr ? proRechnung.get(nr) ?? [] : [];

    if (nr && vorher.length) {
      const teile = vorher.filter((v) => v.teil);
      const komplett = teile.length > 0 && (() => {
        const n = teile[teile.length - 1].teil!.n;
        const gesehen = new Set(teile.filter((v) => v.teil!.n === n).map((v) => v.teil!.k));
        for (let k = 1; k <= n; k++) if (!gesehen.has(k)) return false;
        return true;
      })();
      const gleicherTeil = i.teil ? vorher.find((v) => v.teil && v.teil.k === i.teil!.k && v.teil.n === i.teil!.n) : undefined;

      if (gleicherTeil) {
        neu("teil_doppelt", i, nr, `„Teil ${i.teil!.k}/${i.teil!.n}" von ${nr} wurde schon einmal bezahlt`,
          `Am ${fmtDatum(gleicherTeil.tx.booking_date)} ging bereits „Teil ${i.teil!.k}/${i.teil!.n}" für diese Rechnung raus. ` +
          `Wahrscheinlich steht im Verwendungszweck die falsche Rechnungsnummer — die Zahlung gehört dann zu einer anderen (offenen) Rechnung und muss dort eingetragen werden.`, vorher);
      } else if (komplett) {
        neu("nach_vollzahlung", i, nr, `${nr} war schon komplett bezahlt`,
          `Laut den früheren Überweisungen waren alle Teile dieser Rechnung schon bezahlt. ` +
          `Prüfen, zu welcher Rechnung diese Zahlung wirklich gehört (falsche Nummer im Verwendungszweck?) oder ob doppelt gezahlt wurde.`, vorher);
      } else if (i.teil?.k === 1) {
        neu("teil1_spaet", i, nr, `„Teil 1/${i.teil.n}" für ${nr}, obwohl schon gezahlt wurde`,
          `Auf diese Rechnung wurde am ${fmtDatum(vorher[0].tx.booking_date)} bereits gezahlt — eine neue erste Rate passt nicht dazu. ` +
          `Wahrscheinlich falsche Rechnungsnummer im Verwendungszweck.`, vorher);
      } else if (i.usd != null) {
        // Doppelzahlung: gleicher Betrag ohne unterscheidenden Teil
        const dup = vorher.find((v) => v.usd != null && Math.abs(v.usd - i.usd!) < 1 && tage(v.tx.booking_date, tx.booking_date) <= 45 && (!v.teil || !i.teil));
        if (dup) {
          neu("doppelzahlung", i, nr, `Gleicher Betrag zweimal für ${nr}`,
            `${fmtUsd(i.usd)} wurden schon am ${fmtDatum(dup.tx.booking_date)} für diese Rechnung überwiesen. Doppelt bezahlt?`, vorher);
        }
      }
    }

    // Überzahlung gegenüber der Dashboard-Position mit dieser Rechnungsnummer (Ebru-Labels tragen die Nummer)
    if (nr && i.usd != null) {
      const pos = positionen.find((p) => p.invoice_total != null && p.label.toUpperCase().replace(/\s+/g, "").includes(nr.replace("-", "")));
      if (pos) {
        const summe = [...vorher, i].reduce((s, v) => s + (v.usd ?? 0), 0);
        const vorherSumme = summe - i.usd;
        if (summe > Number(pos.invoice_total) + 1 && vorherSumme <= Number(pos.invoice_total) + 1) {
          neu("ueberzahlt", i, nr, `${nr} ist überzahlt`,
            `Rechnung „${pos.label}" lautet über ${fmtUsd(Number(pos.invoice_total))}, überwiesen wurden insgesamt ${fmtUsd(summe)}.`, vorher);
        }
      }
    }

    if (nr) proRechnung.set(nr, [...vorher, i]);
  }
  return warnungen.sort((a, b) => b.datum.localeCompare(a.datum));
}

// ── Laden aus der Datenbank ─────────────────────────────────────────────────

export interface ZahlungsWarnungenErgebnis {
  offen: ZahlungsWarnung[];
  geprueft: number;
}

export async function ladeZahlungsWarnungen(sb: SupabaseClient): Promise<ZahlungsWarnungenErgebnis> {
  const filter = "counterparty_name.ilike.%juancheng%,counterparty_name.ilike.%yw beauty%,counterparty_name.ilike.%ywbeauty%,counterparty_name.ilike.%beautymax%,counterparty_name.ilike.%mey sac%";
  const [{ data: txs, error }, { data: orders }, { data: quitt }, { data: unklar }] = await Promise.all([
    sb.from("bank_transactions").select("id, booking_date, amount, counterparty_name, purpose").lt("amount", 0).or(filter),
    sb.from("orders").select("label, invoice_total").not("invoice_total", "is", null).neq("status", "cancelled"),
    sb.from("zahlungs_warnungen_quittiert").select("schluessel"),
    sb.from("bank_transactions").select("id, booking_date, amount, counterparty_name, purpose, lieferant_zahlung_info").eq("lieferant_zahlung", "unklar"),
  ]);
  if (error) throw new Error(error.message);

  const alle = pruefeZahlungen(
    (txs ?? []).map((t) => ({ ...t, booking_date: String(t.booking_date).slice(0, 10), amount: Number(t.amount) }) as ZpTx),
    (orders ?? []).map((o) => ({ label: String(o.label), invoice_total: o.invoice_total == null ? null : Number(o.invoice_total) })),
  );

  // Von der automatischen Zuordnung nicht zuordenbare Überweisungen (nur wenn nicht schon oben gewarnt)
  const schonDa = new Set(alle.map((w) => w.txId));
  for (const t of unklar ?? []) {
    if (schonDa.has(t.id)) continue;
    const info = (t.lieferant_zahlung_info ?? {}) as { lieferant?: string; usd?: number | null; rechnung?: string | null; grund?: string };
    alle.push({
      schluessel: `unklar:${t.id}`,
      regel: "unklar",
      txId: t.id,
      datum: String(t.booking_date).slice(0, 10),
      lieferant: info.lieferant ?? zpLieferant(t.counterparty_name) ?? "",
      usd: info.usd ?? null,
      eur: Math.abs(Number(t.amount)),
      rechnung: info.rechnung ?? null,
      teil: null,
      titel: "Überweisung keiner Position zugeordnet",
      text: `Automatisch nicht zuzuordnen (${info.grund ?? "unbekannt"}). Bitte bei der richtigen Bestellung als Zahlung eintragen und hier abhaken.`,
      frueher: [],
    });
  }

  const q = new Set((quitt ?? []).map((x) => String(x.schluessel)));
  const offen = alle.filter((w) => !q.has(w.schluessel)).sort((a, b) => b.datum.localeCompare(a.datum));
  return { offen, geprueft: alle.length - offen.length };
}

/** txId → Grund für alle verdächtigen Überweisungen (Schutz für die automatische Zuordnung). */
export async function verdaechtigeZahlungen(sb: SupabaseClient): Promise<Map<string, string>> {
  const { data, error } = await sb
    .from("bank_transactions")
    .select("id, booking_date, amount, counterparty_name, purpose")
    .lt("amount", 0)
    .or("counterparty_name.ilike.%juancheng%,counterparty_name.ilike.%yw beauty%,counterparty_name.ilike.%ywbeauty%,counterparty_name.ilike.%beautymax%,counterparty_name.ilike.%mey sac%");
  if (error) throw new Error(error.message);
  const m = new Map<string, string>();
  for (const w of pruefeZahlungen((data ?? []).map((t) => ({ ...t, booking_date: String(t.booking_date).slice(0, 10), amount: Number(t.amount) }) as ZpTx))) {
    m.set(w.txId, w.titel);
  }
  return m;
}
