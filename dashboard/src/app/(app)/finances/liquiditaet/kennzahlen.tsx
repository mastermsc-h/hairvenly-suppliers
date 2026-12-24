"use client";

import { useEffect, useState, type ReactNode } from "react";
import { ArrowDownRight, Info, Landmark, PiggyBank, TrendingDown, TrendingUp, X, type LucideIcon } from "lucide-react";
import { KATEGORIE_BY_KEY } from "@/lib/bank/kategorien";
import { kontoZweck } from "@/lib/bank/konten";
import { flauteAbschnitte, PERSONAL_PLAN, type LiqEinstellungen, type LiqRohdaten, type PrognoseErgebnis } from "@/lib/liquiditaet/rechnung";

/** Die fünf Kennzahlen oben auf der Liquiditätsseite — jede mit (i): Klick öffnet die Herleitung. */

const MONAT = 365 / 12;
const MONATE = ["Jan", "Feb", "Mär", "Apr", "Mai", "Jun", "Jul", "Aug", "Sep", "Okt", "Nov", "Dez"];

const eur = (n: number) => Math.round(n).toLocaleString("de-DE") + " €";
const deDate = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(2, 4)}`;
const monatLabel = (m: string) => `${MONATE[Number(m.slice(5, 7)) - 1]} ${m.slice(2, 4)}`;
const katLabel = (k: string) => KATEGORIE_BY_KEY[k]?.label ?? (k === "unklar" ? "Noch nicht zugeordnet" : k);
const kontoName = (iban: string) => `…${iban.slice(-4)}${kontoZweck(iban) ? ` ${kontoZweck(iban)}` : ""}`;

type Ton = "green" | "red" | "amber" | "neutral";
const TON: Record<Ton, { wert: string; icon: string }> = {
  green: { wert: "text-emerald-700", icon: "bg-emerald-50 text-emerald-600" },
  red: { wert: "text-red-700", icon: "bg-red-50 text-red-600" },
  amber: { wert: "text-amber-700", icon: "bg-amber-50 text-amber-600" },
  neutral: { wert: "text-neutral-900", icon: "bg-neutral-100 text-neutral-600" },
};

export default function Kennzahlen({
  roh,
  p,
  e,
}: {
  roh: LiqRohdaten;
  p: PrognoseErgebnis;
  e: LiqEinstellungen;
}) {
  const [offen, setOffen] = useState<string | null>(null);
  // „Frei“ und „laufende Abgänge“ zeigen ALLE Kosten — im Chart gehen Gehälter, Krankenkassen und Miete am Termin ab
  const kostenProTag = p.laufendProTag + p.fixProTag;
  const freiProTag = p.einnahmenProTag + kostenProTag;
  const tiefTon: Ton = p.tiefpunkt.saldo < 0 ? "red" : p.tiefpunkt.saldo < e.puffer ? "amber" : "green";
  // Läuft gerade eine Flaute nach der Aktion (z. B. Dezember nach Black Friday)? Dann landet weniger pro Tag in der Kurve.
  const ende = p.tage.at(-1)?.datum ?? p.start;
  const flaute = flauteAbschnitte(e, p.start, ende);
  const jetzt = flaute.find((f) => f.von <= p.start && f.bis >= p.start) ?? null;
  const jetztZeile = (betrag: number) =>
    jetzt && (
      <span className="mt-0.5 block font-medium text-amber-700">
        bis {deDate(jetzt.bis)}: {eur(betrag)} (Flaute {Math.round(jetzt.faktor * 100)} %)
      </span>
    );

  const kacheln: Array<{ key: string; label: string; icon: LucideIcon; value: string; sub: ReactNode; ton: Ton; titel: string; info: ReactNode }> = [
    {
      key: "konto",
      label: "Alle Konten",
      icon: Landmark,
      value: eur(p.startSaldoGesamt),
      ton: "neutral",
      sub: (
        <span className="flex flex-wrap justify-center gap-x-3 gap-y-1">
          {roh.konten.map((k) => (
            <span key={k.iban} className="inline-block">
              …{k.iban.slice(-4)} {eur(k.saldo)}
              {kontoZweck(k.iban) && <span className="block text-[10px] text-neutral-400">{kontoZweck(k.iban)}</span>}
            </span>
          ))}
          {p.paypal?.eingerechnet && <span className="inline-block">PayPal {eur(p.paypal.saldo)}</span>}
        </span>
      ),
      titel: "Woher der Startstand kommt",
      info: <KontoInfo roh={roh} p={p} />,
    },
    {
      key: "einnahmen",
      label: "Ø Einnahmen / Tag",
      icon: TrendingUp,
      value: eur(p.einnahmenProTag),
      ton: "green",
      sub: (
        <>
          {eur(p.einnahmenProTag * MONAT)} / Monat
          {p.einnahmenBereinigung.aktionImBasis > 0 && <span className="block">ohne Aktions-Mehrumsatz ({eur(p.einnahmenBereinigung.aktionImBasis)})</span>}
          {jetzt && jetztZeile(p.einnahmenProTag * jetzt.faktor)}
        </>
      ),
      titel: "Woraus die Einnahmen bestehen",
      info: <EinnahmenInfo roh={roh} p={p} flaute={flaute} />,
    },
    {
      key: "laufend",
      label: "Ø laufende Abgänge",
      icon: TrendingDown,
      value: eur(-kostenProTag * MONAT),
      ton: "neutral",
      sub: (
        <>
          pro Monat (ohne Ware &amp; Steuern)
          {p.laufendEinmalig > 0 && <span className="block">ohne Einmaliges ({eur(p.laufendEinmalig)})</span>}
          {p.fixProTag < 0 && <span className="block">davon {eur(-p.fixProTag * MONAT)} Gehälter, Krankenkassen, Miete</span>}
        </>
      ),
      titel: "Wie sich die laufenden Abgänge zusammensetzen",
      info: <LaufendInfo roh={roh} p={p} e={e} />,
    },
    {
      key: "frei",
      label: "Frei pro Tag",
      icon: PiggyBank,
      value: eur(freiProTag),
      ton: freiProTag >= 0 ? "green" : "red",
      sub: (
        <>
          vor Lieferanten &amp; Steuern
          {jetzt && jetztZeile(p.einnahmenProTag * jetzt.faktor + kostenProTag)}
        </>
      ),
      titel: "Was jeden Tag übrig bleibt — und wofür es gebraucht wird",
      info: <FreiInfo p={p} zeitraeume={flaute} />,
    },
    {
      key: "tief",
      label: "Tiefpunkt",
      icon: ArrowDownRight,
      value: eur(p.tiefpunkt.saldo),
      ton: tiefTon,
      sub: deDate(p.tiefpunkt.datum),
      titel: `Wie der Tiefpunkt am ${deDate(p.tiefpunkt.datum)} zustande kommt`,
      info: <TiefpunktInfo p={p} e={e} />,
    },
  ];
  const aktiv = kacheln.find((k) => k.key === offen);

  return (
    <>
      <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
        {kacheln.map((k) => (
          <button
            key={k.key}
            type="button"
            onClick={() => setOffen(k.key)}
            className="group relative flex flex-col items-center rounded-2xl border border-neutral-200 bg-white px-3 pb-3 pt-4 text-center shadow-sm transition hover:-translate-y-0.5 hover:border-neutral-300 hover:shadow-md focus:outline-none focus-visible:ring-2 focus-visible:ring-neutral-900"
          >
            <span className="absolute right-2.5 top-2.5 text-neutral-300 transition group-hover:text-neutral-600" aria-hidden>
              <Info className="h-4 w-4" />
            </span>
            <span className={`mb-1.5 flex h-8 w-8 items-center justify-center rounded-full ${TON[k.ton].icon}`}>
              <k.icon className="h-4 w-4" />
            </span>
            <span className="text-[11px] font-medium uppercase tracking-wide text-neutral-500">{k.label}</span>
            <span className={`mt-0.5 text-xl font-bold tabular-nums ${TON[k.ton].wert}`}>{k.value}</span>
            {k.sub && <span className="mt-0.5 text-[11px] leading-tight text-neutral-400">{k.sub}</span>}
          </button>
        ))}
      </div>
      {aktiv && (
        <InfoFenster titel={aktiv.titel} label={aktiv.label} wert={aktiv.value} ton={aktiv.ton} icon={aktiv.icon} onClose={() => setOffen(null)}>
          {aktiv.info}
        </InfoFenster>
      )}
    </>
  );
}

function InfoFenster({ titel, label, wert, ton, icon: Icon, onClose, children }: { titel: string; label: string; wert: string; ton: Ton; icon: LucideIcon; onClose: () => void; children: ReactNode }) {
  const [sichtbar, setSichtbar] = useState(false);
  useEffect(() => {
    const f = requestAnimationFrame(() => setSichtbar(true));
    const esc = (ev: KeyboardEvent) => ev.key === "Escape" && onClose();
    window.addEventListener("keydown", esc);
    return () => {
      cancelAnimationFrame(f);
      window.removeEventListener("keydown", esc);
    };
  }, [onClose]);
  return (
    <div className={`fixed inset-0 z-50 flex items-center justify-center bg-neutral-900/30 p-4 transition-opacity duration-200 ${sichtbar ? "opacity-100" : "opacity-0"}`} onClick={onClose} role="dialog" aria-modal>
      <div
        className={`max-h-[85vh] w-full max-w-lg overflow-y-auto rounded-2xl bg-white shadow-xl transition duration-300 [transform-style:preserve-3d] ${sichtbar ? "[transform:rotateY(0deg)] opacity-100" : "[transform:perspective(900px)_rotateY(-70deg)] opacity-0"}`}
        onClick={(ev) => ev.stopPropagation()}
      >
        <div className="sticky top-0 flex items-start gap-3 border-b border-neutral-100 bg-white px-5 py-4">
          <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${TON[ton].icon}`}>
            <Icon className="h-4 w-4" />
          </span>
          <div className="min-w-0 flex-1">
            <div className="text-[11px] font-medium uppercase tracking-wide text-neutral-500">
              {label} · <span className={`font-bold ${TON[ton].wert}`}>{wert}</span>
            </div>
            <div className="text-sm font-semibold text-neutral-900">{titel}</div>
          </div>
          <button type="button" onClick={onClose} className="rounded-lg p-1 text-neutral-400 hover:bg-neutral-100 hover:text-neutral-700" aria-label="Schließen">
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="space-y-4 px-5 py-4 text-sm text-neutral-700">{children}</div>
      </div>
    </div>
  );
}

