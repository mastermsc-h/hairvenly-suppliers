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

export default function ZahlungsWarnWidget({ warnungen, kompakt = false }: { warnungen: ZahlungsWarnung[]; kompakt?: boolean }) {
  const [erledigt, setErledigt] = useState<Set<string>>(new Set());
  // kompakt: nur eine schmale Zeile, Details erst nach Klick
  const [offen, setOffen] = useState(!kompakt);
  const klein = kompakt && !offen;
  const [hilfe, setHilfe] = useState(false);
  const sichtbar = warnungen.filter((w) => !erledigt.has(w.schluessel));
  if (!sichtbar.length) return null;

  const summeUsd = sichtbar.reduce((s, w) => s + (w.usd ?? 0), 0);

  return (
    <div className={`zw-rand zw-glow rounded-2xl ${klein ? "p-[1.5px]" : "p-[2px]"}`}>
      <div className={`rounded-[14px] bg-gradient-to-br from-red-50 via-white to-orange-50 ${klein ? "px-3 py-2" : "p-4 md:p-5"}`}>
        <button type="button" onClick={() => setOffen((o) => !o)} className={`flex w-full gap-3 text-left ${klein ? "items-center" : "items-start"}`} aria-expanded={offen}>
          <span className={`relative flex shrink-0 items-center justify-center bg-red-600 text-white shadow-md ${klein ? "h-7 w-7 rounded-lg" : "mt-0.5 h-10 w-10 rounded-xl"}`}>
            <span className={`absolute inset-0 animate-ping bg-red-500 opacity-30 motion-reduce:hidden ${klein ? "rounded-lg" : "rounded-xl"}`} />
            <ShieldAlert size={klein ? 16 : 22} className="zw-wackeln relative" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-center gap-2">
              <span className={`font-semibold text-red-900 ${klein ? "text-sm" : "text-base"}`}>
                {klein ? "" : "Achtung: "}{sichtbar.length} verdächtige Lieferantenzahlung{sichtbar.length > 1 ? "en" : ""}
              </span>
              <span className="rounded-full bg-red-600 px-2 py-0.5 text-xs font-semibold text-white">{fmtUsd(summeUsd)}</span>
            </span>
            {!klein && (
              <span className="mt-0.5 block text-sm text-red-800/80">
                Rechnungsnummer im Verwendungszweck passt nicht zu den bisherigen Zahlungen — offene Beträge im Dashboard stimmen dann nicht.
              </span>
            )}
          </span>
          {klein && <span className="shrink-0 text-xs font-medium text-red-700">Anzeigen</span>}
          <ChevronDown size={klein ? 16 : 20} className={`shrink-0 text-red-700 transition-transform ${klein ? "" : "mt-2"} ${offen ? "rotate-180" : ""}`} />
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

/**
 * Kachel fürs Cockpit (/start): normales, verschiebbares Fenster. Ruhig, wenn alles passt;
 * bei Warnungen rote, pulsierende Kopfzeile und kurze Liste — Details erst per Klick.
 */
export function ZahlungsWarnKachel({ warnungen }: { warnungen: ZahlungsWarnung[] }) {
  const [erledigt, setErledigt] = useState<Set<string>>(new Set());
  const [auf, setAuf] = useState<string | null>(null);
  const sichtbar = warnungen.filter((w) => !erledigt.has(w.schluessel));

  if (!sichtbar.length) {
    return (
      <div style={{ display: "flex", alignItems: "center", gap: 10, height: "100%", justifyContent: "center" }}>
        <span style={{ display: "flex", width: 30, height: 30, borderRadius: 999, alignItems: "center", justifyContent: "center", background: "#0fae7b", color: "#fff" }}>
          <Check size={17} />
        </span>
        <span className="ck-dim" style={{ fontSize: 13 }}>Alle Lieferantenzahlungen passen zu ihren Rechnungen.</span>
      </div>
    );
  }

  const summeUsd = sichtbar.reduce((s, w) => s + (w.usd ?? 0), 0);
  return (
    <div style={{ display: "grid", gap: 8 }}>
      <div className="zw-glow" style={{ display: "flex", alignItems: "center", gap: 10, borderRadius: 12, padding: "8px 11px", color: "#fff", background: "linear-gradient(135deg, #ef4444, #f97316)" }}>
        <ShieldAlert size={20} className="zw-wackeln" style={{ flex: "none" }} />
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ fontSize: 14, fontWeight: 700 }}>{sichtbar.length} verdächtige Zahlung{sichtbar.length > 1 ? "en" : ""}</div>
          <div style={{ fontSize: 11.5, opacity: 0.95 }}>zusammen {fmtUsd(summeUsd)} · offene Beträge stimmen evtl. nicht</div>
        </div>
      </div>
      {sichtbar.map((w) => (
        <div key={w.schluessel}>
          <button
            type="button"
            className="ck-kein-zug"
            onClick={() => setAuf((a) => (a === w.schluessel ? null : w.schluessel))}
            style={{ display: "flex", width: "100%", alignItems: "center", gap: 8, textAlign: "left", padding: "5px 2px", borderBottom: "1px solid var(--ck-linie)", background: "none", cursor: "pointer" }}
          >
            <span style={{ flex: "none", fontSize: 10, fontWeight: 700, textTransform: "uppercase", letterSpacing: "0.04em", color: "#dc2626", background: "rgba(239,68,68,0.1)", borderRadius: 6, padding: "2px 6px" }}>{REGEL_LABEL[w.regel]}</span>
            <span style={{ flex: 1, minWidth: 0, fontSize: 12.5, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {w.lieferant} · {fmtDatum(w.datum)}{w.rechnung ? ` · ${w.rechnung}` : ""}
            </span>
            <b className="ck-mono" style={{ flex: "none", fontSize: 12.5 }}>{w.usd != null ? fmtUsd(w.usd) : fmtEur(w.eur)}</b>
            <ChevronDown size={14} style={{ flex: "none", transform: auf === w.schluessel ? "rotate(180deg)" : undefined, transition: "transform .2s" }} />
          </button>
          {auf === w.schluessel && (
            <div className="ck-kein-zug" style={{ padding: "8px 0 4px" }}>
              <WarnKarte w={w} index={0} onErledigt={() => setErledigt((s) => new Set(s).add(w.schluessel))} />
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
