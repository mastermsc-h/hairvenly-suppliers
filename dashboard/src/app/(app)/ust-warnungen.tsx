import { createServiceClient } from "@/lib/supabase/server";
import { ladeUstWarnungen } from "@/lib/steuer/ust-pruefung";
import UstWarnWidget from "./ust-warn-widget";

/**
 * USt-Wächter (Server-Teil): Fehler in den Umsatzsteuer-Voranmeldungen (Salon nicht gemeldet, EUSt nicht
 * abgezogen, nächste VA). Nur für Admins mit Finanz-Zugriff einbinden. Ein Fehler darf die Seite nie
 * brechen → dann einfach nichts anzeigen.
 */
export default async function UstWarnungen({ className, kompakt = false }: { className?: string; kompakt?: boolean }) {
  const stand = await ladeUstWarnungen(createServiceClient()).catch((e) => {
    console.warn("[ust-warnungen]", e instanceof Error ? e.message : e);
    return null;
  });
  if (!stand?.offen.length) return null;
  return (
    <div className={className}>
      <UstWarnWidget stand={stand} kompakt={kompakt} />
    </div>
  );
}