// ── Bausteine ──

function Abschnitt({ titel, children }: { titel: string; children: ReactNode }) {
  return (
    <div>
      <div className="mb-1 text-[11px] font-semibold uppercase tracking-wide text-neutral-500">{titel}</div>
      {children}
    </div>
  );
}

function Z({ l, r, sub, stark, ton }: { l: ReactNode; r: ReactNode; sub?: ReactNode; stark?: boolean; ton?: "plus" | "minus" }) {
  const farbe = ton === "plus" ? "text-emerald-700" : ton === "minus" ? "text-red-700" : "";
  return (
    <div className={`flex items-baseline justify-between gap-3 py-0.5 ${stark ? "mt-1 border-t border-neutral-200 pt-1.5 font-semibold text-neutral-900" : ""}`}>
      <span className="min-w-0">
        {l}
        {sub && <span className="block text-[11px] font-normal text-neutral-400">{sub}</span>}
      </span>
      <span className={`shrink-0 tabular-nums ${farbe}`}>{r}</span>
    </div>
  );
}

function Hinweis({ children }: { children: ReactNode }) {
  return <p className="rounded-lg bg-neutral-50 px-3 py-2 text-xs leading-relaxed text-neutral-500">{children}</p>;
}

function basisText(roh: LiqRohdaten) {
  const m = roh.basis.monate;
  if (m.length) return `${monatLabel(m[0])} – ${monatLabel(m.at(-1) as string)} (${roh.basis.tage} Tage)`;
  return `${roh.basis.tage} Tage`;
}

