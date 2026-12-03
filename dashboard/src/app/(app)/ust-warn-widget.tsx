"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { Check, ChevronDown, Copy, Loader2, Landmark, Store, Ship, FileWarning, CalendarClock } from "lucide-react";
import type { UstWarnArt, UstWarnStand, UstWarnung } from "@/lib/steuer/ust-pruefung";
import { ustWarnungQuittieren } from "@/lib/actions/zahlungs-warnungen";
import Affe from "./affe";
import "./ust-warn.css";

const fmt = (n: number) => `${Math.round(n).toLocaleString("de-DE")} €`;
const fmt2 = (n: number) => `${n.toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
const fmtDatum = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}.${iso.slice(0, 4)}`;

const ART: Record<UstWarnArt, { label: string; icon: React.ComponentType<{ size?: number; className?: string }>; farbe: string }> = {
  salon_fehlt: { label: "Nicht gemeldet", icon: Store, farbe: "ust-k-rot" },
  eust_fehlt: { label: "Geld zurück", icon: Ship, farbe: "ust-k-gruen" },
  nachmeldung: { label: "Nachmeldung", icon: FileWarning, farbe: "ust-k-rot" },
  naechste_va: { label: "Nicht vergessen", icon: CalendarClock, farbe: "ust-k-gelb" },
};

/** Zahl hochzählen lassen (einmal beim Einblenden). */
function useHochzaehlen(ziel: number, ms = 1100) {
  const [wert, setWert] = useState(0);
  const start = useRef<number | null>(null);
  useEffect(() => {
    let raf = 0;
    start.current = null;
    const schritt = (t: number) => {
      if (start.current === null) start.current = t;
      const p = Math.min(1, (t - start.current) / ms);
      setWert(ziel * (1 - Math.pow(1 - p, 3)));
      if (p < 1) raf = requestAnimationFrame(schritt);
    };
    raf = requestAnimationFrame(schritt);
    return () => cancelAnimationFrame(raf);
  }, [ziel, ms]);
  return wert;
}

/** Geld-Waage: rote Nachzahlung gegen grüne Erstattung, darunter „unterm Strich". */
function GeldWaage({ nachzahlung, erstattung, netto, klein = false }: { nachzahlung: number; erstattung: number; netto: number; klein?: boolean }) {
  const [da, setDa] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setDa(true), 60);
    return () => clearTimeout(t);
  }, []);
  const gesamt = nachzahlung + erstattung || 1;
  const n = useHochzaehlen(Math.abs(netto));
  return (
    <div className="min-w-0">
      <div className={`flex w-full overflow-hidden rounded-full bg-white/70 ring-1 ring-black/5 ${klein ? "h-2.5" : "h-4"}`}>
        {nachzahlung > 0 && (
          <div className="ust-balken ust-balken-rot h-full" style={{ width: da ? `${(nachzahlung / gesamt) * 100}%` : "0%" }} title={`Nachzahlung ${fmt2(nachzahlung)}`} />
        )}
        {erstattung > 0 && (
          <div className="ust-balken ust-balken-gruen h-full" style={{ width: da ? `${(erstattung / gesamt) * 100}%` : "0%", transitionDelay: "0.35s" }} title={`Erstattung ${fmt2(erstattung)}`} />
        )}
      </div>
      <div className={`mt-1.5 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 ${klein ? "text-[11px]" : "text-xs"}`}>
        <span className="font-medium text-red-700">▲ Nachzahlung {fmt(nachzahlung)}</span>
        {erstattung > 0 && <span className="font-medium text-emerald-700">▼ zurück {fmt(erstattung)}</span>}
        <span className={`font-semibold ${netto >= 0 ? "text-red-900" : "text-emerald-800"}`}>
          unterm Strich <span className={`tabular-nums ${klein ? "text-sm" : "text-base"}`}>{fmt(n)}</span> {netto >= 0 ? "zu zahlen" : "zurück"}
        </span>
      </div>
    </div>
  );
}

