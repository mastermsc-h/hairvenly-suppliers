import { readTopseller } from "@/lib/stock-sheets";
import { LIEFERZEIT_TAGE, pruefeBestellung, type Qualitaet, type WaechterErgebnis, type WaechterPosition, type WaechterProdukt } from "@/lib/bestell-waechter";

/** Haar-Lieferant → Qualität + Lieferzeit. Andere Lieferanten (Zubehör, Kleber …) → null, kein Wächter. */
export function waechterFuer(lieferant: string | null | undefined, region: string | null | undefined): { qualitaet: Qualitaet; lieferzeitTage: number } | null {
  const n = (lieferant ?? "").toLowerCase();
  if (n.includes("amanda")) return { qualitaet: "glatt", lieferzeitTage: LIEFERZEIT_TAGE.amanda };
  if (n.includes("ebru") || n.includes("china") || n.includes("eyfel"))
    return { qualitaet: "wellig", lieferzeitTage: region === "TR" ? LIEFERZEIT_TAGE.tuerkei : LIEFERZEIT_TAGE.china };
  return null;
}

/** Bestellung gegen Lager, unterwegs und Verkauf laut Topseller-Tab prüfen. null = kein Haar-Lieferant / keine Positionen. */
export async function ladeBestellWaechter(p: {
  label: string;
  lieferant: string | null;
  region: string | null;
  positionen: WaechterPosition[];
}): Promise<(WaechterErgebnis & { stand: string | null }) | null> {
  const art = waechterFuer(p.lieferant, p.region);
  if (!art || !p.positionen.some((x) => x.mengeG > 0)) return null;
  const { sections, lastUpdated } = await readTopseller();
  const qName = art.qualitaet === "glatt" ? "Russisch Glatt" : "Usbekisch Wellig";
  const produkte: WaechterProdukt[] = [];
  const labelNorm = p.label.trim().toLowerCase();
  for (const q of sections) {
    if (q.quality !== qName) continue;
    // Spalte dieser Bestellung unter "unterwegs" (Kopf = "<Name>\nETA …")
    const eigeneSpalte = q.orderHeaders.findIndex((h) => (h.split("\n")[0] ?? "").trim().toLowerCase() === labelNorm);
    for (const g of q.sections) {
      for (const it of g.items) {
        produkte.push({
          gruppe: g.label,
          titel: it.farbe,
          lagerG: it.lagerG || 0,
          unterwegsG: it.unterwegsG || 0,
          verkauft30G: it.verkauft30d || 0,
          verkauft90G: it.verkauftG || 0,
          eigeneUnterwegsG: eigeneSpalte >= 0 ? it.perOrder?.[eigeneSpalte] || 0 : 0,
        });
      }
    }
  }
  if (!produkte.length) return null;
  return { ...pruefeBestellung(p.positionen, produkte, art), stand: lastUpdated };
}