/** Detailzeilen je Kategorie, darunter die Konten (nur wenn mehr als eins). */
function nachKategorie(detail: Array<{ kategorie: string; iban: string; summe: number }>) {
  const m = new Map<string, Array<{ iban: string; summe: number }>>();
  for (const d of detail) m.set(d.kategorie, [...(m.get(d.kategorie) ?? []), { iban: d.iban, summe: d.summe }]);
  return [...m.entries()]
    .map(([kategorie, konten]) => ({ kategorie, summe: konten.reduce((s, k) => s + k.summe, 0), konten: konten.sort((a, b) => Math.abs(b.summe) - Math.abs(a.summe)) }))
    .sort((a, b) => Math.abs(b.summe) - Math.abs(a.summe));
}

const kontenText = (konten: Array<{ iban: string; summe: number }>, f: (n: number) => string) =>
  konten.map((k) => `${kontoName(k.iban)} ${f(k.summe)}`).join(" · ");

// ── Inhalte ──

function KontoInfo({ roh, p }: { roh: LiqRohdaten; p: PrognoseErgebnis }) {
  const unterwegs = roh.festkosten?.unterwegs ?? 0;
  return (
    <>
      <Abschnitt titel="Konten in der Vorschau">
        {roh.konten.map((k) => {
          const bank = roh.bankSalden.find((b) => b.iban === k.iban);
          return (
            <Z
              key={k.iban}
              l={kontoName(k.iban)}
              sub={k.vonBank ? `Kontostand laut Bank (${deDate(k.anker)})` : `Monatsabschluss ${deDate(k.anker)} + alle Buchungen danach${bank ? ` · Bank meldet ${eur(bank.saldo)} (${deDate(bank.stand)})` : ""}`}
              r={eur(k.saldo)}
            />
          );
        })}
        {unterwegs >= 1 && <Z l="Übertrag unterwegs" sub="von der Sparkasse abgebucht, auf der Targobank noch nicht gutgeschrieben" r={eur(unterwegs)} />}
        {p.paypal && (
          <Z
            l="PayPal-Guthaben"
            sub={p.paypal.eingerechnet ? `noch nicht aufs Konto überwiesen · abgerufen ${deDate(p.paypal.abgerufenAm.slice(0, 10))}` : "nicht eingerechnet (Häkchen unter den Kacheln)"}
            r={p.paypal.eingerechnet ? eur(p.paypal.saldo) : <span className="text-neutral-400 line-through">{eur(p.paypal.saldo)}</span>}
          />
        )}
        <Z stark l="Startstand der Vorschau" r={eur(p.startSaldoGesamt)} />
      </Abschnitt>
      <Hinweis>
        Das Gehaltskonto (Targobank) zählt mit. Ein Übertrag von der Sparkasse dorthin ändert den Kontostand deshalb nicht — erst wenn Gehälter,
        Krankenkassen oder Miete abgebucht werden, sinkt er.
      </Hinweis>
      <Hinweis>Buchungen bis {deDate(roh.saldoStand)} sind eingerechnet. Was heute noch dazukommt, steht ab morgen im Startstand.</Hinweis>
    </>
  );
}

