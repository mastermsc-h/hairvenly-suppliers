"use client";

// Finanzwächter als Mindmap: in der Mitte der Hauptwächter (Schild), drum herum die einzelnen Wächter,
// jeweils mit einer Kette angehängt. Kette mit der Schere trennen → Wächter wird abgehängt; über „+“
// wieder einklinken. Klick auf einen Wächter öffnet seine Details. Auswahl wird je Nutzer gespeichert.
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { Banknote, CalendarClock, ExternalLink, Landmark, Plus, Receipt, Scissors, ShieldCheck, Waves, X } from "lucide-react";
import type { WaechterId, WaechterPositionen, WaechterStand, WaechterStufe } from "@/lib/waechter";
import { waechterSpeichern } from "@/lib/actions/cockpit";
import { UstWarnKachel } from "../ust-warn-widget";
import { ZahlungsWarnKachel } from "../zahlungs-warn-widget";

type Katalog = Array<{ id: WaechterId; name: string; info: string; href: string }>;

const ICON: Record<WaechterId, React.ComponentType<{ size?: number }>> = {
  ust: Receipt, zahlungen: Banknote, konto: Landmark, liquiditaet: Waves, fristen: CalendarClock,
};
const FARBE: Record<WaechterStufe, string> = { ok: "#10b981", gelb: "#f59e0b", rot: "#ef4444", fehler: "#94a3b8" };
const RANG: Record<WaechterStufe, number> = { rot: 3, gelb: 2, fehler: 1, ok: 0 };

