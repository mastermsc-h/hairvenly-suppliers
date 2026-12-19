"use client";

// Steuerkasse: Was geht wann ans Finanzamt, und was bleibt danach auf dem Konto?
// Oben ein „Konto-Streifen“ (heutiger Kontostand, davon für Steuern gebunden), darunter die
// Termine als Abreißkalender-Blätter mit Countdown und Kontostand vorher → nachher.
import { useState } from "react";
import Link from "next/link";
import { ArrowRight, ChevronDown, RotateCw } from "lucide-react";
import type { SteuerArt, SteuerKasseDaten } from "@/lib/cockpit/typen";
import { Zahl, eur, kurzEur } from "./bausteine";

const ART: Record<SteuerArt, { name: string; farbe: string }> = {
  ust: { name: "Umsatzsteuer", farbe: "#7c5cff" },
  lst: { name: "Lohnsteuer", farbe: "#0ea5e9" },
  est: { name: "Einkommensteuer", farbe: "#f59e0b" },
  gewst: { name: "Gewerbesteuer", farbe: "#ec4899" },
};
const MON = ["Jan", "Feb", "März", "April", "Mai", "Juni", "Juli", "Aug", "Sep", "Okt", "Nov", "Dez"];
const WT = ["So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"];

function countdown(t: SteuerKasseDaten["termine"][number]) {
  if (t.ueberfaellig) return "überfällig";
  if (t.tageBis === 0) return "heute";
  if (t.tageBis === 1) return "morgen";
  return `in ${t.tageBis} Tagen`;
}

const tm = (iso: string) => `${Number(iso.slice(8, 10))}.${Number(iso.slice(5, 7))}.`;

/** Einkommen- und Gewerbesteuer im ganzen Jahr: je Quartal bezahlt (Häkchen) oder offen. */
const MON_LANG = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];

/** Hochrechnung aus dem Gewinn: was ESt/GewSt fürs Jahr kosten und was nach den Vorauszahlungen noch kommt. */
function Prognose({ p, jahr }: { p: NonNullable<SteuerKasseDaten["jahr"]["prognose"]>; jahr: number }) {
  const zeilen = [
    { name: "Einkommensteuer inkl. Soli", farbe: ART.est.farbe, steuer: p.est, vz: p.vzEst, nach: p.nachEst },
    { name: "Gewerbesteuer", farbe: ART.gewst.farbe, steuer: p.gewst, vz: p.vzGewst, nach: p.nachGewst },
  ];
  const gesamt = p.nachEst + p.nachGewst;
  const bis = MON_LANG[Number(p.bisMonat.slice(5, 7)) - 1];
  return (
    <div className="sk-prognose">
      <div className="sk-prognose-gewinn">
        <span>Gewinn Januar–{bis}: <b>{eur(p.gewinnBisher)}</b></span>
        <span>→ aufs Jahr hochgerechnet <b>{eur(p.gewinnJahr)}</b>{p.vorjahr ? <span className="opacity-70"> ({p.vorjahr})</span> : null}</span>
      </div>
      <div className="sk-prognose-tabelle" role="table">
        <div className="sk-prognose-zeile sk-prognose-th" role="row"><span /><span>Steuer laut Gewinn</span><span>− Vorauszahlungen</span><span>= {jahr} noch</span></div>
        {zeilen.map((z) => (
          <div key={z.name} className="sk-prognose-zeile" role="row" style={{ ["--sk-farbe" as string]: z.farbe }}>
            <span className="sk-prognose-name"><i />{z.name}</span>
            <span>{eur(z.steuer)}</span>
            <span>{eur(z.vz)}</span>
            <b data-plus={z.nach > 0}>{z.nach > 0 ? `≈ ${eur(z.nach)}` : `≈ ${eur(-z.nach)} zurück`}</b>
          </div>
        ))}
      </div>
      <div className="sk-prognose-ergebnis" data-plus={gesamt > 0}>
        <span>{gesamt > 0 ? `Voraussichtliche Nachzahlung für ${jahr}` : `Voraussichtliche Erstattung für ${jahr}`}</span>
        <b>≈ {eur(Math.abs(gesamt))}</b>
      </div>
      <div className="sk-prognose-fuss">Wie in der Finanzübersicht: Gewinn aus Einnahmen und Ausgaben, ESt nach Grundtarif, GewSt mit Hebesatz und Freibetrag. Fällig wird das mit dem Steuerbescheid, meist im Folgejahr.</div>
    </div>
  );
}