function EinnahmenInfo({ roh, p, flaute }: { roh: LiqRohdaten; p: PrognoseErgebnis; flaute: Array<{ von: string; bis: string; faktor: number }> }) {
  const tage = Math.max(1, roh.basis.tage);
  const bereinigung = p.einnahmenBereinigung;
  const gruppen = nachKategorie(roh.basis.einnahmenDetail ?? []);
  return (
    <>
      <Abschnitt titel={`Eingänge auf dem Konto · ${basisText(roh)}`}>
        {gruppen.length ? (
          gruppen.map((g) => (
            <Z key={g.kategorie} l={katLabel(g.kategorie)} sub={`${eur(g.summe / tage)} / Tag${g.konten.length > 1 ? ` · ${kontenText(g.konten, eur)}` : ` · ${kontoName(g.konten[0].iban)}`}`} r={eur(g.summe)} />
          ))
        ) : (
          <Z l="Alle Einnahmen" r={eur(roh.basis.einnahmen)} />
        )}
        <Z stark l="Summe" sub={`÷ ${tage} Tage = ${eur(bereinigung.roh)} / Tag`} r={eur(roh.basis.einnahmen)} />
      </Abschnitt>
      {(bereinigung.aktionImBasis > 0 || bereinigung.flauteTageImBasis > 0) && (
        <Abschnitt titel="Bereinigt um Aktionen">
          {bereinigung.aktionImBasis > 0 && <Z l="Aktions-Mehrumsatz (z. B. Black Friday)" sub="kommt nicht jeden Monat — Aktionen stehen als eigener Posten im Chart" r={`− ${eur(bereinigung.aktionImBasis)}`} ton="minus" />}
          {bereinigung.flauteTageImBasis > 0 && <Z l="Flaute-Tage nach der Aktion" sub="zählen nicht als normale Tage" r={`− ${bereinigung.flauteTageImBasis.toLocaleString("de-DE", { maximumFractionDigits: 1 })} Tage`} />}
          <Z stark l="Ø Einnahmen pro Tag" sub={`= ${eur(p.einnahmenProTag * MONAT)} pro Monat`} r={eur(p.einnahmenProTag)} />
        </Abschnitt>
      )}
      <ZeitraeumeProTag p={p} flaute={flaute} />
      <Abschnitt titel="Pro Monat (Konto)">
        {roh.basis.monatsWerte.map((m) => (
          <Z key={m.monat} l={`${monatLabel(m.monat)}${m.monat === roh.heute.slice(0, 7) ? ` (bis ${deDate(roh.saldoStand)})` : ""}`} r={<>{eur(m.einnahmen / m.tage)} <span className="text-xs text-neutral-400">/ Tag · {eur(m.einnahmen)}</span></>} />
        ))}
      </Abschnitt>
      <Hinweis>
        Brutto, wie es auf dem Konto ankommt: mit Umsatzsteuer, aber schon nach den Gebühren von Stripe, PayPal, Nexi und Treatwell und nach
        Erstattungen. Die Umsatzsteuer geht in der Vorschau als eigener Posten (≈USt) ab. Salon-Umsatz landet mit ein paar Tagen Verzug
        (Nexi) bzw. zweimal im Monat (Treatwell) auf dem Konto.
      </Hinweis>
    </>
  );
}

