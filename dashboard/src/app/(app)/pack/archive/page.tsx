import { requireProfile, hasFeature } from "@/lib/auth";
import { redirect } from "next/navigation";
import { t, type Locale } from "@/lib/i18n";
import { createClient } from "@/lib/supabase/server";
import ArchiveList from "./archive-list";

export const dynamic = "force-dynamic";

export interface ArchivedSession {
  id: string;
  orderName: string;
  orderNumberClean: string;
  shopifyOrderId: number | null;
  customerName: string | null;
  status: string;
  finishedAt: string | null;
  fulfilledAt: string | null;
  startedAt: string | null;
  packedByName: string | null;
  notes: string | null;
  itemCount: number;
  photoCount: number;
  slipPrintedAt: string | null;
  slipPrintedBy: string | null;
}

function defaultRange(): { from: string; to: string } {
  const to = new Date();
  const from = new Date();
  from.setDate(from.getDate() - 30);
  return {
    from: from.toISOString().slice(0, 10),
    to: to.toISOString().slice(0, 10),
  };
}

export default async function ArchivePage({
  searchParams,
}: {
  searchParams: Promise<{ from?: string; to?: string }>;
}) {
  const profile = await requireProfile();
  if (!hasFeature(profile, "shipping")) redirect("/");
  const locale = (profile.language ?? "de") as Locale;
  const sp = await searchParams;
  const def = defaultRange();
  const from = sp.from && /^\d{4}-\d{2}-\d{2}$/.test(sp.from) ? sp.from : def.from;
  const to = sp.to && /^\d{4}-\d{2}-\d{2}$/.test(sp.to) ? sp.to : def.to;
  const fromIso = `${from}T00:00:00Z`;
  const toIso = `${to}T23:59:59Z`;

  const supabase = await createClient();

  // Gesamtzahl im Zeitraum ermitteln (ungekappt), damit wir NIE still abschneiden.
  const { count: totalInRange } = await supabase
    .from("pack_sessions")
    .select("id", { count: "exact", head: true })
    .in("status", ["verified", "shipped"])
    .gte("finished_at", fromIso)
    .lte("finished_at", toIso);

  // Alle Treffer im Zeitraum seitenweise laden (statt hartem .limit(1000), das die
  // ältesten Zeilen in weiten Zeiträumen unsichtbar machte). Sicherheits-Obergrenze
  // nur gegen Extremfälle; wird sie erreicht, warnt die UI sichtbar.
  const PAGE = 1000;
  const MAX_ROWS = 5000;
  const target = Math.min(totalInRange ?? 0, MAX_ROWS);
  const rows: Array<Record<string, unknown>> = [];
  for (let offset = 0; offset < target; offset += PAGE) {
    const { data: batch } = await supabase
      .from("pack_sessions")
      .select(
        "id, order_name, shopify_order_id, customer_name, status, started_at, finished_at, fulfilled_at, expected_items, notes, profiles:packed_by(display_name, username)",
      )
      .in("status", ["verified", "shipped"])
      .gte("finished_at", fromIso)
      .lte("finished_at", toIso)
      .order("finished_at", { ascending: false, nullsFirst: false })
      .order("id", { ascending: false }) // stabiler Tiebreaker für die Seitenpaginierung
      .range(offset, offset + PAGE - 1);
    if (!batch || batch.length === 0) break;
    rows.push(...(batch as Array<Record<string, unknown>>));
    if (batch.length < PAGE) break;
  }
  const capped = (totalInRange ?? 0) > rows.length;

  // Große .in()-Listen (tausende IDs) würden PostgREST sprengen → in Blöcken laden.
  async function chunkedIn<T>(
    table: string,
    column: string,
    select: string,
    values: string[],
    chunk = 200,
  ): Promise<T[]> {
    const out: T[] = [];
    for (let i = 0; i < values.length; i += chunk) {
      const slice = values.slice(i, i + chunk);
      if (slice.length === 0) continue;
      const { data } = await supabase.from(table).select(select).in(column, slice);
      if (data) out.push(...(data as T[]));
    }
    return out;
  }

  // Foto-Counts pro Session laden
  const sessionIds = rows.map((r) => r.id as string);
  const photoRows = await chunkedIn<{ session_id: string }>(
    "pack_photos",
    "session_id",
    "session_id",
    sessionIds,
  );
  const photoCounts = new Map<string, number>();
  for (const p of photoRows) {
    photoCounts.set(p.session_id, (photoCounts.get(p.session_id) ?? 0) + 1);
  }

  // Lieferschein-Druck-Status pro Order laden
  const archiveOrderNames = rows.map((r) => r.order_name as string);
  const printedSlips = await chunkedIn<{ order_name: string; printed_at: string; printed_by_name: string | null }>(
    "v_printed_slips_latest",
    "order_name",
    "order_name, printed_at, printed_by_name",
    archiveOrderNames,
  );
  const slipMap = new Map<string, { printedAt: string; printedBy: string | null }>();
  for (const p of printedSlips ?? []) {
    slipMap.set(p.order_name, { printedAt: p.printed_at, printedBy: p.printed_by_name });
  }

  const sessions: ArchivedSession[] = rows.map((r) => {
    const profileRel = (r as { profiles?: { display_name?: string | null; username?: string | null } | null }).profiles;
    const orderName = r.order_name as string;
    const id = r.id as string;
    const items = Array.isArray(r.expected_items) ? r.expected_items.length : 0;
    const slip = slipMap.get(orderName);
    return {
      id,
      orderName,
      orderNumberClean: orderName.replace(/^#/, ""),
      shopifyOrderId: (r.shopify_order_id as number | null) ?? null,
      customerName: (r.customer_name as string | null) ?? null,
      status: r.status as string,
      startedAt: (r.started_at as string | null) ?? null,
      finishedAt: (r.finished_at as string | null) ?? null,
      fulfilledAt: (r.fulfilled_at as string | null) ?? null,
      packedByName: profileRel?.display_name || profileRel?.username || null,
      notes: (r.notes as string | null) ?? null,
      itemCount: items,
      photoCount: photoCounts.get(id) ?? 0,
      slipPrintedAt: slip?.printedAt ?? null,
      slipPrintedBy: slip?.printedBy ?? null,
    };
  });

  return (
    <div className="p-4 md:p-8 space-y-6 max-w-7xl">
      <header>
        <h1 className="text-2xl font-semibold text-neutral-900">
          {t(locale, "shipping.archive_title")}
        </h1>
        <p className="text-sm text-neutral-500 mt-1">
          {t(locale, "shipping.archive_subtitle")}
        </p>
      </header>
      <ArchiveList
        sessions={sessions}
        locale={locale}
        from={from}
        to={to}
        totalInRange={totalInRange ?? sessions.length}
        capped={capped}
        maxRows={MAX_ROWS}
      />
    </div>
  );
}
