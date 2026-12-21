"use client";

import { useMemo, useState } from "react";
import { Wallet } from "lucide-react";
import { Card, CardHead } from "../staff-ui";
import { teamMeta } from "@/lib/staff/teams";
import { prognose, type MonatKosten, type AbteilungKosten } from "@/lib/staff/personalkosten";
import type { Lohnabrechnung } from "@/lib/lohn/datev";
import type { StaffMember } from "@/lib/types";

const eur = (n: number) => n.toLocaleString("de-DE", { maximumFractionDigits: 0 }) + " €";
const MONATSNAME = ["Jan", "Feb", "Mär", "Apr", "Mai", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Dez"];
const datumKurz = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}.`;
const monatLabel = (m: string) => `${MONATSNAME[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;

type Ansicht = { kind: "monat"; monat: string } | { kind: "prognose" } | { kind: "schnitt" } | { kind: "jahr"; jahr: string };

/** Mehrere Monate zusammenfassen (Summe oder Durchschnitt). */
function zusammen(monate: MonatKosten[], teiler: number): Omit<MonatKosten, "monat" | "vollstaendig" | "posten" | "erstattungen"> {
  const t = new Map<string, AbteilungKosten>();
  const ohne = new Map<string, number>();
  let netto = 0, sv = 0, lst = 0, erst = 0;
  for (const m of monate) {
    netto += m.netto; sv += m.sv; lst += m.lohnsteuer; erst += m.erstattung;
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
    gesamt: d(netto + sv + lst), erstattung: d(erst), nachErstattung: d(netto + sv + lst - erst), targobank: d(netto + sv), sparkasse: d(lst),
    abteilungen: [...t.values()]
      .map((a) => ({ ...a, netto: d(a.netto), abgaben: d(a.abgaben), gesamt: d(a.gesamt) }))
      .sort((x, y) => (x.team === "ohne" ? 1 : 0) - (y.team === "ohne" ? 1 : 0) || y.gesamt - x.gesamt),
    ohneZuordnung: [...ohne.entries()].map(([text, b]) => ({ text, betrag: d(b) })).sort((x, y) => y.betrag - x.betrag),
  };
}

export default function PersonalkostenCard({ monate, heute, lohnabrechnung = null, mitglieder = [] }: {
  monate: MonatKosten[]; heute: string;
  /** Importierte Lohnabrechnung des laufenden Monats (exakte Zahlen statt Prognose). */
  lohnabrechnung?: Lohnabrechnung | null;
  mitglieder?: Array<Pick<StaffMember, "name" | "team" | "active">>;
}) {
  const aktMonat = heute.slice(0, 7);
  // Laufender Monat ist nie vollständig → dafür gibt es die Prognose
  const liste = monate.filter((m) => m.netto > 0 && m.monat < aktMonat);
  const komplett = liste.filter((m) => m.vollstaendig);
  const prog = useMemo(() => prognose(monate, aktMonat, { abrechnung: lohnabrechnung, mitglieder }), [monate, aktMonat, lohnabrechnung, mitglieder]);
  const start: Ansicht = prog ? { kind: "prognose" } : liste[0] ? { kind: "monat", monat: liste[0].monat } : { kind: "schnitt" };
  const [ansicht, setAnsicht] = useState<Ansicht>(start);
  const [details, setDetails] = useState(false);

  const jahre = [...new Set(komplett.map((m) => m.monat.slice(0, 4)))];

  const daten = useMemo(() => {
    if (ansicht.kind === "prognose") {
      if (!prog) return null;
      const basis = prog.basis.map(monatLabel).reverse().join(", ");
      return {
        ...prog,
        titel: `${monatLabel(prog.monat)} · ${prog.ausLohnabrechnung ? "laut Lohnabrechnung" : "Prognose"}`,
        hinweis: prog.ausLohnabrechnung
          ? `Exakt laut Lohnabrechnung ${monatLabel(prog.monat)} (inkl. Bonus): Auszahlungsbeträge je Person, Krankenkassen laut Beitragsnachweisen, ` +
            `Lohnsteuer laut Lohnsteuer-Anmeldung (geht am 10. des Folgemonats ab). Dieselben Zahlen nutzen Gehaltskonto-Warnung, Steuerkasse und Liquiditätsvorschau.` +
            (prog.bereitsGebucht > 0 ? ` Davon schon abgebucht: ${eur(prog.bereitsGebucht)}.` : "")
          :
          `Voraussichtlich, ohne Einmalzahlungen (Bonus/Nachzahlungen): je Person der Median der Netto-Gehälter aus ${basis}, ` +
          `Krankenkassen und Lohnsteuer ebenso. Lohnsteuer für ${monatLabel(prog.monat)} geht erst am 10. des Folgemonats ab.` +
          (prog.bereitsGebucht > 0 ? ` Davon schon abgebucht: ${eur(prog.bereitsGebucht)}.` : ""),
      };
    }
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
  }, [ansicht, liste, komplett, prog]);

  if (liste.length === 0) return null;
  const chip = (aktiv: boolean, extra = "") =>
    `rounded-full px-3 py-1 text-xs border transition-colors ${aktiv ? "bg-neutral-900 text-white border-neutral-900" : "bg-white text-neutral-600 border-neutral-200 hover:border-neutral-400"} ${extra}`;

  return (
    <Card>
      <CardHead
        icon={<Wallet size={14} />}
        title="Personalkosten"
        sub="Echte Abbuchungen: Targobank (Netto + Krankenkassen) · Sparkasse (Lohnsteuer)"
        tint="emerald"
      />

      <div className="px-4 md:px-5 pt-4 flex flex-wrap gap-1.5">
        {prog && (
          <button type="button" onClick={() => setAnsicht({ kind: "prognose" })} className={chip(ansicht.kind === "prognose", ansicht.kind === "prognose" ? "" : "border-dashed")}>
            {monatLabel(prog.monat)} · Prognose
          </button>
        )}
        {liste.slice(0, 6).map((m) => (
          <button key={m.monat} type="button" onClick={() => setAnsicht({ kind: "monat", monat: m.monat })} className={chip(ansicht.kind === "monat" && ansicht.monat === m.monat)}>
            {monatLabel(m.monat)}{m.vollstaendig ? "" : " (unvollst.)"}
          </button>
        ))}
        {komplett.length > 0 && (
          <button type="button" onClick={() => setAnsicht({ kind: "schnitt" })} className={chip(ansicht.kind === "schnitt")}>Ø 3 Monate</button>
        )}
        {jahre.map((j) => (
          <button key={j} type="button" onClick={() => setAnsicht({ kind: "jahr", jahr: j })} className={chip(ansicht.kind === "jahr" && ansicht.jahr === j)}>Jahr {j}</button>
        ))}
      </div>
      {daten && (
        <div className="p-4 md:p-5 space-y-4">
          {/* Gesamt */}
          <div className={`grid grid-cols-1 gap-3 ${daten.erstattung > 0 ? "sm:grid-cols-2 lg:grid-cols-4" : "sm:grid-cols-3"}`}>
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
            {daten.erstattung > 0 && (
              <div className="rounded-xl border border-emerald-200 bg-emerald-50/60 p-4">
                <div className="text-[10px] uppercase tracking-wide text-emerald-700">Kommt zurück · Bundesagentur</div>
                <div className="mt-1 text-xl font-semibold tabular-nums text-emerald-700">+{eur(daten.erstattung)}</div>
                <div className="text-[11px] text-emerald-800/80 mt-0.5">
                  Nach Erstattung {eur(daten.nachErstattung)}
                  {"erstattungen" in daten && daten.erstattungen.length > 0
                    ? ` · Gutschrift am ${daten.erstattungen.map((e) => datumKurz(e.datum)).join(", ")}`
                    : ansicht.kind === "prognose" ? " · erwartet" : ""}
                </div>
              </div>
            )}
          </div>
          {daten.hinweis && <p className={`text-xs rounded-lg px-3 py-2 ${ansicht.kind === "prognose" ? "text-sky-800 bg-sky-50" : "text-amber-700 bg-amber-50"}`}>{daten.hinweis}</p>}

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
                <b>Kommt zurück:</b> Zuschüsse der Bundesagentur für Arbeit zu Gehältern (Kategorie „Erstattung
                Personal“) sind in der Gesamtsumme <i>nicht</i> abgezogen – sie stehen daneben, weil sie erst
                später aufs Gehaltskonto kommen. Eine Gutschrift bis zum 19. gehört zum Vormonat
                (01.12. = November).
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
