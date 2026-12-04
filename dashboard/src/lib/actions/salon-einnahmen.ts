"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createServiceClient } from "@/lib/supabase/server";
import { requireFeature } from "@/lib/auth";
import { isSalonDevicePaired, pairSalonDevice } from "@/lib/salon/auth";
import { aktuellerKopplungsCode, mintKopplungToken, pruefeKopplungsCode } from "@/lib/salon/kopplung-token";
import type { FeatureKey } from "@/lib/types";
import {
  ADMIN_MAX_TAGE_ZURUECK,
  MAX_TAGE_ZURUECK,
  berlinDatum,
  berlinLokalZuIso,
  darfMitarbeiterStornieren,
  kombiniereArten,
  parseBetrag,
  pruefeEinnahme,
  teileAuf,
  type Bereich,
  type EinnahmeArt,
} from "@/lib/salon/einnahmen";

type Svc = ReturnType<typeof createServiceClient>;
type Ergebnis<T> = ({ ok: true } & T) | { ok: false; error: string };

/** Eigener Eintrag, wie ihn der Mitarbeiter am Gerät sieht. */
export interface EigeneEinnahme {
  id: string;
  /** Gleiche ID = Positionen eines aufgeteilten Betrags */
  vorgangId: string | null;
  /** Wer die Einnahme gemacht hat (kann ein anderer sein als der Erfassende) */
  fuerName: string;
  artName: string;
  bereich: Bereich;
  betrag: number;
  zeitpunkt: string;
  notiz: string | null;
  storniert: boolean;
  stornierbar: boolean;
}

type MaKurz = { id: string; name: string; color: string | null };

export interface EinnahmenSitzung {
  /** Angemeldet (hat die Einnahmen-Berechtigung) */
  mitarbeiter: MaKurz;
  /** Auswahl „Wer hat die Einnahme gemacht?“ — alle aktiven Mitarbeiter */
  alle: MaKurz[];
  arten: EinnahmeArt[];
  heute: EigeneEinnahme[];
}

// Sperre gegen Durchprobieren: so viele Fehlversuche in diesem Zeitfenster (alle Geräte zusammen)
const SPERRE_FEHLVERSUCHE = 10;
const SPERRE_MINUTEN = 10;
// Fehlversuche beim Freischalt-Code zählen getrennt (sperren nicht die PIN-Eingabe)
const KOPPLUNG_ZWECK = "kopplung";

/** Gerät per Code aus dem Admin-Dashboard freischalten (öffentlich, für die Home-Bildschirm-App). */
export async function geraetMitCodeFreischalten(code: string): Promise<Ergebnis<object>> {
  const svc = createServiceClient();
  const seit = new Date(Date.now() - SPERRE_MINUTEN * 60000).toISOString();
  const { count } = await svc
    .from("salon_pin_versuche")
    .select("id", { count: "exact", head: true })
    .eq("ok", false)
    .eq("zweck", KOPPLUNG_ZWECK)
    .gte("created_at", seit);
  if ((count ?? 0) >= SPERRE_FEHLVERSUCHE) return { ok: false, error: `Zu viele falsche Codes — bitte ${SPERRE_MINUTEN} Minuten warten` };
  if (!pruefeKopplungsCode(code)) {
    await svc.from("salon_pin_versuche").insert({ ok: false, zweck: KOPPLUNG_ZWECK });
    return { ok: false, error: "Code falsch oder abgelaufen" };
  }
  await pairSalonDevice();
  return { ok: true };
}

