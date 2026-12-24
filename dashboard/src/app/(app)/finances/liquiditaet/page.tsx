import UstWarnungen from "../../ust-warnungen";
import { redirect } from "next/navigation";
import { requireFeature } from "@/lib/auth";
import { einfuhrBuchungsSchluessel, ladeEinstellungen, ladeKontoVerlauf, ladeRohdaten } from "@/lib/liquiditaet/daten";
import { readVerkaufsanalyse } from "@/lib/stock-sheets";
import { createServiceClient } from "@/lib/supabase/server";
import Liquiditaet, { type Verbrauch } from "./liquiditaet";
import UstMonate from "../ust-monate";
import { ladeUstMonate } from "@/lib/steuer/ust-monate";
import { ladeRohZusatz } from "@/lib/liquiditaet/erweitert";
import { prognose, type LiqRohdaten } from "@/lib/liquiditaet/rechnung";
import { vergleichbar, vorschauStand, vorschauVergleich, type VorschauStand, type VorschauVergleich } from "@/lib/liquiditaet/vergleich";

export const dynamic = "force-dynamic";

const heuteBerlinDatum = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Berlin" });

async function ladeVerbrauch(): Promise<Verbrauch | null> {
  try {
    const { rows, lastUpdated } = await readVerkaufsanalyse();
    const summe = (q: string) => rows.find((r) => r.quality === q && r.isSummary) ?? null;
    const glatt = summe("Russisch Glatt");
    const wellig = summe("Usbekisch Wellig");
    if (!glatt && !wellig) return null;
    const pick = (r: typeof glatt) => (r ? { avg12mKg: r.avg12mKg, avg3mKg: r.avg3mKg, d30Kg: r.d30Kg, avg3mEur: r.avg3mEur } : null);
    return { glatt: pick(glatt), wellig: pick(wellig), stand: lastUpdated };
  } catch {
    return null; // Sheet nicht erreichbar → Seite funktioniert trotzdem
  }
}

/**
 * Täglicher Stand (gespeicherte Annahmen, 120 Tage) — heutiger wird bei jedem Öffnen überschrieben (letzter Stand
 * des Tages zählt) — und Vergleich mit dem jüngsten Stand vor heute. Fehler → kein Vergleich, Seite läuft weiter.
 */
async function standUndVergleich(
  sb: ReturnType<typeof createServiceClient>,
  roh: LiqRohdaten,
  p: ReturnType<typeof prognose>,
  verlauf: Awaited<ReturnType<typeof ladeKontoVerlauf>>,
): Promise<VorschauVergleich | { erster: true; neueRechnung?: boolean } | null> {
  try {
    const heute = roh.heute;
    const neu = vorschauStand(p, heute, { glatt: roh.nachbestellung.kgVerbrauchMonat, wellig: roh.ebruNachbestellung?.kgVerbrauchMonat ?? null }, !!roh.lagerKg?.ersatz);
    const [{ data: alt }] = await Promise.all([
      sb.from("liquiditaet_snapshot").select("tag, daten").lt("tag", heute).order("tag", { ascending: false }).limit(1).maybeSingle(),
      sb.from("liquiditaet_snapshot").upsert({ tag: heute, daten: neu, updated_at: new Date().toISOString() }),
    ]);
    if (!alt) return { erster: true };
    const altStand = alt.daten as VorschauStand;
    if (!vergleichbar(altStand)) return { erster: true, neueRechnung: true };
    const gezahlt = verlauf
      .filter((t) => t.datum >= String(alt.tag).slice(0, 10))
      .flatMap((t) => (t.zahlungen ?? []).map((z) => ({ datum: t.datum, gruppe: z.gruppe, name: z.name, betrag: z.betrag })));
    return vorschauVergleich(altStand, neu, gezahlt);
  } catch (e) {
    console.error("[liquiditaet] Stand/Vergleich", e);
    return null;
  }
}

export default async function LiquiditaetPage() {
  const profile = await requireFeature("finances");
  if (profile.role === "supplier") redirect("/");
  const sb = createServiceClient();
  const jahr = Number(heuteBerlinDatum().slice(0, 4));
  const [rohBasis, einstellungen, verbrauch, ustMonate, zusatz] = await Promise.all([
    ladeRohdaten(sb),
    ladeEinstellungen(sb),
    ladeVerbrauch(),
    ladeUstMonate(jahr, sb).catch((e) => {
      console.error("[liquiditaet] USt je Monat", e);
      return [];
    }),
    ladeRohZusatz(),
  ]);
  const roh: LiqRohdaten = { ...rohBasis, ...zusatz };
  // Vermutete Zuordnung der Verzoller-Abbuchungen (DHL/Ungewitter) zu Lieferungen → Text im Diagramm „EUSt + Zoll für …“.
  // Fester Zeitraum (120 Tage), damit der tägliche Stand unabhängig von der eingestellten Vorschaulänge vergleichbar ist.
  const vorab = prognose(roh, { ...einstellungen, horizontTage: 120 });
  const einfuhrVermutet = new Map<string, string[]>();
  for (const b of [...vorab.bestellungen, ...vorab.einfuhrAndere]) {
    const v = b.einfuhrVermutung;
    // Je Abbuchung alle Lieferungen, die einen Teil davon bekommen — mit Anteil, wenn es nicht die ganze ist
    for (const t of v?.teile ?? []) {
      const k = einfuhrBuchungsSchluessel(t.datum, t.betragEur);
      const text = t.anteilEur < t.betragEur - 1 ? `${b.label} (${Math.round(t.anteilEur).toLocaleString("de-DE")} €)` : b.label;
      einfuhrVermutet.set(k, [...(einfuhrVermutet.get(k) ?? []), text]);
    }
  }
  const verlauf = await ladeKontoVerlauf(sb, roh, einstellungen, einfuhrVermutet);
  const vergleich = await standUndVergleich(sb, roh, vorab, verlauf);
  return (
    <>
      {profile.is_admin && <UstWarnungen kompakt className="max-w-6xl mx-auto px-4 md:px-8 pt-4 md:pt-6 -mb-2" />}
      <Liquiditaet roh={roh} gespeichert={einstellungen} verbrauch={verbrauch} verlauf={verlauf} vergleich={vergleich} />
      <div className="px-4 md:px-8 pb-8 max-w-6xl mx-auto">
        <UstMonate jahr={jahr} monate={ustMonate} />
      </div>
    </>
  );
}
