import { requireFeature } from "@/lib/auth";
import { ladeUstProtokollStand, type ProtokollStand } from "@/lib/steuer/ust-protokolle";
import Protokolle from "./protokolle";

export default async function TransfersPage({ searchParams }: { searchParams: Promise<{ jahr?: string }> }) {
  await requireFeature("finances");
  const sp = await searchParams;
  const jahr = Number(sp.jahr) || new Date().getFullYear();
  let stand: ProtokollStand | null = null;
  let fehler: string | null = null;
  try {
    stand = await ladeUstProtokollStand(jahr);
  } catch (e) {
    console.error("[transfers] Protokolle", e);
    fehler = e instanceof Error ? e.message : String(e);
  }

  return (
    <div className="p-4 md:p-8 max-w-6xl mx-auto space-y-6">
      <div>
        <h1 className="text-xl font-semibold text-neutral-900">Übertragungsprotokolle</h1>
        <p className="text-sm text-neutral-500 mt-1">
          USt-Voranmeldungen vom Steuerberater: abgelegt und automatisch gegen Shop, Salon-Konto, Zoll-Abbuchungen und Konto geprüft.
        </p>
      </div>
      {fehler && <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800">Protokolle konnten nicht geladen werden: {fehler}</div>}
      {stand && <Protokolle stand={stand} />}
    </div>
  );
}