async function mitarbeiterPerPin(svc: Svc, pin: string, zweck: string): Promise<Ergebnis<{ ma: { id: string; name: string; color: string | null } }>> {
  if (!(await isSalonDevicePaired())) return { ok: false, error: "Gerät nicht freigeschaltet" };
  if (!/^\d{6}$/.test(pin)) return { ok: false, error: "PIN: 6 Ziffern" };
  const seit = new Date(Date.now() - SPERRE_MINUTEN * 60000).toISOString();
  const { count } = await svc
    .from("salon_pin_versuche")
    .select("id", { count: "exact", head: true })
    .eq("ok", false)
    .neq("zweck", KOPPLUNG_ZWECK)
    .gte("created_at", seit);
  if ((count ?? 0) >= SPERRE_FEHLVERSUCHE) return { ok: false, error: `Zu viele falsche PINs — bitte ${SPERRE_MINUTEN} Minuten warten` };
  // Nur freigeschaltete Mitarbeiter; andere PINs (nur „Ware entnehmen“) gelten hier als unbekannt
  const { data, error } = await svc
    .from("salon_employees")
    .select("id, name, color")
    .eq("pin", pin)
    .eq("active", true)
    .eq("einnahmen_erlaubt", true)
    .maybeSingle();
  if (error) return { ok: false, error: error.message };
  if (!data) {
    await svc.from("salon_pin_versuche").insert({ ok: false, zweck });
    return { ok: false, error: "PIN nicht erkannt" };
  }
  return { ok: true, ma: data };
}

/** Aufgeteilten Betrag als ein Vorgang speichern: je Position eine Zeile (zählt in ihrem Bereich). */
async function positionenSpeichern(
  svc: Svc,
  arten: EinnahmeArt[],
  aufteilung: { artId: string; betrag: string }[],
  zeitpunktIso: string | null,
  notiz: string | null,
  maxTage: number,
  basis: Record<string, string>,
): Promise<Ergebnis<object>> {
  const t = teileAuf(arten, aufteilung);
  if (!t.ok) return t;
  for (const p of t.positionen) {
    const fehler = pruefeEinnahme({ betrag: p.betrag, zeitpunktIso, notiz }, new Date(), maxTage);
    if (fehler) return { ok: false, error: `${p.name}: ${fehler}` };
  }
  const vorgangId = crypto.randomUUID();
  const { error } = await svc.from("salon_einnahmen").insert(
    t.positionen.map((p) => ({
      ...basis,
      vorgang_id: vorgangId,
      art_id: p.artId,
      art_ids: [p.artId],
      art_name: p.name,
      bereich: p.bereich,
      betrag: p.betrag,
      zeitpunkt: zeitpunktIso,
      notiz,
    })),
  );
  return error ? { ok: false, error: error.message } : { ok: true };
}

async function ladeArten(svc: Svc, nurAktive: boolean): Promise<EinnahmeArt[]> {
  let q = svc.from("salon_einnahme_arten").select("id, name, bereich, sortierung, aktiv").order("sortierung").order("name");
  if (nurAktive) q = q.eq("aktiv", true);
  const { data } = await q;
  return (data ?? []).map((a) => ({ id: a.id, name: a.name, bereich: a.bereich as Bereich, sortierung: a.sortierung, aktiv: a.aktiv }));
}

async function aktiveMitarbeiter(svc: Svc): Promise<MaKurz[]> {
  const { data } = await svc.from("salon_employees").select("id, name, color").eq("active", true).order("name");
  return data ?? [];
}

/** Heute vom Angemeldeten erfasste Einträge (auch stornierte, damit nichts „verschwindet"). */
async function heuteVon(svc: Svc, employeeId: string): Promise<EigeneEinnahme[]> {
  const jetzt = new Date();
  const seit = new Date(jetzt.getTime() - 36 * 3600000).toISOString();
  const { data } = await svc
    .from("salon_einnahmen")
    .select("id, vorgang_id, employee_id, art_name, bereich, betrag, zeitpunkt, notiz, storniert_am, created_at, salon_employees!salon_einnahmen_employee_id_fkey(name)")
    .eq("erfasst_durch", employeeId)
    .gte("created_at", seit)
    .order("created_at", { ascending: false });
  return (data ?? [])
    .filter((r) => berlinDatum(r.created_at) === berlinDatum(jetzt))
    .map((r) => ({
      id: r.id,
      vorgangId: r.vorgang_id,
      fuerName: (r.salon_employees as unknown as { name: string } | null)?.name ?? "?",
      artName: r.art_name,
      bereich: r.bereich as Bereich,
      betrag: Number(r.betrag),
      zeitpunkt: r.zeitpunkt,
      notiz: r.notiz,
      storniert: !!r.storniert_am,
      stornierbar: darfMitarbeiterStornieren({ employeeId, storniertAm: r.storniert_am, erfasstAm: r.created_at }, employeeId, jetzt),
    }));
}

