import Link from "next/link";
import { ExternalLink, Package, Wallet, Plus, Archive, Weight, Split, Truck } from "lucide-react";
import SupplierLieferscheinButton from "./supplier-lieferschein-button";
import ShipmentSubRow from "./shipment-subrow";
import ToggleShipmentsButton from "./toggle-shipments-button";
import { createClient } from "@/lib/supabase/server";
import { requireProfile, hasFeature } from "@/lib/auth";
import { usd, date } from "@/lib/format";
import { type OrderWithTotals, type OrderDocument, type Supplier } from "@/lib/types";
import { buildMonthlyStats } from "@/lib/stats";
import { t, type Locale } from "@/lib/i18n";
import QuickDocs from "./orders/[id]/quick-docs";
import DocIndicators from "./orders/[id]/doc-indicators";
import AvatarUpload from "./avatar-upload";
import OverviewDoc from "./overview-doc";
import SupplierCard from "./supplier-card";
import SupplierList from "./supplier-list";
import TrackingLink from "./tracking-link";
import TrackingCell from "./tracking-cell";
import ShipmentsCell, { ShipmentProgress } from "./shipments-cell";
import NotesCell from "./notes-cell";
import SupplierProfile from "./supplier-profile";
import StatusDropdown from "./orders/[id]/status-dropdown";
import OpenAmount from "./open-amount";
import ZahlungsWarnungen from "./zahlungs-warnungen";
import UstWarnungen from "./ust-warnungen";
import { sumOpen } from "@/lib/order-debt";
import { ladeRatenTermine } from "@/lib/liquiditaet/daten";
import { VolumeChart, DebtChart } from "./charts";
import SupplierKgBars, { type SupplierKgRow } from "./supplier-kg-bars";
import { publicAvatarUrl, publicOverviewUrl } from "@/lib/storage";

