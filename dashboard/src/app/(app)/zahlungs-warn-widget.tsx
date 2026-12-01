"use client";

import { useState, useTransition } from "react";
import { ShieldAlert, ChevronDown, Check, Loader2, HelpCircle } from "lucide-react";
import type { ZahlungsWarnung, WarnRegel } from "@/lib/bank/zahlungs-pruefung";
import { zahlungsWarnungQuittieren } from "@/lib/actions/zahlungs-warnungen";

const REGEL_LABEL: Record<WarnRegel, string> = {
  teil_doppelt: "Rate doppelt",
  nach_vollzahlung: "Schon bezahlt",
  teil1_spaet: "Falsche Nummer?",
  ueberzahlt: "Überzahlt",
  doppelzahlung: "Doppelzahlung?",
  unklar: "Nicht zugeordnet",
};

const fmtUsd = (n: number) => n.toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " $";
const fmtEur = (n: number) => n.toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " €";
const fmtDatum = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;

export default function ZahlungsWarnWidget({ warnungen }: { warnungen: ZahlungsWarnung[] }) {
  const [erledigt, setErledigt] = useState<Set<string>>(new Set());
  const [offen, setOffen] = useState(true);
  const [hilfe, setHilfe] = useState(false);
  const sichtbar = warnungen.filter((w) => !erledigt.has(w.schluessel));
  if (!sichtbar.length) return null;

  const summeUsd = sichtbar.reduce((s, w) => s + (w.usd ?? 0), 0);

  return (
    <div className="zw-rand zw-glow rounded-2xl p-[2px]">
      <div className="rounded-[14px] bg-gradient-to-br from-red-50 via-white to-orange-50 p-4 md:p-5">
        <button type="button" onClick={() => setOffen((o) => !o)} className="flex w-full items-start gap-3 text-left">
          <span className="relative mt-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-red-600 text-white shadow-md">
            <span className="absolute inset-0 animate-ping rounded-xl bg-red-500 opacity-30 motion-reduce:hidden" />
            <ShieldAlert size={22} className="zw-wackeln relative" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-center gap-2">
              <span className="text-base font-semibold text-red-900">
                Achtung: {sichtbar.length} verdächtige Lieferantenzahlung{sichtbar.length > 1 ? "en" : ""}
              </span>
              <span className="rounded-full bg-red-600 px-2 py-0.5 text-xs font-semibold text-white">{fmtUsd(summeUsd)}</span>
            </span>
            <span className="mt-0.5 block text-sm text-red-800/80">
              Rechnungsnummer im Verwendungszweck passt nicht zu den bisherigen Zahlungen — offene Beträge im Dashboard stimmen dann nicht.
            </span>
          </span>
          <ChevronDown size={20} className={`mt-2 shrink-0 text-red-700 transition-transform ${offen ? "rotate-180" : ""}`} />
        </button>

        {offen && (
          <div className="mt-4 space-y-3">
            {sichtbar.map((w, i) => (
              <WarnKarte key={w.schluessel} w={w} index={i} onErledigt={() => setErledigt((s) => new Set(s).add(w.schluessel))} />
            ))}
            <button type="button" onClick={() => setHilfe((h) => !h)} className="inline-flex items-center gap-1.5 text-xs font-medium text-red-800 hover:underline">
              <HelpCircle size={14} /> Was tun?
            </button>
            {hilfe && (
              <ol className="list-decimal space-y-1 rounded-xl bg-white/70 px-8 py-3 text-xs text-neutral-700">
                <li>Mit dem Lieferanten / der Überweisung klären, für welche Rechnung das Geld wirklich war.</li>
                <li>Bei der richtigen Bestellung unter „Zahlungen“ den Betrag eintragen.</li>
                <li>Hier „Geprüft“ klicken (gern mit kurzer Notiz, z. B. „gehört zu EHL20260623“).</li>
              </ol>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function WarnKarte({ w, index, onErledigt }: { w: ZahlungsWarnung; index: number; onErledigt: () => void }) {
  const [notiz, setNotiz] = useState("");
  const [fehler, setFehler] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const quittieren = () =>
    start(async () => {
      setFehler(null);
      const r = await zahlungsWarnungQuittieren(w.schluessel, notiz);
      if (r.ok) onErledigt();
      else setFehler(r.error);
    });

  return (
    <div className="zw-einblenden rounded-xl border border-red-200 bg-white p-3 shadow-sm md:p-4" style={{ animationDelay: `${index * 80}ms` }}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="rounded-md bg-red-100 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-red-700">{REGEL_LABEL[w.regel]}</span>
        <span className="text-sm font-semibold text-neutral-900">{w.titel}</span>
      </div>
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-neutral-600">
        <span>Überweisung <b className="text-neutral-900">{fmtDatum(w.datum)}</b></span>
        <span>{w.lieferant}</span>
        <span>
          <b className="text-neutral-900">{w.usd != null ? fmtUsd(w.usd) : "—"}</b> ({fmtEur(w.eur)})
        </span>
        {w.rechnung && <span>Verwendungszweck: <b className="text-neutral-900">{w.rechnung}{w.teil ? ` · Teil ${w.teil}` : ""}</b></span>}
      </div>
      <p className="mt-2 text-sm text-neutral-700">{w.text}</p>
      {w.frueher.length > 0 && (
        <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs">
          <span className="text-neutral-500">Frühere Zahlungen auf {w.rechnung}:</span>
          {w.frueher.map((f, i) => (
            <span key={i} className="rounded-full bg-neutral-100 px-2 py-0.5 text-neutral-700">
              {fmtDatum(f.datum)} · {f.usd != null ? fmtUsd(f.usd) : "?"}{f.teil ? ` · Teil ${f.teil}` : ""}
            </span>
          ))}
        </div>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <input
          value={notiz}
          onChange={(e) => setNotiz(e.target.value)}
          placeholder="Notiz (optional), z. B. gehört zu EHL20260623"
          className="min-w-0 flex-1 rounded-lg border border-neutral-300 px-3 py-1.5 text-sm focus:outline-none focus:ring-2 focus:ring-neutral-900"
        />
        <button
          type="button"
          onClick={quittieren}
          disabled={pending}
          className="inline-flex items-center gap-1.5 rounded-lg bg-neutral-900 px-3 py-1.5 text-sm font-medium text-white disabled:opacity-60"
        >
          {pending ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />} Geprüft
        </button>
      </div>
      {fehler && <p className="mt-1 text-xs text-red-600">{fehler}</p>}
    </div>
  );
}