function LaufendInfo({ roh, p, e }: { roh: LiqRohdaten; p: PrognoseErgebnis; e: LiqEinstellungen }) {
  const tage = Math.max(1, roh.basis.tage);
  const proMonat = (summe: number) => (-summe / tage) * MONAT;
  const aus = new Set(e.ausgeblendeteKategorien);
  const detail = roh.basis.laufendDetail?.length
    ? roh.basis.laufendDetail
    : roh.basis.laufend.map((l) => ({ kategorie: l.kategorie, iban: "", summe: l.summe }));
  const gruppen = nachKategorie(detail);
  const aktiv = gruppen.filter((g) => !aus.has(g.kategorie));
  const weg = gruppen.filter((g) => aus.has(g.kategorie));
  const einmaligMonat = (p.laufendEinmalig / tage) * MONAT;
  return (
    <>
      <Abschnitt titel={`Ø pro Monat · ${basisText(roh)} — jeden Tag gleich im Chart`}>
        {aktiv.map((g) => (
          <Z
            key={g.kategorie}
            l={roh.festkosten && g.kategorie === "aus_personal" ? "Personal – Firmenrechnungen (z. B. Wellpass)" : katLabel(g.kategorie)}
            sub={g.konten[0]?.iban ? `ab ${kontenText(g.konten, (n) => eur(proMonat(n)))}` : undefined}
            r={eur(proMonat(g.summe))}
          />
        ))}
        {p.laufendEinmalig > 0 && <Z l="Einmaliges herausgerechnet" sub={(e.einmaligeKosten ?? []).filter((k) => roh.basis.monate.includes(k.monat) && !(roh.festkosten && PERSONAL_PLAN.test(k.notiz ?? ""))).map((k) => `${k.notiz || "einmalig"} (${monatLabel(k.monat)}, ${eur(k.betrag)})`).join(" · ")} r={`− ${eur(einmaligMonat)}`} ton="plus" />}
        <Z stark l="Summe ohne Gehälter & Miete" sub={`= ${eur(-p.laufendProTag)} pro Tag`} r={eur(-p.laufendProTag * MONAT)} />
      </Abschnitt>
      {p.fixMonate.length > 0 && (
        <Abschnitt titel="Gehälter, Krankenkassen, Miete — eigene Posten am Termin">
          <div className="grid grid-cols-[1fr_auto_auto_auto_auto] gap-x-3 gap-y-0.5 text-xs tabular-nums">
            {["Monat", "Gehälter", "Kassen", "Miete", "Summe"].map((h, i) => <span key={h} className={`text-neutral-400 ${i ? "text-right" : ""}`}>{h}</span>)}
            {p.fixMonate.slice(0, 5).map((m) => (
              <div key={m.monat} className="contents text-neutral-700">
                <span>{monatLabel(m.monat)}{m.exakt ? " · Lohnabrechnung" : " · ≈"}</span>
                <span className="text-right">{eur(m.gehalt)}</span>
                <span className="text-right">{eur(m.kk)}</span>
                <span className="text-right">{eur(m.miete)}</span>
                <span className="text-right font-medium">{eur(m.gehalt + m.kk + m.miete)}</span>
              </div>
            ))}
          </div>
          <Hinweis>
            Gehälter gehen zwischen dem 27. und dem Monatsende ab, Krankenkassen am drittletzten Bankarbeitstag, Miete am 1. Ohne Lohnabrechnung
            gilt der übliche Monat: Mitte der letzten 3 Lohnmonate, ohne Boni, mit den eingetragenen Gehaltsänderungen. Die Lohnsteuer steht extra bei den Steuern.
          </Hinweis>
        </Abschnitt>
      )}
      <Abschnitt titel="Zusammen (üblicher Monat)">
        <Z l="Laufende Kosten" r={eur(-p.laufendProTag * MONAT)} />
        <Z l="Gehälter, Krankenkassen, Miete" r={eur(-p.fixProTag * MONAT)} />
        <Z stark l="Ø laufende Abgänge" sub={`= ${eur(-(p.laufendProTag + p.fixProTag))} pro Tag`} r={eur(-(p.laufendProTag + p.fixProTag) * MONAT)} />
      </Abschnitt>
      {weg.length > 0 && (
        <Abschnitt titel="Fällt weg (abgehakt)">
          {weg.map((g) => (
            <Z key={g.kategorie} l={<span className="text-neutral-400 line-through">{katLabel(g.kategorie)}</span>} r={<span className="text-neutral-400 line-through">{eur(proMonat(g.summe))}</span>} />
          ))}
        </Abschnitt>
      )}
      <Hinweis>
        Nicht enthalten, weil einzeln im Chart: Wareneinkauf (Amanda-Bestellungen, Ebru-Raten), Einfuhrabgaben und Steuern (USt, Lohnsteuer,
        ESt, GewSt). Einzelne Posten kannst du unten in „Einnahmen &amp; laufende Abgänge“ abhaken, wenn sie wegfallen (z. B. Kredit abbezahlt).
      </Hinweis>
    </>
  );
}

