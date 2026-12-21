// Übertragungsprotokolle der USt-Voranmeldung: speichern (PDF lesen, ablegen, Ledger-Soll) und prüfen.
// server-only, service_role, OHNE Rechteprüfung — Aufrufer prüfen vorher (actions/ust-protokolle.ts).
import { createHash } from "crypto";
import { createServiceClient } from "@/lib/supabase/server";
import { ladeUstMonate, ustFaelligkeit, type UstMonat } from "@/lib/steuer/ust-monate";
import { parseUstvaProtokoll, pruefeUstvaProtokoll, type Kennzahl, type Pruefung, type UnsereZahlen } from "@/lib/steuer/ustva-protokoll";

type Sb = ReturnType<typeof createServiceClient>;
export const PROTOKOLL_BUCKET = "steuer-belege";

export interface UstProtokollZeile {
  id: string;
  zeitraum: string;
  jahr: number;
  uebermittelt_am: string | null;
  kennzahlen: Record<string, Kennzahl>;
  ergebnis: number;
  rechenprobe_ok: boolean;
  dateiname: string;
  created_at: string;
}

export interface SpeicherErgebnis {
  dateiname: string;
  status: "neu" | "doppelt" | "fehler";
  zeitraum?: string;
  meldung: string;
}

const MON = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];
export const zeitraumText = (z: string) => (/^\d{4}-\d{2}$/.test(z) ? `${MON[Number(z.slice(5)) - 1]} ${z.slice(0, 4)}` : z);

async function pdfText(bytes: Uint8Array): Promise<string> {
  const { extractText, getDocumentProxy } = await import("unpdf");
  const { text } = await extractText(await getDocumentProxy(bytes), { mergePages: true });
  return Array.isArray(text) ? text.join(" ") : text;
}

/** Ein Protokoll-PDF ablegen. Doppelte Dateien (gleicher Inhalt) werden erkannt und übersprungen. */
export async function speichereUstProtokoll(sb: Sb, datei: { bytes: Uint8Array; dateiname: string; profilId?: string | null }): Promise<SpeicherErgebnis> {
  const { bytes, dateiname } = datei;
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const { data: schon } = await sb.from("ust_protokolle").select("zeitraum").eq("sha256", sha256).maybeSingle();
  if (schon) return { dateiname, status: "doppelt", zeitraum: schon.zeitraum, meldung: `Schon abgelegt (${zeitraumText(schon.zeitraum)}).` };

  let text: string;
  try {
    text = await pdfText(bytes.slice()); // pdf.js gibt den Puffer weiter (detached) → Kopie
  } catch {
    return { dateiname, status: "fehler", meldung: "PDF ließ sich nicht lesen." };
  }
  const p = parseUstvaProtokoll(text);
  if (!p) return { dateiname, status: "fehler", meldung: "Kein Übermittlungsprotokoll einer USt-Voranmeldung erkannt." };

  const pfad = `ust-protokolle/${p.jahr}/${p.zeitraum.replace(/\s/g, "_")}_${p.uebermitteltAm ?? "ohne-datum"}_${sha256.slice(0, 8)}.pdf`;
  const up = await sb.storage.from(PROTOKOLL_BUCKET).upload(pfad, bytes, { contentType: "application/pdf", upsert: true });
  if (up.error) return { dateiname, status: "fehler", zeitraum: p.zeitraum, meldung: `Ablage fehlgeschlagen: ${up.error.message}` };

  const ins = await sb.from("ust_protokolle").insert({
    zeitraum: p.zeitraum, jahr: p.jahr, uebermittelt_am: p.uebermitteltAm, steuernummer: p.steuernummer,
    kennzahlen: p.kennzahlen, ergebnis: p.ergebnis, rechenprobe_ok: p.rechenprobeOk,
    pfad, dateiname, sha256, hochgeladen_von: datei.profilId ?? null,
  });
  if (ins.error) return { dateiname, status: "fehler", zeitraum: p.zeitraum, meldung: `Speichern fehlgeschlagen: ${ins.error.message}` };

  await ledgerNachziehen(sb, p.zeitraum, p.jahr, p.ergebnis, p.uebermitteltAm, { pfad, name: dateiname });
  const betrag = `${Math.abs(p.ergebnis).toLocaleString("de-DE", { minimumFractionDigits: 2 })} € ${p.ergebnis >= 0 ? "Zahlung" : "Erstattung"}`;
  return { dateiname, status: "neu", zeitraum: p.zeitraum, meldung: `${zeitraumText(p.zeitraum)}: ${betrag}${p.rechenprobeOk ? "" : " — Rechenprobe geht nicht auf, bitte prüfen"}` };
}