/** PIN eingeben → Mitarbeiter, Einnahme-Arten und die eigenen Einträge von heute. */
export async function einnahmenAnmelden(pin: string): Promise<Ergebnis<{ sitzung: EinnahmenSitzung }>> {
  const svc = createServiceClient();
  const r = await mitarbeiterPerPin(svc, pin, "einnahme_login");
  if (!r.ok) return r;
  const [arten, heute, alle] = await Promise.all([ladeArten(svc, true), heuteVon(svc, r.ma.id), aktiveMitarbeiter(svc)]);
  return { ok: true, sitzung: { mitarbeiter: r.ma, alle, arten, heute } };
}

export async function einnahmeErfassen(input: {
  pin: string;
  /** Mitarbeiter, der die Einnahme gemacht hat */
  fuerId: string;
  /** Eine oder mehrere Arten (z.B. Färben + Hochsetzen) für einen gemeinsamen Betrag */
  artIds?: string[];
  /** Alt (Geräte mit noch nicht neu geladener Seite) */
  artId?: string;
  /** Betrag aufgeteilt je Art (statt artIds + betrag) */
  aufteilung?: { artId: string; betrag: string }[];
  betrag: string;
  /** Bremer Ortszeit "YYYY-MM-DDTHH:mm" */
  zeitpunkt: string;
  notiz: string;
}): Promise<Ergebnis<{ heute: EigeneEinnahme[] }>> {
  const svc = createServiceClient();
  const r = await mitarbeiterPerPin(svc, input.pin, "einnahme");
  if (!r.ok) return r;
  const zeitpunktIso = berlinLokalZuIso(input.zeitpunkt);
  const notiz = input.notiz.trim() || null;
  if (input.aufteilung) {
    const { data: fuer } = await svc.from("salon_employees").select("id").eq("id", input.fuerId).eq("active", true).maybeSingle();
    if (!fuer) return { ok: false, error: "Bitte auswählen, wer die Einnahme gemacht hat" };
    const t = await positionenSpeichern(svc, await ladeArten(svc, true), input.aufteilung, zeitpunktIso, notiz, MAX_TAGE_ZURUECK, {
      employee_id: fuer.id,
      erfasst_durch: r.ma.id,
    });
    if (!t.ok) return t;
    revalidatePath("/salon-admin/einnahmen");
    return { ok: true, heute: await heuteVon(svc, r.ma.id) };
  }
  const betrag = parseBetrag(input.betrag);
  const fehler = pruefeEinnahme({ betrag, zeitpunktIso, notiz }, new Date());
  if (fehler) return { ok: false, error: fehler };
  const art = kombiniereArten(await ladeArten(svc, true), input.artIds ?? (input.artId ? [input.artId] : []));
  if (!art.ok) return art;
  const { data: fuer } = await svc.from("salon_employees").select("id").eq("id", input.fuerId).eq("active", true).maybeSingle();
  if (!fuer) return { ok: false, error: "Bitte auswählen, wer die Einnahme gemacht hat" };
  const { error } = await svc.from("salon_einnahmen").insert({
    employee_id: fuer.id,
    erfasst_durch: r.ma.id,
    art_id: art.ids[0],
    art_ids: art.ids,
    art_name: art.name,
    bereich: art.bereich,
    betrag,
    zeitpunkt: zeitpunktIso,
    notiz,
  });
  if (error) return { ok: false, error: error.message };
  revalidatePath("/salon-admin/einnahmen");
  return { ok: true, heute: await heuteVon(svc, r.ma.id) };
}