function WarnKarte({ w, onErledigt }: { w: UstWarnung; onErledigt: () => void }) {
  const [auf, setAuf] = useState(false);
  const [kopiert, setKopiert] = useState(false);
  const [fehler, setFehler] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const a = ART[w.art];
  const Icon = a.icon;

  const kopieren = async () => {
    try {
      await navigator.clipboard.writeText(w.nachricht);
      setKopiert(true);
      setTimeout(() => setKopiert(false), 2200);
    } catch {
      setFehler("Kopieren nicht möglich — Text bitte markieren und von Hand kopieren.");
    }
  };
  const abhaken = () =>
    start(async () => {
      setFehler(null);
      const r = await ustWarnungQuittieren(w.schluessel);
      if (r.ok) onErledigt();
      else setFehler(r.error);
    });

  return (
    <div className={`ust-karte zw-einblenden ${a.farbe} ${auf ? "ust-karte-auf" : ""}`}>
      <button type="button" onClick={() => setAuf((x) => !x)} className="flex w-full items-start gap-3 text-left" aria-expanded={auf}>
        <span className="ust-karte-icon"><Icon size={18} /></span>
        <span className="min-w-0 flex-1">
          <span className="ust-karte-label">{a.label}</span>
          <span className="block text-sm font-semibold leading-snug text-neutral-900">{w.titel}</span>
          <span className="mt-0.5 block text-xs text-neutral-500">
            {w.faellig ? `fällig ca. ${fmtDatum(w.faellig)}` : "Termin offen"}
            {w.betrag !== 0 && w.schaetzung ? " · Betrag geschätzt" : ""}
          </span>
        </span>
        {w.betrag !== 0 && (
          <span className={`shrink-0 text-right text-base font-bold tabular-nums ${w.betrag > 0 ? "text-red-700" : "text-emerald-700"}`}>
            {w.betrag > 0 ? "−" : "+"}{fmt(Math.abs(w.betrag))}
            <span className="block text-[10px] font-medium uppercase tracking-wide opacity-70">{w.betrag > 0 ? "zahlen" : "zurück"}</span>
          </span>
        )}
        <ChevronDown size={16} className={`mt-1 shrink-0 text-neutral-400 transition-transform ${auf ? "rotate-180" : ""}`} />
      </button>
      {auf && (
        <div className="mt-3 space-y-3 border-t border-black/5 pt-3 text-sm">
          <p className="text-neutral-700">{w.text}</p>
          {w.details.length > 0 && (
            <ul className="space-y-0.5 rounded-lg bg-neutral-50 px-3 py-2 text-xs text-neutral-600">
              {w.details.map((d, i) => <li key={i}>{d}</li>)}
            </ul>
          )}
          <ol className="list-decimal space-y-1 pl-5 text-xs text-neutral-700">
            {w.schritte.map((s, i) => <li key={i}>{s}</li>)}
          </ol>
          <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={kopieren} className="inline-flex items-center gap-1.5 rounded-lg bg-neutral-900 px-3 py-1.5 text-xs font-medium text-white">
              {kopiert ? <Check size={14} /> : <Copy size={14} />} {kopiert ? "Kopiert" : "Text für den Steuerberater kopieren"}
            </button>
            {w.abhakbar ? (
              <button type="button" onClick={abhaken} disabled={pending} className="inline-flex items-center gap-1.5 rounded-lg border border-neutral-300 bg-white px-3 py-1.5 text-xs font-medium text-neutral-800 disabled:opacity-60">
                {pending ? <Loader2 size={14} className="animate-spin" /> : <Check size={14} />} Steuerberater informiert
              </button>
            ) : (
              <Link href="/finances/prepayments" className="text-xs font-medium text-neutral-600 underline underline-offset-2 hover:text-neutral-900">
                Zu den Vorauszahlungen (Ist eintragen)
              </Link>
            )}
          </div>
          <details className="text-xs text-neutral-500">
            <summary className="cursor-pointer select-none">Text ansehen</summary>
            <pre className="mt-1 whitespace-pre-wrap rounded-lg bg-neutral-50 p-2 font-sans text-neutral-700">{w.nachricht}</pre>
          </details>
          {fehler && <p className="text-xs text-red-600">{fehler}</p>}
        </div>
      )}
    </div>
  );
}

/**
 * USt-Wächter als breites Banner (Finanzseiten, Startseite). kompakt = eine schmale Zeile, die sich per
 * Klick zum vollen Banner aufklappt.
 */
