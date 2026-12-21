"use client";

import { useState, useTransition } from "react";
import { AlertTriangle, Check, ChevronDown, Loader2, ShieldAlert, ShieldCheck } from "lucide-react";
import type { Auffaelligkeit, AuffRegel, PrognoseTag } from "@/lib/bank/auffaelligkeiten";
import { zahlungsWarnungQuittieren } from "@/lib/actions/zahlungs-warnungen";

const REGEL_LABEL: Record<AuffRegel, string> = {
  rueckbuchung: "Lastschrift geplatzt",
  mahnung: "Mahnung",
  zinsen: "Überziehung",
  doppelt: "Doppelt?",
  ungewoehnlich_hoch: "Ungewöhnlich hoch",
  neuer_empfaenger: "Neuer Empfänger",
  saldo_negativ: "Konto im Minus",
  gehaltskonto_knapp: "Gehaltskonto knapp",
  shopify_fehlt: "Auszahlung fehlt",
  abruf_alt: "Abruf veraltet",
  unklar_alt: "Nicht zugeordnet",
};

const fmt = (n: number) => (n < 0 ? "−" : n > 0 ? "+" : "") + Math.abs(n).toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " €";
const datum = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;
const bank = (iban: string | null | undefined) =>
  !iban ? "" : iban.slice(4, 12) === "30020900" ? `Targobank …${iban.slice(-4)}` : iban.startsWith("DE") ? `Sparkasse …${iban.slice(-4)}` : iban;