function JahrBlock({ j }: { j: SteuerKasseDaten["jahr"] }) {
  if (!j.arten.length && !j.prognose) return null;
  const nach = j.prognose ? j.prognose.nachEst + j.prognose.nachGewst : null;
  return (
    <details className="sk-jahr" aria-label={`Einkommen- und Gewerbesteuer ${j.jahr}`}>
      <summary className="sk-jahr-kopf">
        <span className="sk-jahr-titel"><ChevronDown size={15} className="sk-pfeil" /> {j.jahr} · Einkommen- &amp; Gewerbesteuer</span>
        <span className="sk-jahr-summen">
          <span>bezahlt <b className="sk-gruen-b">{eur(j.bezahlt)}</b></span>
          <span>offen <b className={j.offen > 0 ? "sk-offen-b" : ""}>{eur(j.offen)}</b></span>
          {nach != null && <span>{nach > 0 ? "Nachzahlung" : "Erstattung"} <b className={nach > 0 ? "sk-offen-b" : "sk-gruen-b"}>≈ {eur(Math.abs(nach))}</b></span>}
        </span>
      </summary>
      {j.prognose && <Prognose p={j.prognose} jahr={j.jahr} />}
      <div className="sk-jahr-unter">Vorauszahlungen je Quartal</div>
      {j.arten.map((a) => {
        const summe = a.bezahlt + a.offen;
        return (
          <div key={a.art} className="sk-jahr-zeile" style={{ ["--sk-farbe" as string]: ART[a.art].farbe }}>
            <div className="sk-jahr-name">
              <i />
              <span>{ART[a.art].name}<small>{eur(a.bezahlt)} von {eur(summe)} bezahlt</small></span>
            </div>
            <div className="sk-quartale">
              {a.posten.map((p, k) => (
                <div key={k} className="sk-q" data-bezahlt={p.bezahlt} title={p.bezahlt ? `Bezahlt am ${p.bezahltAm ? tm(p.bezahltAm) : "–"}` : p.faellig ? `Fällig am ${tm(p.faellig)}` : "Offen"}>
                  <span className="sk-q-name">{p.zeitraum}</span>
                  <b>{!p.bezahlt && p.geschaetzt ? "≈ " : ""}{eur(p.betrag)}</b>
                  <small>{p.bezahlt ? <>✓ {p.bezahltAm ? tm(p.bezahltAm) : "bezahlt"}</> : p.faellig ? `fällig ${tm(p.faellig)}` : "offen"}</small>
                </div>
              ))}
            </div>
            <div className="sk-jahr-offen" data-null={a.offen <= 0}>
              {a.offen > 0 ? <><small>offen</small>{eur(a.offen)}</> : <><small>Jahr</small>erledigt ✓</>}
            </div>
          </div>
        );
      })}
    </details>
  );
}

