"use server";

import { revalidatePath } from "next/cache";
import { createServiceClient } from "@/lib/supabase/server";
import { requireFeature } from "@/lib/auth";

/** Warnung zu einer Lieferantenzahlung als geprüft abhaken. */
export async function zahlungsWarnungQuittieren(schluessel: string, notiz?: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const profile = await requireFeature("finances");
  if (!profile.is_admin) return { ok: false, error: "Keine Berechtigung" };
  if (!/^[a-z_0-9]+:[0-9a-f-]{36}$/i.test(schluessel)) return { ok: false, error: "Ungültige Warnung" };
  const { error } = await createServiceClient()
    .from("zahlungs_warnungen_quittiert")
    .upsert({ schluessel, notiz: notiz?.trim() || null, quittiert_von: profile.id, quittiert_am: new Date().toISOString() });
  if (error) return { ok: false, error: error.message };
  for (const p of ["/orders", "/finances/bank", "/finances/overview"]) revalidatePath(p);
  return { ok: true };
}

/** USt-Wächter: Hinweis „Voranmeldung Monat X — Salon + EUSt mitgeben" als erledigt abhaken. */
export async function ustWarnungQuittieren(schluessel: string, notiz?: string): Promise<{ ok: true } | { ok: false; error: string }> {
  const profile = await requireFeature("finances");
  if (!profile.is_admin) return { ok: false, error: "Keine Berechtigung" };
  if (!/^ust:va:\d{4}-\d{2}$/.test(schluessel)) return { ok: false, error: "Ungültige Warnung" };
  const { error } = await createServiceClient()
    .from("zahlungs_warnungen_quittiert")
    .upsert({ schluessel, notiz: notiz?.trim() || null, quittiert_von: profile.id, quittiert_am: new Date().toISOString() });
  if (error) return { ok: false, error: error.message };
  for (const p of ["/", "/start", "/finances", "/finances/prepayments", "/finances/overview", "/finances/liquiditaet"]) revalidatePath(p);
  return { ok: true };
}