/** Animiertes Warnbanner: rot = sofort handeln, gelb = bitte anschauen, ruhig-grün wenn alles passt. */
export default function AuffaelligkeitenBanner({ warnungen, geprueftAm }: { warnungen: Auffaelligkeit[]; geprueftAm: string }) {
  const [erledigt, setErledigt] = useState<Set<string>>(new Set());
  const [offen, setOffen] = useState(true);
  const [alle, setAlle] = useState(false);
  const sichtbar = warnungen.filter((w) => !w.schluessel || !erledigt.has(w.schluessel));
  const zeit = new Date(geprueftAm).toLocaleTimeString("de-DE", { timeZone: "Europe/Berlin", hour: "2-digit", minute: "2-digit" });

  if (!sichtbar.length) {
    return (
      <div className="zw-einblenden flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
        <ShieldCheck size={16} /> Keine Auffälligkeiten auf den Konten <span className="text-xs text-emerald-700/70">· geprüft {zeit}</span>
      </div>
    );
  }

  const rot = sichtbar.filter((w) => w.stufe === "rot").length;
  const istRot = rot > 0;
  const liste = alle ? sichtbar : sichtbar.slice(0, 5);

  return (
    <div className={`${istRot ? "zw-rand zw-glow" : "af-rand-gelb af-glow-gelb"} rounded-2xl p-[2px]`}>
      <div className={`rounded-[14px] p-4 md:p-5 ${istRot ? "bg-gradient-to-br from-red-50 via-white to-orange-50" : "bg-gradient-to-br from-amber-50 via-white to-yellow-50"}`}>
        <button type="button" onClick={() => setOffen((o) => !o)} className="flex w-full items-start gap-3 text-left" aria-expanded={offen}>
          <span className={`relative mt-0.5 flex h-11 w-11 shrink-0 items-center justify-center rounded-xl text-white shadow-md ${istRot ? "bg-red-600" : "bg-amber-500"}`}>
            <span className={`absolute inset-0 animate-ping rounded-xl opacity-30 motion-reduce:hidden ${istRot ? "bg-red-500" : "bg-amber-400"}`} />
            {istRot ? <ShieldAlert size={24} className="zw-wackeln relative" /> : <AlertTriangle size={22} className="zw-wackeln relative" />}
          </span>
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-center gap-2">
              <span className={`text-base font-semibold ${istRot ? "text-red-900" : "text-amber-900"}`}>
                {sichtbar.length === 1 ? "1 Auffälligkeit" : `${sichtbar.length} Auffälligkeiten`} auf den Konten
              </span>
              {rot > 0 && <span className="rounded-full bg-red-600 px-2 py-0.5 text-xs font-semibold text-white">{rot} dringend</span>}
              {sichtbar.length - rot > 0 && <span className="rounded-full bg-amber-500 px-2 py-0.5 text-xs font-semibold text-white">{sichtbar.length - rot} prüfen</span>}
            </span>
            <span className={`mt-0.5 block text-sm ${istRot ? "text-red-800/80" : "text-amber-800/80"}`}>
              Automatisch geprüft bei jedem Aufruf ({zeit}): geplatzte Lastschriften, Mahnungen, doppelte oder ungewöhnliche Zahlungen, Kontostände.
            </span>
          </span>
          <ChevronDown size={20} className={`mt-2 shrink-0 transition-transform ${istRot ? "text-red-700" : "text-amber-700"} ${offen ? "rotate-180" : ""}`} />
        </button>

        {offen && (
          <div className="mt-4 space-y-2.5">
            {liste.map((w, i) => (
              <Karte key={w.schluessel ?? `${w.regel}-${i}`} w={w} index={i} onErledigt={() => w.schluessel && setErledigt((s) => new Set(s).add(w.schluessel!))} />
            ))}
            {sichtbar.length > 5 && (
              <button type="button" onClick={() => setAlle((a) => !a)} className="text-xs font-medium text-neutral-700 hover:underline">
                {alle ? "Weniger anzeigen" : `Alle ${sichtbar.length} anzeigen`}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

function Karte({ w, index, onErledigt }: { w: Auffaelligkeit; index: number; onErledigt: () => void }) {
  const [notiz, setNotiz] = useState("");
  const [fehler, setFehler] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const rot = w.stufe === "rot";

  const quittieren = () =>
    start(async () => {
      if (!w.schluessel) return;
      setFehler(null);
      const r = await zahlungsWarnungQuittieren(w.schluessel, notiz);
      if (r.ok) onErledigt();
      else setFehler(r.error);
    });

  return (
    <div className={`zw-einblenden rounded-xl border bg-white p-3 shadow-sm md:p-4 ${rot ? "border-red-200" : "border-amber-200"}`} style={{ animationDelay: `${index * 70}ms` }}>
      <div className="flex flex-wrap items-center gap-2">
        <span className={`rounded-md px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide ${rot ? "bg-red-100 text-red-700" : "bg-amber-100 text-amber-800"}`}>{REGEL_LABEL[w.regel]}</span>
        <span className="text-sm font-semibold text-neutral-900">{w.titel}</span>
      </div>
      {(w.datum || w.betrag != null || w.konto) && (
        <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1 text-xs text-neutral-600">
          {w.datum && <span>{datum(w.datum)}</span>}
          {w.betrag != null && (w.regel === "saldo_negativ" || w.regel === "gehaltskonto_knapp" ? (
            <span>Kontostand <b className={w.betrag < 0 ? "text-red-700" : "text-neutral-900"}>{w.betrag.toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €</b></span>
          ) : (
            <b className={w.betrag < 0 ? "text-neutral-900" : "text-emerald-700"}>{fmt(w.betrag)}</b>
          ))}
          {w.konto && <span>{bank(w.konto)}</span>}
        </div>
      )}
      <p className="mt-1.5 text-sm text-neutral-700">{w.text}</p>
      {w.termine && w.termine.length > 0 && <Zeitleiste termine={w.termine} start={w.betrag ?? 0} />}
      {w.schluessel && (
        <div className="mt-2.5 flex flex-wrap items-center gap-2">
          <input
            value={notiz}
            onChange={(e) => setNotiz(e.target.value)}
            placeholder="Notiz (optional), z. B. „mit Bank geklärt“"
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
      )}
      {!w.schluessel && <p className="mt-1.5 text-[11px] text-neutral-400">Verschwindet von selbst, sobald es wieder passt.</p>}
      {fehler && <p className="mt-1 text-xs text-red-600">{fehler}</p>}
    </div>
  );
}

const WT = ["So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"];
const kurz = (iso: string) => `${WT[new Date(iso + "T12:00:00Z").getUTCDay()]} ${iso.slice(8, 10)}.${iso.slice(5, 7)}.`;
const rund = (n: number) => (n < 0 ? "−" : "") + Math.round(Math.abs(n)).toLocaleString("de-DE") + " €";

/** Vorausgerechneter Kontostand: Balken je Abbuchungstag, rot sobald im Minus. */
function Zeitleiste({ termine, start }: { termine: PrognoseTag[]; start: number }) {
  const max = Math.max(Math.abs(start), ...termine.map((t) => Math.abs(t.saldo)), 1);
  return (
    <div className="mt-3 rounded-lg bg-neutral-50 p-3">
      <div className="mb-2 flex items-center justify-between text-[11px] font-medium uppercase tracking-wide text-neutral-500">
        <span>Vorschau Kontostand</span>
        <span>heute {rund(start)}</span>
      </div>
      <div className="space-y-1.5">
        {termine.map((t) => {
          const minus = t.saldo < 0;
          return (
            <div key={t.datum} className="grid grid-cols-[64px_1fr_86px] items-center gap-2 text-xs md:grid-cols-[72px_minmax(0,1.2fr)_minmax(0,1fr)_92px]">
              <span className={`font-semibold tabular-nums ${minus ? "text-red-700" : "text-neutral-700"}`}>{kurz(t.datum)}</span>
              <span className="hidden truncate text-neutral-600 md:block" title={t.posten.map((x) => `${x.label} ${rund(x.betrag)}`).join(", ")}>
                {t.posten.map((x) => `${x.label} ${x.betrag > 0 ? "+" : ""}${rund(x.betrag)}`).join(" · ")}
              </span>
              <span className="relative h-2.5 overflow-hidden rounded-full bg-neutral-200">
                <span
                  className={`absolute inset-y-0 left-0 rounded-full ${minus ? "bg-red-500" : t.saldo < 2000 ? "bg-amber-400" : "bg-emerald-400"}`}
                  style={{ width: `${Math.max(3, (Math.abs(t.saldo) / max) * 100)}%` }}
                />
              </span>
              <span className={`text-right font-semibold tabular-nums ${minus ? "text-red-700" : "text-neutral-900"}`}>{rund(t.saldo)}</span>
            </div>
          );
        })}
      </div>
      <p className="mt-2 text-[11px] text-neutral-400">Rot = Konto im Minus. Balkenlänge = Höhe des Kontostands.</p>
    </div>
  );
}