/** Rückseite eines Kalenderblatts: wie jede Zahl zustande kommt. */
function Rueckseite({ t }: { t: SteuerKasseDaten["termine"][number] }) {
  return (
    <div className="sk-rechnung">
      <div className="sk-rechnung-titel">So kommt die Zahl zustande</div>
      {t.posten.map((p, k) => (
        <div key={k} className="sk-rechnung-block" style={{ ["--sk-farbe" as string]: p.betrag < 0 ? "#10b981" : ART[p.art].farbe }}>
          <div className="sk-rechnung-kopf">{p.titel} <small>{p.zeitraum}</small></div>
          {p.rechnung.map((z, j) => (
            <div key={j} className="sk-rechnung-zeile">
              <span>{z.text}</span>
              <b>{j > 0 ? (z.betrag < 0 ? "− " : "+ ") : z.betrag < 0 ? "− " : ""}{eur(Math.abs(z.betrag))}</b>
            </div>
          ))}
          <div className="sk-rechnung-zeile sk-rechnung-summe">
            <span>{p.betrag < 0 ? "= Erstattung" : "= ans Finanzamt"}</span>
            <b>{p.geschaetzt ? "≈ " : ""}{eur(Math.abs(p.betrag))}</b>
          </div>
        </div>
      ))}
      <div className="sk-rechnung-block sk-rechnung-konto">
        <div className="sk-rechnung-zeile"><span>Konto am Vortag (Vorschau)</span><b>{eur(t.kontoVorher)}</b></div>
        <div className="sk-rechnung-zeile"><span>{t.summe < 0 ? "+ Erstattung" : "− Steuern an diesem Tag"}</span><b>{eur(Math.abs(t.summe))}</b></div>
        <div className="sk-rechnung-zeile sk-rechnung-summe"><span>= danach</span><b>{eur(t.kontoNachher)}</b></div>
      </div>
    </div>
  );
}