const ZAHL_NAMEN: Record<string, string> = { lieferant: "Amanda", manuell: "Ebru-Raten", nachbestellung: "Nachbestellungen", einfuhr: "Einfuhrabgaben", steuer: "Steuern", einzel: "Geplante Einzelzahlungen" };
const FIX_NAMEN = { gehalt: "Gehälter", kk: "Krankenkassen", miete: "Miete" } as const;

/** Einnahmen (nach Wochentag) − laufende Abgänge bis einschließlich `bis` (sonst null). */
function flussBis(p: PrognoseErgebnis, bis: string): number | null {
  if (!p.tagesFluss) return null;
  return p.tagesFluss.filter((f) => f.datum <= bis).reduce((s, f) => s + f.einnahmen + f.abgaenge.reduce((a, x) => a + x.betrag, 0), 0);
}

function abgaengeBis(p: PrognoseErgebnis, bis: string) {
  const sum = new Map<string, number>();
  let aktion = 0;
  const flaute = (p.nachlaufTage ?? []).filter((x) => x.datum <= bis).reduce((s, x) => s + x.betrag, 0);
  for (const x of p.ereignisse) {
    if (x.datum > bis) continue;
    if (x.art === "aktion") aktion += x.betrag;
    else {
      const name = x.art === "steuer" && x.betrag > 0 ? "Steuer-Erstattungen" : x.art === "fix" ? FIX_NAMEN[x.fix ?? "gehalt"] : ZAHL_NAMEN[x.art] ?? x.art;
      sum.set(name, (sum.get(name) ?? 0) + x.betrag);
    }
  }
  return { posten: [...sum.entries()].sort((a, b) => a[1] - b[1]), aktion, flaute };
}

