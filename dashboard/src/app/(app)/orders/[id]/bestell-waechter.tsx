import { AlertTriangle, CheckCircle2, ShieldCheck } from "lucide-react";
import { ladeBestellWaechter } from "@/lib/bestell-waechter-laden";
import type { WaechterPosition, WaechterZeile } from "@/lib/bestell-waechter";

const kg = (g: number) => `${(g / 1000).toLocaleString("de-DE", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} kg`;
const gr = (g: number) => (Math.abs(g) >= 1000 ? kg(g) : `${Math.round(g)} g`);

function Zeile({ z }: { z: WaechterZeile }) {
  const p = z.position;
  return (
    <tr className="border-b border-amber-100 last:border-0 align-top">
      <td className="py-1.5 pr-2">
        <div className="font-medium text-neutral-800">{p.farbe}</div>
        <div className="text-xs text-neutral-500">{p.methode} · {p.laenge}</div>
      </td>
      <td className="py-1.5 pr-2 text-right tabular-nums">{gr(p.mengeG)}</td>
      <td className="py-1.5 pr-2 text-right tabular-nums text-neutral-600">{gr(z.vorhandenG)}</td>
      <td className="py-1.5 pr-2 text-right tabular-nums text-neutral-600">{z.verkaufMonatG > 0 ? gr(z.verkaufMonatG) : "—"}</td>
      <td className="py-1.5 pr-2 text-right tabular-nums text-neutral-600">
        {z.bewertung === "ladenhueter" ? "kein Verkauf" : z.reichweiteMonate !== null ? `${z.reichweiteMonate.toLocaleString("de-DE")} Mon.` : "—"}
      </td>
      <td className="py-1.5 pr-2 text-right tabular-nums text-neutral-600">{gr(z.noetigG)}</td>
      <td className="py-1.5 text-right tabular-nums font-semibold text-amber-800">+{gr(z.zuVielG)}</td>
    </tr>
  );
}

/** Wächter „nur das Nötigste" für noch nicht versendete Auslandsbestellungen (Amanda, Ebru). */
export default async function BestellWaechter({ label, lieferant, region, positionen }: { label: string; lieferant: string | null; region: string | null; positionen: WaechterPosition[] }) {
  let w: Awaited<ReturnType<typeof ladeBestellWaechter>> = null;
  try {
    w = await ladeBestellWaechter({ label, lieferant, region, positionen });
  } catch (e) {
    console.error("[bestell-wächter]", e);
    return null;
  }
  if (!w) return null;
  const zuViel = w.zeilen.filter((z) => z.bewertung === "zu_viel" || z.bewertung === "ladenhueter").sort((a, b) => b.zuVielG - a.zuVielG);
  const offen = w.zeilen.filter((z) => z.bewertung === "nicht_gefunden" || z.bewertung === "nicht_bewertbar");
  const reichweite = `${w.reichweiteTage} Tage (Lieferzeit + 2 Wochen bis zur nächsten Bestellung + 2 Wochen Puffer)`;

  if (!w.warnen) {
    return (
      <section className="rounded-2xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-900 flex items-start gap-2">
        <CheckCircle2 size={18} className="shrink-0 mt-0.5 text-emerald-600" />
        <div>
          <div className="font-semibold">Bestell-Wächter: nur das Nötigste</div>
          <div className="text-emerald-800 mt-0.5">
            {kg(w.bestelltG)} bestellt, alles innerhalb dessen, was bis zur übernächsten Lieferung gebraucht wird.
            {offen.length > 0 && ` ${offen.length} Position${offen.length === 1 ? "" : "en"} nicht prüfbar (Farbe nicht gefunden oder keine Verkaufsdaten).`}
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className="rounded-2xl border-2 border-amber-300 bg-amber-50 p-4 md:p-5 text-sm">
      <div className="flex items-start gap-2">
        <AlertTriangle size={20} className="shrink-0 mt-0.5 text-amber-600" />
        <div className="flex-1">
          <h2 className="font-bold text-amber-900">Bestell-Wächter: mehr als das Nötigste</h2>
          <p className="text-amber-900 mt-1">
            Von <b>{kg(w.bestelltG)}</b> sind etwa <b>{kg(w.zuVielG)} mehr</b>, als bis zur übernächsten Lieferung verkauft wird.
            Nötig wären rund <b>{kg(w.noetigG)}</b>.
          </p>
          <p className="text-xs text-amber-800 mt-1">
            Je Farbe: Verkauf pro Monat (höherer Wert aus 30 und 90 Tagen) × {reichweite} − Lager − schon unterwegs. Kleine Abweichungen (bis 300 g bzw. 25 %) werden nicht gemeldet.
          </p>
        </div>
      </div>
      <div className="mt-3 overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-xs text-amber-800 uppercase tracking-wide border-b border-amber-200">
              <th className="py-1.5 pr-2 text-left font-medium">Farbe</th>
              <th className="py-1.5 pr-2 text-right font-medium">bestellt</th>
              <th className="py-1.5 pr-2 text-right font-medium">Lager + unterwegs</th>
              <th className="py-1.5 pr-2 text-right font-medium">Verkauf/Monat</th>
              <th className="py-1.5 pr-2 text-right font-medium">reicht noch</th>
              <th className="py-1.5 pr-2 text-right font-medium">nötig</th>
              <th className="py-1.5 text-right font-medium">zu viel</th>
            </tr>
          </thead>
          <tbody>
            {zuViel.map((z, i) => <Zeile key={i} z={z} />)}
          </tbody>
        </table>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-amber-800">
        <span className="inline-flex items-center gap-1"><ShieldCheck size={13} /> {w.zeilen.filter((z) => z.bewertung === "ok").length} Positionen passen</span>
        {offen.length > 0 && (
          <span title={offen.map((z) => `${z.position.methode} ${z.position.laenge} ${z.position.farbe}`).join(", ")}>
            {offen.length} nicht prüfbar (Farbe nicht im Lager-Sheet gefunden oder ohne Verkaufsdaten)
          </span>
        )}
        {w.stand && <span>Lagerstand {w.stand}</span>}
      </div>
    </section>
  );
}
