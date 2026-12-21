import { redirect } from "next/navigation";
import { requireFeature } from "@/lib/auth";
import { ladeFinanzStart } from "@/lib/finanzen/start";
import FinanzStartAnsicht from "./finanz-start";
import UstWarnungen from "../ust-warnungen";
import { createServiceClient } from "@/lib/supabase/server";
import { ladePersonalkosten } from "@/lib/staff/personalkosten-laden";
import { baueMitarbeiterkosten } from "@/lib/finanzen/mitarbeiterkosten";

export const dynamic = "force-dynamic";

/** Finanz-Startseite: die wichtigsten Zahlen auf einen Blick. */
export default async function FinancesPage() {
  const profile = await requireFeature("finances");
  if (profile.role === "supplier") redirect("/");
  // Mitarbeiterkosten (Gehaltsdaten) nur für den echten Admin — wie /staff/members
  const [d, mk] = await Promise.all([
    ladeFinanzStart(),
    profile.role === "admin"
      ? ladePersonalkosten(createServiceClient()).then(baueMitarbeiterkosten).catch((err) => {
          console.error("[finanzen] Mitarbeiterkosten", err);
          return null;
        })
      : Promise.resolve(null),
  ]);
  return (
    <>
      {profile.is_admin && <UstWarnungen className="max-w-6xl mx-auto px-4 md:px-8 pt-4 md:pt-8 -mb-2 md:-mb-4" />}
      <FinanzStartAnsicht d={d} mk={mk} />
    </>
  );
}
