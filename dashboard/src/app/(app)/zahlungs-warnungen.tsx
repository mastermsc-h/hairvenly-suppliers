import { createServiceClient } from "@/lib/supabase/server";
import { ladeZahlungsWarnungen } from "@/lib/bank/zahlungs-pruefung";
import ZahlungsWarnWidget from "./zahlungs-warn-widget";

/**
 * Warn-Widget für verdächtige Lieferantenzahlungen (Server-Teil). Nur für Admins/Mitarbeiter mit
 * Finanz-Zugriff einbinden. Ein Fehler darf die Seite nie brechen → dann einfach nichts anzeigen.
 */
export default async function ZahlungsWarnungen({ className, kompakt = false }: { className?: string; kompakt?: boolean }) {
  const daten = await ladeZahlungsWarnungen(createServiceClient()).catch((e) => {
    console.warn("[zahlungs-warnungen]", e instanceof Error ? e.message : e);
    return null;
  });
  if (!daten?.offen.length) return null;
  return (
    <div className={className}>
      <ZahlungsWarnWidget warnungen={daten.offen} kompakt={kompakt} />
    </div>
  );
}
