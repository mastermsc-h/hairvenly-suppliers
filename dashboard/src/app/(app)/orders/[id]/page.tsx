import Link from "next/link";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { ExternalLink, Weight, Package as PackageIcon, DollarSign, CreditCard, Pencil, ChevronDown, FileSpreadsheet } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { requireProfile, hasFeature } from "@/lib/auth";
import { usd, date, dateTime } from "@/lib/format";
import {
  STATUS_LABELS,
  type OrderWithTotals,
  type Supplier,
  type Payment,
  type OrderDocument,
  type OrderEvent,
  type OrderItem,
  type OrderShipment,
} from "@/lib/types";
import { debtBucket } from "@/lib/order-debt";
import { PaidStamp, isFullyPaid } from "../../open-amount";
import { t, type Locale } from "@/lib/i18n";
import { loadCatalog } from "@/lib/actions/catalog";
import EditPanel from "./edit-panel";
import PaymentForm from "./payment-form";
import PaymentItem from "./payment-item";
import DocumentUpload from "./document-upload";
import DocumentItem from "./document-item";
import QuickDocs from "./quick-docs";
import BackLink from "./back-link";
import OrderItemsSection from "./order-items-section";
import BestellWaechter from "./bestell-waechter";
import StatusDropdown from "./status-dropdown";
import ShipmentsSection from "./shipments-section";
import SyncEtaButton from "./sync-eta-button";
import PropagateEtaButton from "./propagate-eta-button";
import PushToShopifyButton from "./push-to-shopify-button";
import LiquiditaetBadge from "../liquiditaet-badge";
import { ladeEinfuhrRechnung, ladePrognose } from "@/lib/liquiditaet/daten";
import EinfuhrRechnung from "../../finances/liquiditaet/einfuhr-rechnung";
import type { BestellPrognose, EinfuhrPrognose, EinfuhrVermutung } from "@/lib/liquiditaet/rechnung";

