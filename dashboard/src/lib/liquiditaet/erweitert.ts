/**
 * Zusatzdaten der Liquiditätsvorschau, die nicht in `ladeRohdaten` stecken (das läuft auch in der
 * Bestellliste/Ampel und im Cockpit und soll schlank bleiben): ESt/GewSt-Hochrechnung für die erwarteten
 * Nachzahlungen und der Lagerbestand je Qualität für „nur das Nötigste“.
 * Gemeinsam genutzt von /finances/liquiditaet und Hi — beide rechnen damit dieselbe Vorschau.
 * Eigene Datei, weil cockpit/daten.ts selbst liquiditaet/daten.ts importiert (sonst Zirkelbezug).
 */
import { cache } from "react";
import { ladeSteuerKasse } from "@/lib/cockpit/daten";
import { getTotalStockKg } from "@/lib/stock-sheets";
import { createServiceClient } from "@/lib/supabase/server";
import type { LiqRohdaten } from "./rechnung";

/** ESt/GewSt-Hochrechnung des laufenden Jahres (gleiche Rechnung wie Steuerkasse/Finanzübersicht). */
async function ladeSteuerPrognose(): Promise<LiqRohdaten["steuerPrognose"]> {
  try {
    const d = await ladeSteuerKasse();
    const pr = d.jahr.prognose;
    if (!pr) return null;
    return { jahr: d.jahr.jahr, est: pr.est, gewst: pr.gewst, vzEst: pr.vzEst, vzGewst: pr.vzGewst, nachEst: pr.nachEst, nachGewst: pr.nachGewst, gewinnJahr: pr.gewinnJahr, monate: pr.monate, vorjahr: pr.vorjahr ?? null };
  } catch (e) {
    console.error("[liquiditaet] Steuer-Hochrechnung", e);
    return null; // Vorschau funktioniert ohne — Nachzahlung zeigt dann einen Hinweis
  }
}

/**
 * Lagerbestand je Qualität. Ist das Inventar-Sheet unvollständig (Refresh läuft oder ist abgebrochen), gilt der
 * Median der letzten 7 Tageswerte des HY-Scores — robust gegen einzelne halbe Stände, die dort schon stehen.
 */
async function ladeLagerKg(): Promise<LiqRohdaten["lagerKg"]> {
  let k: Awaited<ReturnType<typeof getTotalStockKg>> | null = null;
  try {
    k = await getTotalStockKg();
    if (!k.partial && k.totalKg) return { glatt: k.russianKg, wellig: k.uzbekKg, stand: k.lastUpdated };
  } catch {
    /* Ersatzwert unten */
  }
  try {
    const { data } = await createServiceClient()
      .from("company_health_snapshots")
      .select("stock_kg_russian, stock_kg_uzbek, created_at")
      .not("stock_kg_russian", "is", null)
      .order("created_at", { ascending: false })
      .limit(7);
    const rows = (data ?? []) as Array<{ stock_kg_russian: number | null; stock_kg_uzbek: number | null; created_at: string }>;
    const median = (xs: number[]) => {
      const v = xs.filter((x) => Number.isFinite(x) && x > 0).sort((a, b) => a - b);
      return v.length ? v[Math.floor(v.length / 2)] : null;
    };
    const glatt = median(rows.map((r) => Number(r.stock_kg_russian)));
    const wellig = median(rows.map((r) => Number(r.stock_kg_uzbek)));
    if (!glatt || !wellig) return null;
    return {
      glatt,
      wellig,
      stand: rows[0]?.created_at?.slice(0, 10) ?? null,
      ersatz: `Lager-Sheet unvollständig (${(k?.probleme ?? ["nicht lesbar"]).join("; ")}) — Median der letzten ${rows.length} Tageswerte verwendet`,
    };
  } catch {
    return null;
  }
}

export const ladeRohZusatz = cache(async (): Promise<Pick<LiqRohdaten, "steuerPrognose" | "lagerKg">> => {
  const [steuerPrognose, lagerKg] = await Promise.all([ladeSteuerPrognose(), ladeLagerKg()]);
  return { steuerPrognose, lagerKg };
});
