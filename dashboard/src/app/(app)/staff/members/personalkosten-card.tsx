"use client";

import { useMemo, useState } from "react";
import { Wallet } from "lucide-react";
import { Card, CardHead } from "../staff-ui";
import { teamMeta } from "@/lib/staff/teams";
import type { MonatKosten, AbteilungKosten } from "@/lib/staff/personalkosten";

const eur = (n: number) => n.toLocaleString("de-DE", { maximumFractionDigits: 0 }) + " €";
const MONATSNAME = ["Jan", "Feb", "Mär", "Apr", "Mai", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Dez"];
const monatLabel = (m: string) => `${MONATSNAME[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;

type Ansicht = { kind: "monat"; monat: string } | { kind: "schnitt" } | { kind: "jahr"; jahr: string };

/** Mehrere Monate zusammenfassen (Summe oder Durchschnitt). */
function zusammen(monate: MonatKosten[], teiler: number): Omit<MonatKosten, "monat" | "vollstaendig"> {
  const t = new Map<string, AbteilungKosten>();
  const ohne = new Map<string, number>();
  let netto = 0, sv = 0, lst = 0;
  for (const m of monate) {
    netto += m.netto; sv += m.sv; lst += m.lohnsteuer;
    for (const a of m.abteilungen) {
      const x = t.get(a.team) ?? { team: a.team, netto: 0, abgaben: 0, gesamt: 0, personen: [] };
      x.netto += a.netto; x.abgaben += a.abgaben; x.gesamt += a.gesamt;
      x.personen = [...new Set([...x.personen, ...a.personen])].sort();
      t.set(a.team, x);
    }
    for (const o of m.ohneZuordnung) ohne.set(o.text, (ohne.get(o.text) ?? 0) + o.betrag);
  }
  const d = (n: number) => n / teiler;
  return {
    netto: d(netto), sv: d(sv), lohnsteuer: d(lst),
    gesamt: d(netto + sv + lst), targobank: d(netto + sv), sparkasse: d(lst),
    abteilungen: [...t.values()]
      .map((a) => ({ ...a, netto: d(a.netto), abgaben: d(a.abgaben), gesamt: d(a.gesamt) }))
      .sort((x, y) => (x.team === "ohne" ? 1 : 0) - (y.team === "ohne" ? 1 : 0) || y.gesamt - x.gesamt),
    ohneZuordnung: [...ohne.entries()].map(([text, b]) => ({ text, betrag: d(b) })).sort((x, y) => y.betrag - x.betrag),
  };
}

export default function PersonalkostenCard({ monate }: { monate: MonatKosten[] }) {
  // Nur Monate mit Gehaltszahlungen anbieten (neueste zuerst)
  const liste = monate.filter((m) => m.netto > 0);
  const komplett = liste.filter((m) => m.vollstaendig);
  const start: Ansicht = komplett[0] ? { kind: "monat", monat: komplett[0].monat } : liste[0] ? { kind: "monat", monat: liste[0].monat } : { kind: "schnitt" };
  const [ansicht, setAnsicht] = useState<Ansicht>(start);
  const [details, setDetails] = useState(false);

  const jahre = [...new Set(komplett.map((m) => m.monat.slice(0, 4)))];

  const daten = useMemo(() => {
    if (ansicht.kind === "monat") {
      const m = liste.find((x) => x.monat === ansicht.monat);
      return m ? { ...m, titel: monatLabel(m.monat), hinweis: m.vollstaendig ? null : "Monat noch nicht vollständig – Lohnsteuer wird erst am 10. des Folgemonats abgebucht." } : null;
    }
    if (ansicht.kind === "schnitt") {
      const drei = komplett.slice(0, 3);
      if (drei.length === 0) return null;
      return { ...zusammen(drei, drei.length), titel: `Ø pro Monat (${drei.map((m) => monatLabel(m.monat)).reverse().join(", ")})`, hinweis: null };
    }
    const im = komplett.filter((m) => m.monat.startsWith(ansicht.jahr));
    return { ...zusammen(im, 1), titel: `Jahr ${ansicht.jahr} (${im.length} Monate)`, hinweis: null };
  }, [ansicht, liste, komplett]);

  if (liste.length === 0) return null;
  const sel = ansicht.kind === "monat" ? `m:${ansicht.monat}` : ansicht.kind === "schnitt" ? "schnitt" : `j:${ansicht.jahr}`;

  return (
    <Card>
      <CardHead
        icon={<Wallet size={14} />}
        title="Personalkosten"
        sub="Echte Abbuchungen: Targobank (Netto + Krankenkassen) · Sparkasse (Lohnsteuer)"
        tint="emerald"
        right={
          <select
            value={sel}
            onChange={(e) => {
              const v = e.target.value;
              if (v === "schnitt") setAnsicht({ kind: "schnitt" });
              else if (v.startsWith("j:")) setAnsicht({ kind: "jahr", jahr: v.slice(2) });
              else setAnsicht({ kind: "monat", monat: v.slice(2) });
            }}
            className="rounded-lg border border-neutral-300 bg-white px-2 py-1 text-xs"
          >
            {komplett.length > 0 && <option value="schnitt">Ø letzte 3 Monate</option>}
            {jahre.map((j) => <option key={j} value={`j:${j}`}>Jahr {j}</option>)}
            {liste.slice(0, 15).map((m) => (
              <option key={m.monat} value={`m:${m.monat}`}>{monatLabel(m.monat)}{m.vollstaendig ? "" : " (unvollständig)"}</option>
            ))}
          </select>
        }
      />
      {daten && (
        <div className="p-4 md:p-5 space-y-4">
          {/* Gesamt */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="rounded-xl bg-neutral-900 text-white p-4">
              <div className="text-[10px] uppercase tracking-wide text-neutral-400">Gesamtkosten Mitarbeiter · {daten.titel}</div>
              <div className="mt-1 text-2xl font-semibold tabular-nums">{eur(daten.gesamt)}</div>
              <div className="text-[11px] text-neutral-400 mt-0.5">inkl. Arbeitgeberanteil, Lohnsteuer &amp; Umlagen</div>
            </div>
            <div className="rounded-xl border border-neutral-200 p-4">
              <div className="text-[10px] uppercase tracking-wide text-neutral-400">Targobank (Gehaltskonto)</div>
              <div className="mt-1 text-xl font-semibold tabular-nums">{eur(daten.targobank)}</div>
              <div className="text-[11px] text-neutral-500 mt-0.5">Netto {eur(daten.netto)} · Krankenkassen {eur(daten.sv)}</div>
            </div>
            <div className="rounded-xl border border-neutral-200 p-4">
              <div className="text-[10px] uppercase tracking-wide text-neutral-400">Sparkasse (Lohnsteuer)</div>
              <div className="mt-1 text-xl font-semibold tabular-nums">{eur(daten.sparkasse)}</div>
              <div className="text-[11px] text-neutral-500 mt-0.5">ans Finanzamt</div>
            </div>
          </div>
          {daten.hinweis && <p className="text-xs text-amber-700 bg-amber-50 rounded-lg px-3 py-2">{daten.hinweis}</p>}

          {/* Abteilungen */}
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
            {daten.abteilungen.map((a) => {
              const tm = a.team === "ohne" ? { label: "Ohne Zuordnung", bar: "bg-neutral-400", chip: "bg-neutral-100 text-neutral-700" } : teamMeta(a.team);
              const pct = daten.gesamt > 0 ? (a.gesamt / daten.gesamt) * 100 : 0;
              return (
                <div key={a.team} className="rounded-xl border border-neutral-200 p-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className={`text-[11px] px-2 py-0.5 rounded-full ${tm.chip}`}>{tm.label}</span>
                    <span className="text-[11px] text-neutral-400 tabular-nums">{pct.toFixed(0)} %</span>
                  </div>
                  <div className="mt-2 text-lg font-semibold tabular-nums">{eur(a.gesamt)}</div>
                  <div className="mt-1 h-1.5 rounded-full bg-neutral-100 overflow-hidden">
                    <div className={`h-full ${tm.bar}`} style={{ width: `${pct}%` }} />
                  </div>
                  <div className="mt-1.5 text-[11px] text-neutral-500 tabular-nums">
                    Netto {eur(a.netto)} · Abgaben {eur(a.abgaben)}
                  </div>
                  <div className="text-[11px] text-neutral-400">
                    {a.team === "ohne" ? `${daten.ohneZuordnung.length} Posten` : `${a.personen.length} Person${a.personen.length === 1 ? "" : "en"}`}
                  </div>
                </div>
              );
            })}
          </div>

          <button type="button" onClick={() => setDetails((d) => !d)} className="text-xs text-neutral-500 hover:text-neutral-800 underline underline-offset-2">
            {details ? "Herleitung ausblenden" : "Wie wird gerechnet?"}
          </button>
          {details && (
            <div className="text-xs text-neutral-600 space-y-2 rounded-lg bg-neutral-50 p-3">
              <p>
                <b>Gesamt</b> = alles, was für die Löhne vom Konto geht: Netto-Gehälter + Krankenkassen
                (Arbeitnehmer- und Arbeitgeberanteil Sozialversicherung, Umlagen, abzüglich AAG-Erstattungen) +
                Lohnsteuer. Das entspricht Brutto + Arbeitgeberanteil.
              </p>
              <p>
                Gezählt wird nach <b>Lohnmonat</b>, nicht nach Buchungstag: „NOVEMBER GEHALT“ am 01.12.,
                „LOHNST NOV.26“ am 10.12. und Krankenkasse „BEITRAG 1126“ gehören zum November.
              </p>
              <p>
                <b>Abteilungen:</b> Netto-Gehälter werden per Name dem Mitarbeiter und seinem Team zugeordnet.
                Krankenkassen und Lohnsteuer kommen als Sammelbeträge — sie werden nach Anteil an den
                Netto-Auszahlungen auf die Abteilungen verteilt.
              </p>
              {daten.ohneZuordnung.length > 0 && (
                <div>
                  <b>Ohne Zuordnung</b> (Name nicht in der Mitarbeiterliste – dort anlegen, dann wird es automatisch zugeordnet):
                  <ul className="mt-1 space-y-0.5">
                    {daten.ohneZuordnung.map((o) => (
                      <li key={o.text} className="flex justify-between gap-3 tabular-nums">
                        <span className="truncate">{o.text}</span><span>{eur(o.betrag)}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <div>
                <b>Personen je Abteilung:</b>
                <ul className="mt-1 space-y-0.5">
                  {daten.abteilungen.filter((a) => a.team !== "ohne").map((a) => (
                    <li key={a.team}>{teamMeta(a.team).label}: {a.personen.join(", ")}</li>
                  ))}
                </ul>
              </div>
            </div>
          )}
        </div>
      )}
    </Card>
  );
}
