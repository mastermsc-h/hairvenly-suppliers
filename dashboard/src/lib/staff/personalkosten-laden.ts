// Server-seitiges Laden der Personalkosten — eine Quelle für /staff/members und /finances.
import type { SupabaseClient } from "@supabase/supabase-js";
import type { StaffMember } from "@/lib/types";
import { berechnePersonalkosten, prognose, type MonatKosten, type PersonalTx, type Prognose } from "@/lib/staff/personalkosten";
import { ladeLohnabrechnungen } from "@/lib/lohn/laden";
import type { Lohnabrechnung } from "@/lib/lohn/datev";

export interface PersonalkostenDaten {
  monate: MonatKosten[];
  /** Laufender Monat: exakt laut Lohnabrechnung (falls importiert), sonst Median-Prognose. */
  prognose: Prognose | null;
  lohnabrechnung: Lohnabrechnung | null;
  mitglieder: Array<Pick<StaffMember, "name" | "team" | "active">>;
  heute: string;
}

/** Bankabgänge (Targobank: Netto + Krankenkassen, Sparkasse: Lohnsteuer) der letzten 16 Monate + Lohnabrechnung. */
export async function ladePersonalkosten(sb: SupabaseClient, members?: StaffMember[]): Promise<PersonalkostenDaten> {
  const heute = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Berlin" });
  const seit = new Date();
  seit.setMonth(seit.getMonth() - 16);
  const mitgliederVoll = members ?? (((await sb.from("staff_members").select("*")).data ?? []) as StaffMember[]);
  const personalTx: PersonalTx[] = [];
  for (let from = 0; ; from += 1000) {
    const { data: page, error } = await sb
      .from("bank_transactions")
      .select("booking_date, amount, kategorie, counterparty_name, purpose, account_iban, steuer_split")
      .in("kategorie", ["aus_personal", "aus_sozialversicherung", "st_lohnsteuer", "ein_erstattung_personal"])
      .gte("booking_date", seit.toISOString().slice(0, 10))
      .order("booking_date")
      .range(from, from + 999);
    if (error || !page) break;
    personalTx.push(...(page as PersonalTx[]));
    if (page.length < 1000) break;
  }
  // Lohnsteuer in Sammel-Abbuchungen des Finanzamts (andere Kategorie, Aufteilung in steuer_split)
  {
    const { data: sammel } = await sb
      .from("bank_transactions")
      .select("booking_date, amount, kategorie, counterparty_name, purpose, account_iban, steuer_split")
      .contains("steuer_split", JSON.stringify([{ art: "lst_anmeldung" }]))
      .gte("booking_date", seit.toISOString().slice(0, 10));
    const schon = new Set(["aus_personal", "aus_sozialversicherung", "st_lohnsteuer", "ein_erstattung_personal"]);
    personalTx.push(...((sammel ?? []) as PersonalTx[]).filter((t) => !schon.has(t.kategorie ?? "")));
  }
  const monate = berechnePersonalkosten(personalTx, mitgliederVoll);
  const lohnabrechnung = (await ladeLohnabrechnungen(sb, heute.slice(0, 7))).find((a) => a.monat === heute.slice(0, 7)) ?? null;
  const mitglieder = mitgliederVoll.map((m) => ({ name: m.name, team: m.team, active: m.active }));
  return { monate, prognose: prognose(monate, heute.slice(0, 7), { abrechnung: lohnabrechnung, mitglieder }), lohnabrechnung, mitglieder, heute };
}
