import "server-only";
/**
 * Dokumente, die man Hi in den Chat zieht (Zahlungsnachweise, Rechnungen, Zoll-, Steuerbelege).
 * Ablauf: Browser lädt per signierter Upload-URL nach hi-eingang/<user>/<uuid>-<name> →
 * /api/hi gibt die Dateien Claude zu lesen → Hi schlägt per vorschlag_dokument vor, wohin sie
 * gehören → erst der Klick „Eintragen" kopiert die Datei an die Bestellung (order-files + documents)
 * und trägt ggf. die Zahlung ein. Zuordnung über die Rechnungsnummer nutzt dieselbe Logik wie der
 * Abgleich der Kontoumsätze (positionZurRechnung) — damit eine später importierte Überweisung als
 * „schon eingetragen" erkannt wird statt doppelt.
 */
import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createServiceClient } from "@/lib/supabase/server";
import { LZ_LIEFERANTEN, parseRechnung, positionZurRechnung, type LzLieferant, type LzOrder } from "@/lib/bank/lieferanten-zahlungen";

export const EINGANG = "hi-eingang";
export const STEUER_BELEGE = "steuer-belege";
export const MAX_ANHAENGE = 6;
const MAX_BYTES_GESAMT = 24 * 1024 * 1024;
const MAX_BYTES_BILD = 5 * 1024 * 1024;
const BILD = ["image/jpeg", "image/png", "image/webp", "image/gif"] as const;

export interface Anhang {
  pfad: string;
  name: string;
  typ: string;
}