/** Mitarbeiter: eigenen Eintrag von heute stornieren (bleibt für den Admin sichtbar). */
export async function einnahmeStornierenMitarbeiter(input: { pin: string; id: string }): Promise<Ergebnis<{ heute: EigeneEinnahme[] }>> {
  const svc = createServiceClient();
  const r = await mitarbeiterPerPin(svc, input.pin, "einnahme_storno");
  if (!r.ok) return r;
  const { data: z } = await svc.from("salon_einnahmen").select("erfasst_durch, storniert_am, created_at, vorgang_id").eq("id", input.id).maybeSingle();
  // „Eigene“ = selbst erfasste (nicht: für einen selbst erfasste)
  if (!z || !z.erfasst_durch || !darfMitarbeiterStornieren({ employeeId: z.erfasst_durch, storniertAm: z.storniert_am, erfasstAm: z.created_at }, r.ma.id, new Date())) {
    return { ok: false, error: "Nur eigene Einträge von heute können storniert werden" };
  }
  // Aufgeteilter Betrag: alle Positionen des Vorgangs zusammen stornieren
  const upd = svc.from("salon_einnahmen").update({ storniert_am: new Date().toISOString(), storniert_von: "mitarbeiter" });
  const { error } = z.vorgang_id
    ? await upd.eq("vorgang_id", z.vorgang_id).eq("erfasst_durch", r.ma.id).is("storniert_am", null)
    : await upd.eq("id", input.id);
  if (error) return { ok: false, error: error.message };
  revalidatePath("/salon-admin/einnahmen");
  return { ok: true, heute: await heuteVon(svc, r.ma.id) };
}

// ── Admin ──────────────────────────────────────────────────────

/** Einnahmen sind nur für den Inhaber (role "admin"), nicht für Mitarbeiter mit Salon-Zugriff. */
export async function requireEinnahmenAdmin() {
  const profile = await requireFeature("salon" as FeatureKey);
  if (profile.role !== "admin") redirect("/salon-admin");
  return profile;
}

export async function einnahmeStornoAdmin(id: string, storniert: boolean): Promise<Ergebnis<object>> {
  await requireEinnahmenAdmin();
  const svc = createServiceClient();
  const { error } = await svc
    .from("salon_einnahmen")
    .update(storniert ? { storniert_am: new Date().toISOString(), storniert_von: "admin" } : { storniert_am: null, storniert_von: null })
    .eq("id", id);
  if (error) return { ok: false, error: error.message };
  revalidatePath("/salon-admin/einnahmen");
  return { ok: true };
}

