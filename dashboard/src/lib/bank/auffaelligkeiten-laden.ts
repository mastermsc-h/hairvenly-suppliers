import type { SupabaseClient } from "@supabase/supabase-js";
import { ladeLohnabrechnungen } from "@/lib/lohn/laden";
import { geplanteFuersGehaltskonto, pruefeKonten, type Auffaelligkeit, type AuffTx } from "./auffaelligkeiten";

/**
 * Lädt Umsätze der letzten ~13 Monate (für Vergleichswerte je Empfänger), Kontostände und den
 * letzten Bank-Abruf und prüft auf Auffälligkeiten. Abgehakte Warnungen (zahlungs_warnungen_quittiert,
 * Schlüssel "bank_*") werden ausgeblendet.
 */
export async function ladeBankAuffaelligkeiten(sb: SupabaseClient): Promise<{ offen: Auffaelligkeit[]; geprueftAm: string }> {
  const jetzt = new Date();
  const heute = jetzt.toLocaleDateString("sv-SE", { timeZone: "Europe/Berlin" });
  const berlinStunde = Number(jetzt.toLocaleString("de-DE", { timeZone: "Europe/Berlin", hour: "2-digit", hour12: false }));
  const ab = new Date(jetzt.getTime() - 400 * 86_400_000).toISOString().slice(0, 10);

  const txs: AuffTx[] = [];
  for (let von = 0; von < 20_000; von += 1000) {
    const { data, error } = await sb
      .from("bank_transactions")
      .select("id, account_iban, booking_date, amount, counterparty_name, purpose, posting_text, kategorie")
      .gte("booking_date", ab)
      .order("booking_date", { ascending: true })
      .order("id", { ascending: true })
      .range(von, von + 999);
    if (error) throw new Error(error.message);
    for (const t of data ?? []) txs.push({ ...t, booking_date: String(t.booking_date).slice(0, 10), amount: Number(t.amount) } as AuffTx);
    if (!data || data.length < 1000) break;
  }

  const [{ data: salden }, { data: state }, { data: quitt }, { data: liq }, { data: verschoben }, { data: staff }, { data: gehalt }, lohnabrechnungen] = await Promise.all([
    sb.from("bank_salden").select("account_iban, saldo"),
    sb.from("bank_sync_state").select("last_success_at").eq("id", 1).maybeSingle(),
    sb.from("zahlungs_warnungen_quittiert").select("schluessel").like("schluessel", "bank_%"),
    sb.from("liquiditaet_einstellungen").select("daten").eq("id", 1).maybeSingle(),
    sb.from("gehalt_termin_aenderungen").select("person, fuer_monat, neues_datum"),
    sb.from("staff_members").select("id, name").eq("active", true),
    sb.from("staff_salary_changes").select("staff_id, effective_date, amount"),
    ladeLohnabrechnungen(sb, ab.slice(0, 7)),
  ]);
  // Fehlende Tabellen/Fehler → einfach ohne (Vorschau rechnet dann wie bisher)
  const gehaelter = (staff ?? []).map((m) => ({
    name: String(m.name ?? ""),
    aenderungen: (gehalt ?? []).filter((g) => g.staff_id === m.id).map((g) => ({ ab: String(g.effective_date).slice(0, 10), brutto: Number(g.amount) })),
  })).filter((g) => g.name && g.aenderungen.length);
  const erledigt = new Set((quitt ?? []).map((q) => q.schluessel as string));

  const alle = pruefeKonten(txs, {
    heute,
    berlinStunde,
    jetztMs: jetzt.getTime(),
    letzterAbruf: (state?.last_success_at as string) ?? null,
    terminAenderungen: (verschoben ?? []).map((a) => ({ person: String(a.person).toLowerCase().trim(), fuer_monat: String(a.fuer_monat), neues_datum: String(a.neues_datum).slice(0, 10) })),
    gehaelter,
    lohnabrechnungen,
    geplantGehaltskonto: geplanteFuersGehaltskonto((liq?.daten as { geplanteZahlungen?: [] } | null)?.geplanteZahlungen),
    salden: (salden ?? []).map((s) => ({ iban: String(s.account_iban), saldo: Number(s.saldo) })),
  });
  return { offen: alle.filter((w) => !w.schluessel || !erledigt.has(w.schluessel)), geprueftAm: jetzt.toISOString() };
}
