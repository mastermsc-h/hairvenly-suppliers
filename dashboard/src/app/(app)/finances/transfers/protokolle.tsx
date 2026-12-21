"use client";

import { Fragment, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { AlertTriangle, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, FileText, Info, Loader2, Trash2, Upload } from "lucide-react";
import { loescheUstProtokoll, uploadUstProtokolle, ustProtokollLink } from "@/lib/actions/ust-protokolle";
import type { ProtokollMonat, ProtokollStand, SpeicherErgebnis } from "@/lib/steuer/ust-protokolle";
import type { Befund } from "@/lib/steuer/ustva-protokoll";

const MON = ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"];
const zText = (z: string) => (/^\d{4}-\d{2}$/.test(z) ? `${MON[Number(z.slice(5)) - 1]} ${z.slice(0, 4)}` : z);
const eur = (n: number) => `${Math.round(n).toLocaleString("de-DE")} €`;
const eur2 = (n: number) => `${n.toLocaleString("de-DE", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
const datum = (d: string | null) => (d ? d.slice(0, 10).split("-").reverse().join(".") : "—");

const KZ_NAME: Record<string, string> = {
  "81": "Steuerpflichtige Umsätze 19 %",
  "86": "Steuerpflichtige Umsätze 7 %",
  "41": "Innergemeinschaftliche Lieferungen",
  "43": "Steuerfreie Ausfuhren",
  "45": "Nicht steuerbare Umsätze",
  "46": "§ 13b EU-Leistung",
  "73": "§ 13b Abs. 2 Nr. 2/3 (Grundstücke u. ä.)",
  "84": "§ 13b andere Leistungen",
  "89": "Innergemeinschaftlicher Erwerb 19 %",
  "66": "Abziehbare Vorsteuer",
  "61": "Vorsteuer aus i. g. Erwerb",
  "62": "Entrichtete Einfuhrumsatzsteuer",
  "67": "Vorsteuer aus § 13b",
  "39": "Sondervorauszahlung",
  "83": "Vorauszahlung (+) / Überschuss (−)",
};

function Betrag({ wert, klein = false }: { wert: number; klein?: boolean }) {
  const zahlung = wert >= 0;
  return (
    <span className={`inline-flex items-baseline gap-1.5 tabular-nums ${klein ? "" : "font-semibold"} ${zahlung ? "text-rose-700" : "text-emerald-700"}`}>
      {eur2(Math.abs(wert))}
      <span className={`rounded-full px-1.5 py-px text-[10px] font-medium ${zahlung ? "bg-rose-50 text-rose-700" : "bg-emerald-50 text-emerald-700"}`}>{zahlung ? "Zahlung" : "Erstattung"}</span>
    </span>
  );
}

const BADGE: Record<Befund["schwere"], string> = {
  fehler: "bg-rose-50 text-rose-700 ring-rose-200",
  hinweis: "bg-amber-50 text-amber-800 ring-amber-200",
  info: "bg-neutral-100 text-neutral-600 ring-neutral-200",
};
const KURZ: Record<Befund["art"], string> = {
  salon_fehlt: "Salon fehlt",
  umsatz_abweichung: "Umsatz weicht ab",
  eust_fehlt: "EUSt fehlt",
  eust_mehr: "EUSt nachgeholt",
  kz61_ohne_erwerb: "Kz. 61 falsch",
  kz73_grundstueck: "Kz. 73 falsch",
  verspaetet: "zu spät",
  konto_abweichung: "Konto ≠ Protokoll",
  konto_fehlt: "Konto fehlt",
  ausfuhr_fehlt: "Ausfuhr fehlt",
  rechenprobe: "nicht lesbar",
};

function Hochladen() {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [laeuft, start] = useTransition();
  const [ergebnis, setErgebnis] = useState<SpeicherErgebnis[] | null>(null);
  const [ziehen, setZiehen] = useState(false);

  const senden = (files: FileList | File[]) => {
    const liste = [...files].filter((f) => f.size > 0);
    if (!liste.length) return;
    const fd = new FormData();
    for (const f of liste) fd.append("dateien", f);
    start(async () => {
      try {
        setErgebnis(await uploadUstProtokolle(fd));
      } catch (e) {
        setErgebnis([{ dateiname: "Hochladen", status: "fehler", meldung: e instanceof Error ? e.message : String(e) }]);
      }
      router.refresh();
      if (input.current) input.current.value = "";
    });
  };

  return (
    <div className="bg-white rounded-2xl border border-neutral-200 p-4 md:p-6 shadow-sm">
      <div
        onDragOver={(e) => { e.preventDefault(); setZiehen(true); }}
        onDragLeave={() => setZiehen(false)}
        onDrop={(e) => { e.preventDefault(); setZiehen(false); senden(e.dataTransfer.files); }}
        onClick={() => input.current?.click()}
        className={`flex cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed px-4 py-6 text-center transition ${ziehen ? "border-neutral-900 bg-neutral-50" : "border-neutral-300 hover:border-neutral-400"}`}
      >
        {laeuft ? <Loader2 size={22} className="animate-spin text-neutral-500" /> : <Upload size={22} className="text-neutral-400" />}
        <div className="text-sm font-medium text-neutral-800">{laeuft ? "Wird gelesen und geprüft …" : "Protokolle hierher ziehen oder auswählen"}</div>
        <div className="text-xs text-neutral-500">DATEV-Datenübermittlungsprotokolle der USt-Voranmeldung (PDF), mehrere auf einmal. Doppelte werden erkannt.</div>
        <input ref={input} type="file" accept="application/pdf,.pdf" multiple className="hidden" onChange={(e) => e.target.files && senden(e.target.files)} />
      </div>
      {ergebnis && (
        <ul className="mt-3 space-y-1 text-sm">
          {ergebnis.map((r, i) => (
            <li key={i} className="flex items-start gap-2">
              {r.status === "neu" ? <CheckCircle2 size={15} className="mt-0.5 shrink-0 text-emerald-600" /> : r.status === "doppelt" ? <Info size={15} className="mt-0.5 shrink-0 text-neutral-400" /> : <AlertTriangle size={15} className="mt-0.5 shrink-0 text-rose-600" />}
              <span className="text-neutral-700"><span className="text-neutral-400">{r.dateiname}:</span> {r.meldung}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Zeile({ m }: { m: ProtokollMonat }) {
  const router = useRouter();
  const [offen, setOffen] = useState(false);
  const [laeuft, start] = useTransition();
  const p = m.protokoll;
  const kz = p.kennzahlen;
  const befunde = m.pruefung.befunde;
  const oeffnen = (id: string) => start(async () => {
    const url = await ustProtokollLink(id);
    if (url) window.open(url, "_blank", "noopener");
  });
  const loeschen = (id: string, name: string) => {
    if (!confirm(`Protokoll „${name}“ wirklich entfernen? Die Datei wird gelöscht.`)) return;
    start(async () => { await loescheUstProtokoll(id); router.refresh(); });
  };

  return (
    <Fragment>
      <tr className="cursor-pointer border-b border-neutral-100 align-top hover:bg-neutral-50/60" onClick={() => setOffen((o) => !o)}>
        <td className="py-2.5 pr-3 font-medium text-neutral-900 whitespace-nowrap">
          <span className="inline-flex items-center gap-1">
            {offen ? <ChevronDown size={14} className="text-neutral-400" /> : <ChevronRight size={14} className="text-neutral-400" />}
            {zText(m.zeitraum)}
          </span>
          {m.frueher.length > 0 && <div className="pl-5 text-[10.5px] font-normal text-neutral-400">berichtigt ({m.frueher.length + 1} Protokolle)</div>}
        </td>
        <td className="py-2.5 pr-3 text-right tabular-nums text-neutral-600 whitespace-nowrap">{datum(p.uebermittelt_am)}</td>
        <td className="py-2.5 pr-3 text-right tabular-nums whitespace-nowrap">
          <div className="text-neutral-900">{eur(kz["81"]?.bemessung ?? 0)}</div>
          <div className="text-[10.5px] text-neutral-400">bei uns {eur(m.pruefung.umsatzUns)}</div>
        </td>
        <td className="py-2.5 pr-3 text-right tabular-nums text-emerald-700 whitespace-nowrap">{eur(kz["62"]?.steuer ?? 0)}</td>
        <td className="py-2.5 pr-3 text-right whitespace-nowrap"><Betrag wert={p.ergebnis} /></td>
        <td className="py-2.5 pr-3 text-right whitespace-nowrap">{m.konto === null ? <span className="text-xs text-neutral-400">noch nicht</span> : <Betrag wert={m.konto} klein />}</td>
        <td className="py-2.5 pr-3">
          <div className="flex flex-wrap gap-1">
            {befunde.length === 0 && !m.salonBerichtigt && <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700 ring-1 ring-emerald-200">alles ok</span>}
            {m.salonBerichtigt && <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700 ring-1 ring-emerald-200">Salon nachgemeldet</span>}
            {befunde.map((b, i) => (
              <span key={i} className={`rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 ${BADGE[b.schwere]}`}>
                {KURZ[b.art]}{b.betrag !== 0 ? ` ${b.betrag > 0 ? "+" : "−"}${eur(Math.abs(b.betrag))}` : ""}
              </span>
            ))}
          </div>
        </td>
        <td className="py-2.5 text-right" onClick={(e) => e.stopPropagation()}>
          <button onClick={() => oeffnen(p.id)} disabled={laeuft} className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-xs text-neutral-600 hover:bg-neutral-100" title={p.dateiname}>
            {laeuft ? <Loader2 size={13} className="animate-spin" /> : <FileText size={13} />} PDF
          </button>
        </td>
      </tr>
      {offen && (
        <tr className="border-b border-neutral-100 bg-neutral-50/50">
          <td colSpan={8} className="px-4 py-4">
            <div className="grid gap-4 md:grid-cols-[1.4fr_1fr]">
              <div className="space-y-2">
                {befunde.length === 0 && <p className="text-sm text-neutral-600">Keine Auffälligkeiten: Umsatz, Einfuhrumsatzsteuer, Kennzahlen, Frist und Konto passen.</p>}
                {befunde.map((b, i) => (
                  <div key={i} className={`rounded-lg p-3 text-sm ring-1 ${BADGE[b.schwere]}`}>
                    <div className="font-semibold">{b.titel}</div>
                    <div className="mt-0.5 text-[13px] leading-snug">{b.text}</div>
                  </div>
                ))}
              </div>
              <div>
                <table className="w-full text-xs">
                  <thead>
                    <tr className="text-left text-[10.5px] uppercase tracking-wide text-neutral-500">
                      <th className="pb-1 font-medium">Kennzahl</th><th className="pb-1 text-right font-medium">Bemessung</th><th className="pb-1 text-right font-medium">Steuer</th>
                    </tr>
                  </thead>
                  <tbody>
                    {Object.entries(kz).sort(([a], [b]) => (a === "83" ? 1 : b === "83" ? -1 : 0)).map(([k, v]) => (
                      <tr key={k} className={`border-t border-neutral-200/70 ${k === "83" ? "font-semibold" : ""}`}>
                        <td className="py-1 pr-2 text-neutral-700">Kz. {k} <span className="text-neutral-400">{KZ_NAME[k] ?? ""}</span></td>
                        <td className="py-1 text-right tabular-nums">{v.bemessung !== undefined ? eur(v.bemessung) : ""}</td>
                        <td className="py-1 text-right tabular-nums">{v.steuer !== undefined ? eur2(v.steuer) : ""}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[11px] text-neutral-500">
                  <span>{p.dateiname}</span>
                  <button onClick={() => loeschen(p.id, p.dateiname)} disabled={laeuft} className="inline-flex items-center gap-1 text-neutral-400 hover:text-rose-600"><Trash2 size={12} /> entfernen</button>
                </div>
                {m.frueher.length > 0 && (
                  <div className="mt-3 text-[11px] text-neutral-500">
                    <div className="font-medium uppercase tracking-wide">Frühere Fassungen</div>
                    {m.frueher.map((f) => (
                      <div key={f.id} className="mt-1 flex items-center justify-between gap-2">
                        <span>übermittelt {datum(f.uebermittelt_am)} · Kz. 81 {eur(f.kennzahlen["81"]?.bemessung ?? 0)} · <Betrag wert={f.ergebnis} klein /></span>
                        <button onClick={() => oeffnen(f.id)} className="text-neutral-500 hover:text-neutral-900">PDF</button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          </td>
        </tr>
      )}
    </Fragment>
  );
}

export default function Protokolle({ stand }: { stand: ProtokollStand }) {
  const { jahr, monate, fehlend, summe } = stand;
  const netto = summe.ustFehlt - summe.eustFehlt;
  const salonMonate = monate.filter((m) => m.pruefung.befunde.some((b) => b.art === "salon_fehlt"));
  return (
    <div className="space-y-6">
      <div className="flex items-center gap-2">
        <Link href={`?jahr=${jahr - 1}`} className="rounded-lg p-1.5 text-neutral-500 hover:bg-neutral-100"><ChevronLeft size={16} /></Link>
        <span className="text-sm font-semibold text-neutral-900 tabular-nums">{jahr}</span>
        <Link href={`?jahr=${jahr + 1}`} className="rounded-lg p-1.5 text-neutral-500 hover:bg-neutral-100"><ChevronRight size={16} /></Link>
      </div>

      <Hochladen />

      {monate.length > 0 && (
        <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
          <div className="rounded-xl bg-white p-3 text-center ring-1 ring-neutral-200">
            <div className="text-xs font-medium uppercase tracking-wide text-neutral-500">Protokolle</div>
            <div className="mt-1 text-lg font-bold tabular-nums text-neutral-900">{monate.length}</div>
            <div className="text-[11px] text-neutral-400">{fehlend.length ? `${fehlend.length} fehlen` : "keins fehlt"}</div>
          </div>
          <div className="rounded-xl bg-white p-3 text-center ring-1 ring-neutral-200">
            <div className="text-xs font-medium uppercase tracking-wide text-neutral-500">Umsatz nicht gemeldet</div>
            <div className="mt-1 text-lg font-bold tabular-nums text-rose-700">{eur(summe.ustFehlt)}</div>
            <div className="text-[11px] text-neutral-400">USt auf {eur(summe.umsatzFehlt)} netto{salonMonate.length ? ` · ${salonMonate.length} Monate ohne Salon` : ""}</div>
          </div>
          <div className="rounded-xl bg-white p-3 text-center ring-1 ring-neutral-200">
            <div className="text-xs font-medium uppercase tracking-wide text-neutral-500">EUSt nicht abgezogen</div>
            <div className="mt-1 text-lg font-bold tabular-nums text-emerald-700">≈ {eur(summe.eustFehlt)}</div>
            <div className="text-[11px] text-neutral-400">kommt zurück · geschätzt aus Zoll-Abbuchungen</div>
          </div>
          <div className="rounded-xl bg-white p-3 text-center ring-1 ring-neutral-200">
            <div className="text-xs font-medium uppercase tracking-wide text-neutral-500">Unterm Strich</div>
            <div className={`mt-1 text-lg font-bold tabular-nums ${netto >= 0 ? "text-rose-700" : "text-emerald-700"}`}>{netto >= 0 ? "" : "−"}{eur(Math.abs(netto))}</div>
            <div className="text-[11px] text-neutral-400">{netto >= 0 ? "nachzuzahlen" : "zurück"} · {summe.hinweise} formale Hinweise</div>
          </div>
        </div>
      )}

      {fehlend.length > 0 && (
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          <b>Protokolle fehlen:</b> {fehlend.map((f) => `${zText(f.zeitraum)} (Frist ${datum(f.frist)})`).join(", ")}. Beim Steuerberater anfordern.
        </div>
      )}

      {monate.length > 0 ? (
        <div className="bg-white rounded-2xl border border-neutral-200 p-4 md:p-6 shadow-sm">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[900px] text-sm">
              <thead>
                <tr className="border-b border-neutral-200 text-left text-xs uppercase tracking-wide text-neutral-500">
                  <th className="py-2 pr-3 font-medium">Zeitraum</th>
                  <th className="py-2 pr-3 text-right font-medium">Übermittelt</th>
                  <th className="py-2 pr-3 text-right font-medium" title="Kz. 81: steuerpflichtige Umsätze 19 %, netto">Umsatz Kz. 81</th>
                  <th className="py-2 pr-3 text-right font-medium" title="Kz. 62: entrichtete Einfuhrumsatzsteuer">EUSt Kz. 62</th>
                  <th className="py-2 pr-3 text-right font-medium" title="Kz. 83">Ergebnis</th>
                  <th className="py-2 pr-3 text-right font-medium">Konto</th>
                  <th className="py-2 pr-3 font-medium">Prüfung</th>
                  <th className="py-2" />
                </tr>
              </thead>
              <tbody>
                {[...monate].reverse().map((m) => <Zeile key={m.zeitraum} m={m} />)}
              </tbody>
            </table>
          </div>
          <div className="mt-4 space-y-1 text-xs text-neutral-500">
            <p><b>Umsatz:</b> Kz. 81 gegen Shopify Deutschland (inkl. Salon-Ware über Shopify POS) + Eingänge auf dem Treatwell-Konto (Treatwell, Nexi-Karte, Bar), jeweils netto. „Salon fehlt“, wenn weniger als die Hälfte der Salon-Umsätze im gemeldeten Umsatz steckt.</p>
            <p><b>EUSt:</b> Kz. 62 gegen die Zoll-Abbuchungen (DHL, Ungewitter) im Monat der Zollrechnung, über das Jahr aufgerechnet: Eine Rechnung, die erst im Folgemonat gemeldet wird, zählt nicht als Fehler. Der EUSt-Anteil der Abbuchungen ist pauschal geschätzt (ohne Zoll); die genauen Beträge stehen auf den Zollrechnungen.</p>
            <p><b>Konto:</b> Zahlung bzw. Erstattung laut Steuer-Ledger. Neue Protokolle hängen automatisch als Beleg am Posten der Voranmeldung und setzen dort das gemeldete Soll, solange noch nichts bezahlt ist. Eine berichtigte Voranmeldung einfach hochladen: sie ersetzt die alte, die alte bleibt sichtbar.</p>
          </div>
        </div>
      ) : (
        <div className="bg-white rounded-2xl border border-neutral-200 p-8 shadow-sm text-center text-sm text-neutral-500">Für {jahr} sind noch keine Protokolle abgelegt.</div>
      )}
    </div>
  );
}