/** Pro Tag je Zeitraum: Normalwert und die Flaute-Abschnitte nach der Aktion, wie sie in der Kurve landen. */
function ZeitraeumeProTag({ p, flaute }: { p: PrognoseErgebnis; flaute: Array<{ von: string; bis: string; faktor: number }> }) {
  const fixAm = (d: string) => p.fixMonate.find((m) => m.monat === d.slice(0, 7))?.normal ?? -p.fixProTag * MONAT;
  // Monate, ab denen sich Gehälter ändern (Erhöhung, Kündigung)
  const wechsel = p.fixMonate.filter((m, i) => i > 0 && Math.abs(m.normal - p.fixMonate[i - 1].normal) >= 50).map((m) => `${m.monat}-01`);
  if (!flaute.length && !wechsel.length) return null;
  const ende = p.tage.at(-1)?.datum ?? p.start;
  const tagVor = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) - 86400000).toISOString().slice(0, 10);
  const tagNach = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) + 86400000).toISOString().slice(0, 10);
  // Grenzen: Beginn/Ende jeder Flaute + Monate mit geänderten Gehältern
  const grenzen = new Set<string>([p.start]);
  for (const f of flaute) {
    grenzen.add(f.von);
    if (f.bis < ende) grenzen.add(tagNach(f.bis));
  }
  for (const d of wechsel) if (d > p.start && d <= ende) grenzen.add(d);
  const starts = [...grenzen].filter((d) => d >= p.start && d <= ende).sort();
  const zeilen = starts.map((von, i) => {
    const bis = i + 1 < starts.length ? tagVor(starts[i + 1]) : ende;
    const faktor = flaute.find((f) => f.von <= von && f.bis >= von)?.faktor ?? 1;
    return { von, bis, faktor, fix: fixAm(von) / MONAT };
  });
  return (
    <Abschnitt titel="Pro Tag je Zeitraum">
      <div className="grid grid-cols-[1fr_auto_auto_auto] gap-x-3 gap-y-0.5 text-xs tabular-nums">
        <span className="text-neutral-400">Zeitraum</span>
        <span className="text-right text-neutral-400">Umsatz</span>
        <span className="text-right text-neutral-400">Einnahmen</span>
        <span className="text-right text-neutral-400">Frei</span>
        {zeilen.map((z) => {
          const ein = p.einnahmenProTag * z.faktor;
          const frei = ein + p.laufendProTag - z.fix;
          const flau = z.faktor < 1;
          const notiz = flau ? "Flaute" : "";
          return (
            <div key={z.von} className={`contents ${flau ? "text-amber-800" : "text-neutral-700"}`}>
              <span>{deDate(z.von)} – {deDate(z.bis)}{notiz ? ` · ${notiz}` : ""}</span>
              <span className="text-right">{Math.round(z.faktor * 100)} %</span>
              <span className="text-right">{eur(ein)}</span>
              <span className={`text-right font-medium ${frei < 0 ? "text-red-700" : ""}`}>{eur(frei)}</span>
            </div>
          );
        })}
      </div>
      <Hinweis>
        Flaute: nach Black Friday kaufen Kunden weniger (vorgezogen gekauft, Weihnachten, Januar) — Prozente bei der Aktion eingestellt
        (Vorjahr laut Konto). „Frei“ zieht alle Kosten umgelegt ab; im Chart gehen Gehälter, Krankenkassen und Miete an ihrem Termin ab.
      </Hinweis>
    </Abschnitt>
  );
}

function FreiInfo({ p, zeitraeume }: { p: PrognoseErgebnis; zeitraeume: Array<{ von: string; bis: string; faktor: number }> }) {
  const frei = p.einnahmenProTag + p.laufendProTag + p.fixProTag;
  const ohneFix = p.einnahmenProTag + p.laufendProTag;
  const ende = p.tage.at(-1)?.datum ?? p.start;
  const n = p.tage.length;
  const { posten, aktion, flaute } = abgaengeBis(p, ende);
  const zahlungen = posten.reduce((s, [, b]) => s + b, 0);
  const laufend = flussBis(p, ende) ?? ohneFix * n;
  const heute = (p.heuteAbgleich ?? []).reduce((s, h) => s + h.korrektur, 0);
  return (
    <>
      <Abschnitt titel="Rechnung pro Tag">
        <Z l="Ø Einnahmen" r={eur(p.einnahmenProTag)} ton="plus" />
        <Z l="Ø laufende Kosten" sub="Versand, Material, Software …" r={`− ${eur(-p.laufendProTag)}`} ton="minus" />
        <Z l="Gehälter, Krankenkassen, Miete" sub={`${eur(-p.fixProTag * MONAT)} pro Monat, umgelegt`} r={`− ${eur(-p.fixProTag)}`} ton="minus" />
        <Z stark l="Frei pro Tag" sub={`≈ ${eur(frei * MONAT)} pro Monat${zeitraeume.length ? " · Normalwert, ohne Flaute" : ""}`} r={eur(frei)} />
      </Abschnitt>
      <ZeitraeumeProTag p={p} flaute={zeitraeume} />
      <Abschnitt titel={`Im Vorschau-Zeitraum (${deDate(p.start)} – ${deDate(ende)}, ${n} Tage)`}>
        <Z l="Einnahmen − laufende Kosten" sub={`${n} Tage, Ø ${eur(ohneFix)} / Tag`} r={eur(laufend)} ton="plus" />
        {aktion > 0 && <Z l="Aktionen (Mehrumsatz)" r={`+ ${eur(aktion)}`} ton="plus" />}
        {flaute < -1 && <Z l="Flaute nach der Aktion" sub="weniger Umsatz als normal (Annahme bei der Aktion)" r={`− ${eur(-flaute)}`} ton="minus" />}
        {posten.map(([name, b]) => (
          <Z key={name} l={name} r={b < 0 ? `− ${eur(-b)}` : `+ ${eur(b)}`} ton={b < 0 ? "minus" : "plus"} />
        ))}
        {Math.abs(heute) >= 1 && <Z l="Heute schon gebucht" sub="steckt im Startstand, nicht nochmal geschätzt" r={`${heute >= 0 ? "+" : "−"} ${eur(Math.abs(heute))}`} ton={heute >= 0 ? "plus" : "minus"} />}
        <Z stark l="Bleibt im Zeitraum" sub="ohne Startstand" r={eur(laufend + aktion + flaute + zahlungen + heute)} />
      </Abschnitt>
      <Hinweis>
        „Frei“ ist das, was nach Miete, Gehältern &amp; Co. übrig bleibt — daraus müssen Lieferanten, Einfuhrabgaben und Steuern bezahlt werden.
        Ist die letzte Zeile negativ, wird das Konto über den Zeitraum leerer.
      </Hinweis>
    </>
  );
}

