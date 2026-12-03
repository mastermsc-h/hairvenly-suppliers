import { requireFeature } from "@/lib/auth";
import { type Locale } from "@/lib/i18n";
import { fetchSteuerPosten, fetchSteuerJahre } from "@/lib/actions/steuer";
import SteuerLedger from "./steuer-ledger";
import UstWarnungen from "../../ust-warnungen";
import UstMonate from "../ust-monate";
import { ladeUstEinheitlich } from "@/lib/steuer/ust-einheitlich";

export default async function PrepaymentsPage({
  searchParams,
}: {
  searchParams: Promise<{ jahr?: string }>;
}) {
  const profile = await requireFeature("finances");
  const locale = (profile.language ?? "de") as Locale;

  const sp = await searchParams;
  const jahr = Number(sp.jahr) || new Date().getFullYear();

  const [posten, jahre, ustMonate] = await Promise.all([
    fetchSteuerPosten(jahr),
    fetchSteuerJahre(),
    ladeUstEinheitlich(jahr).catch((e) => {
      console.error("[steuer] USt je Monat", e);
      return [];
    }),
  ]);

  return (
    <>
      {profile.is_admin && <UstWarnungen className="max-w-5xl mx-auto px-4 md:px-8 pt-4 md:pt-8 -mb-2 md:-mb-4" />}
      <SteuerLedger
        locale={locale}
        jahr={jahr}
        jahre={jahre}
        posten={posten}
        ustStand={Object.fromEntries(ustMonate.map((m) => [m.monat, { betrag: m.stand.betrag, status: m.stand.status, bisher: m.stand.bisher }]))}
      />
      <div className="px-4 md:px-8 pb-8 max-w-5xl mx-auto">
        <UstMonate jahr={jahr} monate={ustMonate} />
      </div>
    </>
  );
}