/** Admin am Rechner: Einnahme nachtragen (ohne id) oder korrigieren (mit id) — ohne PIN. */
export async function einnahmeAdminSpeichern(input: {
  id?: string;
  employeeId: string;
  artIds: string[];
  /** Nur beim Nachtragen: Betrag aufgeteilt je Art */
  aufteilung?: { artId: string; betrag: string }[];
  betrag: string;
  /** Bremer Ortszeit "YYYY-MM-DDTHH:mm" */
  zeitpunkt: string;
  notiz: string;
}): Promise<Ergebnis<object>> {
  await requireEinnahmenAdmin();
  const svc = createServiceClient();
  const zeitpunktIso = berlinLokalZuIso(input.zeitpunkt);
  const notiz = input.notiz.trim() || null;
  const { data: ma } = await svc.from("salon_employees").select("id").eq("id", input.employeeId).maybeSingle();
  if (!ma) return { ok: false, error: "Bitte einen Mitarbeiter auswählen" };
  if (input.aufteilung && !input.id) {
    const t = await positionenSpeichern(svc, await ladeArten(svc, false), input.aufteilung, zeitpunktIso, notiz, ADMIN_MAX_TAGE_ZURUECK, {
      employee_id: ma.id,
      erfasst_von: "admin",
    });
    if (!t.ok) return t;
    revalidatePath("/salon-admin/einnahmen");
    return { ok: true };
  }
  const betrag = parseBetrag(input.betrag);
  const fehler = pruefeEinnahme({ betrag, zeitpunktIso, notiz }, new Date(), ADMIN_MAX_TAGE_ZURUECK);
  if (fehler) return { ok: false, error: fehler };

  let alt: {
    employee_id: string; art_id: string | null; art_ids: string[] | null; art_name: string; bereich: string; betrag: number;
    zeitpunkt: string; notiz: string | null; original: unknown; erfasst_von: string;
  } | null = null;
  if (input.id) {
    const { data } = await svc
      .from("salon_einnahmen")
      .select("employee_id, art_id, art_ids, art_name, bereich, betrag, zeitpunkt, notiz, original, erfasst_von")
      .eq("id", input.id)
      .maybeSingle();
    if (!data) return { ok: false, error: "Eintrag nicht gefunden" };
    alt = data;
  }

  // Unveränderte Arten behalten ihren Schnappschuss (auch wenn eine Art inzwischen umbenannt/deaktiviert ist)
  const altIds = alt ? (alt.art_ids ?? (alt.art_id ? [alt.art_id] : [])) : null;
  const gleich = (a: string[], b: string[]) => a.length === b.length && [...a].sort().join() === [...b].sort().join();
  let art: { ids: string[]; name: string; bereich: string };
  if (alt && altIds && gleich(altIds, input.artIds)) {
    art = { ids: altIds, name: alt.art_name, bereich: alt.bereich };
  } else {
    const k = kombiniereArten(await ladeArten(svc, false), input.artIds);
    if (!k.ok) return k;
    art = k;
  }

  const werte = {
    employee_id: input.employeeId,
    art_id: art.ids[0] ?? null,
    art_ids: art.ids,
    art_name: art.name,
    bereich: art.bereich,
    betrag,
    zeitpunkt: zeitpunktIso,
    notiz,
  };
  const { error } = alt
    ? await svc
        .from("salon_einnahmen")
        .update({
          ...werte,
          geaendert_am: new Date().toISOString(),
          // Erste Korrektur einer Mitarbeiter-Eingabe: deren Stand festhalten
          ...(alt.original == null && alt.erfasst_von === "mitarbeiter"
            ? { original: { employee_id: alt.employee_id, art_name: alt.art_name, bereich: alt.bereich, betrag: Number(alt.betrag), zeitpunkt: alt.zeitpunkt, notiz: alt.notiz } }
            : {}),
        })
        .eq("id", input.id!)
    : await svc.from("salon_einnahmen").insert({ ...werte, erfasst_von: "admin" });
  if (error) return { ok: false, error: error.message };
  revalidatePath("/salon-admin/einnahmen");
  return { ok: true };
}

/** Admin: Mitarbeiter für die Einnahmen-App freischalten/sperren („Ware entnehmen“ bleibt unberührt). */
export async function einnahmenZugangSetzen(employeeId: string, erlaubt: boolean): Promise<Ergebnis<object>> {
  await requireEinnahmenAdmin();
  const svc = createServiceClient();
  const { error } = await svc.from("salon_employees").update({ einnahmen_erlaubt: erlaubt }).eq("id", employeeId);
  if (error) return { ok: false, error: error.message };
  revalidatePath("/salon-admin/einnahmen");
  revalidatePath("/salon-admin/mitarbeiter");
  return { ok: true };
}

export async function einnahmeArtSpeichern(input: { id?: string; name: string; bereich: Bereich; sortierung: number; aktiv: boolean }): Promise<Ergebnis<object>> {
  await requireEinnahmenAdmin();
  const name = input.name.trim();
  if (!name || name.length > 60) return { ok: false, error: "Name: 1–60 Zeichen" };
  if (input.bereich !== "verkauf" && input.bereich !== "salon") return { ok: false, error: "Bereich ungültig" };
  const row = { name, bereich: input.bereich, sortierung: Math.round(input.sortierung) || 100, aktiv: input.aktiv };
  const svc = createServiceClient();
  const { error } = input.id
    ? await svc.from("salon_einnahme_arten").update(row).eq("id", input.id)
    : await svc.from("salon_einnahme_arten").insert(row);
  if (error) return { ok: false, error: error.message };
  revalidatePath("/salon-admin/einnahmen");
  return { ok: true };
}

/** QR-Link (15 Min. gültig), der ein Handy/iPad für die Einnahmen-Erfassung freischaltet. */
export async function einnahmenKopplungsLink(): Promise<Ergebnis<{ path: string; code: string }>> {
  const profile = await requireEinnahmenAdmin();
  return { ok: true, path: `/salon/koppeln/${mintKopplungToken(profile.id)}`, code: aktuellerKopplungsCode() };
}
