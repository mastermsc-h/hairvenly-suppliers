import { requireFeature } from "@/lib/auth";
import { type Locale } from "@/lib/i18n";
import { fetchEustJahr, fetchUstJahr, fetchFinanzJahr, fetchSalonUmsatzJahr, fetchShopifyUmsatzJahr, fetchStaffGehaelter, fetchStaffGehaltsVerlauf } from "@/lib/actions/finanzen";
import { fetchSteuerPosten } from "@/lib/actions/steuer";
import { ladeVorjahrUmsatz } from "@/lib/cockpit/daten";
import { createServiceClient } from "@/lib/supabase/server";
import { ladeLohnabrechnungen, lohnAlsKosten } from "@/lib/lohn/laden";
import FinanceOverview from "./finance-overview";
import ZahlungsWarnungen from "../../zahlungs-warnungen";
import UstWarnungen from "../../ust-warnungen";

export default async function FinanceOverviewPage() {
  const profile = await requireFeature("finances");
  const locale = (profile.language ?? "de") as Locale;
  const now = new Date();
  const jahr = now.getFullYear();
  const [rows, posten, shopify, salon, staffEmployees, staffVerlauf, eust, ust, vorjahrUmsatz, lohnAbr] = await Promise.all([
    fetchFinanzJahr(jahr),
    fetchSteuerPosten(jahr),
    fetchShopifyUmsatzJahr(jahr),
    fetchSalonUmsatzJahr(jahr),
    fetchStaffGehaelter(), // liefert [] für Nicht-Admins (Gehälter sind Admin-only)
    fetchStaffGehaltsVerlauf(), // ebenso nur Admin
    // Fehler → null: die Seite rechnet dann wie bisher mit der angenommenen Vorsteuer auf Ware
    fetchEustJahr(jahr).catch((e) => {
      console.warn("[finanzen] EUSt je Monat:", e instanceof Error ? e.message : e);
      return null;
    }),
    // Fehler → null: die Seite zeigt dann die eigene Rechnung des Monatsrechners
    fetchUstJahr(jahr).catch((e) => {
      console.warn("[finanzen] USt je Monat:", e instanceof Error ? e.message : e);
      return null;
    }),
    // Umsatz der Vorjahresmonate für die Hochrechnung der offenen Monate (leer → Ø wie bisher)
    ladeVorjahrUmsatz(jahr),
    // Exakte Personalkosten aus importierten Lohnabrechnungen (nur Admin, wie die Gehälter)
    profile.is_admin ? ladeLohnabrechnungen(createServiceClient(), `${jahr - 1}-12`) : Promise.resolve([]),
  ]);
  const lohnKosten = Object.fromEntries(lohnAbr.map((a) => [a.monat, lohnAlsKosten(a)]));

  return (
    <>
    {profile.is_admin && <ZahlungsWarnungen kompakt className="max-w-5xl mx-auto px-4 md:px-8 pt-4 md:pt-8 -mb-2 md:-mb-4" />}
    {profile.is_admin && <UstWarnungen kompakt className="max-w-5xl mx-auto px-4 md:px-8 pt-4 md:pt-6 -mb-2 md:-mb-4" />}
    <FinanceOverview
      locale={locale}
      initialJahr={jahr}
      initialMonat={now.getMonth() + 1}
      initialRows={rows}
      initialSteuerPosten={posten}
      initialShopify={shopify}
      initialSalon={salon}
      staffEmployees={staffEmployees}
      staffVerlauf={staffVerlauf}
      initialEust={eust}
      initialUst={ust}
      vorjahrUmsatz={vorjahrUmsatz}
      lohnKosten={lohnKosten}
    />
    </>
  );
}
