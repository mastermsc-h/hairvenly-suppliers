"use client";

import "./hi.css";
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowUp, FileText, Loader2, Maximize2, Paperclip, RotateCcw, Square, Trash2, X } from "lucide-react";
import HiGehirn, { type HiZustand } from "./hi-gehirn";
import HiMarkdown from "./hi-markdown";
import { hiUploadZiele, hiVorschlagAusfuehren, hiVorschlagVerwerfen } from "@/lib/actions/hi";
import { createClient } from "@/lib/supabase/client";
import { mimeVon, verkleinere } from "@/lib/z-bons/browser";

/** Datei, die man Hi in den Chat zieht — wird sofort in den Eingang hochgeladen, geschickt mit der nächsten Frage. */
interface Datei {
  id: string;
  name: string;
  typ: string;
  status: "laedt" | "ok" | "fehler";
  pfad?: string;
  fehler?: string;
}
const MAX_DATEIEN = 6;

/** Etwas, das Hi eintragen möchte — gespeichert wird erst nach Klick. */
interface Vorschlag {
  id: string;
  titel: string;
  zeilen: string[];
  status?: "offen" | "laeuft" | "ok" | "fehler" | "verworfen";
  ergebnis?: string;
}

/** Ein Eintrag der sichtbaren Unterhaltung. */
interface Anzeige {
  rolle: "du" | "hi";
  text: string;
  /** Angehängte Dateien (nur Namen). */
  dateien?: string[];
  /** Nur bei Fragen im schwebenden Hi: mit welchem Bezug gefragt wurde. */
  bezug?: Bezug;
  schritte?: string[];
  fehler?: boolean;
  /** Kosten dieser Antwort in Euro. */
  kostenEur?: number;
  vorschlaege?: Vorschlag[];
}

function VorschlagKarte({ v, onAendern }: { v: Vorschlag; onAendern: (neu: Partial<Vorschlag>) => void }) {
  const status = v.status ?? "offen";
  const klick = async (ausfuehren: boolean) => {
    onAendern({ status: "laeuft" });
    try {
      const r = ausfuehren ? await hiVorschlagAusfuehren(v.id) : await hiVorschlagVerwerfen(v.id);
      onAendern({ status: !r.ok ? "fehler" : ausfuehren ? "ok" : "verworfen", ergebnis: r.text });
    } catch (e) {
      onAendern({ status: "fehler", ergebnis: e instanceof Error ? e.message : "Fehler" });
    }
  };
  return (
    <div className="hi-karte" data-status={status}>
      <div className="hi-karte-titel">{v.titel}</div>
      <ul>
        {v.zeilen.map((z, j) => (
          <li key={j}>{z}</li>
        ))}
      </ul>
      {status === "fehler" && <div className="hi-karte-ergebnis">⚠ {v.ergebnis}</div>}
      {status === "offen" || status === "laeuft" || status === "fehler" ? (
        <div className="hi-karte-knoepfe">
          <button type="button" className="hi-karte-ja" disabled={status === "laeuft"} onClick={() => klick(true)}>
            {status === "laeuft" ? "Trägt ein …" : status === "fehler" ? "Nochmal versuchen" : "Eintragen"}
          </button>
          <button type="button" className="hi-karte-nein" disabled={status === "laeuft"} onClick={() => klick(false)}>
            Abbrechen
          </button>
        </div>
      ) : (
        <div className="hi-karte-ergebnis">{status === "ok" ? "✓ " : ""}{v.ergebnis}</div>
      )}
    </div>
  );
}

// Verlauf für die API (inkl. Denk- und Werkzeugblöcke) und Anzeige — geteilt zwischen Seite und Widget
const SPEICHER_VERLAUF = "hi:verlauf";
const SPEICHER_ANZEIGE = "hi:anzeige";
const SPEICHER_MODUS = "hi:modus";
const MAX_ZEICHEN = 1_500_000;

