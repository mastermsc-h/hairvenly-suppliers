import { redirect } from "next/navigation";
import { requireFeature } from "@/lib/auth";
import { ladeFinanzStart } from "@/lib/finanzen/start";
import FinanzStartAnsicht from "./finanz-start";
import UstWarnungen from "../ust-warnungen";

export const dynamic = "force-dynamic";

/** Finanz-Startseite: die wichtigsten Zahlen auf einen Blick. */
export default async function FinancesPage() {
  const profile = await requireFeature("finances");
  if (profile.role === "supplier") redirect("/");
  const d = await ladeFinanzStart();
  return (
    <>
      {profile.is_admin && <UstWarnungen className="max-w-6xl mx-auto px-4 md:px-8 pt-4 md:pt-8 -mb-2 md:-mb-4" />}
      <FinanzStartAnsicht d={d} />
    </>
  );
}
