import "server-only";
/**
 * Krankmeldungen (AU-Bescheinigungen), die man Hi in den Chat zieht → an den Krankheitstag des
 * Mitarbeiters hängen (sick_days.certificate_*, Bucket staff-documents) — wie „Bescheinigung
 * hochladen" unter /staff/sick. Gibt es für den Zeitraum noch keinen Eintrag, wird er angelegt.
 * Datenschutz: keine Diagnose speichern oder nennen — nur Zeitraum, Art und die Datei.
 */
import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { revalidatePath } from "next/cache";
import { countCalendarDays } from "@/lib/staff/holidays";
import { dateiVorhanden, dateinameVon, istEigenerPfad, kopiereAusEingang, sicher } from "@/lib/hi/dokumente";

const BUCKET = "staff-documents";
const datum = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Datum als YYYY-MM-DD");
const de = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;
const plusTag = (iso: string, n: number) => new Date(Date.parse(`${iso}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

export const KRANKMELDUNG_WERKZEUG: Anthropic.Tool = {
  name: "vorschlag_krankmeldung",
  description:
    "Schlägt vor, eine angehängte Krankmeldung (AU-Bescheinigung, auch Folgebescheinigung oder Bescheinigung „Kind krank“) an den Krankheitstag des Mitarbeiters zu hängen. Gibt es für den Zeitraum noch keinen Eintrag, wird einer angelegt; reicht die Bescheinigung länger, wird verlängert. Eine Datei = ein Aufruf. Erst nach Klick des Nutzers wirksam. Keine Diagnose übergeben.",
  input_schema: {
    type: "object",
    properties: {
      datei: { type: "string", description: "Der datei-Pfad aus der Anhang-Liste" },
      mitarbeiter: { type: "string", description: "Name des Mitarbeiters wie auf der Bescheinigung (Vor- und/oder Nachname)" },
      von: { type: "string", description: "Arbeitsunfähig seit (YYYY-MM-DD)" },
      bis: { type: "string", description: "Voraussichtlich arbeitsunfähig bis einschließlich (YYYY-MM-DD)" },
      folgebescheinigung: { type: "boolean", description: "true, wenn als Folgebescheinigung angekreuzt" },
      kind_krank: { type: "boolean", description: "true bei Bescheinigung über die Erkrankung eines Kindes" },
    },
    required: ["datei", "mitarbeiter", "von", "bis"],
  },
};

type Krank = { id: string; start_date: string; end_date: string; certificate_path: string | null; certificate_file_name: string | null };

export async function krankmeldungVorschlag(sb: SupabaseClient, input: unknown, userId: string): Promise<{ titel: string; zeilen: string[]; daten: Record<string, unknown> }> {
  const i = z
    .object({
      datei: z.string().min(10).max(300),
      mitarbeiter: z.string().min(2).max(120),
      von: datum,
      bis: datum,
      folgebescheinigung: z.boolean().optional(),
      kind_krank: z.boolean().optional(),
    })
    .parse(input);
  const pfad = i.datei.trim().replace(/^"|"$/g, "");
  if (!istEigenerPfad(pfad, userId) || !(await dateiVorhanden(sb, pfad))) throw new Error("Datei nicht gefunden — bitte den datei-Pfad aus der Anhang-Liste verwenden");
  if (i.bis < i.von) throw new Error("„bis“ liegt vor „von“");

  // Mitarbeiter: ganzer Name, sonst Vor-/Nachname; aktive zuerst
  const { data: leute } = await sb.from("staff_members").select("id, name, active");
  const alle = (leute ?? []) as Array<{ id: string; name: string; active: boolean }>;
  const n = i.mitarbeiter.trim().toLowerCase();
  const teile = n.split(/[\s,]+/).filter((t) => t.length >= 2);
  const passt = (m: { name: string }) => {
    const x = m.name.toLowerCase();
    return x === n || x.includes(n) || n.includes(x) || (teile.length > 0 && teile.every((t) => x.includes(t)));
  };
  let treffer = alle.filter(passt);
  if (!treffer.length) treffer = alle.filter((m) => teile.some((t) => m.name.toLowerCase().split(/\s+/).includes(t)));
  if (treffer.length > 1 && treffer.some((m) => m.active)) treffer = treffer.filter((m) => m.active);
  if (!treffer.length) throw new Error(`Kein Mitarbeiter „${i.mitarbeiter}“ gefunden. Aktive Mitarbeiter: ${alle.filter((m) => m.active).map((m) => m.name).join(", ")}`);
  if (treffer.length > 1) throw new Error(`Mehrdeutig: ${treffer.map((m) => m.name).join(", ")} — bitte genauer`);
  const ma = treffer[0];

  // Einträge, die den Zeitraum berühren (oder direkt davor enden → Folgebescheinigung)
  const { data: rows } = await sb
    .from("sick_days")
    .select("id, start_date, end_date, certificate_path, certificate_file_name")
    .eq("staff_id", ma.id)
    .lte("start_date", i.bis)
    .gte("end_date", plusTag(i.von, -1))
    .order("start_date");
  const eintraege = ((rows ?? []) as Krank[]).map((r) => ({ ...r, start_date: String(r.start_date).slice(0, 10), end_date: String(r.end_date).slice(0, 10) }));
  const ueberlappt = eintraege.filter((r) => r.end_date >= i.von);
  const davor = eintraege.find((r) => r.end_date === plusTag(i.von, -1));

  const dateiname = dateinameVon(pfad);
  const zeilen: string[] = [`Datei: ${dateiname}`, `Mitarbeiter: ${ma.name}`, `Arbeitsunfähig: ${de(i.von)} – ${de(i.bis)}${i.folgebescheinigung ? " (Folgebescheinigung)" : ""}${i.kind_krank ? " · Kind krank" : ""}`];
  const basis = { datei: pfad, dateiname, staffId: ma.id, name: ma.name, category: i.kind_krank ? "child" : "own", expires: i.bis };
  let daten: Record<string, unknown>;

  const frei = ueberlappt.find((r) => !r.certificate_path) ?? (davor && !davor.certificate_path ? davor : undefined);
  if (frei) {
    const start = frei.start_date < i.von ? frei.start_date : i.von;
    const ende = frei.end_date > i.bis ? frei.end_date : i.bis;
    daten = { ...basis, modus: "anhaengen", sickId: frei.id, start, ende };
    zeilen.push(`Wird an den Krankheitstag ${de(frei.start_date)} – ${de(frei.end_date)} gehängt`);
    if (start !== frei.start_date || ende !== frei.end_date) zeilen.push(`Zeitraum wird angepasst auf ${de(start)} – ${de(ende)} (${countCalendarDays(start, ende)} Kalendertage)`);
  } else {
    const mitBescheinigung = ueberlappt.filter((r) => r.certificate_path);
    const letztesEnde = mitBescheinigung.reduce((m, r) => (r.end_date > m ? r.end_date : m), "");
    if (mitBescheinigung.length && letztesEnde >= i.bis) {
      throw new Error(`Für ${ma.name} liegt für ${de(i.von)} – ${de(i.bis)} schon eine Bescheinigung vor (${mitBescheinigung.map((r) => r.certificate_file_name ?? "Datei").join(", ")}). Nichts zu tun.`);
    }
    // Neuer Eintrag — bei vorhandener Bescheinigung nur für die Verlängerung
    const start = letztesEnde && letztesEnde >= i.von ? plusTag(letztesEnde, 1) : i.von;
    daten = { ...basis, modus: "neu", start, ende: i.bis };
    zeilen.push(`Neuer Krankheitstag: ${de(start)} – ${de(i.bis)} (${countCalendarDays(start, i.bis)} Kalendertage)${start !== i.von ? " — Anschluss an den schon belegten Zeitraum" : ""}`);
  }
  return { titel: `Krankmeldung → ${ma.name}`, zeilen, daten };
}

/** Bestätigte Krankmeldung ablegen. Wiederholbar: gleiche Datei wird nicht doppelt angelegt. */
export async function krankmeldungAusfuehren(sb: SupabaseClient, d: Record<string, unknown>): Promise<string> {
  const dateiname = String(d.dateiname);
  const start = String(d.start);
  const ende = String(d.ende);
  const tage = countCalendarDays(start, ende);
  let sickId: string;

  if (d.modus === "anhaengen") {
    sickId = String(d.sickId);
    const { data: r } = await sb.from("sick_days").select("certificate_path, certificate_file_name").eq("id", sickId).maybeSingle();
    if (!r) throw new Error("Der Krankheitstag existiert nicht mehr");
    if (r.certificate_path) {
      if (r.certificate_file_name === dateiname) return `War schon abgelegt — ${String(d.name)}.`;
      throw new Error("Dort wurde inzwischen eine andere Bescheinigung hochgeladen — bitte Hi neu fragen");
    }
  } else {
    const { data: schon } = await sb.from("sick_days").select("id").eq("staff_id", String(d.staffId)).eq("start_date", start).eq("end_date", ende).eq("certificate_file_name", dateiname).limit(1);
    if (schon?.length) return `War schon abgelegt — ${String(d.name)}.`;
    const { data: neu, error } = await sb
      .from("sick_days")
      .insert({ staff_id: String(d.staffId), start_date: start, end_date: ende, days: tage, category: String(d.category), certificate_required: tage > 3, note: "Über Hi aus der Krankmeldung angelegt" })
      .select("id")
      .single();
    if (error || !neu) throw new Error(error?.message ?? "Krankheitstag nicht angelegt");
    sickId = String(neu.id);
  }

  const pfad = `${sickId}/${Date.now()}_${sicher(dateiname)}`;
  await kopiereAusEingang(sb, String(d.datei), BUCKET, pfad);
  const { error } = await sb
    .from("sick_days")
    .update({
      certificate_uploaded: true, certificate_path: pfad, certificate_file_name: dateiname, certificate_expires_on: String(d.expires),
      start_date: start, end_date: ende, days: tage, certificate_required: tage > 3,
    })
    .eq("id", sickId);
  if (error) throw new Error(error.message);
  for (const p of ["/staff/sick", "/staff/vacation", "/staff/members"]) revalidatePath(p);
  return `${d.modus === "neu" ? "Krankheitstag angelegt und " : ""}Bescheinigung abgelegt — ${String(d.name)}, ${de(start)} – ${de(ende)}.`;
}