const VORSCHLAEGE = [
  "Wie können wir unsere Schulden schneller abbauen?",
  "Was müssen wir bei der nächsten Bestellung wirklich bestellen?",
  "Welche Mitarbeiter waren dieses Jahr am häufigsten krank?",
  "Wie lief die Black Week im Vergleich zum Vorjahr?",
  "Wo verlieren wir gerade am meisten Geld?",
  "Welche Produkte werden am häufigsten retourniert und warum?",
];

type ApiMessage = { role: "user" | "assistant"; content: string | Array<{ type: string; [k: string]: unknown }> };

function lies<T>(key: string, std: T): T {
  try {
    const s = localStorage.getItem(key);
    return s ? (JSON.parse(s) as T) : std;
  } catch {
    return std;
  }
}
function schreib(key: string, wert: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(wert));
  } catch {
    /* Speicher voll oder gesperrt — Gespräch läuft trotzdem */
  }
}

/**
 * Zu langer Verlauf: ältere Fragen fallen weg. Dabei werden ALLE Denkblöcke entfernt — Denkblöcke
 * sind an den genauen Verlauf gebunden, ein gekürzter Anfang mit alten Denkblöcken würde abgelehnt.
 */
function kuerzen(verlauf: ApiMessage[]): ApiMessage[] {
  if (JSON.stringify(verlauf).length <= MAX_ZEICHEN) return verlauf;
  const fragen = verlauf.map((m, i) => (m.role === "user" && typeof m.content === "string" ? i : -1)).filter((i) => i >= 0);
  const ab = fragen.length > 4 ? fragen[fragen.length - 4] : fragen.at(-1) ?? 0;
  return verlauf.slice(ab).map((m) => (typeof m.content === "string" ? m : { ...m, content: m.content.filter((b) => b.type !== "thinking" && b.type !== "redacted_thinking") }));
}

/** Kontext der Seite, auf der Hi gerade gefragt wird (schwebendes Hi). */
export interface SeitenKontext { pfad: string; titel: string; text: string }

/** Schwebendes Hi: Frage zu dieser Seite oder allgemein zum ganzen Unternehmen. */
type Bezug = "seite" | "allgemein";
const SPEICHER_BEZUG = "hi:bezug";

/** Alle gespeicherten Hi-Gespräche dieses Browsers löschen (großes Hi, Startbildschirm, alle Seiten). */
function loescheAlleGespraeche() {
  try {
    const weg: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && (k.startsWith(SPEICHER_VERLAUF) || k.startsWith(SPEICHER_ANZEIGE) || k.startsWith(SPEICHER_BEZUG))) weg.push(k);
    }
    weg.forEach((k) => localStorage.removeItem(k));
  } catch {
    /* Speicher gesperrt — nichts zu löschen */
  }
}