/**
 * Steuer-Ledger: Protokoll als Beleg an den USt-VA-Posten hängen. Soll = Kz. 83, aber nur solange noch kein
 * Ist da ist und nur aus dem neuesten Protokoll des Zeitraums (ein älteres überschreibt nie ein neueres).
 * Manuelles Ist wird nie angefasst.
 */
async function ledgerNachziehen(sb: Sb, zeitraum: string, jahr: number, ergebnis: number, uebermittelt: string | null, beleg: { pfad: string; name: string }) {
  const { data: neuestes } = await sb.from("ust_protokolle").select("uebermittelt_am").eq("zeitraum", zeitraum)
    .order("uebermittelt_am", { ascending: false, nullsFirst: false }).limit(1).maybeSingle();
  const istNeuestes = !neuestes?.uebermittelt_am || (uebermittelt ?? "") >= neuestes.uebermittelt_am;
  const soll = { soll_betrag: Math.abs(ergebnis), richtung: ergebnis < 0 ? "erstattung" : "zahlung", soll_schaetzung: false };

  const { data: posten } = await sb.from("steuer_posten").select("id, ist_betrag, dokumente").eq("art", "ust_va").eq("zeitraum", zeitraum).maybeSingle();
  if (!posten) {
    if (!/^\d{4}-\d{2}$/.test(zeitraum)) return;
    await sb.from("steuer_posten").insert({
      art: "ust_va", zeitraum, jahr, ...soll, faellig_am: ustFaelligkeit(zeitraum),
      notiz: `USt-VA ${zeitraumText(zeitraum)} laut Übermittlungsprotokoll`,
      dokumente: [{ ...beleg, am: new Date().toISOString() }],
    });
    return;
  }
  const liste = (Array.isArray(posten.dokumente) ? posten.dokumente : []) as Array<{ pfad: string; name: string; am: string }>;
  const update: Record<string, unknown> = {};
  if (!liste.some((d) => d.pfad === beleg.pfad)) update.dokumente = [...liste, { ...beleg, am: new Date().toISOString() }];
  if (Number(posten.ist_betrag) === 0 && istNeuestes) Object.assign(update, soll);
  if (Object.keys(update).length) await sb.from("steuer_posten").update({ ...update, updated_at: new Date().toISOString() }).eq("id", posten.id);
}

// ─────────────────────────────────────────────────────────────────────────────

export interface ProtokollMonat {
  zeitraum: string;
  /** Maßgebliches (zuletzt übermitteltes) Protokoll. */
  protokoll: UstProtokollZeile;
  /** Ältere Protokolle desselben Zeitraums (vor einer Berichtigung). */
  frueher: UstProtokollZeile[];
  pruefung: Pruefung;
  /** Das ältere Protokoll hatte den Salon nicht, das neueste schon. */
  salonBerichtigt: boolean;
  konto: number | null;
}

export interface ProtokollStand {
  jahr: number;
  monate: ProtokollMonat[];
  /** Abgeschlossene Monate, deren Abgabefrist vorbei ist, ohne Protokoll. */
  fehlend: Array<{ zeitraum: string; frist: string }>;
  summe: {
    /** USt auf nicht gemeldete Umsätze (Salon), Summe der maßgeblichen Protokolle. */
    ustFehlt: number;
    umsatzFehlt: number;
    /** EUSt, die laut Zoll-Abbuchungen noch nicht abgezogen ist (kumuliert, ≈). */
    eustFehlt: number;
    fehler: number;
    hinweise: number;
  };
}

