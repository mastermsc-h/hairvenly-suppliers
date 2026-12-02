import { createServiceClient } from "@/lib/supabase/server";
import { ladeBankAuffaelligkeiten } from "@/lib/bank/auffaelligkeiten-laden";
import AuffaelligkeitenBanner from "./auffaelligkeiten-banner";

/**
 * Warnbanner ganz oben auf der Kontoumsätze-Seite (Server-Teil). Ein Fehler darf die Seite
 * nie brechen → dann nichts anzeigen.
 */
export default async function BankAuffaelligkeiten({ className }: { className?: string }) {
  const daten = await ladeBankAuffaelligkeiten(createServiceClient()).catch((e) => {
    console.warn("[bank-auffaelligkeiten]", e instanceof Error ? e.message : e);
    return null;
  });
  if (!daten) return null;
  return (
    <div className={className}>
      <AuffaelligkeitenBanner warnungen={daten.offen} geprueftAm={daten.geprueftAm} />
    </div>
  );
}
