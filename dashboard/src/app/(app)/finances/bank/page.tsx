import { requireFeature } from "@/lib/auth";
import { fetchKontoumsaetze } from "@/lib/actions/kontoumsaetze";
import Kontoumsaetze from "./kontoumsaetze";
import ZahlungsWarnungen from "../../zahlungs-warnungen";
import BankAuffaelligkeiten from "./bank-auffaelligkeiten";

export const dynamic = "force-dynamic";
// Regel-Änderungen kategorisieren alle Umsätze neu und gleichen den Steuer-Ledger ab.
export const maxDuration = 60;

export default async function BankPage() {
  const profile = await requireFeature("finances");
  const jahr = new Date().getFullYear();
  const data = await fetchKontoumsaetze(jahr);
  return (
    <>
      {profile.is_admin && <BankAuffaelligkeiten className="max-w-6xl mx-auto px-4 md:px-8 pt-4 md:pt-8 -mb-2 md:-mb-4" />}
      {profile.is_admin && <ZahlungsWarnungen kompakt className="max-w-6xl mx-auto px-4 md:px-8 pt-4 md:pt-4 -mb-2 md:-mb-4" />}
      <Kontoumsaetze initialJahr={jahr} initialMonat={new Date().getMonth() + 1} initial={data} />
    </>
  );
}