/** Alle Protokolle eines Jahres mit Prüfung gegen Shop, Salon-Konto, Zoll-Abbuchungen und Steuer-Ledger. */
export async function ladeUstProtokollStand(jahr: number, sb: Sb = createServiceClient()): Promise<ProtokollStand> {
  const heute = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Berlin" });
  const [{ data, error }, ustMonate] = await Promise.all([
    sb.from("ust_protokolle").select("id, zeitraum, jahr, uebermittelt_am, kennzahlen, ergebnis, rechenprobe_ok, dateiname, created_at")
      .eq("jahr", jahr).order("uebermittelt_am", { ascending: true, nullsFirst: true }),
    ladeUstMonate(jahr, sb),
  ]);
  if (error) throw new Error(error.message);
  const zeilen = ((data ?? []) as UstProtokollZeile[]).map((z) => ({ ...z, ergebnis: Number(z.ergebnis) }));
  const byMonat = new Map(ustMonate.map((m) => [m.monat, m]));

  const gruppen = new Map<string, UstProtokollZeile[]>();
  for (const z of zeilen) gruppen.set(z.zeitraum, [...(gruppen.get(z.zeitraum) ?? []), z]);

  // Monate des Zeitraums ("2026-03" bzw. "Q1 2026" → drei Monate)
  const monateVon = (z: string): string[] => {
    const q = z.match(/^Q([1-4]) (\d{4})$/);
    if (!q) return [z];
    const start = (Number(q[1]) - 1) * 3;
    return [0, 1, 2].map((i) => `${q[2]}-${String(start + i + 1).padStart(2, "0")}`);
  };
  const fristVon = (z: string) => ustFaelligkeit(monateVon(z).at(-1)!);
  const summeVon = (z: string, f: (m: UstMonat) => number) => monateVon(z).reduce((s, m) => s + (byMonat.has(m) ? f(byMonat.get(m)!) : 0), 0);
  const kontoVon = (z: string): number | null => {
    if (monateVon(z).length > 1) return null; // Quartale: kein Monats-Ledger
    const st = byMonat.get(z)?.stand;
    return st && (st.status === "bezahlt" || st.status === "erstattet") ? st.betrag : null;
  };

  const sortKey = (z: string) => monateVon(z).at(-1)!;
  const monate: ProtokollMonat[] = [];
  let eustVorher = 0;
  for (const zeitraum of [...gruppen.keys()].sort((a, b) => sortKey(a).localeCompare(sortKey(b)))) {
    const liste = gruppen.get(zeitraum)!;
    const protokoll = liste.at(-1)!;
    const konto = kontoVon(zeitraum);
    const parsed = {
      zeitraum, jahr, uebermitteltAm: protokoll.uebermittelt_am, steuernummer: null,
      kennzahlen: protokoll.kennzahlen, ergebnis: protokoll.ergebnis, rechenprobeOk: protokoll.rechenprobe_ok,
    };
    const unsere = (eustFehltVorher: number): UnsereZahlen => ({
      shopDeBrutto: summeVon(zeitraum, (m) => m.shopDe),
      salonBrutto: summeVon(zeitraum, (m) => m.salon),
      shopDrittBrutto: summeVon(zeitraum, (m) => m.shopDritt),
      eustKonto: summeVon(zeitraum, (m) => m.eust),
      eustFehltVorher,
      konto,
      frist: fristVon(zeitraum),
      heute,
    });
    const pruefung = pruefeUstvaProtokoll(parsed, unsere(eustVorher));
    eustVorher = pruefung.eustFehltKumuliert;
    // Berichtigt: das erste Protokoll hatte den Salon nicht, das neueste schon
    let salonBerichtigt = false;
    if (liste.length > 1 && !pruefung.befunde.some((b) => b.art === "salon_fehlt")) {
      const erstes = liste[0];
      const alt = pruefeUstvaProtokoll({ ...parsed, kennzahlen: erstes.kennzahlen, ergebnis: erstes.ergebnis, uebermitteltAm: erstes.uebermittelt_am }, unsere(0));
      salonBerichtigt = alt.befunde.some((b) => b.art === "salon_fehlt");
    }
    monate.push({ zeitraum, protokoll, frueher: liste.slice(0, -1).reverse(), pruefung, salonBerichtigt, konto });
  }

  const mitProtokoll = new Set(monate.flatMap((m) => monateVon(m.zeitraum)));
  const fehlend = ustMonate
    .filter((m) => !m.laufend && !mitProtokoll.has(m.monat) && ustFaelligkeit(m.monat) < heute)
    .map((m) => ({ zeitraum: m.monat, frist: ustFaelligkeit(m.monat) }));

  const befunde = monate.flatMap((m) => m.pruefung.befunde);
  const r2 = (n: number) => Math.round(n * 100) / 100;
  return {
    jahr,
    monate,
    fehlend,
    summe: {
      ustFehlt: r2(monate.reduce((s, m) => s + (m.pruefung.befunde.some((b) => b.art === "salon_fehlt") ? m.pruefung.ustFehlt : 0), 0)),
      umsatzFehlt: r2(monate.reduce((s, m) => s + (m.pruefung.befunde.some((b) => b.art === "salon_fehlt") ? m.pruefung.umsatzFehlt : 0), 0)),
      eustFehlt: eustVorher,
      fehler: befunde.filter((b) => b.schwere === "fehler").length,
      hinweise: befunde.filter((b) => b.schwere === "hinweis").length,
    },
  };
}

/** Kurzlebiger Link zum PDF (Bucket ist privat). */
export async function protokollLink(sb: Sb, id: string): Promise<string | null> {
  const { data } = await sb.from("ust_protokolle").select("pfad").eq("id", id).maybeSingle();
  if (!data) return null;
  const { data: s } = await sb.storage.from(PROTOKOLL_BUCKET).createSignedUrl(data.pfad, 300);
  return s?.signedUrl ?? null;
}
