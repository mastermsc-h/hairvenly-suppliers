"use server";

// Startbildschirm ("Cockpit"): Anordnung speichern + Einträge pflegen.
// Rechte: Lieferanten nie. Notizen gehören einer Person. Ideen und Aufgaben darf das ganze
// Team anlegen/ändern. Meilensteine, Wachstumspfeiler, Aktionen, Philosophie nur Admins.
import { revalidatePath } from "next/cache";
import { createServiceClient } from "@/lib/supabase/server";
import { requireProfile } from "@/lib/auth";
import { WIDGETS, type CockpitLayout, type Eintrag, type EintragArt, type EintragDaten } from "@/lib/cockpit/typen";

type Ergebnis<T = undefined> = { ok: true; wert?: T } | { ok: false; error: string };

const ARTEN: EintragArt[] = ["notiz", "idee", "aufgabe", "meilenstein", "pfeiler", "aktion", "philosophie"];
const NUR_ADMIN: EintragArt[] = ["meilenstein", "pfeiler", "aktion", "philosophie"];
const WIDGET_IDS = new Set<string>(WIDGETS.map((w) => w.id));

async function team() {
  const profile = await requireProfile();
  if (profile.role === "supplier") return null;
  return profile;
}

function saubereDaten(d: EintragDaten | undefined): EintragDaten {
  const out: EintragDaten = {};
  if (!d) return out;
  const datum = (s: unknown) => (typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : undefined);
  if (typeof d.farbe === "string" && d.farbe.length <= 20) out.farbe = d.farbe;
  if (datum(d.faellig)) out.faellig = d.faellig;
  if (datum(d.von)) out.von = d.von;
  if (datum(d.bis)) out.bis = d.bis;
  if (typeof d.zustaendig === "string") out.zustaendig = d.zustaendig.slice(0, 60);
  if (d.prio === "hoch" || d.prio === "normal") out.prio = d.prio;
  if (typeof d.fortschritt === "number" && Number.isFinite(d.fortschritt)) out.fortschritt = Math.max(0, Math.min(100, Math.round(d.fortschritt)));
  if (typeof d.link === "string" && /^https?:\/\//.test(d.link)) out.link = d.link.slice(0, 500);
  const px = (n: unknown, min: number, max: number) => (typeof n === "number" && Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : undefined);
  if (px(d.breite, 120, 900) !== undefined) out.breite = px(d.breite, 120, 900);
  if (px(d.hoehe, 100, 800) !== undefined) out.hoehe = px(d.hoehe, 100, 800);
  return out;
}

export async function speichereCockpitLayout(layout: CockpitLayout): Promise<Ergebnis> {
  const profile = await team();
  if (!profile) return { ok: false, error: "Kein Zugriff" };
  const zahl = (n: unknown) => typeof n === "number" && Number.isFinite(n) && n >= 0 && n < 1000;
  const items = (Array.isArray(layout?.items) ? layout.items : [])
    .filter((it) => WIDGET_IDS.has(it?.i) && zahl(it.x) && zahl(it.y) && zahl(it.w) && zahl(it.h))
    .map((it) => ({ i: it.i, x: it.x, y: it.y, w: it.w, h: it.h }));
  const aus = (Array.isArray(layout?.aus) ? layout.aus : []).filter((id) => WIDGET_IDS.has(id));
  // Felder, die ein älterer, noch offener Browser-Tab nicht kennt (undefined), aus dem gespeicherten
  // Stand übernehmen statt sie zu löschen – sonst gehen z. B. die zugeklappten Fenster verloren.
  const fehlt = layout?.zu === undefined || layout?.vorFokus === undefined || layout?.deckkraft === undefined || layout?.glas === undefined || layout?.liquid === undefined || layout?.ohneRahmen === undefined;
  const alt = fehlt
    ? (((await createServiceClient().from("cockpit_layout").select("layout").eq("user_id", profile.id).maybeSingle()).data?.layout ?? {}) as Partial<CockpitLayout>)
    : {};
  if (layout && layout.zu === undefined) layout.zu = alt.zu;
  if (layout && layout.vorFokus === undefined) layout.vorFokus = alt.vorFokus;
  if (layout && layout.deckkraft === undefined) layout.deckkraft = alt.deckkraft;
  if (layout && layout.glas === undefined) layout.glas = alt.glas;
  if (layout && layout.liquid === undefined) layout.liquid = alt.liquid;
  if (layout && layout.ohneRahmen === undefined) layout.ohneRahmen = alt.ohneRahmen;
  const zu = Object.fromEntries(Object.entries(layout?.zu ?? {}).filter(([id, h]) => WIDGET_IDS.has(id) && zahl(h) && h > 0));
  const vorFokus = Array.isArray(layout?.vorFokus)
    ? layout.vorFokus.filter((it) => WIDGET_IDS.has(it?.i) && zahl(it.x) && zahl(it.y) && zahl(it.w) && zahl(it.h)).map((it) => ({ i: it.i, x: it.x, y: it.y, w: it.w, h: it.h }))
    : null;
  const deckkraft = typeof layout?.deckkraft === "number" && Number.isFinite(layout.deckkraft) ? Math.round(Math.max(0, Math.min(1, layout.deckkraft)) * 100) / 100 : undefined;
  const glas = typeof layout?.glas === "number" && Number.isFinite(layout.glas) ? Math.round(Math.max(0, Math.min(30, layout.glas))) : undefined;
  const ohneRahmen = Array.isArray(layout?.ohneRahmen) ? [...new Set(layout.ohneRahmen.filter((id) => WIDGET_IDS.has(id)))] : undefined;
  const liquid = typeof layout?.liquid === "number" && Number.isFinite(layout.liquid) ? Math.round(Math.max(0, Math.min(100, layout.liquid))) : undefined;
  const { error } = await createServiceClient()
    .from("cockpit_layout")
    .upsert({ user_id: profile.id, layout: { items, aus, adern: layout?.adern !== false, abstand: typeof layout?.abstand === "number" && Number.isFinite(layout.abstand) ? Math.max(4, Math.min(32, Math.round(layout.abstand))) : 12, stil: layout?.stil === "glas" || layout?.stil === "aurora" ? layout.stil : "standard", raster: layout?.raster === 2 ? 2 : undefined, zu, vorFokus, deckkraft, glas, liquid, ohneRahmen }, updated_at: new Date().toISOString() }, { onConflict: "user_id" });
  return error ? { ok: false, error: error.message } : { ok: true };
}

export async function cockpitLayoutZuruecksetzen(): Promise<Ergebnis> {
  const profile = await team();
  if (!profile) return { ok: false, error: "Kein Zugriff" };
  const { error } = await createServiceClient().from("cockpit_layout").delete().eq("user_id", profile.id);
  if (error) return { ok: false, error: error.message };
  revalidatePath("/start");
  return { ok: true };
}

export async function erstelleEintrag(input: { art: EintragArt; titel?: string; text?: string; daten?: EintragDaten }): Promise<Ergebnis<Eintrag>> {
  const profile = await team();
  if (!profile) return { ok: false, error: "Kein Zugriff" };
  if (!ARTEN.includes(input.art)) return { ok: false, error: "Unbekannte Art" };
  if (NUR_ADMIN.includes(input.art) && profile.role !== "admin") return { ok: false, error: "Nur Admins" };
  const sb = createServiceClient();
  const { data, error } = await sb
    .from("cockpit_eintraege")
    .insert({
      art: input.art,
      owner_id: profile.id,
      titel: (input.titel ?? "").trim().slice(0, 200),
      text: (input.text ?? "").slice(0, 5000),
      daten: saubereDaten(input.daten),
      sort: Date.now() / 1000,
    })
    .select("id, art, owner_id, titel, text, daten, erledigt_am, sort, created_at")
    .single();
  if (error || !data) return { ok: false, error: error?.message ?? "Speichern fehlgeschlagen" };
  return { ok: true, wert: { ...(data as Omit<Eintrag, "owner_name">), owner_name: profile.display_name ?? profile.username ?? null } };
}

/** Darf diese Person den Eintrag ändern? Gibt den Eintrag zurück oder einen Fehlertext. */
async function pruefe(id: string): Promise<{ art: EintragArt; owner_id: string | null } | string> {
  const profile = await team();
  if (!profile) return "Kein Zugriff";
  const { data } = await createServiceClient().from("cockpit_eintraege").select("art, owner_id").eq("id", id).maybeSingle();
  if (!data) return "Eintrag nicht gefunden";
  const e = data as { art: EintragArt; owner_id: string | null };
  if (e.art === "notiz" && e.owner_id !== profile.id) return "Das ist nicht deine Notiz";
  if (NUR_ADMIN.includes(e.art) && profile.role !== "admin") return "Nur Admins";
  return e;
}

export async function aendereEintrag(
  id: string,
  patch: { titel?: string; text?: string; daten?: EintragDaten; erledigt?: boolean; sort?: number },
): Promise<Ergebnis> {
  const e = await pruefe(id);
  if (typeof e === "string") return { ok: false, error: e };
  const upd: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (patch.titel !== undefined) upd.titel = patch.titel.trim().slice(0, 200);
  if (patch.text !== undefined) upd.text = patch.text.slice(0, 5000);
  if (patch.daten !== undefined) upd.daten = saubereDaten(patch.daten);
  if (patch.erledigt !== undefined) upd.erledigt_am = patch.erledigt ? new Date().toISOString() : null;
  if (typeof patch.sort === "number" && Number.isFinite(patch.sort)) upd.sort = patch.sort;
  const { error } = await createServiceClient().from("cockpit_eintraege").update(upd).eq("id", id);
  return error ? { ok: false, error: error.message } : { ok: true };
}

export async function loescheEintrag(id: string): Promise<Ergebnis> {
  const e = await pruefe(id);
  if (typeof e === "string") return { ok: false, error: e };
  const { error } = await createServiceClient().from("cockpit_eintraege").delete().eq("id", id);
  return error ? { ok: false, error: error.message } : { ok: true };
}

/** Auffälligkeiten-Bericht sofort neu erstellen (sonst täglich gegen Mittag). Nur Admins. */
export async function berichtJetztPruefen(): Promise<Ergebnis> {
  const profile = await requireProfile();
  if (profile.role !== "admin") return { ok: false, error: "Nur Admins" };
  const { erstelleBericht, speichereBericht } = await import("@/lib/cockpit/auffaelligkeiten");
  try {
    await speichereBericht(await erstelleBericht());
    revalidatePath("/start");
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

// ── Routinen ────────────────────────────────────────────────────────────────

/** Routine als erledigt markieren (heute). Ganzes Team. */
export async function routineErledigt(id: string, rueckgaengig = false): Promise<Ergebnis> {
  const profile = await team();
  if (!profile) return { ok: false, error: "Kein Zugriff" };
  const heute = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" }).format(new Date());
  const { error } = await createServiceClient().from("cockpit_routinen")
    .update(rueckgaengig ? { letzte_erledigung: null, erledigt_von: null } : { letzte_erledigung: heute, erledigt_von: profile.display_name ?? profile.username ?? null })
    .eq("id", id);
  if (error) return { ok: false, error: error.message };
  revalidatePath("/start");
  return { ok: true };
}

/** Routine anlegen oder ändern. Ganzes Team. */
export async function routineSpeichern(input: {
  id?: string; titel: string; art: "intervall" | "lager"; intervallTage?: number | null; quelle?: string | null;
  lieferzeitTage?: number | null; pufferTage?: number | null; produkte?: Array<{ handle: string; titel: string }>; notiz?: string; farbe?: string | null;
}): Promise<Ergebnis> {
  const profile = await team();
  if (!profile) return { ok: false, error: "Kein Zugriff" };
  const titel = (input.titel ?? "").trim().slice(0, 80);
  if (!titel) return { ok: false, error: "Titel fehlt" };
  const tage = (n: unknown, min: number, max: number) => (typeof n === "number" && Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : null);
  const zeile = {
    titel,
    art: input.art === "lager" ? "lager" : "intervall",
    intervall_tage: input.art === "lager" ? null : tage(input.intervallTage, 1, 730) ?? 30,
    quelle: input.quelle?.trim().slice(0, 40) || null,
    lieferzeit_tage: input.art === "lager" ? tage(input.lieferzeitTage, 1, 365) ?? 60 : null,
    puffer_tage: tage(input.pufferTage, 0, 120) ?? 14,
    produkte: (input.produkte ?? []).filter((p) => p?.handle && /^[a-z0-9-]+$/.test(p.handle)).slice(0, 40).map((p) => ({ handle: p.handle, titel: String(p.titel ?? p.handle).slice(0, 80) })),
    notiz: (input.notiz ?? "").slice(0, 300),
    ...(input.farbe && /^#[0-9a-f]{6}$/i.test(input.farbe) ? { farbe: input.farbe } : {}),
  };
  const sb = createServiceClient();
  const { error } = input.id
    ? await sb.from("cockpit_routinen").update(zeile).eq("id", input.id)
    : await sb.from("cockpit_routinen").insert({ ...zeile, sort: Date.now() / 1000 });
  if (error) return { ok: false, error: error.message };
  revalidatePath("/start");
  return { ok: true };
}

export async function routineLoeschen(id: string): Promise<Ergebnis> {
  const profile = await requireProfile();
  if (profile.role !== "admin") return { ok: false, error: "Nur Admins" };
  const { error } = await createServiceClient().from("cockpit_routinen").delete().eq("id", id);
  if (error) return { ok: false, error: error.message };
  revalidatePath("/start");
  return { ok: true };
}

export async function routineProduktSuche(text: string): Promise<Array<{ handle: string; titel: string; bestand: number }>> {
  const profile = await team();
  if (!profile) return [];
  const { sucheProdukte } = await import("@/lib/cockpit/routinen");
  try { return await sucheProdukte(text); } catch { return []; }
}

// ── Polaroids (Bilder fürs Team) ────────────────────────────────────────────

export async function bildHochladen(formData: FormData): Promise<Ergebnis> {
  const profile = await team();
  if (!profile) return { ok: false, error: "Kein Zugriff" };
  const datei = formData.get("datei");
  if (!(datei instanceof File) || !datei.size) return { ok: false, error: "Kein Bild" };
  if (!/^image\/(jpeg|png|webp)$/.test(datei.type)) return { ok: false, error: "Nur JPG, PNG oder WebP" };
  if (datei.size > 8 * 1024 * 1024) return { ok: false, error: "Bild zu groß (max. 8 MB)" };
  const endung = datei.type === "image/png" ? "png" : datei.type === "image/webp" ? "webp" : "jpg";
  const pfad = `${profile.id}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${endung}`;
  const sb = createServiceClient();
  const { error: e1 } = await sb.storage.from("cockpit-bilder").upload(pfad, datei, { contentType: datei.type });
  if (e1) return { ok: false, error: e1.message };
  const titel = String(formData.get("titel") ?? "").trim().slice(0, 60);
  const { error: e2 } = await sb.from("cockpit_bilder").insert({ pfad, titel, owner_id: profile.id });
  if (e2) return { ok: false, error: e2.message };
  revalidatePath("/start");
  return { ok: true };
}

export async function bildLoeschen(id: string): Promise<Ergebnis> {
  const profile = await team();
  if (!profile) return { ok: false, error: "Kein Zugriff" };
  const sb = createServiceClient();
  const { data } = await sb.from("cockpit_bilder").select("pfad, owner_id").eq("id", id).maybeSingle();
  if (!data) return { ok: false, error: "Bild nicht gefunden" };
  if (data.owner_id !== profile.id && profile.role !== "admin") return { ok: false, error: "Nur eigene Bilder" };
  await sb.storage.from("cockpit-bilder").remove([data.pfad]);
  const { error } = await sb.from("cockpit_bilder").delete().eq("id", id);
  if (error) return { ok: false, error: error.message };
  revalidatePath("/start");
  return { ok: true };
}

/** Gewähltes Maskottchen speichern (eigene Spalte, die Anordnung bleibt unberührt). */
export async function maskottchenSetzen(id: string): Promise<Ergebnis> {
  const profile = await team();
  if (!profile) return { ok: false, error: "Kein Zugriff" };
  if (!["hailey", "max", "fuchs", "biber", "faultier"].includes(id)) return { ok: false, error: "Unbekannt" };
  const sb = createServiceClient();
  const { data } = await sb.from("cockpit_layout").select("user_id").eq("user_id", profile.id).maybeSingle();
  const { error } = data
    ? await sb.from("cockpit_layout").update({ maskottchen: id }).eq("user_id", profile.id)
    : await sb.from("cockpit_layout").insert({ user_id: profile.id, layout: {}, maskottchen: id });
  return error ? { ok: false, error: error.message } : { ok: true };
}

// ── Marketing-Kanäle: Beitrag von Hand melden (TikTok, Pinterest, Google …) ──
export async function kanalBeitragMelden(kanal: string): Promise<Ergebnis> {
  const profile = await team();
  if (!profile) return { ok: false, error: "Kein Zugriff" };
  const { KANAELE } = await import("@/lib/marketing-kanaele");
  if (!KANAELE.some((k) => k.id === kanal)) return { ok: false, error: "Unbekannter Kanal" };
  const { error } = await createServiceClient().from("marketing_beitraege").insert({
    kanal, extern_id: `manuell-${crypto.randomUUID()}`, zeitpunkt: new Date().toISOString(), quelle: "manuell", erstellt_von: profile.id,
  });
  if (!error) revalidatePath("/start");
  return error ? { ok: false, error: error.message } : { ok: true };
}

export async function kanalBeitragZuruecknehmen(id: string): Promise<Ergebnis> {
  const profile = await team();
  if (!profile) return { ok: false, error: "Kein Zugriff" };
  const { error } = await createServiceClient().from("marketing_beitraege").delete().eq("id", id).eq("quelle", "manuell");
  if (!error) revalidatePath("/start");
  return error ? { ok: false, error: error.message } : { ok: true };
}

export async function kanaeleAktualisieren(): Promise<Ergebnis> {
  const profile = await team();
  if (!profile) return { ok: false, error: "Kein Zugriff" };
  const { sammleBeitraege } = await import("@/lib/marketing-kanaele");
  const r = await sammleBeitraege();
  revalidatePath("/start");
  return r.fehler.length && !r.neu ? { ok: false, error: r.fehler.join(" · ") } : { ok: true };
}

// ── Team-Stempelkarte: Verspätung erfassen (nur Admin) ──────────────────────
export async function verspaetungErfassen(staffId: string, minuten: number, datum?: string): Promise<Ergebnis> {
  const profile = await requireProfile();
  if (profile.role !== "admin") return { ok: false, error: "Nur für Admin" };
  const min = Math.round(Number(minuten));
  if (!(min > 0 && min <= 600)) return { ok: false, error: "Minuten zwischen 1 und 600" };
  if (datum && !/^\d{4}-\d{2}-\d{2}$/.test(datum)) return { ok: false, error: "Ungültiges Datum" };
  const { error } = await createServiceClient().from("staff_verspaetungen").insert({ staff_id: staffId, minuten: min, ...(datum ? { datum } : {}), erstellt_von: profile.id });
  if (!error) revalidatePath("/start");
  return error ? { ok: false, error: error.message } : { ok: true };
}

export async function verspaetungZuruecknehmen(): Promise<Ergebnis> {
  const profile = await requireProfile();
  if (profile.role !== "admin") return { ok: false, error: "Nur für Admin" };
  const sb = createServiceClient();
  const { data } = await sb.from("staff_verspaetungen").select("id").eq("erstellt_von", profile.id).order("erstellt_am", { ascending: false }).limit(1);
  const id = (data as Array<{ id: string }> | null)?.[0]?.id;
  if (!id) return { ok: false, error: "Nichts zum Zurücknehmen" };
  const { error } = await sb.from("staff_verspaetungen").delete().eq("id", id);
  if (!error) revalidatePath("/start");
  return error ? { ok: false, error: error.message } : { ok: true };
}

// ── Finanzwächter-Mindmap: angekettete Wächter speichern ────────────────────
export async function waechterSpeichern(aktiv: string[], positionen?: Record<string, { x: number; y: number }>): Promise<Ergebnis> {
  const profile = await team();
  if (!profile) return { ok: false, error: "Kein Zugriff" };
  const { WAECHTER_KATALOG } = await import("@/lib/waechter");
  const gueltig = new Set<string>(WAECHTER_KATALOG.map((w) => w.id));
  const sauber = [...new Set(aktiv)].filter((x) => gueltig.has(x));
  // Positionen: nur bekannte Bubbles (+ "haupt"), Werte auf 0–1 begrenzt
  const pos: Record<string, { x: number; y: number }> = {};
  for (const [k, v] of Object.entries(positionen ?? {})) {
    if ((k === "haupt" || gueltig.has(k)) && Number.isFinite(v?.x) && Number.isFinite(v?.y)) pos[k] = { x: Math.min(1, Math.max(0, v.x)), y: Math.min(1, Math.max(0, v.y)) };
  }
  const { error } = await createServiceClient().from("cockpit_waechter").upsert({ user_id: profile.id, aktiv: sauber, ...(positionen ? { positionen: pos } : {}), geaendert_am: new Date().toISOString() }, { onConflict: "user_id" });
  return error ? { ok: false, error: error.message } : { ok: true };
}