function TiefpunktInfo({ p, e }: { p: PrognoseErgebnis; e: LiqEinstellungen }) {
  const { posten, aktion, flaute } = abgaengeBis(p, p.tiefpunkt.datum);
  const zahlungen = posten.reduce((s, [, b]) => s + b, 0);
  const tageBis = p.tage.findIndex((t) => t.datum === p.tiefpunkt.datum) + 1;
  const frei = p.einnahmenProTag + p.laufendProTag;
  const laufend = flussBis(p, p.tiefpunkt.datum) ?? frei * tageBis;
  // Was nicht aufgeht (Rundung; Zahlungen am Tiefpunkt-Tag nach dem tiefsten Stand)
  const heute = (p.heuteAbgleich ?? []).filter((h) => h.datum <= p.tiefpunkt.datum).reduce((s, h) => s + h.korrektur, 0);
  const rest = p.tiefpunkt.saldo - p.startSaldoGesamt - laufend - aktion - flaute - zahlungen - heute;
  return (
    <>
      <Abschnitt titel={`Vom Startstand bis zum ${deDate(p.tiefpunkt.datum)}`}>
        <Z l="Startstand (alle Konten)" r={eur(p.startSaldoGesamt)} />
        <Z l="Einnahmen − laufende Kosten" sub={`${tageBis} Tage, Ø ${eur(frei)} / Tag`} r={`${laufend >= 0 ? "+" : "−"} ${eur(Math.abs(laufend))}`} ton={laufend >= 0 ? "plus" : "minus"} />
        {aktion > 0 && <Z l="Aktionen (Mehrumsatz)" r={`+ ${eur(aktion)}`} ton="plus" />}
        {flaute < -1 && <Z l="Flaute nach der Aktion" sub="weniger Umsatz als normal (Annahme bei der Aktion)" r={`− ${eur(-flaute)}`} ton="minus" />}
        {Math.abs(heute) >= 1 && <Z l="Heute schon gebucht" sub="steckt im Startstand, nicht nochmal geschätzt" r={`${heute >= 0 ? "+" : "−"} ${eur(Math.abs(heute))}`} ton={heute >= 0 ? "plus" : "minus"} />}
        {posten.map(([name, b]) => (
          <Z key={name} l={name} r={b < 0 ? `− ${eur(-b)}` : `+ ${eur(b)}`} ton={b < 0 ? "minus" : "plus"} />
        ))}
        {Math.abs(rest) >= 50 && <Z l="Sonstiges / Rundung" r={`${rest >= 0 ? "+" : "−"} ${eur(Math.abs(rest))}`} />}
        <Z stark l="Tiefpunkt" r={eur(p.tiefpunkt.saldo)} />
      </Abschnitt>
      <Abschnitt titel="Einordnung">
        <Z l="Dein Puffer (Mindeststand)" r={eur(e.puffer)} />
        <Z
          l={p.tiefpunkt.saldo < 0 ? "Fehlt bis 0 €" : p.tiefpunkt.saldo < e.puffer ? "Fehlt bis zum Puffer" : "Über dem Puffer"}
          r={eur(p.tiefpunkt.saldo < 0 ? -p.tiefpunkt.saldo : Math.abs(p.tiefpunkt.saldo - e.puffer))}
          ton={p.tiefpunkt.saldo < e.puffer ? "minus" : "plus"}
        />
      </Abschnitt>
      <Hinweis>
        Der Tiefpunkt ist der niedrigste Tagesendstand im gewählten Vorschau-Zeitraum. Verschiebst du Zahlungen im Chart (Balken ziehen) oder
        änderst die Nachbestellmengen, rechnet er sofort neu.
      </Hinweis>
    </>
  );
}