export default function SteuerKasseWidget({ d }: { d: SteuerKasseDaten }) {
  const [gedreht, setGedreht] = useState<string[]>([]);
  const drehen = (datum: string) => setGedreht((g) => (g.includes(datum) ? g.filter((x) => x !== datum) : [...g, datum]));
  if (!d.termine.length) {
    return (
      <div className="sk">
        <div className="sk-leer">In den nächsten {d.tageHorizont} Tagen ist keine Zahlung ans Finanzamt geplant.</div>
        <JahrBlock j={d.jahr} />
      </div>
    );
  }
  const naechster = d.termine.find((t) => t.summe > 0) ?? d.termine[0];
  const frei = d.konto - d.zahlungen;
  const skala = Math.max(d.konto, d.zahlungen, 1);
  const zuWenig = d.zahlungen > d.konto;
  return (
    <div className="sk">
      <div className="sk-kopf">
        <div>
          <div className="ck-etikett">Ans Finanzamt · nächste {d.tageHorizont} Tage</div>
          <div className="sk-gross"><Zahl wert={d.zahlungen} format="eur" /></div>
          {d.erstattungen > 0 && <div className="sk-erst">+ {eur(d.erstattungen)} Erstattung erwartet</div>}
        </div>
        <div className="sk-naechst" data-ampel={naechster.ueberfaellig ? "alarm" : naechster.tageBis <= 7 ? "warn" : "ok"}>
          <div className="ck-etikett">Nächster Termin</div>
          <div className="sk-naechst-zahl">{eur(naechster.summe)}</div>
          <div className="sk-naechst-wann">{Number(naechster.datum.slice(8, 10))}. {MON[Number(naechster.datum.slice(5, 7)) - 1]} · {countdown(naechster)}</div>
        </div>
      </div>

      {/* Konto-Streifen: wie viel vom heutigen Kontostand für Steuern gebunden ist */}
      <div className="sk-streifen-rahmen">
        <div className="sk-streifen-text">
          <span>Konto heute <b>{eur(d.konto)}</b></span>
          <span className={zuWenig ? "sk-rot" : "sk-gruen"}>{zuWenig ? `Es fehlen ${eur(-frei)} für alle Steuern` : <>Heute minus alle Steuern <b>{eur(frei)}</b></>}</span>
        </div>
        <div className="sk-streifen" role="img" aria-label={`Konto ${eur(d.konto)}, davon Steuern ${eur(d.zahlungen)}`}>
          {d.jeArt.map((a, i) => (
            <span key={a.art} className="sk-teil" style={{ width: `${(a.betrag / skala) * 100}%`, background: ART[a.art].farbe, animationDelay: `${i * 0.12}s` }} title={`${ART[a.art].name}: ${eur(a.betrag)}`} />
          ))}
          {!zuWenig && <span className="sk-teil sk-frei" style={{ width: `${(frei / skala) * 100}%` }} title={`Frei: ${eur(frei)}`} />}
          {zuWenig && <span className="sk-kontolinie" style={{ left: `${(d.konto / skala) * 100}%` }} />}
        </div>
        <div className="sk-legende">
          {d.jeArt.map((a) => (
            <span key={a.art}><i style={{ background: ART[a.art].farbe }} />{ART[a.art].name} <b>{kurzEur(a.betrag)}</b></span>
          ))}
        </div>
      </div>

      {/* Abreißkalender */}
      <div className="sk-blaetter">
        {d.termine.map((t, i) => {
          const dt = new Date(`${t.datum}T12:00:00Z`);
          const ampel = t.kontoNachher < 0 ? "alarm" : t.kontoNachher < d.puffer ? "warn" : "ok";
          const kopf = t.summe < 0 ? "#10b981" : ART[t.posten[0].art].farbe;
          const hoch = Math.max(t.kontoVorher, t.kontoNachher, 1);
          return (
            <article
              key={t.datum} className="sk-blatt" data-erst={t === naechster} data-ampel={ampel} data-gedreht={gedreht.includes(t.datum)}
              style={{ ["--sk-kopf" as string]: kopf, ["--sk-i" as string]: i }}
              role="button" tabIndex={0} aria-pressed={gedreht.includes(t.datum)}
              aria-label={`${t.datum}: ${gedreht.includes(t.datum) ? "Vorderseite zeigen" : "Rechnung zeigen"}`}
              onClick={() => drehen(t.datum)}
              onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); drehen(t.datum); } }}
            >
             <div className="sk-dreh">
              <div className="sk-seite sk-vorne">
              <div className="sk-ringe" aria-hidden><i /><i /></div>
              <header className="sk-blatt-kopf">
                <span>{MON[dt.getUTCMonth()]}</span>
                <span>{WT[dt.getUTCDay()]}</span>
              </header>
              <div className="sk-tag">{dt.getUTCDate()}</div>
              <div className="sk-countdown" data-ueber={t.ueberfaellig}>{countdown(t)}</div>
              <ul className="sk-posten">
                {t.posten.map((p, k) => (
                  <li key={k} data-erst={p.betrag < 0}>
                    <i style={{ background: p.betrag < 0 ? "#10b981" : ART[p.art].farbe }} />
                    <span className="sk-posten-name">{p.titel}<small>{p.zeitraum}</small></span>
                    <b>{p.geschaetzt ? "≈ " : ""}{p.betrag < 0 ? "+" : ""}{eur(Math.abs(p.betrag))}</b>
                  </li>
                ))}
              </ul>
              <div className="sk-konto" title="Kontostand am Vortag laut Liquiditätsvorschau, danach minus diese Steuer">
                <div className="sk-saeulen" aria-hidden>
                  <span style={{ height: `${Math.max(4, (Math.max(0, t.kontoVorher) / hoch) * 100)}%` }} />
                  <span data-ampel={ampel} style={{ height: `${Math.max(4, (Math.max(0, t.kontoNachher) / hoch) * 100)}%` }} />
                </div>
                <div>
                  <div className="sk-konto-zeile">vorher <b>{kurzEur(t.kontoVorher)}</b></div>
                  <div className="sk-konto-zeile" data-ampel={ampel}>danach <b>{kurzEur(t.kontoNachher)}</b></div>
                </div>
              </div>
              <div className="sk-dreh-hinweis" aria-hidden><RotateCw size={11} /> Rechnung</div>
              </div>
              <div className="sk-seite sk-hinten" aria-hidden={!gedreht.includes(t.datum)}>
                <div className="sk-ringe" aria-hidden><i /><i /></div>
                <header className="sk-blatt-kopf"><span>{Number(t.datum.slice(8, 10))}. {MON[dt.getUTCMonth()]}</span><span><RotateCw size={12} /></span></header>
                <Rueckseite t={t} />
              </div>
             </div>
            </article>
          );
        })}
      </div>

      <JahrBlock j={d.jahr} />

      <div className="sk-fuss">
        <span>≈ geschätzt aus den letzten Monaten · „vorher“ = Kontostand laut Liquiditätsvorschau, „danach“ = vorher minus Steuer</span>
        <Link href="/finances/prepayments">Steuer-Übersicht <ArrowRight size={13} /></Link>
      </div>
    </div>
  );
}
