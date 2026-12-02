import { ladePrognose } from "@/lib/liquiditaet/daten";
import { ladeUstMonate, type UstMonat } from "@/lib/steuer/ust-monate";

/**
 * ladeUstMonate + für den laufenden Monat die Prognose der Liquiditätsvorschau (ganzer Monat) statt des
 * bisherigen Teilstands — so zeigen Vorauszahlungen und Einnahmen & Ausgaben denselben Betrag wie
 * Startseite und Liquidität. Prognose nicht verfügbar → bisheriger Stand (wie vorher).
 */
export async function ladeUstEinheitlich(jahr: number): Promise<UstMonat[]> {
  const monate = await ladeUstMonate(jahr);
  const laufend = monate.find((m) => m.stand.status === "laufend");
  if (!laufend) return monate;
  const prog = await ladePrognose()
    .then(({ ergebnis }) => ergebnis.ereignisse.find((e) => e.steuer === "ust" && e.ustMonat === laufend.monat))
    .catch((err) => {
      console.error("[ust] Prognose laufender Monat", err);
      return undefined;
    });
  if (!prog) return monate;
  return monate.map((m) => (m === laufend ? { ...m, stand: { ...m.stand, betrag: Math.round(-prog.betrag), bisher: m.berechnet } } : m));
}