export default async function DashboardPage() {
  const profile = await requireProfile();
  const supabase = await createClient();
  const locale = (profile.language ?? "de") as Locale;

  const isSupplierRole = profile.role === "supplier";
  const mySupplierId = profile.supplier_id;

  // Build scoped queries: suppliers only see their own data
  let ordersQuery = supabase.from("orders_with_totals").select("*");
  let suppliersQuery = supabase.from("suppliers").select("*");
  if (isSupplierRole && mySupplierId) {
    ordersQuery = ordersQuery.eq("supplier_id", mySupplierId);
    suppliersQuery = suppliersQuery.eq("id", mySupplierId);
  }

  const [{ data: orders }, { data: suppliers }, { data: documents }, { data: payments }, { data: shipmentsData }, { data: itemsShipMap }] =
    await Promise.all([
      ordersQuery.order("created_at", { ascending: false }),
      suppliersQuery.order("sort_order").order("name"),
      supabase
        .from("documents")
        .select("*")
        .in("kind", ["supplier_invoice", "payment_proof", "customs_document", "waybill", "order_overview", "packing_details"]),
      supabase.from("payments").select("paid_at, amount"),
      supabase
        .from("order_shipments")
        .select("id, order_id, label, tracking_number, tracking_url, eta, shipped_at, arrived_at")
        .order("created_at"),
      supabase.from("order_items").select("order_id, shipment_id"),
    ]);

  const list = (orders ?? []) as OrderWithTotals[];
  const supplierList = (suppliers ?? []) as Supplier[];
  const docsByOrder = new Map<string, OrderDocument[]>();
  for (const d of (documents ?? []) as OrderDocument[]) {
    const arr = docsByOrder.get(d.order_id) ?? [];
    arr.push(d);
    docsByOrder.set(d.order_id, arr);
  }
  // Shipments grouped by order_id (with full tracking/eta info)
  type ShipmentLite = {
    id: string;
    order_id: string;
    label: string | null;
    tracking_number: string | null;
    tracking_url: string | null;
    eta: string | null;
    shipped_at: string | null;
    arrived_at: string | null;
  };
  const shipmentsByOrder = new Map<string, ShipmentLite[]>();
  for (const s of (shipmentsData ?? []) as ShipmentLite[]) {
    if (!shipmentsByOrder.has(s.order_id)) shipmentsByOrder.set(s.order_id, []);
    shipmentsByOrder.get(s.order_id)!.push(s);
  }
  const ordersWithShipments = new Set(shipmentsByOrder.keys());
  // Track which orders still have items NOT assigned to any Teillieferung
  const unassignedByOrder = new Set<string>();
  for (const it of (itemsShipMap ?? []) as { order_id: string; shipment_id: string | null }[]) {
    if (!it.shipment_id) unassignedByOrder.add(it.order_id);
  }

  // Ausgeblendete Bestellungen zählen nicht zu Schulden/Rechnungssummen: ihr Betrag wird
  // über eine eigene (Sammel-)Position erfasst, sonst wäre er doppelt drin.
  const isCounted = (o: OrderWithTotals) => o.status !== "hidden";
  // Echte Schulden nur für abgeschickte Ware; bestellte/produzierte Ware = kommende Zahlungen
  const totalOpen = sumOpen(list, "due");
  const totalUpcoming = sumOpen(list, "upcoming");
  // Archive rules:
  //   - cancelled → immer archivierbar (Rechnung wird i.d.R. nicht erwartet)
  //   - hidden → immer archivierbar (bewusst ausgeblendet, z.B. Sammelrechnung)
  //   - stocked → nur wenn Rechnungssumme erfasst UND vollständig bezahlt
  //     (sonst weiß man nicht ob noch was offen ist — Bestellung bleibt sichtbar)
  // Suppliers wir noch Geld schulden bleiben damit aktiv sichtbar.
  const isArchivable = (o: OrderWithTotals) => {
    if (o.status === "cancelled" || o.status === "hidden") return true;
    // Manuelle Positionen nie automatisch archivieren — nur per Status "Ausgeblendet"
    if (o.status !== "stocked") return false;
    if (o.invoice_total == null || Number(o.invoice_total) <= 0) return false;
    return Number(o.remaining_balance ?? 0) <= 0.009;
  };
  const activeOrders = list.filter((o) => !isArchivable(o)).length;
  const archivedCount = list.filter(isArchivable).length;

  // Kg pro Lieferant: gesamt bestellt + davon unterwegs
  const kgRows: SupplierKgRow[] = supplierList
    .map((s) => {
      const mine = list.filter((o) => o.supplier_id === s.id && o.status !== "cancelled");
      const total = mine.reduce((sum, o) => sum + Number(o.weight_kg ?? 0), 0);
      const transit = mine
        .filter(
          (o) =>
            o.status === "shipped" ||
            o.status === "in_customs" ||
            !!o.tracking_number,
        )
        .reduce((sum, o) => sum + Number(o.weight_kg ?? 0), 0);
      return { name: s.name, total, transit };
    })
    .filter((r) => r.total > 0);

  const monthly = buildMonthlyStats(
    list.filter(isCounted).map((o) => ({ created_at: o.created_at, invoice_total: o.invoice_total })),
    (payments ?? []) as { paid_at: string; amount: number | null }[],
    12,
  );

  // Suppliers always see their own financial data and documents
  const showInvoices = hasFeature(profile, "invoices") || isSupplierRole;
  // Geplante Ratentermine (Ebru/manuelle Positionen) — gleicher Plan wie die Liquiditätsvorschau
  const ratenTermine: Record<string, string[]> = !isSupplierRole && hasFeature(profile, "finances") ? await ladeRatenTermine().catch(() => ({})) : {};
  const showAllDocs = hasFeature(profile, "documents") || isSupplierRole;
  const showPackingLists = hasFeature(profile, "packing_lists") || showAllDocs;
  // Documents column is visible if user can see at least one kind
  const showDocs = showAllDocs || showPackingLists;
  const showDebt = hasFeature(profile, "debt") || isSupplierRole;
  const canEditOrder = profile.is_admin || isSupplierRole;

  // Filter docs map per row to what the current user is allowed to see
  function visibleDocsFor(orderId: string) {
    const all = docsByOrder.get(orderId) ?? [];
    if (showAllDocs) return all;
    if (showPackingLists) return all.filter((d) => d.kind === "packing_details");
    return [];
  }

  return (
    <div className="p-4 md:p-8 space-y-6 md:space-y-8 max-w-7xl">
      <header className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold text-neutral-900">{t(locale, "nav.overview")}</h1>
          <p className="text-sm text-neutral-500 mt-1">{t(locale, "dashboard.subtitle")}</p>
        </div>
        <Link
          href="/orders/archive"
          className="inline-flex items-center gap-1.5 text-xs text-neutral-600 hover:text-neutral-900 px-3 py-2 rounded-lg border border-neutral-300 hover:bg-neutral-50 transition self-start"
        >
          <Archive size={14} /> {t(locale, "orders.archive")}
          {archivedCount > 0 && (
            <span className="ml-1 px-1.5 py-0.5 rounded-full bg-neutral-100 text-neutral-600 text-[10px] font-medium">
              {archivedCount}
            </span>
          )}
        </Link>
      </header>

      {/* Verdächtige Lieferantenzahlungen — klein, ausklappbar */}
      {!isSupplierRole && profile.is_admin && hasFeature(profile, "finances") && <ZahlungsWarnungen kompakt />}
      {/* Fehler in den USt-Voranmeldungen (Salon nicht gemeldet, EUSt nicht abgezogen …) */}
      {!isSupplierRole && profile.is_admin && hasFeature(profile, "finances") && <UstWarnungen kompakt />}

      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <Stat
          label={t(locale, "dashboard.active_orders")}
          value={activeOrders.toString()}
          icon={<Package size={18} />}
          color="indigo"
        />
        {showDebt && (
          <Stat
            label={profile.is_admin ? t(locale, "dashboard.open_debt") : t(locale, "dashboard.open_amount")}
            value={usd(totalOpen)}
            sub={totalUpcoming > 0 ? `+ ${usd(totalUpcoming)} ${t(locale, "dashboard.upcoming_payments")}` : undefined}
            icon={<Wallet size={18} />}
            color="rose"
          />
        )}
        {hasFeature(profile, "supplier_kg") && (
          <div className="sm:col-span-2 bg-white rounded-2xl border border-neutral-200 p-5 shadow-sm">
            <div className="flex items-center justify-between mb-3">
              <div className="text-xs text-neutral-500 uppercase tracking-wide">
                {t(locale, "dashboard.kg_per_supplier")}
              </div>
              <div className="flex items-center gap-3 text-[10px] text-neutral-500">
                <span className="inline-flex items-center gap-1">
                  <span className="w-2.5 h-2.5 rounded-sm bg-indigo-200" /> {t(locale, "dashboard.ordered_total")}
                </span>
                <span className="inline-flex items-center gap-1">
                  <span className="w-2.5 h-2.5 rounded-sm bg-indigo-600" /> {t(locale, "dashboard.in_transit")}
                </span>
              </div>
            </div>
            <SupplierKgBars rows={kgRows} />
          </div>
        )}
      </section>

      <section>
        <h2 className="text-lg font-semibold text-neutral-900 mb-1">{t(locale, "dashboard.orders_per_supplier")}</h2>
        <p className="text-xs text-neutral-500 mb-4">
          {t(locale, "dashboard.orders_subtitle")}
        </p>

        <SupplierList
          isAdmin={profile.is_admin}
          items={supplierList.map((s) => {
            const sOrders = list.filter((o) => o.supplier_id === s.id);
            const openOrders = sOrders
              .filter((o) => !isArchivable(o))
              .sort((a, b) => {
                const da = a.order_date ?? a.created_at;
                const db = b.order_date ?? b.created_at;
                return db.localeCompare(da);
              });
            const open = sumOpen(sOrders, "due");
            const upcoming = sumOpen(sOrders, "upcoming");
            const invoiced = sOrders.filter(isCounted).reduce((sum, o) => sum + Number(o.invoice_effective ?? 0), 0);

            const avatarUrl = publicAvatarUrl(s.avatar_path);
            const overviewUrl = publicOverviewUrl(s.overview_doc_path);
            const showOverview = hasFeature(profile, "overview_docs") && (profile.is_admin || s.overview_visible_to_supplier);

            const header = (
              <div className="px-3 py-3 md:px-4 md:py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <AvatarUpload
                    supplierId={s.id}
                    url={avatarUrl}
                    name={s.name}
                    isAdmin={profile.is_admin}
                  />
                  <div className="min-w-0">
                    <SupplierProfile supplier={s} isAdmin={profile.is_admin}>
                      <div className="font-semibold text-neutral-900 truncate">{s.name}</div>
                    </SupplierProfile>
                    <div className="text-xs text-neutral-500 mt-0.5">
                      {sOrders.length} {t(locale, "dashboard.orders_count")} · {openOrders.length} {t(locale, "dashboard.active_count")}
                      {showInvoices && <>{" "}· {t(locale, "dashboard.invoice_label")} {usd(invoiced)}</>}
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-4 sm:gap-5 shrink-0 pl-12 sm:pl-0">
                  {showOverview && (
                    <OverviewDoc
                      supplierId={s.id}
                      url={overviewUrl}
                      path={s.overview_doc_path}
                      label={s.overview_doc_label}
                      visibleToSupplier={s.overview_visible_to_supplier}
                      isAdmin={profile.is_admin}
                      locale={locale}
                    />
                  )}
                  {hasFeature(profile, "debt") && (
                    <div className="text-right">
                      <div className="text-[10px] text-neutral-500 uppercase tracking-wide">{t(locale, "dashboard.open_label")}</div>
                      <div className={`text-xl font-semibold ${open > 0 ? "text-rose-600" : "text-neutral-900"}`}>
                        {usd(open)}
                      </div>
                      {upcoming > 0 && (
                        <div className="text-[10px] text-neutral-400" title={t(locale, "dashboard.upcoming_hint")}>
                          + {usd(upcoming)} {t(locale, "dashboard.upcoming_short")}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            );

            const addBtn = (
              <div className="px-4 md:px-5 py-2 border-t border-neutral-100 bg-neutral-50/40 flex items-center gap-4 flex-wrap">
                <Link
                  href={`/orders/new?supplier_id=${s.id}`}
                  className="inline-flex items-center gap-1 text-xs text-neutral-500 hover:text-indigo-700"
                >
                  <Plus size={14} /> {t(locale, "dashboard.new_order")}
                </Link>
                {profile.is_admin && (
                  <>
                    <Link
                      href={`/inbound-deliveries?supplier=${s.id}`}
                      className="inline-flex items-center gap-1 text-xs text-neutral-500 hover:text-purple-700"
                    >
                      <Truck size={14} /> Wareneingänge
                    </Link>
                    <SupplierLieferscheinButton supplierId={s.id} supplierName={s.name} />
                  </>
                )}
              </div>
            );

            const body =
              openOrders.length === 0 ? (
                <div>
                  <div className="px-4 md:px-5 py-6 text-center text-sm text-neutral-400 border-t border-neutral-100">
                    {t(locale, "dashboard.no_active_orders")}
                  </div>
                  {addBtn}
                </div>
              ) : (
                <div className="border-t border-neutral-100">
                  {/* Desktop table */}
                  <table className="hidden md:table w-full text-sm">
                    <thead className="bg-neutral-50/60 text-left text-xs uppercase text-neutral-500">
                      <tr>
                        <th className="px-5 py-2.5 font-medium">{t(locale, "table.label")}</th>
                        <th className="px-5 py-2.5 font-medium">{t(locale, "table.status")}</th>
                        <th className="px-5 py-2.5 font-medium">{t(locale, "table.eta")}</th>
                        {showDocs && <th className="px-5 py-2.5 font-medium">{t(locale, "table.documents")}</th>}
                        {showInvoices && <th className="px-5 py-2.5 font-medium text-right">{t(locale, "table.invoice")}</th>}
                        {showInvoices && <th className="px-5 py-2.5 font-medium text-right">{t(locale, "table.open")}</th>}
                        <th className="px-5 py-2.5 font-medium">{t(locale, "table.notes")}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-neutral-100">
                      {openOrders.map((o) => [
                        <tr key={o.id} className="odd:bg-white even:bg-neutral-50/60 hover:bg-indigo-50/40 transition">
                          <td className="px-5 py-2.5">
                            <div className="inline-flex items-center gap-1.5">
                              <Link
                                href={`/orders/${o.id}`}
                                className="font-medium text-indigo-700 hover:text-indigo-900 hover:underline"
                              >
                                {o.label}
                              </Link>
                              {ordersWithShipments.has(o.id) && (
                                <ToggleShipmentsButton
                                  orderId={o.id}
                                  count={(shipmentsByOrder.get(o.id) ?? []).length}
                                />
                              )}
                            </div>
                            {(o.tags ?? []).length > 0 && (
                              <div className="flex items-center gap-1 mt-0.5">
                                {(o.tags as string[]).map((tag: string) => (
                                  <span key={tag} className="inline-flex px-1.5 py-0.5 rounded text-[9px] font-medium bg-neutral-100 text-neutral-500">
                                    {tag}
                                  </span>
                                ))}
                              </div>
                            )}
                          </td>
                          <td className="px-5 py-2.5">
                            <div className="flex flex-col items-start gap-0.5">
                              {canEditOrder ? (
                                <StatusDropdown orderId={o.id} currentStatus={o.status} locale={locale} />
                              ) : (
                                <StatusBadge status={o.status} locale={locale} />
                              )}
                              <ShipmentProgress shipments={shipmentsByOrder.get(o.id) ?? []} hasUnassignedItems={unassignedByOrder.has(o.id)} />
                            </div>
                          </td>
                          <td className="px-5 py-2.5 text-neutral-700 align-top">
                            {date(o.eta)}
                            {o.weight_kg != null && Number(o.weight_kg) > 0 && (
                              <div className="text-[10px] text-neutral-500 inline-flex items-center gap-0.5 mt-0.5">
                                <Weight size={10} className="text-neutral-400" />
                                {Number(o.weight_kg)} kg
                              </div>
                            )}
                            <TrackingCell
                              orderId={o.id}
                              number={o.tracking_number}
                              url={o.tracking_url}
                              canEdit={canEditOrder}
                              maxWidth={140}
                              locale={locale}
                            />
                          </td>
                          {showDocs && (
                            <td className="px-5 py-2.5">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <QuickDocs documents={visibleDocsFor(o.id)} compact paidTotal={o.paid_total} remainingBalance={o.remaining_balance} locale={locale} hideFinancials={!showInvoices} />
                                <DocIndicators documents={visibleDocsFor(o.id)} />
                              </div>
                              {(() => {
                                const inv = visibleDocsFor(o.id).find((d) => d.kind === "supplier_invoice");
                                return inv ? (
                                  <div className="text-[9px] text-neutral-400 truncate max-w-[180px] mt-0.5">{inv.file_name}</div>
                                ) : null;
                              })()}
                            </td>
                          )}
                          {showInvoices && (
                            <td className="px-5 py-2.5 text-right text-neutral-700">
                              {o.invoice_is_estimated ? <span className="italic text-neutral-500" title={t(locale, "order.invoice_estimated_hint")}>≈ {usd(o.invoice_effective)}</span> : usd(o.invoice_total)}
                            </td>
                          )}
                          {showInvoices && (
                            <td className="px-5 py-2.5 text-right font-medium text-neutral-900">
                              <OpenAmount order={o} locale={locale} raten={ratenTermine[o.id]} />
                            </td>
                          )}
                          <td className="px-5 py-2.5 align-top">
                            <NotesCell
                              orderId={o.id}
                              notes={o.notes}
                              canEdit={canEditOrder}
                              locale={locale}
                            />
                          </td>
                        </tr>,
                        // Sub-Rows: pro Teillieferung eine eigene Zeile mit
                        // Status / Liefertermin / Lieferschein-Dokument
                        ...(shipmentsByOrder.get(o.id) ?? []).map((ship, sIdx) => {
                          const shipDocs = (visibleDocsFor(o.id) ?? []).filter((d) => d.shipment_id === ship.id);
                          const restCols = (showInvoices ? 2 : 0) + 1; // Invoice/Open + Notes
                          return (
                            <ShipmentSubRow
                              key={`sub-${ship.id}`}
                              shipment={ship}
                              index={sIdx}
                              docs={shipDocs}
                              canEdit={profile.is_admin}
                              colspan_invoice={restCols}
                            />
                          );
                        }),
                      ])}
                    </tbody>
                  </table>
                  {/* Mobile card list */}
                  <div className="md:hidden divide-y divide-neutral-100">
                    {openOrders.map((o) => (
                      <Link key={`mobile-${o.id}`} href={`/orders/${o.id}`} className="block px-4 py-3 odd:bg-white even:bg-neutral-50/60 hover:bg-indigo-50/40 active:bg-indigo-50/60 transition">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="font-medium text-indigo-700 text-sm truncate inline-flex items-center gap-1">
                              {o.label}
                              {ordersWithShipments.has(o.id) && (
                                <Split size={11} className="text-amber-600 shrink-0" />
                              )}
                            </div>
                            {(o.tags ?? []).length > 0 && (
                              <div className="flex gap-1 mt-0.5">
                                {(o.tags as string[]).map((tag: string) => (
                                  <span key={tag} className="inline-flex px-1.5 py-0.5 rounded text-[9px] font-medium bg-neutral-100 text-neutral-500">{tag}</span>
                                ))}
                              </div>
                            )}
                            <div className="flex items-center gap-2 mt-1 flex-wrap">
                              {canEditOrder ? (
                                <StatusDropdown orderId={o.id} currentStatus={o.status} locale={locale} />
                              ) : (
                                <StatusBadge status={o.status} locale={locale} />
                              )}
                              <ShipmentProgress shipments={shipmentsByOrder.get(o.id) ?? []} hasUnassignedItems={unassignedByOrder.has(o.id)} />
                              {o.eta && <span className="text-xs text-neutral-500">{date(o.eta)}</span>}
                              {o.weight_kg != null && Number(o.weight_kg) > 0 && (
                                <span className="text-xs text-neutral-500 inline-flex items-center gap-0.5">
                                  <Weight size={10} className="text-neutral-400" />
                                  {Number(o.weight_kg)} kg
                                </span>
                              )}
                            </div>
                            {(() => {
                              const ships = shipmentsByOrder.get(o.id);
                              if (ships && ships.length > 0) {
                                return <div className="mt-1"><ShipmentsCell shipments={ships} canEdit={profile.is_admin} /></div>;
                              }
                              return (
                                <TrackingCell
                                  orderId={o.id}
                                  number={o.tracking_number}
                                  url={o.tracking_url}
                                  canEdit={canEditOrder}
                                  maxWidth={200}
                                  locale={locale}
                                />
                              );
                            })()}
                          </div>
                          {showInvoices && (
                            <div className="text-right shrink-0">
                              <div className="text-sm font-semibold text-neutral-900"><OpenAmount order={o} locale={locale} raten={ratenTermine[o.id]} /></div>
                              <div className="text-[10px] text-neutral-500">{o.invoice_is_estimated ? <span className="italic text-neutral-500" title={t(locale, "order.invoice_estimated_hint")}>≈ {usd(o.invoice_effective)}</span> : usd(o.invoice_total)}</div>
                            </div>
                          )}
                        </div>
                        {showDocs && (
                          <div className="flex flex-wrap items-center gap-1.5 mt-2">
                            <QuickDocs documents={visibleDocsFor(o.id)} compact paidTotal={o.paid_total} remainingBalance={o.remaining_balance} locale={locale} hideFinancials={!showInvoices} />
                            <DocIndicators documents={visibleDocsFor(o.id)} />
                          </div>
                        )}
                        <div className="mt-2">
                          <NotesCell
                            orderId={o.id}
                            notes={o.notes}
                            canEdit={canEditOrder}
                            locale={locale}
                          />
                        </div>
                      </Link>
                    ))}
                  </div>
                  {addBtn}
                </div>
              );

            const footer = (
              <div className="px-4 md:px-5 py-3 border-t border-neutral-100 flex flex-wrap items-center gap-2 md:gap-3 text-xs bg-neutral-50/40">
                {s.price_list_url ? (
                  <a
                    href={s.price_list_url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-indigo-600 hover:text-indigo-800 font-medium"
                  >
                    {t(locale, "dashboard.price_list")} <ExternalLink size={12} />
                  </a>
                ) : (
                  <span className="text-neutral-400">{t(locale, "dashboard.no_price_list")}</span>
                )}
                <span className="text-neutral-300">·</span>
                <button
                  disabled
                  title="Phase 2"
                  className="text-neutral-400 cursor-not-allowed"
                >
                  🔍 {t(locale, "dashboard.scan_invoice")}
                </button>
              </div>
            );

            return {
              id: s.id,
              node: (
                <SupplierCard
                  key={s.id}
                  supplierId={s.id}
                  header={header}
                  body={body}
                  footer={footer}
                />
              ),
            };
          })}
        />
      </section>

      {hasFeature(profile, "charts") && (
        <section className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <ChartCard title={t(locale, "dashboard.volume_title")} subtitle={t(locale, "dashboard.volume_subtitle")}>
            <VolumeChart data={monthly} />
          </ChartCard>
          {hasFeature(profile, "debt") && (
            <ChartCard title={t(locale, "dashboard.debt_title")} subtitle={t(locale, "dashboard.debt_subtitle")}>
              <DebtChart data={monthly} />
            </ChartCard>
          )}
        </section>
      )}
    </div>
  );
}

function Stat({
  label,
  value,
  sub,
  icon,
  color,
}: {
  label: string;
  value: string;
  sub?: string;
  icon: React.ReactNode;
  color: "indigo" | "rose" | "emerald" | "amber";
}) {
  const colors = {
    indigo: "bg-indigo-50 text-indigo-600",
    rose: "bg-rose-50 text-rose-600",
    emerald: "bg-emerald-50 text-emerald-600",
    amber: "bg-amber-50 text-amber-600",
  } as const;
  return (
    <div className="bg-white rounded-2xl border border-neutral-200 p-5 shadow-sm">
      <div className="flex items-center justify-between">
        <div className="text-xs text-neutral-500 uppercase tracking-wide">{label}</div>
        <div className={`w-8 h-8 rounded-lg flex items-center justify-center ${colors[color]}`}>
          {icon}
        </div>
      </div>
      <div className="mt-2 text-2xl font-semibold text-neutral-900">{value}</div>
      {sub && <div className="mt-1 text-xs text-neutral-400">{sub}</div>}
    </div>
  );
}

function ChartCard({
  title,
  subtitle,
  children,
}: {
  title: string;
  subtitle: string;
  children: React.ReactNode;
}) {
  return (
    <div className="bg-white rounded-2xl border border-neutral-200 p-5 shadow-sm">
      <div className="mb-4">
        <h3 className="text-sm font-semibold text-neutral-900">{title}</h3>
        <p className="text-xs text-neutral-500">{subtitle}</p>
      </div>
      {children}
    </div>
  );
}

const STATUS_COLORS: Record<string, string> = {
  draft: "bg-neutral-100 text-neutral-700",
  sent_to_supplier: "bg-blue-50 text-blue-700",
  confirmed: "bg-indigo-50 text-indigo-700",
  in_production: "bg-amber-50 text-amber-700",
  ready_to_ship: "bg-purple-50 text-purple-700",
  shipped: "bg-cyan-50 text-cyan-700",
  in_customs: "bg-orange-50 text-orange-700",
  delivered: "bg-emerald-50 text-emerald-700",
  cancelled: "bg-red-50 text-red-700",
  manual: "bg-fuchsia-50 text-fuchsia-700 outline outline-1 outline-dashed outline-fuchsia-400 -outline-offset-1",
  hidden: "bg-neutral-100 text-neutral-500",
};

function StatusBadge({ status, locale }: { status: string; locale: Locale }) {
  return (
    <span
      className={`inline-flex px-2 py-0.5 rounded-full text-[11px] font-medium ${STATUS_COLORS[status] ?? "bg-neutral-100"}`}
    >
      {t(locale, `order.status.${status}`)}
    </span>
  );
}