const datum = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Datum als YYYY-MM-DD");
const usd = (n: number) => `${n.toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} $`;
const de = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;
const tage = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86_400_000);
const esc = (s: string) => s.replace(/[<>"]/g, "");

/** Pfad im Eingang gehört dem Nutzer und hat die erwartete Form. */
export function istEigenerPfad(pfad: string, userId: string): boolean {
  return pfad.startsWith(`${userId}/`) && /^[0-9a-f-]{36}\/[0-9a-f-]{36}-[\w.\-]{1,120}$/i.test(pfad);
}

export const dateinameVon = (pfad: string) => pfad.split("/")[1]?.slice(37) || "datei";

/** Anhänge aus dem Request prüfen (nur eigene Pfade, max. 6). */
export function pruefeAnhaenge(roh: unknown, userId: string): Anhang[] {
  if (!Array.isArray(roh)) return [];
  const out: Anhang[] = [];
  for (const a of roh.slice(0, MAX_ANHAENGE)) {
    if (!a || typeof a !== "object") continue;
    const { pfad, name, typ } = a as Record<string, unknown>;
    if (typeof pfad !== "string" || !istEigenerPfad(pfad, userId)) continue;
    out.push({ pfad, name: typeof name === "string" ? name.slice(0, 200) : dateinameVon(pfad), typ: typeof typ === "string" ? typ : "" });
  }
  return out;
}

/** Dateien als Inhaltsblöcke für Claude (PDF als Dokument, Bilder als Bild) + Liste für den Text. */
export async function anhangBloecke(anhaenge: Anhang[]): Promise<{ bloecke: Anthropic.ContentBlockParam[]; liste: string }> {
  const sb = createServiceClient();
  const bloecke: Anthropic.ContentBlockParam[] = [];
  const zeilen: string[] = [];
  let summe = 0;
  for (const [i, a] of anhaenge.entries()) {
    const nr = i + 1;
    const kopf = `[${nr}] ${esc(a.name)} — datei: "${a.pfad}"`;
    const { data, error } = await sb.storage.from(EINGANG).download(a.pfad);
    if (error || !data) {
      zeilen.push(`${kopf} (konnte nicht geladen werden)`);
      continue;
    }
    const buf = Buffer.from(await data.arrayBuffer());
    const typ = (data.type || a.typ || "").toLowerCase();
    summe += buf.length;
    if (summe > MAX_BYTES_GESAMT) {
      zeilen.push(`${kopf} (zu groß — alle Anhänge zusammen höchstens 24 MB)`);
      continue;
    }
    if (typ === "application/pdf") {
      bloecke.push({ type: "document", source: { type: "base64", media_type: "application/pdf", data: buf.toString("base64") }, title: `[${nr}] ${a.name}` });
      zeilen.push(kopf);
    } else if ((BILD as readonly string[]).includes(typ)) {
      if (buf.length > MAX_BYTES_BILD) {
        zeilen.push(`${kopf} (Bild größer als 5 MB — bitte kleiner oder als PDF)`);
        continue;
      }
      bloecke.push({ type: "text", text: `Anhang [${nr}] ${a.name}:` });
      bloecke.push({ type: "image", source: { type: "base64", media_type: typ as (typeof BILD)[number], data: buf.toString("base64") } });
      zeilen.push(kopf);
    } else {
      zeilen.push(`${kopf} (Format ${typ || "unbekannt"} kann ich nicht lesen — bitte als PDF, JPG oder PNG)`);
    }
  }
  return { bloecke, liste: zeilen.join("\n") };
}

// ── Vorschlag: Dokument einer Lieferanten-Bestellung zuordnen ─────────────────

const ARTEN = {
  zahlungsnachweis: { kind: "payment_proof", name: "Zahlungsnachweis" },
  rechnung: { kind: "supplier_invoice", name: "Rechnung" },
  zollrechnung: { kind: "customs_document", name: "Zoll-/Einfuhrrechnung" },
  packliste: { kind: "packing_details", name: "Packliste" },
  bestelluebersicht: { kind: "order_overview", name: "Bestellübersicht" },
  versand: { kind: "shipping_document", name: "Versanddokument" },
  sonstiges: { kind: "other", name: "Dokument" },
} as const;
type DokArt = keyof typeof ARTEN;

export const DOKUMENT_WERKZEUG: Anthropic.Tool = {
  name: "vorschlag_dokument",
  description:
    "Schlägt vor, ein angehängtes Dokument an eine Lieferanten-Bestellung (Amanda, Ebru …) zu hängen — bei einem Zahlungsnachweis zusätzlich die Zahlung einzutragen, bei einer Rechnung ggf. Rechnungsbetrag und Rechnungsnummer im Namen, bei einer Zollrechnung die Einfuhr-Rechnungsnummer. Die Position wird über die Rechnungsnummer (EHL…, AMANDAGRM…) automatisch gefunden, sonst über bestellung. Eine Datei = ein Aufruf. Erst nach Klick des Nutzers wirksam. Steuerbelege gehören NICHT hierher, sondern zu vorschlag_steuerposten (Feld datei).",
  input_schema: {
    type: "object",
    properties: {
      datei: { type: "string", description: "Der datei-Pfad aus der Anhang-Liste (z.B. \"…/…-beleg.pdf\")" },
      art: { type: "string", enum: Object.keys(ARTEN), description: "Was das Dokument ist" },
      lieferant: { type: "string", description: "z.B. \"Ebru\" oder \"Amanda\" (Empfänger der Zahlung bzw. Rechnungssteller; JUANCHENG = Ebru, YW BEAUTY = Amanda)" },
      rechnungsnummer: { type: "string", description: "Rechnungsnummer aus dem Dokument bzw. Verwendungszweck, z.B. EHL20261026 oder AMANDAGRM20260821-Part 2" },
      bestellung: { type: "string", description: "Name der Position wie im Dashboard (z.B. \"Amanda 03.08.2026\", \"China 25.08.2026\") — nur nötig, wenn die Rechnungsnummer nicht reicht" },
      zahlung_usd: { type: "number", description: "Nur Zahlungsnachweis: überwiesener Betrag in USD (bei Auslandsüberweisungen den USD-Betrag, nicht den EUR-Gegenwert)" },
      zahlung_datum: { type: "string", description: "Nur Zahlungsnachweis: Ausführungs-/Buchungsdatum YYYY-MM-DD" },
      rechnungsbetrag_usd: { type: "number", description: "Nur Rechnung: Gesamtbetrag der Rechnung in USD" },
      einfuhr_rechnung: { type: "string", description: "Nur Zollrechnung: Rechnungsnummer von DHL bzw. Carl Ungewitter" },
    },
    required: ["datei", "art"],
  },
};

type Pos = LzOrder & { supplier_id: string; invoice_total: number | null; invoice_effective: number | null; einfuhr_rechnung: string | null };

function lieferantAus(name: string | undefined, nr: string | undefined): LzLieferant | null {
  const n = `${name ?? ""}`.toLowerCase();
  const byName = LZ_LIEFERANTEN.find((l) => n.includes(l.key) || l.bank.test(name ?? ""));
  if (byName) return byName;
  const r = (nr ?? "").toUpperCase();
  if (r.startsWith("EHL")) return LZ_LIEFERANTEN.find((l) => l.key === "ebru") ?? null;
  if (r.startsWith("AMANDA")) return LZ_LIEFERANTEN.find((l) => l.key === "amanda") ?? null;
  return null;
}

export async function dateiVorhanden(sb: SupabaseClient, pfad: string): Promise<boolean> {
  const [ordner, name] = pfad.split("/");
  const { data } = await sb.storage.from(EINGANG).list(ordner, { search: name, limit: 5 });
  return !!data?.some((f) => f.name === name);
}

export async function dokumentVorschlag(sb: SupabaseClient, input: unknown, userId: string): Promise<{ titel: string; zeilen: string[]; daten: Record<string, unknown> }> {
  const i = z
    .object({
      datei: z.string().min(10).max(300),
      art: z.enum(Object.keys(ARTEN) as [DokArt, ...DokArt[]]),
      lieferant: z.string().max(80).optional(),
      rechnungsnummer: z.string().max(80).optional(),
      bestellung: z.string().max(120).optional(),
      zahlung_usd: z.number().positive().max(5_000_000).optional(),
      zahlung_datum: datum.optional(),
      rechnungsbetrag_usd: z.number().positive().max(10_000_000).optional(),
      einfuhr_rechnung: z.string().max(100).optional(),
    })
    .parse(input);
  const pfad = i.datei.trim().replace(/^"|"$/g, "");
  if (!istEigenerPfad(pfad, userId) || !(await dateiVorhanden(sb, pfad))) throw new Error("Datei nicht gefunden — bitte den datei-Pfad aus der Anhang-Liste verwenden");
  if (i.art === "zahlungsnachweis" && (!i.zahlung_usd || !i.zahlung_datum)) throw new Error("Für einen Zahlungsnachweis braucht es zahlung_usd und zahlung_datum (aus dem Beleg lesen)");

  const lief = lieferantAus(i.lieferant, i.rechnungsnummer);
  const { data: sups } = await sb.from("suppliers").select("id, name");
  const supIds = lief
    ? (sups ?? []).filter((s) => String(s.name).toLowerCase().includes(lief.name.toLowerCase())).map((s) => s.id as string)
    : i.lieferant
      ? (sups ?? []).filter((s) => String(s.name).toLowerCase().includes(i.lieferant!.toLowerCase())).map((s) => s.id as string)
      : [];
  let q = sb.from("orders_with_totals").select("id, label, status, order_date, remaining_balance, supplier_id, invoice_total, invoice_effective").not("status", "in", "(draft,cancelled)");
  if (supIds.length) q = q.in("supplier_id", supIds);
  const { data: rows } = await q;
  const orders: Pos[] = ((rows ?? []) as Array<Record<string, unknown>>).map((o) => ({
    id: String(o.id),
    label: String(o.label ?? ""),
    status: String(o.status),
    order_date: o.order_date ? String(o.order_date).slice(0, 10) : null,
    remaining_balance: Number(o.remaining_balance ?? 0),
    supplier_id: String(o.supplier_id),
    invoice_total: o.invoice_total == null ? null : Number(o.invoice_total),
    invoice_effective: o.invoice_effective == null ? null : Number(o.invoice_effective),
    einfuhr_rechnung: null,
  }));

  // 1) über die Rechnungsnummer (wie beim Abgleich der Kontoumsätze)
  const re = i.rechnungsnummer ? parseRechnung(i.rechnungsnummer) : null;
  let ziel: Pos | null = null;
  let grund = "";
  if (re && lief) {
    const istZahlung = i.art === "zahlungsnachweis";
    const r = positionZurRechnung(re, istZahlung ? (i.zahlung_usd ?? null) : null, lief, orders, istZahlung);
    if ("order" in r) ziel = orders.find((o) => o.id === r.order.id) ?? null;
    else grund = r.grund;
  }
  // 2) über den Namen der Position
  if (!ziel && i.bestellung) {
    const b = i.bestellung.trim().toLowerCase();
    const genau = orders.filter((o) => o.label.toLowerCase() === b && o.status !== "hidden");
    const teil = orders.filter((o) => o.label.toLowerCase().includes(b) && o.status !== "hidden");
    const wahl = genau.length === 1 ? genau : teil;
    if (wahl.length === 1) ziel = wahl[0];
    else if (wahl.length > 1) throw new Error(`Mehrdeutig: ${wahl.slice(0, 6).map((o) => o.label).join(", ")}`);
    else grund = grund || `keine Position „${i.bestellung}“`;
  }
  if (ziel) {
    // nicht in der View — direkt aus orders
    const { data: e } = await sb.from("orders").select("einfuhr_rechnung").eq("id", ziel.id).single();
    ziel.einfuhr_rechnung = (e?.einfuhr_rechnung as string | null) ?? null;
  }
  if (!ziel) throw new Error(`Keine passende Position gefunden${grund ? ` (${grund})` : ""}. Prüfe mit datenbank_abfrage (orders_with_totals) und gib bestellung an — oder frag den Nutzer.`);

  const dateiname = dateinameVon(pfad);
  const zeilen: string[] = [`Datei: ${dateiname}`, `Ablage: als ${ARTEN[i.art].name} bei „${ziel.label}“`];
  const daten: Record<string, unknown> = { datei: pfad, dateiname, kind: ARTEN[i.art].kind, artName: ARTEN[i.art].name, orderId: ziel.id, label: ziel.label };

  if (i.art === "zahlungsnachweis") {
    const betrag = i.zahlung_usd!;
    const am = i.zahlung_datum!;
    // Schon eingetragen (von Hand oder automatisch aus den Kontoumsätzen)? Gleiche Regel wie dort: ±1 $, 21 Tage, ganzer Lieferant
    const lieferantIds = supIds.length ? supIds : [ziel.supplier_id];
    const { data: pays } = await sb.from("payments").select("id, order_id, amount, paid_at, proof_path, orders!inner(supplier_id, label)").in("orders.supplier_id", lieferantIds);
    const da = ((pays ?? []) as unknown as Array<{ id: string; order_id: string; amount: number; paid_at: string; proof_path: string | null; orders: { label: string } }>).find(
      (p) => Math.abs(Number(p.amount) - betrag) < 1 && Math.abs(tage(String(p.paid_at).slice(0, 10), am)) <= 21,
    );
    if (da) {
      daten.orderId = da.order_id;
      daten.label = da.orders.label;
      daten.zahlung = { usd: betrag, datum: am, vorhandenId: da.id };
      zeilen.splice(1, 1, `Ablage: als Zahlungsnachweis bei „${da.orders.label}“`);
      zeilen.push(`Zahlung ${usd(Number(da.amount))} vom ${de(String(da.paid_at).slice(0, 10))} ist schon eingetragen — der Nachweis wird daran gehängt, keine neue Zahlung.`);
    } else {
      daten.zahlung = { usd: betrag, datum: am };
      const rest = ziel.remaining_balance - betrag;
      zeilen.push(`Zahlung eintragen: ${usd(betrag)} am ${de(am)}${re ? ` (Rechnung ${re.nr}${re.teil ? ` Teil ${re.teil}` : ""})` : ""}`);
      zeilen.push(rest < -1 ? `⚠ Mehr als der offene Rest (${usd(ziel.remaining_balance)}) — bitte prüfen` : `Offen danach: ${usd(Math.max(0, rest))}`);
    }
  }
  if (i.art === "rechnung") {
    if (re && lief?.key === "ebru" && !ziel.label.toUpperCase().replace(/\s+/g, "").includes(re.nr)) {
      daten.neuerName = `${re.nr} ${ziel.label}`;
      zeilen.push(`Name wird „${re.nr} ${ziel.label}“ — damit Überweisungen künftig automatisch zugeordnet werden`);
    }
    if (i.rechnungsbetrag_usd) {
      if (ziel.invoice_total == null) {
        daten.rechnungsbetrag = i.rechnungsbetrag_usd;
        zeilen.push(`Rechnungsbetrag eintragen: ${usd(i.rechnungsbetrag_usd)}${ziel.invoice_effective != null ? ` (bisher geschätzt ${usd(ziel.invoice_effective)})` : ""}`);
      } else if (Math.abs(ziel.invoice_total - i.rechnungsbetrag_usd) > 1) {
        zeilen.push(`⚠ Rechnung über ${usd(i.rechnungsbetrag_usd)}, eingetragen sind ${usd(ziel.invoice_total)} — nicht geändert, bitte prüfen`);
      }
    }
  }
  if (i.art === "zollrechnung" && i.einfuhr_rechnung) {
    if (!ziel.einfuhr_rechnung) {
      daten.einfuhrRechnung = i.einfuhr_rechnung.trim();
      zeilen.push(`Einfuhr-Rechnungsnummer eintragen: ${i.einfuhr_rechnung.trim()} (für den Abgleich der Abbuchung)`);
    } else if (!ziel.einfuhr_rechnung.includes(i.einfuhr_rechnung.trim())) {
      zeilen.push(`⚠ Dort steht schon die Einfuhr-Rechnung ${ziel.einfuhr_rechnung} — nicht geändert`);
    }
  }
  const titel = i.art === "zahlungsnachweis" && !(daten.zahlung as { vorhandenId?: string }).vorhandenId ? `Zahlung + Nachweis → „${String(daten.label)}“` : `${ARTEN[i.art].name} → „${String(daten.label)}“`;
  return { titel, zeilen, daten };
}

/** Datei aus dem Eingang an ihren Platz kopieren (Download + Upload; Eingang bleibt bis zum Aufräumen). */
export async function kopiereAusEingang(sb: SupabaseClient, von: string, bucket: string, nach: string): Promise<void> {
  const { data, error } = await sb.storage.from(EINGANG).download(von);
  if (error || !data) throw new Error(`Datei nicht mehr im Eingang (${error?.message ?? "fehlt"})`);
  const { error: upErr } = await sb.storage.from(bucket).upload(nach, data, { contentType: data.type || undefined, upsert: false });
  if (upErr) throw new Error(`Ablage fehlgeschlagen: ${upErr.message}`);
}

export const sicher = (name: string) => name.replace(/[^\w.\-]+/g, "_").slice(-100) || "datei";

/** Führt einen bestätigten Dokument-Vorschlag aus. Wiederholbar: nichts wird doppelt angelegt. */
export async function dokumentAusfuehren(sb: SupabaseClient, d: Record<string, unknown>, profilId: string | null): Promise<string> {
  const orderId = String(d.orderId);
  const dateiname = String(d.dateiname);
  const kind = String(d.kind);
  const teile: string[] = [];

  // Dokument (nicht doppelt bei erneutem Klick)
  const { data: schon } = await sb.from("documents").select("id, file_path").eq("order_id", orderId).eq("kind", kind).eq("file_name", dateiname).limit(1);
  let filePath = schon?.[0]?.file_path as string | undefined;
  if (!filePath) {
    filePath = `${orderId}/${Date.now()}_${sicher(dateiname)}`;
    await kopiereAusEingang(sb, String(d.datei), "order-files", filePath);
    const { error } = await sb.from("documents").insert({ order_id: orderId, kind, file_path: filePath, file_name: dateiname, uploaded_by: profilId });
    if (error) throw new Error(error.message);
    await sb.from("order_events").insert({ order_id: orderId, event_type: "document", message: `Dokument über Hi abgelegt: ${dateiname} (${String(d.artName)})`, actor_id: profilId });
  }
  teile.push(schon?.[0] ? `${String(d.artName)} lag dort schon (nicht doppelt abgelegt)` : `${String(d.artName)} abgelegt`);

  // Zahlung
  const z = d.zahlung as { usd: number; datum: string; vorhandenId?: string } | undefined;
  if (z) {
    let zahlId = z.vorhandenId ?? null;
    if (!zahlId) {
      // erneut prüfen: inzwischen (z.B. durch den Kontoabgleich) eingetragen?
      const { data: pays } = await sb.from("payments").select("id, amount, paid_at").eq("order_id", orderId);
      zahlId = (pays ?? []).find((p) => Math.abs(Number(p.amount) - z.usd) < 1 && Math.abs(tage(String(p.paid_at).slice(0, 10), z.datum)) <= 21)?.id ?? null;
    }
    if (zahlId) {
      await sb.from("payments").update({ proof_path: filePath }).eq("id", zahlId).is("proof_path", null);
      teile.push("an die vorhandene Zahlung gehängt");
    } else {
      const { error } = await sb.from("payments").insert({
        order_id: orderId, amount: z.usd, paid_at: z.datum, method: "spk", proof_path: filePath,
        note: "Über Hi aus dem Zahlungsnachweis eingetragen", created_by: profilId,
      });
      if (error) throw new Error(error.message);
      await sb.from("order_events").insert({ order_id: orderId, event_type: "payment", message: `Zahlung über Hi eingetragen: ${usd(z.usd)} vom ${de(z.datum)}`, actor_id: profilId });
      teile.push(`Zahlung ${usd(z.usd)} vom ${de(z.datum)} eingetragen`);
    }
  }

  // Rechnung: Nummer in den Namen, Betrag nur wenn noch keiner eingetragen
  const upd: Record<string, unknown> = {};
  if (d.neuerName || d.rechnungsbetrag || d.einfuhrRechnung) {
    const { data: o } = await sb.from("orders").select("label, invoice_total, einfuhr_rechnung").eq("id", orderId).single();
    if (d.neuerName && o && !String(o.label).includes(String(d.neuerName).split(" ")[0])) upd.label = d.neuerName;
    if (d.rechnungsbetrag && o && o.invoice_total == null) upd.invoice_total = d.rechnungsbetrag;
    if (d.einfuhrRechnung && o && !o.einfuhr_rechnung) upd.einfuhr_rechnung = d.einfuhrRechnung;
  }
  if (Object.keys(upd).length) {
    const { error } = await sb.from("orders").update(upd).eq("id", orderId);
    if (error) throw new Error(error.message);
    if (upd.label) teile.push(`umbenannt in „${String(upd.label)}“`);
    if (upd.invoice_total) teile.push(`Rechnungsbetrag ${usd(Number(upd.invoice_total))}`);
    if (upd.einfuhr_rechnung) teile.push(`Einfuhr-Rechnung ${String(upd.einfuhr_rechnung)}`);
    await sb.from("order_events").insert({ order_id: orderId, event_type: "field_change", message: `Über Hi geändert: ${teile.slice(-Object.keys(upd).length).join(", ")}`, actor_id: profilId });
  }
  return `${teile.join(", ")} — „${String(upd.label ?? d.label)}“.`;
}

/** Beleg an einen Steuerposten hängen (steuer-belege/<posten>/…, Liste in steuer_posten.dokumente). */
export async function steuerBelegAnhaengen(sb: SupabaseClient, postenId: string, datei: string): Promise<void> {
  const name = dateinameVon(datei);
  const { data: p } = await sb.from("steuer_posten").select("dokumente").eq("id", postenId).single();
  const liste = (Array.isArray(p?.dokumente) ? p.dokumente : []) as Array<{ pfad: string; name: string; am: string }>;
  if (liste.some((x) => x.name === name)) return;
  const nach = `${postenId}/${Date.now()}_${sicher(name)}`;
  await kopiereAusEingang(sb, datei, STEUER_BELEGE, nach);
  const { error } = await sb.from("steuer_posten").update({ dokumente: [...liste, { pfad: nach, name, am: new Date().toISOString() }] }).eq("id", postenId);
  if (error) throw new Error(error.message);
}
