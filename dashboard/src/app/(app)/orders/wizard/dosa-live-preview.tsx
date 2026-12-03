"use client";

/**
 * Live-Vorschau zum Budget-Regler: rechnet die Bestellverteilung bei jeder
 * Regler-Bewegung sofort neu (allocateDoSA, exakter Port des Apps Script),
 * statt pro Versuch eine Sheet-Generierung (~2 Min.) anzustoßen.
 *
 * Datengrundlage = Lager/Unterwegs/Verkaufsraten der LETZTEN Generierung
 * (Tab "DoSA-Input - <Lieferant>"). "Standard" ist identisch mit dem Sheet
 * (Smoke-Test dosa.spec.mjs). "Breite zuerst" = Reichweiten-Ausgleich: dasselbe
 * Budget, aber jedes dringende Produkt bekommt etwas, bevor einzelne voll werden.
 */
import { useEffect, useMemo, useState } from "react";
import { Zap, Check } from "lucide-react";
import { getDosaInput } from "@/lib/actions/orders";
import { allocateDoSA, type DosaCandidate, type DosaConfig } from "@/lib/dosa/allocator";
import { summarizeDoSA, toSuggestionRows, type DosaSuggestionRow, type DosaSummary } from "@/lib/dosa/summary";

type Mode = "standard" | "breite";
const MODE_KEY = "hv-dosa-mode";

