// Finanzwächter (server-only): ein Register aller Wächter mit einheitlichem Status, damit die
// Mindmap auf dem Startbildschirm sie um den Hauptwächter anordnen kann. Neue Wächter hier eintragen.
import { createServiceClient } from "@/lib/supabase/server";
import { ladeUstWarnungen, type UstWarnStand } from "@/lib/steuer/ust-pruefung";
import { ladeZahlungsWarnungen, type ZahlungsWarnung } from "@/lib/bank/zahlungs-pruefung";
import { ladeBankAuffaelligkeiten } from "@/lib/bank/auffaelligkeiten-laden";
import type { Auffaelligkeit } from "@/lib/bank/auffaelligkeiten";
import { ladeLiquiditaet } from "@/lib/cockpit/daten";

export type WaechterId = "ust" | "zahlungen" | "konto" | "liquiditaet" | "fristen";
export type WaechterStufe = "ok" | "gelb" | "rot" | "fehler";

export const WAECHTER_KATALOG: Array<{ id: WaechterId; name: string; info: string; href: string }> = [
  { id: "ust", name: "Umsatzsteuer", info: "Fehler in den USt-Voranmeldungen", href: "/finances/prepayments" },
  { id: "zahlungen", name: "Lieferanten­zahlungen", info: "Falsche Rechnungsnummer, doppelt, überzahlt", href: "/orders" },
  { id: "konto", name: "Kontoumsätze", info: "Geplatzte Lastschrift, Mahnung, doppelte Abbuchung …", href: "/finances/bank" },
  { id: "liquiditaet", name: "Liquidität", info: "Kontostand fällt unter den Puffer", href: "/finances/liquiditaet" },
  { id: "fristen", name: "Steuerfristen", info: "Überfällige Zahlungen ans Finanzamt", href: "/finances/prepayments" },
];
export const WAECHTER_STANDARD: WaechterId[] = ["ust", "zahlungen", "konto"];

export interface WaechterStand {
  id: WaechterId;
  stufe: WaechterStufe;
  anzahl: number;
  kurz: string;
  /** Rohdaten für die Detailansicht (je Wächter eigene Form). */
  ust?: UstWarnStand;
  zahlungen?: ZahlungsWarnung[];
  konto?: Auffaelligkeit[];
  punkte?: Array<{ titel: string; text: string; stufe: "rot" | "gelb" }>;
}

const eur = (n: number) => `${Math.round(n).toLocaleString("de-DE")} €`;
const tm = (iso: string) => `${Number(iso.slice(8, 10))}.${Number(iso.slice(5, 7))}.`;

async function einer(id: WaechterId): Promise<WaechterStand> {
  const sb = createServiceClient();
  switch (id) {
    case "ust": {
      const st = await ladeUstWarnungen(sb);
      const geld = st.offen.filter((w) => w.art !== "naechste_va");
      return {
        id, ust: st, anzahl: geld.length,
        stufe: geld.length ? "rot" : st.offen.length ? "gelb" : "ok",
        kurz: geld.length ? `${geld.length} Fehler · netto ${eur(st.netto)}` : st.offen.length ? "Nächste Meldung beachten" : "Alles gemeldet",
      };
    }
    case "zahlungen": {
      const r = await ladeZahlungsWarnungen(sb);
      return { id, zahlungen: r.offen, anzahl: r.offen.length, stufe: r.offen.length ? "rot" : "ok", kurz: r.offen.length ? `${r.offen.length} verdächtig` : "Alle passen" };
    }
    case "konto": {
      const r = await ladeBankAuffaelligkeiten(sb);
      const rot = r.offen.filter((a) => a.stufe === "rot").length;
      return { id, konto: r.offen, anzahl: r.offen.length, stufe: rot ? "rot" : r.offen.length ? "gelb" : "ok", kurz: r.offen.length ? `${r.offen.length} auffällig` : "Unauffällig" };
    }
    case "liquiditaet": {
      const l = await ladeLiquiditaet();
      const stufe: WaechterStufe = l.ampel === "alarm" ? "rot" : l.ampel === "warn" ? "gelb" : "ok";
      return {
        id, stufe, anzahl: stufe === "ok" ? 0 : 1,
        kurz: `Tiefpunkt ${eur(l.tiefpunkt.saldo)} am ${tm(l.tiefpunkt.datum)}`,
        punkte: stufe === "ok" ? [] : [{ stufe: stufe === "rot" ? "rot" : "gelb", titel: stufe === "rot" ? "Konto rutscht ins Minus" : "Unter dem Puffer", text: `Laut Vorschau Tiefpunkt ${eur(l.tiefpunkt.saldo)} am ${tm(l.tiefpunkt.datum)} (Puffer ${eur(l.puffer)}).` }],
      };
    }
    case "fristen": {
      const heute = new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Berlin" });
      const { data } = await sb.from("steuer_posten").select("art, zeitraum, soll_betrag, faellig_am").is("bezahlt_am", null).eq("richtung", "zahlung").gt("soll_betrag", 0).lt("faellig_am", heute);
      const p = (data ?? []) as Array<{ art: string; zeitraum: string; soll_betrag: number; faellig_am: string }>;
      return {
        id, anzahl: p.length, stufe: p.length ? "rot" : "ok",
        kurz: p.length ? `${p.length} überfällig · ${eur(p.reduce((s, x) => s + Number(x.soll_betrag), 0))}` : "Nichts überfällig",
        punkte: p.map((x) => ({ stufe: "rot" as const, titel: `${x.art.replace(/_/g, " ").toUpperCase()} ${x.zeitraum}`, text: `${eur(Number(x.soll_betrag))} – fällig seit ${tm(String(x.faellig_am))}` })),
      };
    }
  }
}

/** Alle Wächter laden (jeder für sich: ein Fehler betrifft nur seinen Knoten). */
export async function ladeWaechter(): Promise<WaechterStand[]> {
  return Promise.all(WAECHTER_KATALOG.map((w) => einer(w.id).catch((e): WaechterStand => {
    console.warn(`[waechter] ${w.id}:`, e instanceof Error ? e.message : e);
    return { id: w.id, stufe: "fehler", anzahl: 0, kurz: "Nicht erreichbar" };
  })));
}

export type WaechterPositionen = Record<string, { x: number; y: number }>;

export async function ladeWaechterAuswahl(userId: string): Promise<{ aktiv: WaechterId[]; positionen: WaechterPositionen }> {
  const { data } = await createServiceClient().from("cockpit_waechter").select("aktiv, positionen").eq("user_id", userId).maybeSingle();
  const gueltig = new Set(WAECHTER_KATALOG.map((w) => w.id));
  const a = (data?.aktiv as string[] | undefined)?.filter((x): x is WaechterId => gueltig.has(x as WaechterId));
  return { aktiv: a ?? WAECHTER_STANDARD, positionen: (data?.positionen as WaechterPositionen | undefined) ?? {} };
}
