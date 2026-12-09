import { requireProfile, hasFeature } from "@/lib/auth";
import { redirect } from "next/navigation";
import { t, type Locale } from "@/lib/i18n";
import { fetchUnfulfilledPaidOrders, fetchUnfulfilledUnpaidOrders, fetchPartiallyFulfilledPaidOrders, fetchOrderForPack, type PackOrder } from "@/lib/shopify";
import { createClient } from "@/lib/supabase/server";
import PackList from "./pack-list";
import UnpaidList from "./unpaid-list";
import type { OrderNote } from "./order-note-cell";
import BackfillButton from "./backfill-button";
import DemoButton from "./demo-button";
import OrderQrScanner from "./order-qr-scanner";
import { CheckCircle2, Clock } from "lucide-react";

export const dynamic = "force-dynamic";

export interface PackOrderWithStatus extends PackOrder {
  packStatus: "open" | "in_progress" | "verified" | "shipped";
  packedBy: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  slipPrintedAt: string | null;
  slipPrintedBy: string | null;
}

export default async function PackPage() {
  const profile = await requireProfile();
  if (!hasFeature(profile, "shipping")) redirect("/");
  const locale = (profile.language ?? "de") as Locale;

  let orders: PackOrder[] = [];
  let unpaidOrders: PackOrder[] = [];
  let partialOrders: PackOrder[] = [];
  let errorMessage: string | null = null;
  let fetchedCount = 0;
  try {
    [orders, unpaidOrders, partialOrders] = await Promise.all([
      fetchUnfulfilledPaidOrders(), // alle offenen bezahlten Bestellungen (paginiert)
      fetchUnfulfilledUnpaidOrders(250),
      fetchPartiallyFulfilledPaidOrders(), // teilweise ausgeführt → noch offene Artikel nachsenden
    ]);
    fetchedCount = orders.length;
  } catch (e) {
    errorMessage = e instanceof Error ? e.message : String(e);
  }

  // Pack-Status aus Supabase laden und mit Shopify-Orders mergen
  const supabase = await createClient();

  // Reopened-Ausnahmefälle: Sessions die lokal wieder aktiv sind (in_progress/
  // verified), aber in Shopify schon 'fulfilled' → fallen aus der unfulfilled-
  // Query raus. Diese explizit nachladen, damit "erneut bearbeitete"
  // Bestellungen in der Liste sichtbar bleiben.
  try {
    const shopifyNameSet = new Set(orders.map((o) => o.name));
    const reopenCutoff = new Date(Date.now() - 7 * 86_400_000).toISOString();
    const { data: activeSessions } = await supabase
      .from("pack_sessions")
      .select("order_name")
      .in("status", ["in_progress", "verified"])
      .gt("updated_at", reopenCutoff);
    const reopenedNames = (activeSessions ?? [])
      .map((s) => s.order_name)
      .filter((n) => !shopifyNameSet.has(n) && !n.startsWith("#DEMO-"));
    if (reopenedNames.length > 0) {
      // Welche dieser Bestellungen tragen einen aktiven Nachsende-Flag
      // (blocked/ready)? Die bleiben bewusst sichtbar, auch wenn Shopify sie
      // als 'fulfilled' führt (in Klärung / freigegeben).
      const { data: flagRows } = await supabase
        .from("pack_order_notes")
        .select("order_name, flag")
        .in("order_name", reopenedNames)
        .not("flag", "is", null);
      const flaggedNames = new Set((flagRows ?? []).map((r) => r.order_name));

      const fetched = await Promise.all(
        reopenedNames.map((n) => fetchOrderForPack(n).catch(() => null)),
      );
      for (const o of fetched) {
        if (!o) continue;
        // Nur wieder einblenden, wenn es WIRKLICH noch etwas zu tun gibt:
        // nicht vollständig ausgeführt ODER bewusst per Flag freigegeben.
        // Sonst rutschen längst versendete (in Shopify 'fulfilled' +
        // geschlossene) Bestellungen zurück in die Liste, nur weil jemand ihre
        // Pack-Seite geöffnet hat (Öffnen stößt updated_at an → 7-Tage-Fenster).
        const stillOpen = o.displayFulfillmentStatus !== "FULFILLED";
        if (stillOpen || flaggedNames.has(o.name)) orders.push(o);
      }
    }
  } catch {
    // Reopened-Nachladung ist optional — bei Fehler bleibt die Hauptliste intakt
  }

  const orderNames = orders.map((o) => o.name);
  // Status (Session/Druck/Notiz) auch für teilweise ausgeführte Bestellungen laden
  const statusNames = Array.from(new Set([...orderNames, ...partialOrders.map((o) => o.name)]));
  const { data: sessions } = await supabase
    .from("pack_sessions")
    .select("order_name, status, packed_by, started_at, finished_at, profiles:packed_by(display_name, username)")
    .in("order_name", statusNames.length > 0 ? statusNames : [""]);

  const sessionMap = new Map<string, {
    status: string;
    packedBy: string | null;
    startedAt: string | null;
    finishedAt: string | null;
  }>();
  for (const s of sessions ?? []) {
    const profileRel = (s as { profiles?: { display_name?: string | null; username?: string | null } | null }).profiles;
    sessionMap.set(s.order_name, {
      status: s.status,
      packedBy: profileRel?.display_name || profileRel?.username || null,
      startedAt: s.started_at,
      finishedAt: s.finished_at,
    });
  }

  // Lieferschein-Druck-Status (letzter Druck pro Order)
  const { data: printedSlips } = await supabase
    .from("v_printed_slips_latest")
    .select("order_name, printed_at, printed_by_name")
    .in("order_name", statusNames.length > 0 ? statusNames : [""]);
  const slipMap = new Map<string, { printedAt: string; printedBy: string | null }>();
  for (const p of printedSlips ?? []) {
    slipMap.set(p.order_name, { printedAt: p.printed_at, printedBy: p.printed_by_name });
  }

  // Notizen pro Bestellung (paid + unpaid) — eigene Tabelle, da viele offene
  // Bestellungen noch keine Pack-Session haben.
  const noteNames = Array.from(new Set([...statusNames, ...unpaidOrders.map((o) => o.name)]));
  const notesByOrder: Record<string, OrderNote> = {};
  if (noteNames.length > 0) {
    const { data: noteRows } = await supabase
      .from("pack_order_notes")
      .select("order_name, note, flag, updated_at, profiles:updated_by(display_name, username)")
      .in("order_name", noteNames);
    for (const r of noteRows ?? []) {
      const rel = (r as { profiles?: { display_name?: string | null; username?: string | null } | null }).profiles;
      notesByOrder[r.order_name] = {
        note: r.note ?? "",
        by: rel?.display_name || rel?.username || null,
        at: r.updated_at,
        flag: (r as { flag?: "blocked" | "ready" | null }).flag ?? null,
      };
    }
  }

  const withStatus = (o: PackOrder): PackOrderWithStatus => {
    const session = sessionMap.get(o.name);
    const slip = slipMap.get(o.name);
    return {
      ...o,
      packStatus: (session?.status as PackOrderWithStatus["packStatus"]) ?? "open",
      packedBy: session?.packedBy ?? null,
      startedAt: session?.startedAt ?? null,
      finishedAt: session?.finishedAt ?? null,
      slipPrintedAt: slip?.printedAt ?? null,
      slipPrintedBy: slip?.printedBy ?? null,
    };
  };
  const ordersWithStatus: PackOrderWithStatus[] = orders.map(withStatus);
  const partialWithStatus: PackOrderWithStatus[] = partialOrders.map(withStatus);

  // Anzahl orders ohne QR (von der aktuellen Liste) — Hinweis für Backfill-Button
  const ordersWithoutQrInList = orders.filter((o) => !o.hasPackQr).length;

  // Anzahl aktueller unbezahlter (≤14 Tage) — für den Sektions-Chip
  const nowMs = Date.now();
  const unpaidRecentCount = unpaidOrders.filter(
    (o) => Math.floor((nowMs - new Date(o.createdAt).getTime()) / 86_400_000) <= 14,
  ).length;

  return (
    <div className="p-4 md:p-8 space-y-6 max-w-7xl">
      <header className="flex flex-col md:flex-row md:items-end md:justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-neutral-900">
            {t(locale, "shipping.title")}
          </h1>
          <p className="text-sm text-neutral-500 mt-1">{t(locale, "shipping.subtitle")}</p>
          <p className="text-xs text-neutral-400 mt-1">
            Shopify-Fetch: <strong>{fetchedCount}</strong> Bestellungen geladen
            {ordersWithoutQrInList > 0 ? ` · ${ordersWithoutQrInList} ohne QR-Metafield` : " · alle haben QR"}
          </p>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          {fetchedCount > 0 && (
            <a
              href="/pack/print-all"
              target="_blank"
              rel="noopener"
              className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-white border border-neutral-300 text-neutral-900 text-sm font-medium hover:bg-neutral-50 transition"
              title="Druckt alle noch NICHT gedruckten Lieferscheine. Bereits gedruckte nachdrucken: Drucker-Symbol in der Zeile."
            >
              🧾 Alle Lieferscheine drucken
              <span className="text-xs text-neutral-500">
                ({ordersWithStatus.filter((o) => !o.slipPrintedAt).length} neu)
              </span>
            </a>
          )}
          <a
            href="/pack/zubehoer-code"
            target="_blank"
            rel="noopener"
            className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-white border border-neutral-300 text-neutral-900 text-sm font-medium hover:bg-neutral-50 transition"
            title="Universellen Zubehör-Scan-Code drucken (für Zubehör/Pflege/Schulungen)"
          >
            🏷️ Zubehör-Code
          </a>
          <a
            href="/pack/kamera"
            className="flex items-center gap-1.5 px-3 py-2 rounded-lg bg-white border border-neutral-300 text-neutral-900 text-sm font-medium hover:bg-neutral-50 transition"
            title="iPhone dauerhaft als Beweisfoto-Kamera: folgt automatisch der gerade gepackten Bestellung"
          >
            📷 Kamera-Station (iPhone)
          </a>
          <OrderQrScanner />
          <BackfillButton />
          <DemoButton />
        </div>
      </header>

      {errorMessage ? (
        <div className="bg-red-50 border border-red-200 text-red-800 rounded-2xl p-4 text-sm">
          <div className="font-medium mb-1">Fehler beim Laden:</div>
          <pre className="whitespace-pre-wrap">{errorMessage}</pre>
        </div>
      ) : (
        <>
          {/* Sektion 1: bezahlt & versandbereit */}
          <section className="space-y-3">
            <div className="flex items-center gap-2">
              <CheckCircle2 size={18} className="text-emerald-600" />
              <h2 className="text-lg font-semibold text-neutral-900">
                Bezahlt &amp; versandbereit
              </h2>
              <span className="text-xs font-medium text-neutral-500 bg-neutral-100 rounded-full px-2 py-0.5">
                {ordersWithStatus.length}
              </span>
            </div>
            <p className="text-sm text-neutral-500 -mt-1">
              Diese Bestellungen sind <strong>bezahlt</strong>, aber noch <strong>nicht versendet</strong> — sie können jetzt gepackt werden.
            </p>
            <PackList
              orders={ordersWithStatus}
              partialOrders={partialWithStatus}
              locale={locale}
              notes={notesByOrder}
            />
          </section>

          {/* Sektion 2: noch nicht bezahlt */}
          <section className="space-y-3 pt-4">
            <div className="flex items-center gap-2">
              <Clock size={18} className="text-amber-500" />
              <h2 className="text-lg font-semibold text-neutral-900">
                Noch nicht bezahlt
              </h2>
              <span className="text-xs font-medium text-neutral-500 bg-neutral-100 rounded-full px-2 py-0.5">
                {unpaidRecentCount} aktuell
              </span>
            </div>
            <p className="text-sm text-neutral-500 -mt-1">
              Offene Bestellungen die noch <strong>auf Zahlung warten</strong> (z.B. Vorkasse) — noch nicht versandbereit. Ältere als 14 Tage sind eingeklappt; überfällige farblich markiert.
            </p>
            <UnpaidList orders={unpaidOrders} locale={locale} notes={notesByOrder} />
          </section>
        </>
      )}
    </div>
  );
}