export function DosaLivePreview({
  supplierName, budgetKg, reloadKey, disabled, onApply,
}: {
  supplierName: string;
  budgetKg: number;
  reloadKey: unknown;
  disabled?: boolean;
  onApply: (rows: DosaSuggestionRow[]) => void;
}) {
  const [data, setData] = useState<{ config: DosaConfig & { budgetG?: number; exportedAt?: string }; candidates: DosaCandidate[] } | null>(null);
  const [error, setError] = useState("");
  const [mode, setMode] = useState<Mode>("standard");

  useEffect(() => {
    try { const m = localStorage.getItem(MODE_KEY); if (m === "breite" || m === "standard") setMode(m); } catch { /* egal */ }
  }, []);
  const pickMode = (m: Mode) => { setMode(m); try { localStorage.setItem(MODE_KEY, m); } catch { /* egal */ } };

  useEffect(() => {
    let alive = true;
    setError("");
    getDosaInput(supplierName).then((r) => {
      if (!alive) return;
      if (r.error || !r.config || !r.candidates) { setData(null); setError(r.error ?? "Keine Daten"); return; }
      setData({ config: r.config, candidates: r.candidates });
    }).catch((e) => { if (alive) setError(e instanceof Error ? e.message : String(e)); });
    return () => { alive = false; };
  }, [supplierName, reloadKey]);

  const budgetG = Math.max(0, Math.round((budgetKg || 0) * 1000));
  const calc = useMemo(() => {
    if (!data || budgetG <= 0) return null;
    const std = allocateDoSA(data.candidates, budgetG, data.config);
    const brt = allocateDoSA(data.candidates, budgetG, data.config, { breite: { reichweitenAusgleich: true } });
    return {
      standard: { res: std, sum: summarizeDoSA(data.candidates, std) },
      breite: { res: brt, sum: summarizeDoSA(data.candidates, brt) },
    };
  }, [data, budgetG]);

  if (error) {
    return <p className="text-[11px] text-neutral-400 mt-3">Live-Vorschau nicht verfügbar: {error}</p>;
  }
  if (!data) return <p className="text-[11px] text-neutral-400 mt-3">Live-Vorschau lädt…</p>;
  if (!calc) return null;

  const stand = data.config.exportedAt ? new Date(data.config.exportedAt).toLocaleString("de-DE", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "?";
  const methods = Array.from(new Set([...calc.standard.sum.proMethode, ...calc.breite.sum.proMethode].map((m) => m.method)));
  const gOf = (s: DosaSummary, m: string) => s.proMethode.find((x) => x.method === m);
  const kg = (g: number) => (g / 1000).toFixed(1).replace(".", ",");

  const card = (m: Mode, title: string, sub: string, s: DosaSummary) => {
    const active = mode === m;
    const minR = s.minReichweite;
    const danger = s.unter14 > 0;
    return (
      <button type="button" onClick={() => pickMode(m)}
        className={`text-left rounded-xl border p-3 transition ${active ? "border-indigo-500 ring-2 ring-indigo-200 bg-indigo-50/40" : "border-neutral-200 hover:border-neutral-300"}`}>
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-semibold text-neutral-900">{title}</span>
          {active && <Check size={14} className="text-indigo-600 shrink-0" />}
        </div>
        <p className="text-[10px] text-neutral-400 leading-tight mt-0.5">{sub}</p>
        <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1 text-[11px]">
          <span className="text-neutral-500">Menge</span><span className="text-right font-medium text-neutral-900">{kg(s.totalG)} kg · {s.produkte} Prod.</span>
          <span className="text-neutral-500">Kürzeste Reichweite</span>
          <span className={`text-right font-semibold ${minR == null ? "text-neutral-400" : minR < 14 ? "text-red-600" : minR < 21 ? "text-amber-600" : "text-emerald-700"}`}>
            {minR == null ? "–" : `${Math.max(0, Math.floor(minR))} Tage`}
          </span>
          <span className="text-neutral-500">Topseller &lt; 14 Tage</span>
          <span className={`text-right font-semibold ${danger ? "text-red-600" : "text-emerald-700"}`}>{s.unter14} von {s.bedarfN}</span>
        </div>
      </button>
    );
  };

  const sel = calc[mode];
  return (
    <div className="mt-4 pt-4 border-t border-neutral-100">
      <div className="flex items-baseline justify-between gap-2 flex-wrap mb-2">
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-neutral-600 uppercase tracking-wide">
          <Zap size={12} className="text-amber-500" /> Live-Vorschau
        </span>
        <span className="text-[10px] text-neutral-400">sofort gerechnet · Lagerstand der letzten Generierung ({stand})</span>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        {card("standard", "Standard", "wie das Sheet: Schnelldreher zuerst voll", calc.standard.sum)}
        {card("breite", "Breite zuerst", "Reichweiten-Ausgleich: jedes dringende Produkt bekommt etwas", calc.breite.sum)}
      </div>
      {methods.length > 0 && (
        <table className="w-full mt-3 text-[11px]">
          <thead>
            <tr className="text-neutral-400">
              <th className="text-left font-medium py-1">Methode</th>
              <th className="text-right font-medium py-1">Standard</th>
              <th className="text-right font-medium py-1">Breite zuerst</th>
            </tr>
          </thead>
          <tbody>
            {methods.map((m) => {
              const a = gOf(calc.standard.sum, m), b = gOf(calc.breite.sum, m);
              return (
                <tr key={m} className="border-t border-neutral-100">
                  <td className="py-1 text-neutral-700">{m}</td>
                  <td className={`py-1 text-right ${mode === "standard" ? "font-semibold text-neutral-900" : "text-neutral-500"}`}>{a ? `${kg(a.g)} kg (${a.n})` : "–"}</td>
                  <td className={`py-1 text-right ${mode === "breite" ? "font-semibold text-neutral-900" : "text-neutral-500"}`}>{b ? `${kg(b.g)} kg (${b.n})` : "–"}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      <div className="flex items-center gap-3 mt-3 flex-wrap">
        <button type="button" disabled={disabled || sel.res.total <= 0}
          onClick={() => onApply(toSuggestionRows(data.candidates, sel.res))}
          className="flex items-center gap-2 px-4 py-1.5 bg-neutral-900 text-white text-sm font-medium rounded-lg hover:bg-neutral-800 disabled:opacity-50 transition">
          <Check size={14} /> Übernehmen: {mode === "breite" ? "Breite zuerst" : "Standard"} · {kg(sel.res.total)} kg
        </button>
        <span className="text-[10px] text-neutral-400">Für aktuelle Lagerstände vorher „Neu generieren“.</span>
      </div>
    </div>
  );
}
