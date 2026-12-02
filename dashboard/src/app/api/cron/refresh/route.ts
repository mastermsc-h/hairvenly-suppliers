import { NextRequest, NextResponse } from "next/server";
import { createServiceClient } from "@/lib/supabase/server";
import {
  cronCollectionSync,
  cronRevenueSync,
  cronRefundsSync,
  cronRepurchaseCompute,
  cronStockSnapshot,
  cronShopifyLinkSync,
} from "@/lib/cron-tasks";

// Vercel Pro: bis 300 s. Mit 60 s wurde der Kollektions-Abgleich (seit Black Week ~60 s allein) ab dem
// 16.11.2026 jede Nacht abgebrochen → shopify_collection_sales blieb auf dem 15.11. stehen.
export const maxDuration = 300;
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const expected = process.env.CRON_SECRET;
  if (!expected) {
    return NextResponse.json({ error: "CRON_SECRET not configured on server" }, { status: 500 });
  }

  // Vercel cron passes Authorization: Bearer <CRON_SECRET>
  const authHeader = req.headers.get("authorization");
  const queryToken = req.nextUrl.searchParams.get("token");
  const valid = authHeader === `Bearer ${expected}` || queryToken === expected;
  if (!valid) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const supabase = createServiceClient();
  const startedMs = Date.now();
  const startedAt = new Date().toISOString();
  const skip = req.nextUrl.searchParams.get("skip")?.split(",") ?? [];
  const results: Record<string, unknown> = { startedAt };

  // Ordered by importance; each task is bounded so the whole run fits into
  // the function limit (maxDuration). If we still approach the limit, remaining tasks
  // are skipped and reported instead of the route dying mid-task (which is
  // exactly what silently killed the nightly sync before this fix).
  const TIME_BUDGET_MS = 240_000;
  const overBudget = () => Date.now() - startedMs > TIME_BUDGET_MS;

  if (!skip.includes("refunds")) {
    results.refunds = await cronRefundsSync(supabase);
  }
  // Katalog ↔ Shopify per Produkt-ID (Titel ändern sich laufend, die ID nie).
  // Früh einsortiert: schnell (~5s), und repurchase läuft bis zur Deadline.
  if (!skip.includes("shopifylinks")) {
    results.shopifyLinks = overBudget()
      ? { skipped: "time budget exceeded" }
      : await cronShopifyLinkSync(supabase);
  }
  if (!skip.includes("collections")) {
    results.collections = overBudget()
      ? { skipped: "time budget exceeded" }
      : await cronCollectionSync(supabase);
  }
  if (!skip.includes("revenue")) {
    results.revenue = overBudget()
      ? { skipped: "time budget exceeded" }
      : await cronRevenueSync(supabase);
  }
  // Vor dem Wiederkauf-Schritt (der nutzt das Budget bis zum Ende — danach wurde der Snapshot
  // an manchen Tagen übersprungen). Leichtgewichtig (2 Sheet-Reads) — Lagerbestand-Snapshot für den
  // Entwicklungs-Chart auf /stock.
  if (!skip.includes("stocksnapshot")) {
    results.stockSnapshot = overBudget()
      ? { skipped: "time budget exceeded" }
      : await cronStockSnapshot(supabase);
  }
  // Incremental by design: it works newest-first and stops at the deadline,
  // so it always returns cleanly and continues on the next run. Previously it
  // tried to process every customer in one pass, never finished, and left
  // recent returns without a repurchase status.
  if (!skip.includes("repurchase")) {
    results.repurchase = overBudget()
      ? { skipped: "time budget exceeded" }
      : await cronRepurchaseCompute(supabase, 60, 7, startedMs + TIME_BUDGET_MS);
  }
  // Produkt-Verkäufe laufen seit 16.11.2026 im eigenen Cron /api/cron/product-sales — hier wurden
  // sie hinter dem Wiederkauf-Schritt (nutzt das Budget bis zum Ende) jede Nacht übersprungen.
  // HY-Score-Eintrag läuft im eigenen Cron /api/cron/hy-score (hier wurde er vom Zeitbudget verdrängt).

  results.finishedAt = new Date().toISOString();
  results.elapsedMs = Date.now() - startedMs;
  console.log("[cron/refresh]", JSON.stringify(results));
  return NextResponse.json(results);
}
