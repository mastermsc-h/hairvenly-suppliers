import type { SupabaseClient } from "@supabase/supabase-js";
import type { FinanzMitarbeiter } from "@/lib/types";
import type { Lohnabrechnung } from "./datev";

/**
 * Importierte DATEV-Lohnabrechnungen (Tabelle lohnabrechnungen) — EINE Quelle für die exakten
 * Personalkosten eines Monats: Gehaltskonto-Vorschau, Personalkosten-Prognose (Mitarbeiter),
 * Gewinn-Hochrechnung (Steuerkasse/Einnahmen & Ausgaben) und Liquiditätsvorschau lesen hier.
 */
export async function ladeLohnabrechnungen(sb: SupabaseClient, abMonat?: string): Promise<Lohnabrechnung[]> {
  let q = sb.from("lohnabrechnungen").select("monat, personen, kassen, lohnsteuer, netto_summe, kk_summe").order("monat");
  if (abMonat) q = q.gte("monat", abMonat);
  const { data, error } = await q;
  if (error) return []; // Tabelle fehlt/Fehler → ohne (alle Rechnungen fallen auf ihre Schätzung zurück)
  return (data ?? []).map((r) => ({
    monat: String(r.monat),
    personen: (r.personen ?? []) as Lohnabrechnung["personen"],
    kassen: (r.kassen ?? []) as Lohnabrechnung["kassen"],
    lohnsteuer: r.lohnsteuer === null ? null : Number(r.lohnsteuer),
    netto_summe: Number(r.netto_summe),
    kk_summe: Number(r.kk_summe),
  }));
}

/** Personalkosten eines Monats im Format der Steuerrechnung (agRate 0: Beträge sind schon Gesamtkosten). */
export function lohnAlsKosten(a: Lohnabrechnung): FinanzMitarbeiter[] {
  const [j, m] = a.monat.split("-");
  const z = `${m}/${j}`;
  return [
    { name: `Löhne netto laut Lohnabrechnung ${z}`, brutto: a.netto_summe },
    { name: `Krankenkassen (AN + AG + Umlagen) laut Beitragsnachweisen ${z}`, brutto: a.kk_summe },
    ...(a.lohnsteuer ? [{ name: `Lohnsteuer laut Lohnsteuer-Anmeldung ${z}`, brutto: a.lohnsteuer }] : []),
  ];
}
