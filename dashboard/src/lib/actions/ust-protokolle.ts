"use server";

import { revalidatePath } from "next/cache";
import { createServiceClient } from "@/lib/supabase/server";
import { requireFeature } from "@/lib/auth";
import { PROTOKOLL_BUCKET, protokollLink, speichereUstProtokoll, type SpeicherErgebnis } from "@/lib/steuer/ust-protokolle";

const MAX_BYTES = 4 * 1024 * 1024;

/** Mehrere Übertragungsprotokolle (PDF) hochladen: lesen, ablegen, prüfen. */
export async function uploadUstProtokolle(formData: FormData): Promise<SpeicherErgebnis[]> {
  const profil = await requireFeature("finances");
  const sb = createServiceClient();
  const dateien = formData.getAll("dateien").filter((f): f is File => f instanceof File && f.size > 0);
  const out: SpeicherErgebnis[] = [];
  for (const f of dateien) {
    if (f.size > MAX_BYTES) { out.push({ dateiname: f.name, status: "fehler", meldung: "Datei größer als 4 MB." }); continue; }
    if (!/pdf$/i.test(f.type) && !/\.pdf$/i.test(f.name)) { out.push({ dateiname: f.name, status: "fehler", meldung: "Nur PDF-Dateien." }); continue; }
    out.push(await speichereUstProtokoll(sb, { bytes: new Uint8Array(await f.arrayBuffer()), dateiname: f.name, profilId: profil.id }));
  }
  revalidatePath("/finances/transfers");
  revalidatePath("/finances/prepayments");
  return out;
}

export async function ustProtokollLink(id: string): Promise<string | null> {
  await requireFeature("finances");
  return protokollLink(createServiceClient(), id);
}

/** Falsch hochgeladenes Protokoll entfernen (Datei, Beleg am Ledger-Posten, Eintrag). Das Ledger-Soll bleibt. */
export async function loescheUstProtokoll(id: string): Promise<void> {
  await requireFeature("finances");
  const sb = createServiceClient();
  const { data } = await sb.from("ust_protokolle").select("zeitraum, pfad").eq("id", id).maybeSingle();
  if (!data) return;
  const { data: posten } = await sb.from("steuer_posten").select("id, dokumente").eq("art", "ust_va").eq("zeitraum", data.zeitraum).maybeSingle();
  if (posten && Array.isArray(posten.dokumente)) {
    const rest = (posten.dokumente as Array<{ pfad: string }>).filter((d) => d.pfad !== data.pfad);
    if (rest.length !== posten.dokumente.length) await sb.from("steuer_posten").update({ dokumente: rest }).eq("id", posten.id);
  }
  await sb.storage.from(PROTOKOLL_BUCKET).remove([data.pfad]);
  const { error } = await sb.from("ust_protokolle").delete().eq("id", id);
  if (error) throw new Error(error.message);
  revalidatePath("/finances/transfers");
}