function useGroesse<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  // erst nach dem Ausmessen zeichnen (sonst unterscheiden sich Server- und Browser-Bild)
  const [g, setG] = useState<{ w: number; h: number } | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setG({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return { ref, w: g?.w ?? 0, h: g?.h ?? 0, bereit: !!g && g.w > 0 };
}

/** Kette als zwei übereinanderliegende gestrichelte Linien (Glieder) + leuchtender Strom bei Alarm. */
/** Verbindung: feine Linie + fließende Punkte in Statusfarbe (Richtung: zum Finanzwächter). */
function Kette({ d, stufe, reisst }: { d: string; stufe: WaechterStufe; reisst: boolean }) {
  const farbe = FARBE[stufe];
  return (
    <g className="fw-kette" data-reisst={reisst} data-stufe={stufe}>
      <path d={d} className="fw-linie" style={{ stroke: farbe }} />
      <path d={d} className="fw-punkte-fluss" style={{ stroke: farbe }} />
    </g>
  );
}

function Details({ s, katalog }: { s: WaechterStand; katalog: Katalog }) {
  const k = katalog.find((x) => x.id === s.id)!;
  return (
    <div className="fw-details-inhalt">
      {s.id === "ust" && s.ust && <UstWarnKachel stand={s.ust} />}
      {s.id === "zahlungen" && s.zahlungen && <ZahlungsWarnKachel warnungen={s.zahlungen} />}
      {s.id === "konto" && s.konto && (s.konto.length ? (
        <ul className="fw-punkte">{s.konto.map((a, i) => <li key={a.schluessel ?? i} data-stufe={a.stufe}><b>{a.titel}</b><span>{a.text}</span></li>)}</ul>
      ) : <p className="fw-ruhig">Keine Auffälligkeiten in den Kontoumsätzen.</p>)}
      {(s.id === "liquiditaet" || s.id === "fristen") && (s.punkte?.length ? (
        <ul className="fw-punkte">{s.punkte.map((p, i) => <li key={i} data-stufe={p.stufe}><b>{p.titel}</b><span>{p.text}</span></li>)}</ul>
      ) : <p className="fw-ruhig">{s.kurz}.</p>)}
      {s.stufe === "fehler" && <p className="fw-ruhig">Dieser Wächter konnte gerade nicht prüfen. Beim nächsten Laden wird es erneut versucht.</p>}
      <Link href={k.href} className="fw-link ck-kein-zug">Zur Seite <ExternalLink size={12} /></Link>
    </div>
  );
}

export default function WaechterWidget({ staende, katalog, aktivStart, positionenStart = {}, nurVorschau = false }: { staende: WaechterStand[]; katalog: Katalog; aktivStart: WaechterId[]; positionenStart?: WaechterPositionen; /** ohne Speichern (Tests) */ nurVorschau?: boolean }) {
  const { ref, w, h, bereit } = useGroesse<HTMLDivElement>();
  // frei verschobene Positionen (Anteil an Breite/Höhe); ohne Eintrag = automatische Anordnung
  const [positionen, setPositionen] = useState<WaechterPositionen>(positionenStart);
  const posRef = useRef(positionenStart); // aktueller Stand für das Speichern nach dem Loslassen
  const gezogen = useRef(false);
  const [aktiv, setAktiv] = useState<WaechterId[]>(aktivStart);
  const [reisst, setReisst] = useState<WaechterId | null>(null);
  const [neu, setNeu] = useState<WaechterId | null>(null);
  const [offen, setOffen] = useState<WaechterId | null>(null);
  const [menue, setMenue] = useState(false);
  const [, start] = useTransition();
  const stand = useMemo(() => new Map(staende.map((s) => [s.id, s])), [staende]);
  const frei = katalog.filter((k) => !aktiv.includes(k.id));

  const speichern = (liste: WaechterId[], pos?: WaechterPositionen) => { if (!nurVorschau) start(async () => { await waechterSpeichern(liste, pos); }); };

  /** Bubble ziehen: folgt dem Zeiger, Kette passt sich an; Loslassen speichert. Kurzer Klick = Details. */
  const ziehen = (id: string, e: React.PointerEvent) => {
    if (e.button !== 0) return;
    const box = ref.current?.getBoundingClientRect();
    if (!box) return;
    const sx = e.clientX, sy = e.clientY;
    gezogen.current = false;
    const bewegen = (ev: PointerEvent) => {
      if (!gezogen.current && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 4) return;
      gezogen.current = true;
      // gleiche Grenze wie beim Zeichnen → gespeicherte Position = sichtbare Position
      const p = imFenster(ev.clientX - box.left, ev.clientY - box.top, id === "haupt" ? R_HAUPT : R_KNOTEN);
      const x = p.x / box.width, y = p.y / box.height;
      setPositionen((p) => { const n = { ...p, [id]: { x, y } }; posRef.current = n; return n; });
    };
    const los = () => {
      window.removeEventListener("pointermove", bewegen);
      window.removeEventListener("pointerup", los);
      if (gezogen.current) speichern(aktiv, posRef.current);
    };
    window.addEventListener("pointermove", bewegen);
    window.addEventListener("pointerup", los);
  };
  const zuruecksetzen = () => { posRef.current = {}; setPositionen({}); speichern(aktiv, {}); };
  const trennen = (id: WaechterId) => {
    setReisst(id);
    if (offen === id) setOffen(null);
    setTimeout(() => {
      setAktiv((a) => { const n = a.filter((x) => x !== id); speichern(n, posRef.current); return n; });
      setReisst(null);
    }, 650);
  };
  const einklinken = (id: WaechterId) => {
    setMenue(false);
    setNeu(id);
    setAktiv((a) => { const n = [...a, id]; speichern(n, posRef.current); return n; });
    setTimeout(() => setNeu(null), 900);
  };

  // Gesamtzustand des Hauptwächters = schlimmster angehängter Wächter
  const angehaengt = aktiv.map((id) => stand.get(id)).filter((s): s is WaechterStand => !!s);
  const schlimmst = angehaengt.reduce<WaechterStufe>((m, s) => (RANG[s.stufe] > RANG[m] ? s.stufe : m), "ok");
  const alarme = angehaengt.filter((s) => s.stufe === "rot" || s.stufe === "gelb").length;

  // Positionen: Mitte + Ellipse; Wächter gleichmäßig verteilt, oben beginnend
  const klein = w < 620 || h < 340;
  const haupt = Math.round(Math.max(84, Math.min(128, Math.min(w, h) * 0.34)));
  // Bubbles liegen IMMER ganz im Fenster: Mittelpunkt mindestens Radius + Puls/Schatten/Hover-Zoom
  // vom Rand entfernt – auch bei gespeicherten Positionen, nachdem das Fenster kleiner wurde.
  // Ist das Fenster schmaler als eine Bubble, bleibt sie mittig.
  const R_KNOTEN = (klein ? 140 : 176) / 2 + 14;
  const R_HAUPT = haupt / 2 + 18;
  const imFenster = (x: number, y: number, r: number) => ({
    x: w <= 2 * r ? w / 2 : Math.min(w - r, Math.max(r, x)),
    y: h <= 2 * r ? h / 2 : Math.min(h - r, Math.max(r, y)),
  });
  const ph = positionen.haupt;
  const { x: cx, y: cy } = imFenster(ph ? ph.x * w : w / 2, ph ? ph.y * h : h / 2, R_HAUPT);
  const rx = Math.max(60, Math.min(w * 0.36, w / 2 - R_KNOTEN));
  const n = Math.max(aktiv.length, 1);
  // Standard-Anordnung wie eine Mindmap: Karten abwechselnd rechts und links vom Hauptwächter,
  // je Seite gleichmäßig übereinander (keine Karte über/unter der Mitte → nichts überdeckt sich)
  const pos = (i: number) => {
    const eigen = positionen[aktiv[i]];
    if (eigen) return imFenster(eigen.x * w, eigen.y * h, R_KNOTEN);
    const rechts = i % 2 === 0;
    const proSeite = rechts ? Math.ceil(n / 2) : Math.floor(n / 2);
    const k = Math.floor(i / 2);
    const y = proSeite <= 1 ? h / 2 : R_KNOTEN + (k * (h - 2 * R_KNOTEN)) / (proSeite - 1);
    return imFenster(w / 2 + (rechts ? 1 : -1) * rx, y, R_KNOTEN);
  };
  const pfad = (p: { x: number; y: number }, i: number) => {
    const mx = (cx + p.x) / 2, my = (cy + p.y) / 2;
    const dx = p.x - cx, dy = p.y - cy, len = Math.hypot(dx, dy) || 1;
    const bogen = (i % 2 ? 1 : -1) * Math.min(28, len * 0.18);
    return { d: `M${cx},${cy} Q${mx - (dy / len) * bogen},${my + (dx / len) * bogen} ${p.x},${p.y}`, mitte: { x: mx - (dy / len) * bogen * 0.5, y: my + (dx / len) * bogen * 0.5 } };
  };

  return (
    <div className="fw" ref={ref} data-klein={klein} style={{ ["--fw-haupt" as string]: `${haupt}px` }}>
      {bereit && <>
      <svg className="fw-svg" width={w} height={h} aria-hidden>
        {aktiv.map((id, i) => {
          const s = stand.get(id);
          const { d } = pfad(pos(i), i);
          return <Kette key={id} d={d} stufe={s?.stufe ?? "fehler"} reisst={reisst === id} />;
        })}
      </svg>

      {/* Scheren an den Ketten */}
      {aktiv.map((id, i) => {
        const { mitte } = pfad(pos(i), i);
        const k = katalog.find((x) => x.id === id);
        return (
          <button key={`s-${id}`} type="button" className="fw-schere ck-kein-zug" style={{ left: mitte.x, top: mitte.y }} onClick={() => trennen(id)} title={`${k?.name ?? id} abhängen`} aria-label={`${k?.name ?? id} abhängen`}>
            <Scissors size={12} />
          </button>
        );
      })}

      {/* Hauptwächter */}
      <div className="fw-haupt ck-kein-zug" data-stufe={schlimmst} style={{ left: cx, top: cy }} onPointerDown={(e) => ziehen("haupt", e)} title="Ziehen zum Verschieben">
        <span className="fw-haupt-ring" aria-hidden />
        <ShieldCheck size={30} />
        <b>Finanzwächter</b>
        <small>{angehaengt.length ? (alarme ? `${alarme} von ${angehaengt.length} schlagen an` : `alle ${angehaengt.length} ruhig`) : "keine Wächter angehängt"}</small>
      </div>

      {/* einzelne Wächter */}
      {aktiv.map((id, i) => {
        const p = pos(i);
        const s = stand.get(id);
        const k = katalog.find((x) => x.id === id)!;
        const Icon = ICON[id];
        const st = s?.stufe ?? "fehler";
        return (
          <button
            key={id} type="button" className="fw-knoten ck-kein-zug" data-stufe={st} data-reisst={reisst === id} data-neu={neu === id} data-offen={offen === id}
            style={{ left: p.x, top: p.y, ["--fw-farbe" as string]: FARBE[st] }}
            onPointerDown={(e) => ziehen(id, e)}
            onClick={() => { if (gezogen.current) { gezogen.current = false; return; } setOffen(offen === id ? null : id); }}
            title={`${k.info} · ziehen zum Verschieben`}
          >
            <span className="fw-karte-kopf">
              <span className="fw-knoten-kreis"><Icon size={16} /></span>
              <span className="fw-knoten-name">{k.name}</span>
              {s && s.anzahl > 0 && <em className="fw-zahl">{s.anzahl}</em>}
            </span>
            <span className="fw-knoten-kurz">{s?.kurz ?? "…"}</span>
            {!!s?.zeilen.length && (
              <span className="fw-zeilen">
                {s.zeilen.slice(0, klein ? 2 : 3).map((z, j) => (
                  <span key={j} className="fw-zeile" data-stufe={z.stufe} title={`${z.label}: ${z.wert}`}><i /><span className="fw-zeile-l">{z.label}</span><b>{z.wert}</b></span>
                ))}
              </span>
            )}
          </button>
        );
      })}

      </>}

      {/* Wächter hinzufügen */}
      {(frei.length > 0 || Object.keys(positionen).length > 0) && (
        <div className="fw-plus-ecke ck-kein-zug">
          {Object.keys(positionen).length > 0 && <button type="button" className="fw-plus fw-plus-leise" onClick={zuruecksetzen} title="Automatisch anordnen">Anordnen</button>}
          <button type="button" className="fw-plus" onClick={() => setMenue(!menue)} aria-expanded={menue} title="Wächter anhängen"><Plus size={16} /> Wächter</button>
          {menue && (
            <div className="fw-menue" role="menu">
              {frei.map((k) => {
                const s = stand.get(k.id);
                return (
                  <button key={k.id} type="button" role="menuitem" onClick={() => einklinken(k.id)}>
                    <i style={{ background: FARBE[s?.stufe ?? "fehler"] }} />
                    <span><b>{k.name}</b><small>{k.info}</small></span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Details des gewählten Wächters */}
      {offen && stand.get(offen) && (
        <aside className="fw-details ck-kein-zug" role="dialog" aria-label="Wächter-Details">
          <div className="fw-details-kopf">
            <b>{katalog.find((x) => x.id === offen)?.name}</b>
            <button type="button" onClick={() => setOffen(null)} aria-label="Schließen"><X size={14} /></button>
          </div>
          <Details s={stand.get(offen)!} katalog={katalog} />
        </aside>
      )}
    </div>
  );
}