export default function HiChat({
  variante = "seite",
  startFrage,
  onSchliessen,
  seitenKontext,
  sitzung,
  sitzungName,
  begruessung,
}: {
  /** Kurzer Text, den Hi bei leerem Gespräch zeigt (z. B. was die aktuelle Seite darstellt). Wird nicht gespeichert. */
  begruessung?: string;
  /** Eigene Sitzung (eigener Verlauf), z. B. je Dashboard-Seite beim schwebenden Hi. Ohne = gemeinsamer Verlauf von /hi. */
  sitzung?: string;
  /** Anzeigename der Sitzung im Kopf (z. B. „Liquidität“). */
  sitzungName?: string;
  variante?: "seite" | "widget" | "schwebe";
  /** Liefert beim Fragen die aktuelle Seite (Pfad, Titel, sichtbarer Text) mit. */
  seitenKontext?: () => SeitenKontext | null;
  /** Wird nach dem Laden des Verlaufs sofort gefragt (aus der Kugel im Startbildschirm). */
  startFrage?: string;
  /** Vollbild über dem Startbildschirm: Knopf zum Schließen. */
  onSchliessen?: () => void;
}) {
  const [anzeige, setAnzeige] = useState<Anzeige[]>([]);
  const [verlauf, setVerlauf] = useState<ApiMessage[]>([]);
  const [eingabe, setEingabe] = useState("");
  const [zustand, setZustand] = useState<HiZustand>("ruhig");
  const [impuls, setImpuls] = useState(0);
  const [gruendlich, setGruendlich] = useState(false);
  const [bezug, setBezug] = useState<Bezug>("seite");
  const [loeschMenue, setLoeschMenue] = useState(false);
  const [dateien, setDateien] = useState<Datei[]>([]);
  const [ziehen, setZiehen] = useState(false);
  const dateiFeld = useRef<HTMLInputElement>(null);
  const abbruch = useRef<AbortController | null>(null);
  const listeRef = useRef<HTMLDivElement>(null);
  const feldRef = useRef<HTMLTextAreaElement>(null);
  const widget = variante !== "seite";
  const schwebe = variante === "schwebe";
  const kVerlauf = sitzung ? `${SPEICHER_VERLAUF}:${sitzung}` : SPEICHER_VERLAUF;
  const kAnzeige = sitzung ? `${SPEICHER_ANZEIGE}:${sitzung}` : SPEICHER_ANZEIGE;
  const kBezug = `${SPEICHER_BEZUG}:${sitzung ?? "hi"}`;
  /** Schalter nur, wenn es eine Seite gibt, auf die sich Hi beziehen kann. */
  const mitBezug = !!seitenKontext;
  const lokal = mitBezug && bezug === "seite";
  const [geladen, setGeladen] = useState(false);
  const startGefragt = useRef(false);

  useEffect(() => {
    setAnzeige(lies<Anzeige[]>(kAnzeige, []));
    setVerlauf(lies<ApiMessage[]>(kVerlauf, []));
    setGruendlich(lies<boolean>(SPEICHER_MODUS, false));
    setBezug(lies<Bezug>(kBezug, "seite") === "allgemein" ? "allgemein" : "seite");
    setGeladen(true);
  }, [kAnzeige, kVerlauf, kBezug]);

  // Löschmenü schließt bei Klick daneben oder Esc
  useEffect(() => {
    if (!loeschMenue) return;
    const zu = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !(e.target as Element | null)?.closest?.(".hi-loeschen")) setLoeschMenue(false);
    };
    document.addEventListener("mousedown", zu);
    document.addEventListener("keydown", zu);
    return () => { document.removeEventListener("mousedown", zu); document.removeEventListener("keydown", zu); };
  }, [loeschMenue]);

  useEffect(() => {
    const el = listeRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [anzeige]);

  /** Dateien annehmen: Fotos verkleinern, Upload-Ziele holen, direkt in den Eingang laden. */
  const dateienHinzu = useCallback(async (liste: File[]) => {
    const passend = liste.filter((f) => /^(application\/pdf|image\/)/.test(mimeVon(f))).slice(0, MAX_DATEIEN);
    if (!passend.length) return;
    const neu: Datei[] = passend.map((f) => ({ id: crypto.randomUUID(), name: f.name, typ: mimeVon(f), status: "laedt" }));
    setDateien((d) => [...d, ...neu].slice(-MAX_DATEIEN));
    const setze = (id: string, p: Partial<Datei>) => setDateien((d) => d.map((x) => (x.id === id ? { ...x, ...p } : x)));
    try {
      const fertig = await Promise.all(passend.map((f) => verkleinere(f)));
      const z = await hiUploadZiele(fertig.map((f) => ({ name: f.name, type: mimeVon(f), size: f.size })));
      if (!z.ok) {
        neu.forEach((n) => setze(n.id, { status: "fehler", fehler: z.error }));
        return;
      }
      const sb = createClient();
      await Promise.all(
        fertig.map(async (f, k) => {
          const { error } = await sb.storage.from("hi-eingang").uploadToSignedUrl(z.ziele[k].pfad, z.ziele[k].token, f, { contentType: mimeVon(f) });
          setze(neu[k].id, error ? { status: "fehler", fehler: error.message } : { status: "ok", pfad: z.ziele[k].pfad, name: f.name, typ: mimeVon(f) });
        }),
      );
    } catch (e) {
      neu.forEach((n) => setze(n.id, { status: "fehler", fehler: e instanceof Error ? e.message : "Upload fehlgeschlagen" }));
    }
  }, []);

  const fragen = useCallback(
    async (frage: string) => {
      frage = frage.trim();
      const anh = dateien.filter((d) => d.status === "ok" && d.pfad);
      if ((!frage && !anh.length) || zustand !== "ruhig" || dateien.some((d) => d.status === "laedt")) return;
      if (!frage) frage = anh.length === 1 ? "Ordne dieses Dokument bitte zu." : "Ordne diese Dokumente bitte zu.";
      setEingabe("");
      setDateien([]);
      const basis = kuerzen(verlauf);
      const neu: Anzeige[] = [...anzeige, { rolle: "du", text: frage, ...(anh.length ? { dateien: anh.map((d) => d.name) } : {}), ...(mitBezug ? { bezug } : {}) }, { rolle: "hi", text: "", schritte: [] }];
      setAnzeige(neu);
      setZustand("denkt");
      const ctrl = new AbortController();
      abbruch.current = ctrl;
      const aendereLetzte = (f: (a: Anzeige) => Anzeige) => setAnzeige((alt) => [...alt.slice(0, -1), f(alt[alt.length - 1])]);

      try {
        const res = await fetch("/api/hi", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ verlauf: basis, frage, modus: gruendlich ? "gruendlich" : "normal", seite: seitenKontext?.() ?? undefined, ...(mitBezug ? { bezug } : {}), ...(anh.length ? { anhaenge: anh.map((d) => ({ pfad: d.pfad, name: d.name, typ: d.typ })) } : {}) }), signal: ctrl.signal });
        if (!res.ok || !res.body) throw new Error(res.status === 403 ? "Hi ist nur für Admins freigeschaltet." : `Hi ist gerade nicht erreichbar (${res.status}).`);
        // Abgelaufene Anmeldung: die Middleware leitet auf die Login-Seite um (HTML statt Antwort-Stream)
        if (!(res.headers.get("content-type") ?? "").includes("ndjson")) throw new Error("Bitte neu anmelden — die Sitzung ist abgelaufen.");
        const reader = res.body.getReader();
        const dec = new TextDecoder();
        let puffer = "";
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          puffer += dec.decode(value, { stream: true });
          const teile = puffer.split("\n");
          puffer = teile.pop() ?? "";
          for (const zeile of teile) {
            if (!zeile.trim()) continue;
            const ev = JSON.parse(zeile) as { t: string; d?: string; label?: string; verlauf?: ApiMessage[]; text?: string; eur?: number; id?: string; titel?: string; zeilen?: string[] };
            if (ev.t === "text" && ev.d) {
              setZustand("spricht");
              setImpuls((x) => x + 1);
              aendereLetzte((a) => ({ ...a, text: a.text + ev.d }));
            } else if (ev.t === "werkzeug" && ev.label) {
              setZustand("denkt");
              aendereLetzte((a) => ({ ...a, schritte: [...(a.schritte ?? []), ev.label as string], text: a.text && !a.text.endsWith("\n") ? a.text + "\n\n" : a.text }));
            } else if (ev.t === "vorschlag" && ev.id && ev.titel) {
              const v: Vorschlag = { id: ev.id, titel: ev.titel, zeilen: ev.zeilen ?? [], status: "offen" };
              aendereLetzte((a) => ({ ...a, vorschlaege: [...(a.vorschlaege ?? []), v] }));
            } else if (ev.t === "denkt") {
              setZustand("denkt");
            } else if (ev.t === "kosten" && typeof ev.eur === "number") {
              const eur = ev.eur;
              aendereLetzte((a) => ({ ...a, kostenEur: eur }));
            } else if (ev.t === "fertig" && ev.verlauf) {
              setVerlauf(ev.verlauf);
              schreib(kVerlauf, ev.verlauf);
            } else if (ev.t === "fehler") {
              aendereLetzte((a) => ({ ...a, text: a.text || (ev.text ?? "Fehler"), fehler: true }));
            }
          }
        }
      } catch (e) {
        const abgebrochen = e instanceof DOMException && e.name === "AbortError";
        aendereLetzte((a) => ({ ...a, text: a.text || (abgebrochen ? "Abgebrochen." : e instanceof Error ? e.message : "Fehler"), fehler: !abgebrochen }));
      } finally {
        abbruch.current = null;
        setZustand("ruhig");
        setAnzeige((a) => {
          schreib(kAnzeige, a);
          return a;
        });
        feldRef.current?.focus();
      }
    },
    [anzeige, verlauf, zustand, gruendlich, seitenKontext, kAnzeige, kVerlauf, bezug, mitBezug, dateien],
  );

  useEffect(() => {
    if (!geladen || !startFrage || startGefragt.current) return;
    startGefragt.current = true;
    fragen(startFrage);
  }, [geladen, startFrage, fragen]);

  useEffect(() => {
    if (!onSchliessen) return;
    const esc = (e: KeyboardEvent) => e.key === "Escape" && onSchliessen();
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [onSchliessen]);

  const neuesGespraech = () => {
    if (zustand !== "ruhig") abbruch.current?.abort();
    setAnzeige([]);
    setVerlauf([]);
    schreib(kAnzeige, []);
    schreib(kVerlauf, []);
  };
  const alleLoeschen = () => {
    setLoeschMenue(false);
    if (!window.confirm("Alle Hi-Gespräche löschen — das große Hi, den Startbildschirm und die Gespräche aller Seiten? Das lässt sich nicht rückgängig machen.")) return;
    if (zustand !== "ruhig") abbruch.current?.abort();
    loescheAlleGespraeche();
    setAnzeige([]);
    setVerlauf([]);
  };
  const bezugSetzen = (b: Bezug) => {
    setBezug(b);
    schreib(kBezug, b);
    feldRef.current?.focus();
  };

  const aendereVorschlag = useCallback((id: string, neu: Partial<Vorschlag>) => {
    setAnzeige((alt) => {
      const n = alt.map((a) => (a.vorschlaege?.some((v) => v.id === id) ? { ...a, vorschlaege: a.vorschlaege.map((v) => (v.id === id ? { ...v, ...neu } : v)) } : a));
      if (neu.status !== "laeuft") schreib(kAnzeige, n);
      return n;
    });
  }, [kAnzeige]);

  const leer = anzeige.length === 0;
  const sichtbar = variante === "widget" ? anzeige.slice(-2) : anzeige;
  const statusText = zustand === "denkt" ? "denkt nach" : zustand === "spricht" ? "antwortet" : "bereit";

  return (
    <div
      className={`hi ${widget ? "hi-widget" : "hi-seite"} ${schwebe ? "hi-schwebe" : ""} ${leer ? "hi-leer" : ""}`}
      data-zustand={zustand}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes("Files")) return;
        e.preventDefault();
        if (!ziehen) setZiehen(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setZiehen(false);
      }}
      onDrop={(e) => {
        if (!e.dataTransfer.files.length) return;
        e.preventDefault();
        setZiehen(false);
        void dateienHinzu([...e.dataTransfer.files]);
      }}
    >
      {ziehen && (
        <div className="hi-ablegen" aria-hidden>
          <Paperclip size={22} />
          <span>Loslassen — Hi liest die Dateien und ordnet sie zu</span>
          <small>Zahlungsnachweise, Rechnungen, Zoll- und Steuerbelege · PDF oder Foto</small>
        </div>
      )}
      {!widget && <div className="hi-hintergrund" aria-hidden />}
      <div className="hi-kopf">
        <div className="hi-gehirn-rahmen">
          <HiGehirn zustand={zustand} impuls={impuls} groesse={schwebe ? 52 : widget ? 84 : leer ? 300 : 120} />
        </div>
        <div className="hi-marke">
          <div className="hi-name">Hi<span className="hi-punkt">.</span></div>
          <div className="hi-unter">{sitzungName ? <span className="hi-sitzung" title="Eigenes Gespräch für diese Seite">{sitzungName}</span> : "Hairvenly Intelligence"} · <span className="hi-status">{statusText}</span></div>
        </div>
        <div className="hi-kopf-aktionen">
          {!leer && (
            <button type="button" className="hi-knopf-klein" onClick={neuesGespraech} title="Neues Gespräch">
              <RotateCcw size={14} /> {!widget && "Neu"}
            </button>
          )}
          <div className="hi-loeschen">
            <button type="button" className="hi-knopf-klein hi-loeschen-knopf" onClick={() => setLoeschMenue(!loeschMenue)} aria-expanded={loeschMenue} title="Verlauf löschen">
              <Trash2 size={14} />
            </button>
            {loeschMenue && (
              <div className="hi-loeschen-menue" role="menu">
                <button type="button" role="menuitem" disabled={leer} onClick={() => { setLoeschMenue(false); neuesGespraech(); }}>
                  {sitzungName ? `Gespräch „${sitzungName}“ löschen` : "Dieses Gespräch löschen"}
                </button>
                <button type="button" role="menuitem" className="hi-loeschen-alle" onClick={alleLoeschen}>
                  Alle Hi-Gespräche löschen
                </button>
              </div>
            )}
          </div>
          {widget && (
            <Link href="/hi" className="hi-knopf-klein" title="Im großen Fenster öffnen">
              <Maximize2 size={14} />
            </Link>
          )}
          {onSchliessen && (
            <button type="button" className="hi-knopf-klein hi-zu" onClick={onSchliessen} title="Schließen (Esc)">
              <X size={14} />
            </button>
          )}
        </div>
      </div>

      {leer && !widget && <p className="hi-begruessung">Frag mich alles über Hairvenly — Finanzen, Lager, Bestellungen, Team, Kunden, Retouren. Ich schaue in den echten Daten nach.</p>}

      <div className="hi-liste" ref={listeRef}>
        {leer && begruessung && lokal && (
          <div className="hi-antwort hi-seiten-info">
            <div className="hi-seiten-info-kopf">Diese Seite</div>
            <p>{begruessung}</p>
            <p className="hi-seiten-info-frag">Frag mich alles dazu – ich sehe, was hier gerade angezeigt wird.</p>
          </div>
        )}
        {sichtbar.map((a, i) =>
          a.rolle === "du" ? (
            <div key={i} className="hi-du">
              {a.bezug === "allgemein" && <span className="hi-du-bezug">Allgemein</span>}
              {a.text}
              {!!a.dateien?.length && (
                <span className="hi-du-dateien">
                  {a.dateien.map((n, j) => (
                    <span key={j}><FileText size={12} /> {n}</span>
                  ))}
                </span>
              )}
            </div>
          ) : (
            <div key={i} className={`hi-antwort ${a.fehler ? "hi-fehler" : ""}`}>
              {!!a.schritte?.length && (
                <div className="hi-schritte">
                  {a.schritte.map((s, j) => (
                    <div key={j} className="hi-schritt" data-aktiv={zustand !== "ruhig" && i === sichtbar.length - 1 && j === a.schritte!.length - 1}>
                      <span className="hi-schritt-punkt" /> {s}
                    </div>
                  ))}
                </div>
              )}
              {a.text ? <HiMarkdown text={a.text} /> : zustand !== "ruhig" && i === sichtbar.length - 1 ? <div className="hi-tippt"><span /><span /><span /></div> : null}
              {a.vorschlaege?.map((v) => (
                <VorschlagKarte key={v.id} v={v} onAendern={(neu) => aendereVorschlag(v.id, neu)} />
              ))}
              {typeof a.kostenEur === "number" && (
                <div className="hi-kosten" title="Kosten dieser Antwort (KI-Nutzung)">≈ {a.kostenEur.toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €</div>
              )}
            </div>
          ),
        )}
      </div>

      {leer && !schwebe && (
        <div className="hi-vorschlaege">
          {(widget ? VORSCHLAEGE.slice(0, 2) : VORSCHLAEGE).map((v) => (
            <button key={v} type="button" className="hi-vorschlag" onClick={() => fragen(v)}>{v}</button>
          ))}
        </div>
      )}

      {!widget && (
        <div className="hi-modus">
          <button
            type="button"
            className="hi-modus-knopf"
            data-an={gruendlich}
            onClick={() => { setGruendlich(!gruendlich); schreib(SPEICHER_MODUS, !gruendlich); }}
            title="Gründlich: Hi denkt tiefer nach — bessere Analysen bei schwierigen Fragen, dauert länger und kostet etwa doppelt so viel"
          >
            <span className="hi-modus-punkt" /> Gründlich nachdenken
          </button>
          {anzeige.some((a) => typeof a.kostenEur === "number") && (
            <span className="hi-kosten">
              Gespräch ≈ {anzeige.reduce((s, a) => s + (a.kostenEur ?? 0), 0).toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €
            </span>
          )}
        </div>
      )}
      {mitBezug && (
        <div className="hi-bezug" role="radiogroup" aria-label="Worauf soll sich Hi beziehen?">
          <button type="button" role="radio" aria-checked={bezug === "seite"} data-an={bezug === "seite"} onClick={() => bezugSetzen("seite")} title="Hi bleibt beim Thema dieser Seite und sieht, was hier angezeigt wird">
            Diese Seite
          </button>
          <button type="button" role="radio" aria-checked={bezug === "allgemein"} data-an={bezug === "allgemein"} onClick={() => bezugSetzen("allgemein")} title="Hi antwortet für das ganze Unternehmen, nicht nur für diese Seite">
            Allgemein
          </button>
        </div>
      )}
      {!!dateien.length && (
        <div className="hi-dateien">
          {dateien.map((d) => (
            <span key={d.id} className="hi-datei" data-status={d.status} title={d.fehler ?? d.name}>
              {d.status === "laedt" ? <Loader2 size={12} className="hi-dreht" /> : <FileText size={12} />}
              <span className="hi-datei-name">{d.name}</span>
              {d.status === "fehler" && <span className="hi-datei-fehler">{d.fehler}</span>}
              <button type="button" onClick={() => setDateien((x) => x.filter((y) => y.id !== d.id))} aria-label={`${d.name} entfernen`}><X size={12} /></button>
            </span>
          ))}
        </div>
      )}
      <form className="hi-eingabe" onSubmit={(e) => { e.preventDefault(); fragen(eingabe); }}>
        <input
          ref={dateiFeld}
          type="file"
          multiple
          accept="application/pdf,image/*"
          hidden
          onChange={(e) => {
            const f = [...(e.target.files ?? [])];
            e.target.value = "";
            void dateienHinzu(f);
          }}
        />
        <button type="button" className="hi-anhang" onClick={() => dateiFeld.current?.click()} title="Datei anhängen (oder in das Fenster ziehen / einfügen)" aria-label="Datei anhängen">
          <Paperclip size={17} />
        </button>
        <textarea
          onPaste={(e) => {
            const f = [...e.clipboardData.files];
            if (f.length) { e.preventDefault(); void dateienHinzu(f); }
          }}
          ref={feldRef}
          value={eingabe}
          rows={1}
          placeholder={lokal ? "Frag Hi zu dieser Seite …" : mitBezug ? "Frag Hi allgemein …" : widget ? "Frag Hi …" : "Frag Hi irgendetwas …"}
          onChange={(e) => setEingabe(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); fragen(eingabe); }
          }}
        />
        {zustand === "ruhig" ? (
          <button type="submit" className="hi-senden" disabled={(!eingabe.trim() && !dateien.some((d) => d.status === "ok")) || dateien.some((d) => d.status === "laedt")} aria-label="Fragen"><ArrowUp size={18} /></button>
        ) : (
          <button type="button" className="hi-senden hi-stop" onClick={() => abbruch.current?.abort()} aria-label="Stoppen"><Square size={14} /></button>
        )}
      </form>
    </div>
  );
}