export default async function OrderDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const profile = await requireProfile();
  const supabase = await createClient();
  const locale = (profile.language ?? "de") as Locale;

  const { data: order } = await supabase
    .from("orders_with_totals")
    .select("*")
    .eq("id", id)
    .single();
  if (!order) notFound();

  const o = order as OrderWithTotals;

  const [{ data: supplier }, { data: payments }, { data: documents }, { data: events }, { data: orderItems }, { data: shipmentsData }] =
    await Promise.all([
      supabase.from("suppliers").select("*").eq("id", o.supplier_id).single(),
      supabase
        .from("payments")
        .select("*")
        .eq("order_id", id)
        .order("paid_at", { ascending: false }),
      supabase
        .from("documents")
        .select("*")
        .eq("order_id", id)
        .order("created_at", { ascending: false }),
      supabase
        .from("order_events")
        .select("*")
        .eq("order_id", id)
        .order("created_at", { ascending: false })
        .limit(50),
      supabase
        .from("order_items")
        .select("*")
        .eq("order_id", id)
        .order("created_at"),
      supabase
        .from("order_shipments")
        .select("*")
        .eq("order_id", id)
        .order("created_at"),
    ]);

  const sup = supplier as Supplier | null;

  // Editing-Berechtigung: admins + mitarbeiter (employees haben is_admin=true).
  // Supplier sieht order auch, darf aber items nicht editieren.
  const canEditItems = profile.is_admin && (profile.role === "admin" || profile.role === "employee");
  // Catalog nur laden, wenn user editieren darf — sonst spart Bandwidth
  const supplierCatalog = canEditItems ? await loadCatalog(o.supplier_id) : [];

  const pays = (payments ?? []) as Payment[];
  const docs = (documents ?? []) as OrderDocument[];
  const evs = (events ?? []) as OrderEvent[];
  const items = (orderItems ?? []) as OrderItem[];
  const shipments = (shipmentsData ?? []) as OrderShipment[];

  // Suppliers see everything about their own orders (finance + documents)
  const isSupplier = profile.role === "supplier";
  const canSeeFinance = hasFeature(profile, "invoices") || isSupplier;
  const canSeeAllDocs = hasFeature(profile, "documents") || isSupplier;
  const canSeePackingLists = hasFeature(profile, "packing_lists") || canSeeAllDocs;

  // Liquiditäts-Ampel (Finanzen): nie für Lieferanten; ein Fehler darf die Seite nicht brechen
  let liq: BestellPrognose | null = null;
  let einfuhrRe: Awaited<ReturnType<typeof ladeEinfuhrRechnung>> | null = null;
  let einfuhrVermutung: EinfuhrVermutung | null = null;
  if (hasFeature(profile, "finances") && !isSupplier) {
    try {
      let andere: EinfuhrPrognose | null = null;
      [[liq, andere], einfuhrRe] = await Promise.all([
        ladePrognose().then((x) => [
          x.ergebnis.bestellungen.find((b) => b.orderId === o.id) ?? null,
          x.ergebnis.einfuhrAndere.find((b) => b.orderId === o.id) ?? null,
        ] as const),
        ladeEinfuhrRechnung(o.id),
      ]);
      einfuhrVermutung = liq?.einfuhrVermutung ?? andere?.einfuhrVermutung ?? null;
    } catch (e) {
      console.error("[order] Liquiditätsvorschau", e);
    }
  }
  const canEditShipments = profile.is_admin || isSupplier;
  // Documents section is shown if user can see at least one kind of document
  const canSeeDocs = canSeeAllDocs || canSeePackingLists;

  // Group order items by method + length
  const itemGroups: { label: string; items: OrderItem[] }[] = [];
  const groupMap = new Map<string, OrderItem[]>();
  for (const item of items) {
    const key = `${item.method_name}|${item.length_value}`;
    if (!groupMap.has(key)) groupMap.set(key, []);
    groupMap.get(key)!.push(item);
  }
  for (const [key, groupItems] of groupMap) {
    const [method, length] = key.split("|");
    itemGroups.push({ label: `${method} · ${length}`, items: groupItems });
  }
  const totalQty = items.reduce((s, i) => s + i.quantity, 0);

  // Payment-proof Nummerierung (älteste = Zahlung 1)
  const proofNumber = new Map<string, number>();
  docs
    .filter((d) => d.kind === "payment_proof")
    .slice()
    .sort((a, b) => a.created_at.localeCompare(b.created_at))
    .forEach((d, i) => proofNumber.set(d.id, i + 1));

  // Resolve actor emails for the timeline
  const actorIds = Array.from(
    new Set(evs.map((e) => e.actor_id).filter((v): v is string => !!v)),
  );
  const actorMap = new Map<string, string>();
  if (actorIds.length > 0) {
    const { data: actors } = await supabase
      .from("profiles")
      .select("id, email")
      .in("id", actorIds);
    for (const a of (actors ?? []) as { id: string; email: string }[]) {
      actorMap.set(a.id, a.email.split("@")[0]);
    }
  }

  return (
    <div className="p-4 md:p-8 space-y-5 md:space-y-6 max-w-6xl">
      <div>
        <BackLink locale={locale} />
        <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-2 mt-2">
          <div className="min-w-0">
            <h1 className="text-xl md:text-2xl font-semibold text-neutral-900 break-words">{o.label}</h1>
            <p className="text-sm text-neutral-500 mt-1">
              {sup?.name} · {t(locale, "order.created")} {dateTime(o.created_at)}
            </p>
          </div>
          {profile.is_admin || profile.role === "supplier" ? (
            <StatusDropdown orderId={o.id} currentStatus={o.status} locale={locale} />
          ) : (
            <span className="inline-flex px-3 py-1 rounded-full text-xs font-medium bg-neutral-100 text-neutral-700 self-start shrink-0">
              {t(locale, `order.status.${o.status}`)}
            </span>
          )}
        </div>
        {liq && (
          <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-neutral-600">
            <LiquiditaetBadge p={liq} groß />
            <span>
              {liq.bezahlt
                ? "Lieferant bezahlt"
                : `${liq.sofort ? "Zahlung sofort fällig" : `Zahlung bei Versandbereitschaft ca. ${date(liq.zahlDatum)}`}: ${Math.round(liq.betragEur).toLocaleString("de-DE")} € · Konto danach ca. ${Math.round(liq.saldoNachZahlung).toLocaleString("de-DE")} €`}
              {liq.einfuhr &&
                ` · Einfuhrabgaben ${Math.round(liq.einfuhr.eust + liq.einfuhr.zoll).toLocaleString("de-DE")} € am ${date(liq.einfuhr.datum)} (Konto danach ${Math.round(liq.einfuhr.saldoDanach).toLocaleString("de-DE")} €)`}
            </span>
          </div>
        )}
        {canSeeFinance && (
          <div className="mt-4">
            <QuickDocs documents={docs} paidTotal={o.paid_total} remainingBalance={o.remaining_balance} locale={locale} hideFinancials={!canSeeFinance} />
          </div>
        )}
      </div>

      <div className={`grid grid-cols-1 ${canSeeFinance ? "lg:grid-cols-3" : ""} gap-6`}>
        <div className={`${canSeeFinance ? "lg:col-span-2" : ""} space-y-6`}>
          {/* Details + Edit */}
          <section className="bg-white rounded-2xl border border-neutral-200 p-4 md:p-6">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-sm font-medium text-neutral-700">{t(locale, "order.details")}</h2>
            </div>
            <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-3 text-sm">
              <Info label={t(locale, "order.description")} value={o.description ?? "—"} />
              <Info label={t(locale, "order.tags")} value={o.tags?.join(", ") || "—"} />
              <Info label={t(locale, "order.eta")} value={date(o.eta)} />
              <Info
                label={t(locale, "order.weight_packages")}
                value={
                  <span className="inline-flex items-center gap-1">
                    <Weight size={13} className="text-neutral-400" />
                    {o.weight_kg ?? "—"} kg
                    <span className="text-neutral-400 mx-0.5">/</span>
                    <PackageIcon size={13} className="text-neutral-400" />
                    {o.package_count ?? "—"}
                  </span>
                }
              />
              <Info
                label={t(locale, "order.tracking")}
                value={
                  o.tracking_number ? (
                    o.tracking_url ? (
                      <a
                        href={o.tracking_url}
                        target="_blank"
                        rel="noreferrer"
                        className="text-blue-600 hover:underline inline-flex items-center gap-1"
                      >
                        {o.tracking_number} <ExternalLink size={12} />
                      </a>
                    ) : (
                      o.tracking_number
                    )
                  ) : (
                    "—"
                  )
                }
              />
              <Info
                label={t(locale, "order.google_sheet")}
                value={
                  o.sheet_url ? (
                    <div className="flex flex-wrap items-center gap-2">
                      <a
                        href={o.sheet_url}
                        target="_blank"
                        rel="noreferrer"
                        className="text-blue-600 hover:underline inline-flex items-center gap-1"
                      >
                        {t(locale, "order.open_sheet")} <ExternalLink size={12} />
                      </a>
                      {profile.is_admin && <SyncEtaButton orderId={o.id} />}
                      {profile.is_admin && <PropagateEtaButton orderId={o.id} orderEta={o.eta} />}
                    </div>
                  ) : (
                    "—"
                  )
                }
              />
              <Info label={t(locale, "order.last_supplier_update")} value={date(o.last_supplier_update)} />
              <Info label={t(locale, "order.notes")} value={o.notes ?? "—"} />
            </dl>
            <div className="mt-5 pt-4 border-t border-neutral-100 flex justify-end">
              <EditPanel order={o} isAdmin={profile.is_admin} locale={locale} />
            </div>
          </section>

          {/* Bestell-Wächter „nur das Nötigste" — nur intern, nur solange die Bestellung noch änderbar ist */}
          {!isSupplier && items.length > 0 && ["draft", "sent_to_supplier", "confirmed", "in_production"].includes(o.status) && (
            <Suspense fallback={null}>
              <BestellWaechter
                label={o.label}
                lieferant={sup?.name ?? null}
                region={o.region ?? null}
                positionen={items.map((i) => ({ methode: i.method_name, laenge: i.length_value, farbe: i.color_name, mengeG: Number(i.quantity) || 0 }))}
              />
            </Suspense>
          )}

          {/* Order Items (from Wizard) */}
          {(items.length > 0 || canEditItems) && (
            <OrderItemsSection
              items={items}
              itemGroups={itemGroups}
              totalQty={totalQty}
              locale={locale}
              sheetUrl={o.sheet_url}
              orderId={o.id}
              isAdmin={profile.is_admin}
              canEdit={canEditItems}
              orderStatus={o.status}
              pendingResync={o.pending_resync}
              catalog={supplierCatalog}
              hasOrderOverviewPdf={docs.some((d) => d.kind === "order_overview")}
            />
          )}

          {/* Teillieferungen */}
          <ShipmentsSection
            orderId={o.id}
            shipments={shipments}
            items={items}
            documents={docs}
            canEdit={canEditShipments}
            supplierId={o.supplier_id}
            supplierName={sup?.name ?? ""}
          />

          {/* Shopify-Push: Bestand aus Bestellpositionen in Shopify einpflegen */}
          {profile.is_admin && items.length > 0 && (() => {
            const unassigned = items.filter((it) => !it.shipment_id);
            const hasUnassigned = unassigned.length > 0;
            const totalShipments = shipments.length;
            if (!hasUnassigned && totalShipments === 0) return null;
            return (
              <section className="bg-white rounded-2xl border border-neutral-200 p-4 md:p-6">
                <h2 className="text-sm font-medium text-neutral-700 mb-1 flex items-center gap-2">
                  In Shopify einpflegen
                </h2>
                <p className="text-xs text-neutral-500 mb-4">
                  Pflegt die Bestellpositionen als positiven Bestand in Shopify ein (über das Mapping <code className="text-[10px] bg-neutral-100 px-1 rounded">name_shopify</code> im Produktkatalog).
                </p>
                <div className="space-y-2">
                  {shipments.map((s, idx) => {
                    const count = items.filter((it) => it.shipment_id === s.id).length;
                    if (count === 0) return null;
                    const label = s.label || `Teillieferung ${idx + 1}`;
                    return (
                      <div key={s.id} className="flex items-center justify-between gap-3 p-2.5 rounded-lg bg-purple-50/40 border border-purple-200">
                        <div className="text-sm">
                          <div className="font-medium text-purple-900">{label}</div>
                          <div className="text-xs text-neutral-600">{count} {count === 1 ? "Position" : "Positionen"}</div>
                        </div>
                        <PushToShopifyButton orderId={o.id} shipmentId={s.id} label={`${label} einpflegen`} />
                      </div>
                    );
                  })}
                  {hasUnassigned && (
                    <div className="flex items-center justify-between gap-3 p-2.5 rounded-lg bg-neutral-50 border border-neutral-200">
                      <div className="text-sm">
                        <div className="font-medium text-neutral-800">
                          {totalShipments > 0 ? "Restliche Positionen (ohne Teillieferung)" : "Alle Positionen"}
                        </div>
                        <div className="text-xs text-neutral-600">{unassigned.length} {unassigned.length === 1 ? "Position" : "Positionen"}</div>
                      </div>
                      <PushToShopifyButton
                        orderId={o.id}
                        shipmentId={null}
                        label={totalShipments > 0 ? "Rest einpflegen" : "Alle einpflegen"}
                      />
                    </div>
                  )}
                </div>
              </section>
            );
          })()}

          {/* Documents */}
          {canSeeDocs && (() => {
            const financialKinds = ["supplier_invoice", "payment_proof"];
            // Build visible doc list per role:
            //   - canSeeAllDocs (admin/employee w/ documents OR supplier): see everything;
            //     finance kinds only when canSeeFinance.
            //   - else if canSeePackingLists only: ONLY packing_details.
            const visibleDocs = canSeeAllDocs
              ? (canSeeFinance ? docs : docs.filter((d) => !financialKinds.includes(d.kind)))
              : docs.filter((d) => d.kind === "packing_details");
            return (
              <section className="bg-white rounded-2xl border border-neutral-200 p-4 md:p-6">
                <h2 className="text-sm font-medium text-neutral-700 mb-4">{t(locale, "order.documents_title")}</h2>
                {canSeeFinance && <DocumentUpload orderId={o.id} locale={locale} shipments={shipments} />}
                <ul className="mt-4 divide-y divide-neutral-100">
                  {visibleDocs.length === 0 && (
                    <li className="text-sm text-neutral-500 py-3">{t(locale, "order.no_documents_yet")}</li>
                  )}
                  {visibleDocs.map((d) => {
                    const idx = shipments.findIndex((s) => s.id === d.shipment_id);
                    const shipmentLabel = idx >= 0 ? (shipments[idx].label || `Teillieferung ${idx + 1}`) : null;
                    return (
                      <DocumentItem
                        key={d.id}
                        orderId={o.id}
                        doc={d}
                        isAdmin={profile.is_admin}
                        locale={locale}
                        displayName={
                          proofNumber.has(d.id) ? `${t(locale, "payment.number")} ${proofNumber.get(d.id)}` : undefined
                        }
                        shipmentLabel={shipmentLabel}
                      />
                    );
                  })}
                </ul>
              </section>
            );
          })()}

          {/* Timeline */}
          <section className="bg-white rounded-2xl border border-neutral-200 p-4 md:p-6">
            <h2 className="text-sm font-medium text-neutral-700 mb-4">{t(locale, "order.timeline")}</h2>
            <ul className="space-y-3 text-sm">
              {evs.length === 0 && <li className="text-neutral-500">{t(locale, "order.no_events_yet")}</li>}
              {evs.map((e) => {
                const actor = e.actor_id ? actorMap.get(e.actor_id) : null;
                return (
                  <li key={e.id} className="flex gap-3">
                    <div className="w-2 h-2 rounded-full bg-neutral-300 mt-1.5 shrink-0" />
                    <div>
                      <div className="text-neutral-900">{e.message}</div>
                      <div className="text-xs text-neutral-500">
                        {dateTime(e.created_at)}
                        {actor && <> · {t(locale, "order.by")} <span className="text-neutral-700">{actor}</span></>}
                      </div>
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        </div>

        {/* Sidebar: Finance — visible to admins, employees with invoices feature, and suppliers (own orders) */}
        {canSeeFinance && (
          <aside className="space-y-6">
            <section className="bg-white rounded-2xl border border-neutral-200 p-4 md:p-6">
              <h2 className="text-sm font-medium text-neutral-700 mb-4 flex items-center gap-1.5">
                <DollarSign size={14} className="text-neutral-400" />
                {t(locale, "order.finance")}
              </h2>
              <dl className="space-y-2 text-sm">
                <Row label={t(locale, "order.invoice_amount")} value={o.invoice_is_estimated ? `≈ ${usd(o.invoice_effective)} (${t(locale, "order.invoice_estimated")})` : usd(o.invoice_total)} />
                <Row label={t(locale, "order.goods")} value={usd(o.goods_value)} />
                <Row label={t(locale, "order.shipping")} value={usd(o.shipping_cost)} />
                <Row label={t(locale, "order.customs")} value={usd(o.customs_duty)} />
                <Row label={t(locale, "order.import_vat")} value={usd(o.import_vat)} />
                {einfuhrRe && (
                  <div className="flex justify-between gap-2">
                    <span className="text-neutral-600">DHL-/Zoll-Rechnung</span>
                    <div className="text-right">
                      <EinfuhrRechnung orderId={o.id} rechnung={einfuhrRe.rechnung} zahlung={einfuhrRe.zahlung} vermutung={einfuhrVermutung} />
                    </div>
                  </div>
                )}
                <div className="pt-2 mt-2 border-t border-neutral-100" />
                <Row label={t(locale, "order.landed_cost")} value={usd(o.landed_cost)} bold />
                <Row label={t(locale, "order.paid")} value={usd(o.paid_total)} />
                <Row label={t(locale, "order.remaining")} value={isFullyPaid(o) ? <PaidStamp locale={locale} /> : `${o.invoice_is_estimated ? "≈ " : ""}${usd(o.remaining_balance)}${debtBucket(o) === "upcoming" && Number(o.remaining_balance) > 0 ? ` (${t(locale, "dashboard.upcoming_short")})` : ""}`} bold />
              </dl>
            </section>

            <section className="bg-white rounded-2xl border border-neutral-200 p-4 md:p-6">
              <h2 className="text-sm font-medium text-neutral-700 mb-4 flex items-center gap-1.5">
                <CreditCard size={14} className="text-neutral-400" />
                {t(locale, "order.payments")}
              </h2>
              {profile.is_admin && <PaymentForm orderId={o.id} locale={locale} />}
              <ul className="mt-4 divide-y divide-neutral-100">
                {pays.length === 0 && (
                  <li className="text-sm text-neutral-500 py-3">{t(locale, "order.no_payments_yet")}</li>
                )}
                {pays.map((p) => (
                  <PaymentItem key={p.id} orderId={o.id} payment={p} isAdmin={profile.is_admin} locale={locale} />
                ))}
              </ul>
            </section>
          </aside>
        )}
      </div>
    </div>
  );
}

function Info({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div>
      <dt className="text-xs text-neutral-500 uppercase tracking-wide">{label}</dt>
      <dd className="text-neutral-900 mt-0.5">{value}</dd>
    </div>
  );
}

function Row({ label, value, bold }: { label: string; value: React.ReactNode; bold?: boolean }) {
  return (
    <div className="flex justify-between">
      <span className="text-neutral-600">{label}</span>
      <span className={bold ? "font-semibold text-neutral-900" : "text-neutral-900"}>{value}</span>
    </div>
  );
}