export default function UstWarnWidget({ stand, kompakt = false }: { stand: UstWarnStand; kompakt?: boolean }) {
  const [erledigt, setErledigt] = useState<Set<string>>(new Set());
  const [offen, setOffen] = useState(!kompakt);
  const sichtbar = stand.offen.filter((w) => !erledigt.has(w.schluessel));
  if (!sichtbar.length) return null;
  const geld = sichtbar.filter((w) => w.betrag !== 0);
  const nachzahlung = geld.filter((w) => w.betrag > 0).reduce((s, w) => s + w.betrag, 0);
  const erstattung = -geld.filter((w) => w.betrag < 0).reduce((s, w) => s + w.betrag, 0);
  const netto = nachzahlung - erstattung;

  if (!offen) {
    return (
      <button type="button" onClick={() => setOffen(true)} className="ust-rand block w-full rounded-2xl p-[1.5px] text-left">
        <span className="flex items-center gap-3 rounded-[14px] bg-gradient-to-r from-violet-50 via-white to-red-50 px-3 py-1.5">
          <Affe stimmung="schock" groesse={36} className="-my-1" />
          <span className="min-w-0 flex-1 truncate text-sm">
            <b className="text-violet-950">USt-Wächter:</b>{" "}
            <span className="text-neutral-700">{sichtbar.map((w) => w.titel.replace(/\s*\(.*\)$/, "")).join(" · ")}</span>
          </span>
          {geld.length > 0 && (
            <span className={`shrink-0 rounded-full px-2 py-0.5 text-xs font-semibold text-white ${netto >= 0 ? "bg-red-600" : "bg-emerald-600"}`}>
              {netto >= 0 ? "−" : "+"}{fmt(Math.abs(netto))}
            </span>
          )}
          <span className="shrink-0 text-xs font-medium text-violet-800">Anzeigen</span>
          <ChevronDown size={16} className="shrink-0 text-violet-800" />
        </span>
      </button>
    );
  }

  return (
    <div className="ust-rand zw-glow rounded-2xl p-[2px]">
      <div className="ust-flaeche relative overflow-hidden rounded-[14px] p-4 md:p-5">
        <div className="flex flex-col gap-4 md:flex-row md:items-center">
          <div className="flex items-center gap-3 md:w-[44%] md:shrink-0">
            <span className="ust-affe-buehne">
              <Affe stimmung="schock" groesse={78} />
            </span>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-[0.14em] text-violet-700">
                <Landmark size={12} /> USt-Wächter
              </div>
              <div className="text-lg font-bold leading-tight text-neutral-900 md:text-xl">
                {geld.length ? "Fehler in den Umsatzsteuer-Voranmeldungen" : "Nächste Voranmeldung im Blick behalten"}
              </div>
              <div className="mt-0.5 text-xs text-neutral-600">
                {sichtbar.length} {sichtbar.length === 1 ? "Punkt" : "Punkte"} · erledigt sich, sobald bei den Vorauszahlungen das Ist steht
              </div>
            </div>
          </div>
          {geld.length > 0 && (
            <div className="min-w-0 flex-1">
              <GeldWaage nachzahlung={nachzahlung} erstattung={erstattung} netto={netto} />
            </div>
          )}
          {kompakt && (
            <button type="button" onClick={() => setOffen(false)} className="absolute right-3 top-3 text-xs font-medium text-neutral-500 hover:text-neutral-900">
              Einklappen
            </button>
          )}
        </div>
        <div className="mt-4 grid gap-2.5 md:grid-cols-2 xl:grid-cols-3">
          {sichtbar.map((w) => (
            <WarnKarte key={w.schluessel} w={w} onErledigt={() => setErledigt((s) => new Set(s).add(w.schluessel))} />
          ))}
        </div>
      </div>
    </div>
  );
}

/** Kachel fürs Cockpit (/start): Kopfzeile mit Affe + Waage, darunter die Punkte. */
export function UstWarnKachel({ stand }: { stand: UstWarnStand }) {
  const [erledigt, setErledigt] = useState<Set<string>>(new Set());
  const sichtbar = stand.offen.filter((w) => !erledigt.has(w.schluessel));
  if (!sichtbar.length) {
    return (
      <div style={{ display: "flex", alignItems: "center", gap: 10, height: "100%", justifyContent: "center" }}>
        <Affe groesse={44} stimmung="froh" />
        <span className="ck-dim" style={{ fontSize: 13 }}>Umsatzsteuer: keine offenen Fehler bei den Voranmeldungen.</span>
      </div>
    );
  }
  const geld = sichtbar.filter((w) => w.betrag !== 0);
  const nachzahlung = geld.filter((w) => w.betrag > 0).reduce((s, w) => s + w.betrag, 0);
  const erstattung = -geld.filter((w) => w.betrag < 0).reduce((s, w) => s + w.betrag, 0);
  return (
    <div style={{ display: "grid", gap: 10 }}>
      <div className="ust-flaeche" style={{ display: "flex", alignItems: "center", gap: 12, borderRadius: 14, padding: "8px 12px" }}>
        <Affe stimmung="schock" groesse={58} />
        <div style={{ minWidth: 0, flex: 1 }}>
          <div style={{ fontSize: 13.5, fontWeight: 700, color: "#171717" }}>
            {geld.length ? "Fehler in den USt-Voranmeldungen" : "Nächste Voranmeldung"}
          </div>
          {geld.length > 0 && <GeldWaage nachzahlung={nachzahlung} erstattung={erstattung} netto={nachzahlung - erstattung} klein />}
        </div>
      </div>
      <div className="ck-kein-zug" style={{ display: "grid", gap: 8 }}>
        {sichtbar.map((w) => (
          <WarnKarte key={w.schluessel} w={w} onErledigt={() => setErledigt((s) => new Set(s).add(w.schluessel))} />
        ))}
      </div>
    </div>
  );
}
