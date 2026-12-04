"use server";

import QRCode from "qrcode";
import { createClient } from "@/lib/supabase/server";
import { requireProfile, hasFeature } from "@/lib/auth";
import {
  fetchOrderForPack,
  fulfillOrderInShopify,
  setOrderMetafield,
  lookupProductByBarcode,
  lookupTitlesByBarcodes,
  addOrderTags,
  appendOrderNote,
  updateOrderShippingAddress,
  type PackOrderLineItem,
  type ProductLookupResult,
  type ShippingAddressUpdate,
} from "@/lib/shopify";
import { revalidatePath } from "next/cache";
import { classifyItem } from "@/lib/item-classify";

export async function scanProductByBarcode(
  barcode: string,
): Promise<{ success: boolean; results?: ProductLookupResult[]; error?: string }> {
  const profile = await requireProfile();
  if (!hasFeature(profile, "shipping")) return { success: false, error: "Forbidden" };
  try {
    const results = await lookupProductByBarcode(barcode);
    if (!results) return { success: true, results: [] };
    return { success: true, results };
  } catch (e) {
    return { success: false, error: e instanceof Error ? e.message : String(e) };
  }
}

const PACK_BASE_URL = "https://suppliers.hairvenly.de";

// Collections deren Produkte keine Pflicht-Beweisfotos brauchen (Kleinmaterial).
// Auto-Skip greift nur wenn ALLE Items der Order in einer dieser Collections sind.
const SKIP_PHOTO_COLLECTIONS = {
  accessories: ["accessoires-werkzeuge", "extensions-zubehoer"],
  care_products: ["blessed-haarpflege", "haarpflegeprodukte", "sonstige-haarpflege"],
  digital_goods: ["extensions-schulungen"],
} as const;

export type PhotoSkipReason =
  | "accessories"
  | "care_products"
  | "digital_goods"
  | "auto_accessories"
  | "auto_care_products"
  | "auto_digital_goods"
  | "auto_mixed_skip";

/**
 * Bestimmt ob alle Items der Order aus skip-Collections stammen.
 * Returns null wenn mindestens ein Item NICHT überspringbar ist.
 */
function detectAutoSkipReason(items: PackOrderLineItem[]): PhotoSkipReason | null {
  if (items.length === 0) return null;
  // Zentrale Klassifikation (Collections + Titel) — die früheren Zubehör-
  // Collections existieren in Shopify nicht mehr, siehe item-classify.ts.
  let allAccessories = true;
  let allCare = true;
  let allDigital = true;
  for (const li of items) {
    const kind = classifyItem({ title: li.title, collectionHandles: li.collectionHandles });
    const isAcc = kind === "accessory";
    const isCare = kind === "care";
    const isDigital = kind === "digital";
    if (!isAcc) allAccessories = false;
    if (!isCare) allCare = false;
    if (!isDigital) allDigital = false;
    // Wenn ein Item in keiner skip-Collection ist → keine Auto-Skip möglich
    if (!isAcc && !isCare && !isDigital) return null;
  }
  if (allAccessories) return "auto_accessories";
  if (allCare) return "auto_care_products";
  if (allDigital) return "auto_digital_goods";
  // Gemischt aber alles aus skip-Collections
  return "auto_mixed_skip";
}

/**
 * Generiert ein QR-SVG für die Pack-Modus-URL der Order und speichert es als
 * Order-Metafield "custom.pack_qr_svg". Wird vom Lieferschein-Liquid inline
 * gerendert (kein externer Image-Request -> umgeht html2pdf-whitelist).
 *
 * Idempotent: kann mehrfach aufgerufen werden, setzt einfach den Wert neu.
 */
export async function ensureOrderPackQr(
  orderName: string,
  orderGid: string,
): Promise<{ success: boolean; error?: string }> {
  try {
    const cleanName = orderName.replace(/^#/, "");
    const packUrl = `${PACK_BASE_URL}/pack/${cleanName}`;
    const svg = await QRCode.toString(packUrl, {
      type: "svg",
      margin: 2,
      width: 180,
      errorCorrectionLevel: "M",
      color: { dark: "#000000", light: "#FFFFFF" },
    });
    await setOrderMetafield(orderGid, "custom", "pack_qr_svg", "multi_line_text_field", svg);
    return { success: true };
  } catch (e) {
    return { success: false, error: e instanceof Error ? e.message : String(e) };
  }
}

interface ExpectedItem {
  variantId: string | null;
  barcode: string | null;
  title: string;
  variantTitle: string | null;
  quantity: number;
  imageUrl: string | null;
  // true für Haar-Extensions (zeigt Methode/Länge/Herkunft/Farbe-Badges).
  // false für Zubehör/Pflege/Schulungen — diese Items haben keine solchen Attribute.
  // undefined für Legacy-Sessions ohne dieses Feld → wird wie true behandelt.
  isExtension?: boolean;
}

// Collections + Titel (zentrale Regel). Früher NUR Collections → seit die
// Zubehör-Collections gelöscht wurden, galt ~70 % des Zubehörs als Extension.
function isExtensionItem(title: string, handles: string[] | undefined): boolean {
  return classifyItem({ title, collectionHandles: handles }) === "extension";
}

function toExpected(items: PackOrderLineItem[]): ExpectedItem[] {
  // Gleiche Variante kann als MEHRERE line items auftauchen (order-edit,
  // rabatt-splits). Ohne merge matcht recordPackScan immer nur den ersten
  // eintrag → falscher 'overflow' + order nie komplettierbar.
  // Daher: items mit identischem barcode zu einem eintrag zusammenfassen.
  const out: ExpectedItem[] = [];
  const byBarcode = new Map<string, ExpectedItem>();
  for (const li of items) {
    const entry: ExpectedItem = {
      variantId: li.variantId,
      barcode: li.barcode,
      title: li.title,
      variantTitle: li.variantTitle,
      quantity: li.quantity,
      imageUrl: li.imageUrl,
      isExtension: isExtensionItem(li.title, li.collectionHandles),
    };
    if (li.barcode) {
      const existing = byBarcode.get(li.barcode);
      if (existing) {
        existing.quantity += li.quantity;
        continue;
      }
      byBarcode.set(li.barcode, entry);
    }
    out.push(entry);
  }
  return out;
}

/**
 * Lädt eine bestehende Pack-Session oder erstellt eine neue für die Order.
 * Liefert die Session-Id zurück.
 */
export async function getOrCreatePackSession(orderName: string): Promise<{
  sessionId: string;
  status: string;
  expectedItems: ExpectedItem[];
  photosSkipped: boolean;
  photosSkipReason: PhotoSkipReason | null;
}> {
  const profile = await requireProfile();
  if (!hasFeature(profile, "shipping")) {
    throw new Error("Forbidden");
  }

  const cleanName = orderName.startsWith("#") ? orderName : `#${orderName}`;
  const supabase = await createClient();

  // Existierende Session?
  const { data: existing } = await supabase
    .from("pack_sessions")
    .select(
      "id, status, expected_items, shopify_order_id, packed_by, photos_skipped, photos_skip_reason, photos_skipped_at",
    )
    .eq("order_name", cleanName)
    .maybeSingle();

  if (existing) {
    // WICHTIG: Das bloße ÖFFNEN der Pack-Seite setzt den Status NICHT mehr auf
    // 'in_progress'. Sonst wäre eine nur-angeschaute Bestellung sofort "in
    // Bearbeitung" — und nach einem Abbruch (→ open) würde erneutes Öffnen sie
    // sofort wieder in_progress machen. Der Status wird erst beim ersten echten
    // Scan / manuellen Bestätigen auf in_progress gesetzt (recordPackScan /
    // recordManualConfirm). Nur updated_at anfassen, damit das Display eine
    // gerade geöffnete Session als "zuletzt aktiv" behandelt.
    const updates: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (!existing.packed_by) updates.packed_by = profile.id;
    await supabase.from("pack_sessions").update(updates).eq("id", existing.id);

    // Auto-Skip nachträglich anwenden für Sessions die VOR Auto-Skip-Feature
    // angelegt wurden (oder bei denen die Order-Daten beim Anlegen nicht
    // korrekt evaluiert wurden). Nur wenn niemand jemals etwas am Foto-Status
    // verändert hat (kein Skip, kein Unskip, kein Foto hochgeladen).
    let photosSkipped = existing.photos_skipped ?? false;
    let photosSkipReason = (existing.photos_skip_reason as PhotoSkipReason | null) ?? null;
    if (!photosSkipped && existing.photos_skipped_at === null) {
      const { count: photoCount } = await supabase
        .from("pack_photos")
        .select("id", { count: "exact", head: true })
        .eq("session_id", existing.id);
      if ((photoCount ?? 0) === 0) {
        const order = await fetchOrderForPack(orderName);
        if (order) {
          const auto = detectAutoSkipReason(order.lineItems);
          if (auto) {
            await supabase
              .from("pack_sessions")
              .update({
                photos_skipped: true,
                photos_skip_reason: auto,
                photos_skipped_at: new Date().toISOString(),
                photos_skipped_by: profile.id,
              })
              .eq("id", existing.id);
            photosSkipped = true;
            photosSkipReason = auto;
          }
        }
      }
    }

    return {
      sessionId: existing.id,
      status: existing.status,
      expectedItems: (existing.expected_items as ExpectedItem[]) ?? [],
      photosSkipped,
      photosSkipReason,
    };
  }

  // Neue Session: Order aus Shopify holen
  const order = await fetchOrderForPack(orderName);
  if (!order) {
    throw new Error(`Bestellung ${orderName} nicht gefunden`);
  }

  const expected = toExpected(order.lineItems);
  const numericId = parseInt(order.numericId, 10);

  // Auto-Skip prüfen: alle Items aus Zubehör- oder Pflegeprodukt-Collections?
  const autoSkip = detectAutoSkipReason(order.lineItems);

  const { data: created, error } = await supabase
    .from("pack_sessions")
    .insert({
      order_name: cleanName,
      shopify_order_id: Number.isFinite(numericId) ? numericId : null,
      customer_name: order.customerName ?? null,
      // 'open' — wird erst beim ersten Scan/Confirm auf in_progress gesetzt.
      status: "open",
      started_at: null,
      expected_items: expected,
      packed_by: profile.id,
      photos_skipped: autoSkip !== null,
      photos_skip_reason: autoSkip,
      photos_skipped_at: autoSkip ? new Date().toISOString() : null,
      photos_skipped_by: autoSkip ? profile.id : null,
    })
    .select("id, status")
    .single();

  if (error || !created) {
    throw new Error(`Pack-Session konnte nicht angelegt werden: ${error?.message}`);
  }

  return {
    sessionId: created.id,
    status: created.status,
    expectedItems: expected,
    photosSkipped: autoSkip !== null,
    photosSkipReason: autoSkip,
  };
}

/**
 * Erneuert den expected_items-Snapshot einer Session aus dem Live-Shopify-Stand.
 * Wird gebraucht wenn die Bestellung NACH Session-Anlage in Shopify geändert
 * wurde (Artikel dazu/entfernt) — sonst packt der Mitarbeiter nach altem Stand.
 * Bestehende Scans bleiben im Log; die Zähler rechnen gegen den neuen Snapshot.
 */
export async function refreshSessionSnapshot(
  sessionId: string,
): Promise<{ success: boolean; error?: string }> {
  const profile = await requireProfile();
  if (!hasFeature(profile, "shipping")) return { success: false, error: "Forbidden" };
  const supabase = await createClient();

  const { data: session } = await supabase
    .from("pack_sessions")
    .select("order_name, shopify_order_id")
    .eq("id", sessionId)
    .single();
  if (!session) return { success: false, error: "Session nicht gefunden" };
  if (!session.shopify_order_id) return { success: true }; // Demo — nichts zu tun

  const order = await fetchOrderForPack(session.order_name);
  if (!order) return { success: false, error: "Bestellung nicht in Shopify gefunden" };

  const expected = toExpected(order.lineItems);
  const { error } = await supabase
    .from("pack_sessions")
    .update({ expected_items: expected, updated_at: new Date().toISOString() })
    .eq("id", sessionId);
  if (error) return { success: false, error: error.message };

  revalidatePath(`/pack/${session.order_name.replace(/^#/, "")}`);
  return { success: true };
}

/**
 * Verarbeitet einen Barcode-Scan. Vergleicht mit erwarteten Items.
 * Returns scan status: 'match' | 'mismatch' | 'overflow'.
 */
export async function recordPackScan(
  sessionId: string,
  scannedBarcode: string,
): Promise<{
  status: "match" | "mismatch" | "overflow";
  matchedTitle?: string;
  matchedVariantId?: string | null;
  scannedCounts: Record<string, number>; // barcode → count so far
  isComplete: boolean;
  /** Nur bei mismatch: WAS wurde gescannt (aus Shopify), damit der Packer
   *  sieht, ob er falsch gegriffen hat oder das Etikett falsch ist. */
  scanned?: { productTitle: string; variantTitle: string | null } | null;
  /** Nur bei mismatch: gleiches Produkt, andere Variante (z.B. 150g statt 100g) */
  wrongVariant?: { scanned: string | null; expected: string | null } | null;
}> {
  const profile = await requireProfile();
  if (!hasFeature(profile, "shipping")) {
    throw new Error("Forbidden");
  }

  const supabase = await createClient();
  const trimmed = scannedBarcode.trim();
  if (!trimmed) {
    throw new Error("Leerer Barcode");
  }

  // Session laden
  const { data: session, error: sErr } = await supabase
    .from("pack_sessions")
    .select("id, status, expected_items")
    .eq("id", sessionId)
    .single();

  if (sErr || !session) {
    throw new Error("Session nicht gefunden");
  }

  // Versendete Session NICHT still verändern — sonst landen Scans/Bestätigungen
  // auf einer abgeschlossenen Bestellung (passierte bei #28694). Zum Nachsenden/
  // Korrigieren muss explizit „Erneut bearbeiten" (reopenPackSession) geklickt
  // werden, das setzt den Status zurück auf in_progress.
  if (session.status === "shipped") {
    throw new Error('Bestellung ist bereits versendet — zuerst „Erneut bearbeiten" klicken.');
  }

  const expected = (session.expected_items as ExpectedItem[]) ?? [];

  // Bestehende Match-Scans zählen
  const { data: prevScans } = await supabase
    .from("pack_scans")
    .select("scanned_barcode, status")
    .eq("session_id", sessionId)
    .eq("status", "match");

  const scannedCounts: Record<string, number> = {};
  for (const s of prevScans ?? []) {
    scannedCounts[s.scanned_barcode] = (scannedCounts[s.scanned_barcode] ?? 0) + 1;
  }

  // Erwartete Position für diesen Barcode finden
  const expectedItem = expected.find((e) => e.barcode === trimmed);

  let status: "match" | "mismatch" | "overflow";
  let matchedTitle: string | undefined;
  let matchedVariantId: string | null | undefined;

  if (!expectedItem) {
    status = "mismatch";
  } else {
    const alreadyScanned = scannedCounts[trimmed] ?? 0;
    if (alreadyScanned >= expectedItem.quantity) {
      status = "overflow";
      matchedTitle = expectedItem.title;
      matchedVariantId = expectedItem.variantId;
    } else {
      status = "match";
      matchedTitle = expectedItem.title;
      matchedVariantId = expectedItem.variantId;
      scannedCounts[trimmed] = alreadyScanned + 1;
    }
  }

  // Scan loggen
  const variantNumeric = matchedVariantId
    ? parseInt(matchedVariantId.split("/").pop() ?? "", 10)
    : null;
  const { data: insertedScan } = await supabase
    .from("pack_scans")
    .insert({
      session_id: sessionId,
      scanned_barcode: trimmed,
      matched_variant_id: variantNumeric && Number.isFinite(variantNumeric) ? variantNumeric : null,
      matched_title: matchedTitle ?? null,
      status,
      scanned_by: profile.id,
    })
    .select("id")
    .single();

  // Race-Repair: zählen-dann-inserten ist nicht atomar. Wenn zwei Geräte
  // gleichzeitig denselben Artikel scannen, akzeptieren beide als 'match'
  // und die Menge wird überschritten. Nach dem Insert deshalb rezählen —
  // überschüssige match-Rows (die jüngsten) deterministisch auf 'overflow'
  // downgraden. Beide beteiligten Requests führen dieselbe Reparatur aus
  // und kommen zum selben Ergebnis (idempotent).
  if (status === "match" && expectedItem) {
    const { data: allMatches } = await supabase
      .from("pack_scans")
      .select("id, scanned_at")
      .eq("session_id", sessionId)
      .eq("scanned_barcode", trimmed)
      .eq("status", "match")
      .order("scanned_at", { ascending: true })
      .order("id", { ascending: true });
    if (allMatches && allMatches.length > expectedItem.quantity) {
      const surplusIds = allMatches.slice(expectedItem.quantity).map((r) => r.id);
      await supabase.from("pack_scans").update({ status: "overflow" }).in("id", surplusIds);
      scannedCounts[trimmed] = expectedItem.quantity;
      if (insertedScan && surplusIds.includes(insertedScan.id)) {
        status = "overflow";
      }
    }
  }

  // Session bei JEDEM Scan anfassen: updated_at muss frisch bleiben, sonst
  // fällt eine lange laufende Session aus dem 30-Min-Stale-Fenster des
  // Displays und der iMac springt mitten im Packen auf den Wartebildschirm.
  if (session.status === "open") {
    await supabase
      .from("pack_sessions")
      .update({
        status: "in_progress",
        started_at: new Date().toISOString(),
        packed_by: profile.id,
      })
      .eq("id", sessionId);
  } else {
    await supabase
      .from("pack_sessions")
      .update({ updated_at: new Date().toISOString() })
      .eq("id", sessionId);
  }

  // Vollständigkeit prüfen
  const isComplete = expected.every(
    (e) => (scannedCounts[e.barcode ?? ""] ?? 0) >= e.quantity,
  );

  // Fehlscan: gescannten Artikel in Shopify nachschlagen. Vorher sah der Packer
  // nur "falscher Artikel" — bei #29574 (100g bestellt, 150g-Etikett gescannt)
  // war nicht erkennbar, dass es dieselbe Farbe in anderer Variante war.
  // Nur im Fehlerfall (kein Zusatz-Call beim normalen Scan); Shopify-Ausfall
  // darf den Scan nie blockieren.
  let scanned: { productTitle: string; variantTitle: string | null } | null = null;
  let wrongVariant: { scanned: string | null; expected: string | null } | null = null;
  if (status === "mismatch" && /^[A-Za-z0-9-]{4,}$/.test(trimmed)) {
    try {
      const map = await lookupTitlesByBarcodes([trimmed]);
      scanned = map[trimmed] ?? null;
      if (scanned) {
        const same = expected.find((e) => e.title.trim() === scanned!.productTitle.trim());
        if (same) wrongVariant = { scanned: scanned.variantTitle, expected: same.variantTitle };
      }
    } catch {
      /* Lookup optional */
    }
  }

  return {
    status,
    matchedTitle,
    matchedVariantId,
    scannedCounts,
    isComplete,
    scanned,
    wrongVariant,
  };
}

/**
 * Manuelle Bestätigung eines Items (für Produkte ohne Barcode auf der Packung).
 * Erhöht den Counter für das angegebene expected_item.
 */
export async function recordManualConfirm(
  sessionId: string,
  itemIndex: number,
): Promise<{
  status: "match" | "overflow";
  matchedTitle?: string;
  scannedCounts: Record<string, number>;
  isComplete: boolean;
}> {
  const profile = await requireProfile();
  if (!hasFeature(profile, "shipping")) throw new Error("Forbidden");

  const supabase = await createClient();

  const { data: session, error: sErr } = await supabase
    .from("pack_sessions")
    .select("id, status, expected_items")
    .eq("id", sessionId)
    .single();
  if (sErr || !session) throw new Error("Session nicht gefunden");

  // Versendete Session nicht still verändern (siehe recordPackScan) — zum
  // Nachsenden/Korrigieren erst „Erneut bearbeiten" (reopenPackSession).
  if (session.status === "shipped") {
    throw new Error('Bestellung ist bereits versendet — zuerst „Erneut bearbeiten" klicken.');
  }

  const expected = (session.expected_items as ExpectedItem[]) ?? [];
  const item = expected[itemIndex];
  if (!item) throw new Error("Item-Index ungültig");

  // Use barcode if available, otherwise pseudo-id `manual:${index}`
  const counterKey = item.barcode || `manual:${itemIndex}`;

  // Vorherige matches zählen (egal ob scan oder manual)
  const { data: prevScans } = await supabase
    .from("pack_scans")
    .select("scanned_barcode, status")
    .eq("session_id", sessionId)
    .eq("status", "match");
  const scannedCounts: Record<string, number> = {};
  for (const s of prevScans ?? []) {
    scannedCounts[s.scanned_barcode] = (scannedCounts[s.scanned_barcode] ?? 0) + 1;
  }

  const alreadyConfirmed = scannedCounts[counterKey] ?? 0;
  const remaining = item.quantity - alreadyConfirmed;
  let status: "match" | "overflow";

  const variantNumeric = item.variantId
    ? parseInt(item.variantId.split("/").pop() ?? "", 10)
    : null;

  if (remaining <= 0) {
    // schon vollständig — eine overflow-row loggen
    status = "overflow";
    await supabase.from("pack_scans").insert({
      session_id: sessionId,
      scanned_barcode: counterKey,
      matched_variant_id: variantNumeric && Number.isFinite(variantNumeric) ? variantNumeric : null,
      matched_title: item.title,
      status,
      scan_method: "manual",
      scanned_by: profile.id,
    });
  } else {
    // alle verbleibenden Mengen auf einmal als manuell bestätigt eintragen
    status = "match";
    const rows = Array.from({ length: remaining }, () => ({
      session_id: sessionId,
      scanned_barcode: counterKey,
      matched_variant_id: variantNumeric && Number.isFinite(variantNumeric) ? variantNumeric : null,
      matched_title: item.title,
      status: "match" as const,
      scan_method: "manual" as const,
      scanned_by: profile.id,
    }));
    await supabase.from("pack_scans").insert(rows);
    scannedCounts[counterKey] = item.quantity;

    // Race-Repair (wie bei recordPackScan): zwei Geräte bestätigen dieselbe
    // Position gleichzeitig → beide sehen "remaining=1" und fügen je 1 ein →
    // Überzählung. Nach dem Insert rezählen, Überschuss (jüngste) auf
    // 'overflow' downgraden. Idempotent für beide beteiligten Requests.
    const { data: allMatches } = await supabase
      .from("pack_scans")
      .select("id, scanned_at")
      .eq("session_id", sessionId)
      .eq("scanned_barcode", counterKey)
      .eq("status", "match")
      .order("scanned_at", { ascending: true })
      .order("id", { ascending: true });
    if (allMatches && allMatches.length > item.quantity) {
      const surplusIds = allMatches.slice(item.quantity).map((r) => r.id);
      await supabase.from("pack_scans").update({ status: "overflow" }).in("id", surplusIds);
    }
  }

  // Session immer anfassen — hält updated_at frisch fürs Display-Stale-Fenster
  if (session.status === "open") {
    await supabase
      .from("pack_sessions")
      .update({
        status: "in_progress",
        started_at: new Date().toISOString(),
        packed_by: profile.id,
      })
      .eq("id", sessionId);
  } else {
    await supabase
      .from("pack_sessions")
      .update({ updated_at: new Date().toISOString() })
      .eq("id", sessionId);
  }

  const isComplete = expected.every((e, idx) => {
    const key = e.barcode || `manual:${idx}`;
    return (scannedCounts[key] ?? 0) >= e.quantity;
  });

  return { status, matchedTitle: item.title, scannedCounts, isComplete };
}

/**
 * Markiert die Session als verifiziert (alle Scans + Fotos OK).
 * Triggert Auto-Fulfill in Shopify (Variante A: sofort nach Pack-Verify).
 */
export async function completePackSession(sessionId: string): Promise<{
  success: boolean;
  error?: string;
}> {
  const profile = await requireProfile();
  if (!hasFeature(profile, "shipping")) {
    throw new Error("Forbidden");
  }

  const supabase = await createClient();

  // Session laden
  const { data: session, error: sErr } = await supabase
    .from("pack_sessions")
    .select("id, status, expected_items, order_name, shopify_order_id, photos_skipped")
    .eq("id", sessionId)
    .single();

  if (sErr || !session) return { success: false, error: "Session nicht gefunden" };

  // Idempotent: schon versendet (z.B. zweites Gerät hat gerade geklickt, oder
  // Doppelklick) → Erfolg melden statt Shopify erneut zu fulfillen. Sonst
  // sähe der Zweite "Shopify-Fulfill fehlgeschlagen", obwohl alles gut ist.
  if (session.status === "shipped") {
    return { success: true };
  }

  // Foto-Check: alle 3 müssen vorhanden sein — außer Foto-Pflicht ist übersprungen
  if (!session.photos_skipped) {
    const { data: photos } = await supabase
      .from("pack_photos")
      .select("photo_type")
      .eq("session_id", sessionId);

    const photoTypes = new Set((photos ?? []).map((p) => p.photo_type));
    const requiredPhotos = ["products_invoice"];
    const missingPhotos = requiredPhotos.filter((t) => !photoTypes.has(t));
    if (missingPhotos.length > 0) {
      return {
        success: false,
        error: `Fehlende Fotos: ${missingPhotos.join(", ")}`,
      };
    }
  }

  // Scan-Check: alle erwarteten Items vollständig (barcode + manual confirms)
  const expected = (session.expected_items as ExpectedItem[]) ?? [];
  const { data: matchScans } = await supabase
    .from("pack_scans")
    .select("scanned_barcode")
    .eq("session_id", sessionId)
    .eq("status", "match");
  const counts: Record<string, number> = {};
  for (const s of matchScans ?? []) {
    counts[s.scanned_barcode] = (counts[s.scanned_barcode] ?? 0) + 1;
  }
  const incomplete = expected.filter((e, idx) => {
    const key = e.barcode || `manual:${idx}`;
    return (counts[key] ?? 0) < e.quantity;
  });
  if (incomplete.length > 0) {
    return {
      success: false,
      error: `Nicht alle Items bestätigt: ${incomplete.map((e) => e.title).join(", ")}`,
    };
  }

  // Status auf "verified" setzen + finished_at
  await supabase
    .from("pack_sessions")
    .update({
      status: "verified",
      finished_at: new Date().toISOString(),
    })
    .eq("id", sessionId);

  // Demo-Session: kein Shopify-Call, direkt auf 'shipped' setzen
  if (!session.shopify_order_id || session.order_name?.startsWith("#DEMO-")) {
    await supabase
      .from("pack_sessions")
      .update({ status: "shipped", fulfilled_at: new Date().toISOString(), fulfilled_by: profile.id })
      .eq("id", sessionId);
    revalidatePath("/pack");
    return { success: true };
  }

  // Auto-Fulfill in Shopify (Variante A)
  // Wir brauchen die fulfillmentOrder-IDs aus dem Live-Order
  const order = await fetchOrderForPack(session.order_name);
  if (!order) {
    return { success: false, error: "Order konnte nicht erneut geladen werden" };
  }
  const openFulfillmentOrders = order.fulfillmentOrders.filter(
    (fo) => fo.status === "OPEN" || fo.status === "IN_PROGRESS",
  );
  if (openFulfillmentOrders.length === 0) {
    // Vermutlich schon fulfilled in Shopify — als shipped markieren
    await supabase
      .from("pack_sessions")
      .update({ status: "shipped", fulfilled_at: new Date().toISOString(), fulfilled_by: profile.id })
      .eq("id", sessionId);
    revalidatePath("/pack");
    return { success: true };
  }

  const result = await fulfillOrderInShopify(
    openFulfillmentOrders.map((fo) => fo.id),
    true,
  );

  if (!result.success) {
    return {
      success: false,
      error: `Shopify-Fulfill fehlgeschlagen: ${result.errors?.join(", ")}`,
    };
  }

  await supabase
    .from("pack_sessions")
    .update({ status: "shipped", fulfilled_at: new Date().toISOString(), fulfilled_by: profile.id })
    .eq("id", sessionId);

  revalidatePath("/pack");
  revalidatePath(`/pack/${session.order_name.replace(/^#/, "")}`);
  return { success: true };
}

/**
 * Setzt alle Match-Scans einer Item-Position auf 'reset' zurück (Counter -> 0).
 * Audit-Log bleibt erhalten (status='reset' statt löschen).
 */
export async function resetItemConfirms(
  sessionId: string,
  itemIndex: number,
): Promise<{
  success: boolean;
  error?: string;
  scannedCounts: Record<string, number>;
}> {
  const profile = await requireProfile();
  if (!hasFeature(profile, "shipping")) {
    return { success: false, error: "Forbidden", scannedCounts: {} };
  }
  const supabase = await createClient();
  const { data: session } = await supabase
    .from("pack_sessions")
    .select("status, expected_items")
    .eq("id", sessionId)
    .single();
  if (!session) return { success: false, error: "Session nicht gefunden", scannedCounts: {} };
  if (session.status === "shipped") {
    return { success: false, error: 'Bereits versendet — zuerst „Erneut bearbeiten" klicken.', scannedCounts: {} };
  }

  const expected = (session.expected_items as ExpectedItem[]) ?? [];
  const item = expected[itemIndex];
  if (!item) return { success: false, error: "Item nicht gefunden", scannedCounts: {} };

  const counterKey = item.barcode || `manual:${itemIndex}`;

  await supabase
    .from("pack_scans")
    .update({ status: "reset" })
    .eq("session_id", sessionId)
    .eq("scanned_barcode", counterKey)
    .eq("status", "match");

  // Counter neu berechnen
  const { data: matches } = await supabase
    .from("pack_scans")
    .select("scanned_barcode")
    .eq("session_id", sessionId)
    .eq("status", "match");
  const counts: Record<string, number> = {};
  for (const s of matches ?? []) {
    counts[s.scanned_barcode] = (counts[s.scanned_barcode] ?? 0) + 1;
  }
  return { success: true, scannedCounts: counts };
}

/**
 * Lädt die letzten N Scans einer Session (für Live-Statistik im Pack-Modus).
 */
export async function fetchSessionScans(
  sessionId: string,
  limit = 30,
): Promise<
  {
    id: string;
    scannedBarcode: string;
    matchedTitle: string | null;
    status: string;
    scanMethod: string;
    scannedAt: string;
    scannedByName: string | null;
  }[]
> {
  const profile = await requireProfile();
  if (!hasFeature(profile, "shipping")) return [];
  const supabase = await createClient();
  const { data } = await supabase
    .from("pack_scans")
    .select("id, scanned_barcode, matched_title, status, scan_method, scanned_at, profiles:scanned_by(display_name, username)")
    .eq("session_id", sessionId)
    .order("scanned_at", { ascending: false })
    .limit(limit);
  return (data ?? []).map((s) => {
    const p = (s as { profiles?: { display_name?: string | null; username?: string | null } | null }).profiles;
    return {
      id: s.id,
      scannedBarcode: s.scanned_barcode,
      matchedTitle: s.matched_title,
      status: s.status,
      scanMethod: s.scan_method,
      scannedAt: s.scanned_at,
      scannedByName: p?.display_name || p?.username || null,
    };
  });
}

/**
 * Pack-Statistik-Reset (NUR ADMIN). Zwei Modi:
 * - "completed" (Default, sicher): nur verified + shipped Sessions löschen
 * - "all" (destruktiv): zusätzlich auch open + in_progress (laufende Pack-Vorgänge)
 *
 * Storage-Files der gelöschten Sessions werden mit entfernt.
 * NICHT umkehrbar. Shopify-Bestellungen bleiben unangetastet.
 */
export async function resetPackStats(
  confirm: string,
  scope: "completed" | "all" = "completed",
): Promise<{ success: boolean; error?: string; sessionsDeleted?: number; photosDeleted?: number }> {
  const profile = await requireProfile();
  if (profile.role !== "admin") {
    return { success: false, error: "Nur Administratoren dürfen die Statistik zurücksetzen." };
  }
  if (confirm !== "LÖSCHEN") {
    return { success: false, error: "Bestätigung fehlt." };
  }

  const supabase = await createClient();

  // 1. IDs der zu löschenden Sessions ermitteln
  let sessionsQuery = supabase.from("pack_sessions").select("id");
  if (scope === "completed") {
    sessionsQuery = sessionsQuery.in("status", ["verified", "shipped"]);
  }
  const { data: sessionRows } = await sessionsQuery;
  const sessionIds = (sessionRows ?? []).map((s) => s.id);

  if (sessionIds.length === 0) {
    return { success: true, sessionsDeleted: 0, photosDeleted: 0 };
  }

  // 2. Storage-Pfade nur der zu löschenden Sessions sammeln
  const { data: photos } = await supabase
    .from("pack_photos")
    .select("storage_path")
    .in("session_id", sessionIds);
  const photoPaths = (photos ?? []).map((p) => p.storage_path);
  if (photoPaths.length > 0) {
    await supabase.storage.from("pack-photos").remove(photoPaths);
  }

  // 3. Sessions löschen (cascade entfernt scans + photos)
  const { error, count } = await supabase
    .from("pack_sessions")
    .delete({ count: "exact" })
    .in("id", sessionIds);

  if (error) return { success: false, error: error.message };

  revalidatePath("/pack");
  revalidatePath("/pack/archive");
  revalidatePath("/pack/stats");
  return {
    success: true,
    sessionsDeleted: count ?? 0,
    photosDeleted: photoPaths.length,
  };
}

/**
 * Pack-Vorgang abbrechen — alle Scans auf "reset", Fotos löschen, Session zurück auf "open".
 * User kann die Bestellung danach erneut von vorn packen.
 * Audit-Log der Scans bleibt mit status='reset' erhalten.
 *
 * Optional: kommentar wird an die Shopify-Order-Note angehängt.
 *
 * REIHENFOLGE: Lokale DB-Updates zuerst (sicher), Shopify-Calls danach
 * (können fehlschlagen ohne den lokalen Cancel zu blockieren).
 */
export async function cancelPackSession(
  sessionId: string,
  comment?: string,
): Promise<{ success: boolean; error?: string }> {
  const profile = await requireProfile();
  if (!hasFeature(profile, "shipping")) {
    return { success: false, error: "Forbidden" };
  }
  const supabase = await createClient();

  // 0. Order-Info laden für spätere Shopify-Note
  const { data: session } = await supabase
    .from("pack_sessions")
    .select("shopify_order_id, order_name")
    .eq("id", sessionId)
    .single();

  // 1. Alle erfolgreichen Scans auf "reset" setzen
  await supabase
    .from("pack_scans")
    .update({ status: "reset" })
    .eq("session_id", sessionId)
    .eq("status", "match");

  // 2. Fotos: aus Storage entfernen + DB-Einträge löschen
  const { data: photos } = await supabase
    .from("pack_photos")
    .select("storage_path")
    .eq("session_id", sessionId);
  if (photos && photos.length > 0) {
    const paths = photos.map((p) => p.storage_path);
    await supabase.storage.from("pack-photos").remove(paths);
    await supabase.from("pack_photos").delete().eq("session_id", sessionId);
  }

  // 3. Session-Status zurück auf "open" — VOR Shopify, falls Shopify failt
  await supabase
    .from("pack_sessions")
    .update({
      status: "open",
      started_at: null,
      finished_at: null,
    })
    .eq("id", sessionId);

  // 4. Shopify-Note appendieren — bestlich nach DB-Update damit ein Shopify-
  //    Fehler den lokalen Cancel nicht blockiert.
  if (session?.shopify_order_id && comment && comment.trim()) {
    try {
      const orderGid = `gid://shopify/Order/${session.shopify_order_id}`;
      const author = profile.display_name || profile.username || null;
      const fullComment = `Pack-Vorgang abgebrochen: ${comment.trim()}`;
      const noteRes = await appendOrderNote(orderGid, fullComment, author);
      if (!noteRes.success) {
        console.warn("Cancel-Note konnte nicht angefügt werden:", noteRes.error);
      }
    } catch (e) {
      console.warn("Cancel-Note throw:", e instanceof Error ? e.message : String(e));
    }
  }

  revalidatePath("/pack");
  if (session?.order_name) revalidatePath(`/pack/${session.order_name.replace(/^#/, "")}`);
  return { success: true };
}

/**
 * Protokolliert, dass für die genannten Bestellungen ein Lieferschein
 * gedruckt wurde (wer + wann). Wird vom Druck-Client aufgerufen sobald das
 * Druckfenster geöffnet wird.
 */
export async function recordSlipPrint(
  orderNames: string[],
): Promise<{ success: boolean; error?: string }> {
  const profile = await requireProfile();
  if (!hasFeature(profile, "shipping")) return { success: false, error: "Forbidden" };
  const clean = Array.from(new Set(orderNames.map((n) => (n.startsWith("#") ? n : `#${n}`)))).filter(
    Boolean,
  );
  if (clean.length === 0) return { success: true };

  const supabase = await createClient();
  const rows = clean.map((order_name) => ({ order_name, printed_by: profile.id }));
  const { error } = await supabase.from("printed_slips").insert(rows);
  if (error) return { success: false, error: error.message };

  revalidatePath("/pack");
  revalidatePath("/pack/archive");
  return { success: true };
}

/**
 * Setzt den Druck-Status einer Bestellung zurück (löscht alle printed_slips-
 * Einträge). Admin + Mitarbeiter (jeder mit shipping-Feature) dürfen das.
 */
export async function resetSlipPrint(
  orderName: string,
): Promise<{ success: boolean; error?: string }> {
  const profile = await requireProfile();
  if (!hasFeature(profile, "shipping")) return { success: false, error: "Forbidden" };
  const clean = orderName.startsWith("#") ? orderName : `#${orderName}`;

  const supabase = await createClient();
  const { error } = await supabase.from("printed_slips").delete().eq("order_name", clean);
  if (error) return { success: false, error: error.message };

  revalidatePath("/pack");
  revalidatePath("/pack/archive");
  return { success: true };
}

/**
 * Öffnet eine bereits abgeschlossene (verified/shipped) Session erneut zur
 * Bearbeitung — z.B. um ein Beweisfoto neu zu machen. Setzt den Status zurück
 * auf 'in_progress'; Scans + Fotos bleiben erhalten. Admin + Mitarbeiter.
 *
 * Kein Shopify-Eingriff: wurde die Order schon fulfilled, bleibt sie das —
 * completePackSession erkennt das später und setzt nur den lokalen Status.
 */
export async function reopenPackSession(
  orderName: string,
): Promise<{ success: boolean; error?: string }> {
  const profile = await requireProfile();
  if (!hasFeature(profile, "shipping")) return { success: false, error: "Forbidden" };
  const clean = orderName.startsWith("#") ? orderName : `#${orderName}`;

  const supabase = await createClient();
  const { error } = await supabase
    .from("pack_sessions")
    .update({ status: "in_progress", finished_at: null, updated_at: new Date().toISOString() })
    .eq("order_name", clean);
  if (error) return { success: false, error: error.message };

  revalidatePath("/pack");
  revalidatePath("/pack/archive");
  revalidatePath(`/pack/${clean.replace(/^#/, "")}`);
  return { success: true };
}

/**
 * Setzt den Druck-Status mehrerer Bestellungen auf einmal zurück.
 * Wird für den "alle zurücksetzen"-Link in der Versand-Liste genutzt.
 */
export async function resetSlipPrintBulk(
  orderNames: string[],
): Promise<{ success: boolean; error?: string; resetCount?: number }> {
  const profile = await requireProfile();
  if (!hasFeature(profile, "shipping")) return { success: false, error: "Forbidden" };
  const clean = Array.from(
    new Set(orderNames.map((n) => (n.startsWith("#") ? n : `#${n}`))),
  ).filter(Boolean);
  if (clean.length === 0) return { success: true, resetCount: 0 };

  const supabase = await createClient();
  const { error, count } = await supabase
    .from("printed_slips")
    .delete({ count: "exact" })
    .in("order_name", clean);
  if (error) return { success: false, error: error.message };

  revalidatePath("/pack");
  revalidatePath("/pack/archive");
  return { success: true, resetCount: count ?? 0 };
}

/**
 * Erstellt eine Demo-Bestellung zum Testen des Pack-Flows ohne echte
 * Shopify-Bestellung. Wird mit prefix '#DEMO-' kenntlich gemacht.
 *
 * Liefert die order_name zurück (z.B. '#DEMO-1715187234').
 */
export async function createDemoSession(): Promise<{
  success: boolean;
  orderName?: string;
  error?: string;
}> {
  const profile = await requireProfile();
  if (!hasFeature(profile, "shipping")) return { success: false, error: "Forbidden" };

  const supabase = await createClient();
  const ts = Math.floor(Date.now() / 1000);
  const orderName = `#DEMO-${ts}`;

  // Hardcoded demo items mit fake-barcodes — Mitarbeiter kann sie manuell
  // bestätigen oder den barcode-text via input/USB-scanner eintippen.
  const expected: ExpectedItem[] = [
    {
      variantId: null,
      barcode: "10000001",
      title: "Demo: #LATTE BROWN STANDARD RUSSISCHE TAPE EXTENSIONS GLATT",
      variantTitle: "25 (10 Tapes)",
      quantity: 1,
      imageUrl: null,
      isExtension: true,
    },
    {
      variantId: null,
      barcode: "10000002",
      title: "Demo: #EBONY US WELLIGE BONDINGS 65CM",
      variantTitle: "25 Strähnen",
      quantity: 2,
      imageUrl: null,
      isExtension: true,
    },
    {
      variantId: null,
      barcode: "10000003",
      title: "Demo: Tape & Bonding Löser für Extensions",
      variantTitle: null,
      quantity: 1,
      imageUrl: null,
      isExtension: false,
    },
  ];

  const { error } = await supabase.from("pack_sessions").insert({
    order_name: orderName,
    shopify_order_id: null, // ← markiert als demo
    status: "in_progress",
    started_at: new Date().toISOString(),
    expected_items: expected,
    packed_by: profile.id,
    photos_skipped: false,
    photos_skip_reason: null,
  });

  if (error) return { success: false, error: error.message };
  return { success: true, orderName };
}

/**
 * Aktualisiert die Lieferadresse einer Bestellung in Shopify.
 * Wird genutzt wenn z.B. die Hausnummer fehlt und DHL kein Label erstellt.
 */
export async function updateShippingAddress(
  sessionId: string,
  update: ShippingAddressUpdate,
): Promise<{ success: boolean; error?: string }> {
  const profile = await requireProfile();
  if (!hasFeature(profile, "shipping")) return { success: false, error: "Forbidden" };
  const supabase = await createClient();

  const { data: session } = await supabase
    .from("pack_sessions")
    .select("shopify_order_id, order_name")
    .eq("id", sessionId)
    .single();
  if (!session?.shopify_order_id) return { success: false, error: "Order-ID nicht gefunden" };

  const orderGid = `gid://shopify/Order/${session.shopify_order_id}`;
  const res = await updateOrderShippingAddress(orderGid, update);
  if (!res.success) return res;

  revalidatePath("/pack");
  if (session.order_name) revalidatePath(`/pack/${session.order_name.replace(/^#/, "")}`);
  return { success: true };
}

/**
 * Pack-Vorgang abbrechen weil Ware physisch nicht vorhanden ist.
 * Setzt zusätzlich den Shopify-Tag "Ware nicht vorhanden" auf der Order,
 * damit sie speziell markiert in der Versand-Liste erscheint und später
 * neu gepackt werden kann sobald die ware da ist.
 */
export async function abortPackSessionStockMissing(
  sessionId: string,
  comment?: string,
): Promise<{ success: boolean; error?: string }> {
  const profile = await requireProfile();
  if (!hasFeature(profile, "shipping")) {
    return { success: false, error: "Forbidden" };
  }
  const supabase = await createClient();

  // 1. Order-GID via Session laden (für Shopify-Tag-Mutation)
  const { data: session, error: sErr } = await supabase
    .from("pack_sessions")
    .select("id, order_name, shopify_order_id")
    .eq("id", sessionId)
    .single();
  if (sErr || !session) return { success: false, error: "Session nicht gefunden" };

  // 2. Pack-Session lokal resetten — VOR Shopify-Calls damit ein Shopify-Fehler
  //    den lokalen Cancel nicht blockiert.
  await supabase
    .from("pack_scans")
    .update({ status: "reset" })
    .eq("session_id", sessionId)
    .eq("status", "match");

  const { data: photos } = await supabase
    .from("pack_photos")
    .select("storage_path")
    .eq("session_id", sessionId);
  if (photos && photos.length > 0) {
    const paths = photos.map((p) => p.storage_path);
    await supabase.storage.from("pack-photos").remove(paths);
    await supabase.from("pack_photos").delete().eq("session_id", sessionId);
  }

  await supabase
    .from("pack_sessions")
    .update({
      status: "open",
      started_at: null,
      finished_at: null,
    })
    .eq("id", sessionId);

  // 3. Shopify-Tag + optional Note — non-fatal, Fehler werden geloggt
  if (session.shopify_order_id) {
    try {
      const orderGid = `gid://shopify/Order/${session.shopify_order_id}`;
      const tagRes = await addOrderTags(orderGid, ["Ware nicht vorhanden"]);
      if (!tagRes.success) {
        console.warn("Shopify-Tag konnte nicht gesetzt werden:", tagRes.error);
      }
      if (comment && comment.trim()) {
        const author = profile.display_name || profile.username || null;
        const fullComment = `Ware nicht vorhanden: ${comment.trim()}`;
        const noteRes = await appendOrderNote(orderGid, fullComment, author);
        if (!noteRes.success) {
          console.warn("Note konnte nicht angefügt werden:", noteRes.error);
        }
      }
    } catch (e) {
      console.warn("Shopify-Calls beim Abort fehlgeschlagen:", e instanceof Error ? e.message : String(e));
    }
  }

  revalidatePath("/pack");
  revalidatePath(`/pack/${session.order_name}`);
  return { success: true };
}

/**
 * Foto-Pflicht manuell überspringen (Mitarbeiter-Entscheidung).
 * Zulässige Gründe: 'accessories' | 'care_products' | 'digital_goods'.
 */
export async function skipPackPhotos(
  sessionId: string,
  reason: "accessories" | "care_products" | "digital_goods",
): Promise<{ success: boolean; error?: string }> {
  const profile = await requireProfile();
  if (!hasFeature(profile, "shipping")) return { success: false, error: "Forbidden" };
  const supabase = await createClient();
  const { error } = await supabase
    .from("pack_sessions")
    .update({
      photos_skipped: true,
      photos_skip_reason: reason,
      photos_skipped_at: new Date().toISOString(),
      photos_skipped_by: profile.id,
      updated_at: new Date().toISOString(),
    })
    .eq("id", sessionId);
  if (error) return { success: false, error: error.message };
  return { success: true };
}

/**
 * Skip rückgängig machen — Mitarbeiter entscheidet doch Fotos zu machen.
 */
export async function unskipPackPhotos(
  sessionId: string,
): Promise<{ success: boolean; error?: string }> {
  const profile = await requireProfile();
  if (!hasFeature(profile, "shipping")) return { success: false, error: "Forbidden" };
  const supabase = await createClient();
  const { error } = await supabase
    .from("pack_sessions")
    .update({
      photos_skipped: false,
      photos_skip_reason: null,
      photos_skipped_at: null,
      photos_skipped_by: null,
      updated_at: new Date().toISOString(),
    })
    .eq("id", sessionId);
  if (error) return { success: false, error: error.message };
  return { success: true };
}

/**
 * Kompletter Live-Stand einer Session (Zähler + Status + Fotos) für das
 * geräteübergreifende Polling: iPhone/iPad/iMac arbeiten an DERSELBEN Session
 * und spiegeln sich gegenseitig — Scans vom Handy erscheinen am iMac, ein
 * Versand/Abbruch auf einem Gerät zeigt sich sofort auf dem anderen, das
 * Beweisfoto vom Handy lässt den iMac automatisch zu Schritt 3 springen.
 * Zählung = Server-Wahrheit (match-Rows), identisch zu recordPackScan.
 */
export async function fetchSessionState(sessionId: string): Promise<{
  status: string;
  scannedCounts: Record<string, number>;
  photos: Record<string, { id: string; url: string }[]>;
  photosSkipped: boolean;
  photosSkipReason: PhotoSkipReason | null;
}> {
  const profile = await requireProfile();
  if (!hasFeature(profile, "shipping")) throw new Error("Forbidden");
  const supabase = await createClient();

  const [{ data: session }, { data: matchScans }, { data: photos }] = await Promise.all([
    supabase
      .from("pack_sessions")
      .select("status, photos_skipped, photos_skip_reason")
      .eq("id", sessionId)
      .single(),
    supabase
      .from("pack_scans")
      .select("scanned_barcode")
      .eq("session_id", sessionId)
      .eq("status", "match"),
    supabase
      .from("pack_photos")
      .select("id, photo_type, storage_path, taken_at")
      .eq("session_id", sessionId)
      .order("taken_at", { ascending: true }),
  ]);

  const scannedCounts: Record<string, number> = {};
  for (const s of matchScans ?? []) {
    scannedCounts[s.scanned_barcode] = (scannedCounts[s.scanned_barcode] ?? 0) + 1;
  }

  const photoMap: Record<string, { id: string; url: string }[]> = {};
  for (const p of photos ?? []) {
    const { data: signed } = await supabase.storage
      .from("pack-photos")
      .createSignedUrl(p.storage_path, 60 * 60);
    if (signed?.signedUrl) {
      if (!photoMap[p.photo_type]) photoMap[p.photo_type] = [];
      photoMap[p.photo_type].push({ id: p.id, url: signed.signedUrl });
    }
  }

  return {
    status: session?.status ?? "open",
    scannedCounts,
    photos: photoMap,
    photosSkipped: session?.photos_skipped ?? false,
    photosSkipReason: (session?.photos_skip_reason as PhotoSkipReason | null) ?? null,
  };
}

/**
 * Notizen einer Pack-Session speichern (z.B. "Karton beschädigt", Reklamations-Hinweis).
 */
export async function savePackSessionNotes(
  sessionId: string,
  notes: string,
): Promise<{ success: boolean; error?: string }> {
  const profile = await requireProfile();
  if (!hasFeature(profile, "shipping")) {
    return { success: false, error: "Forbidden" };
  }
  const supabase = await createClient();
  const { error } = await supabase
    .from("pack_sessions")
    .update({ notes: notes.trim() || null })
    .eq("id", sessionId);
  if (error) return { success: false, error: error.message };
  revalidatePath(`/pack/archive`);
  return { success: true };
}

/**
 * Speichert ein Pack-Foto. Erwartet das File als FormData.
 */
export async function uploadPackPhoto(
  sessionId: string,
  photoType: "products_invoice",
  formData: FormData,
): Promise<{ success: boolean; error?: string; storagePath?: string }> {
  const profile = await requireProfile();
  if (!hasFeature(profile, "shipping")) {
    throw new Error("Forbidden");
  }

  const file = formData.get("photo") as File | null;
  if (!file) return { success: false, error: "Keine Datei" };

  const supabase = await createClient();
  const ext = file.type === "image/png" ? "png" : file.type === "image/webp" ? "webp" : "jpg";
  const path = `${sessionId}/${photoType}-${Date.now()}.${ext}`;

  const { error: upErr } = await supabase.storage
    .from("pack-photos")
    .upload(path, file, { contentType: file.type, upsert: false });

  if (upErr) return { success: false, error: upErr.message };

  // Mehrere Fotos pro Typ erlaubt — einfach neu einfügen, alte bleiben.
  const { error: insErr } = await supabase.from("pack_photos").insert({
    session_id: sessionId,
    photo_type: photoType,
    storage_path: path,
    taken_by: profile.id,
  });

  if (insErr) {
    // Orphan vermeiden: hochgeladene Datei wieder entfernen wenn der
    // DB-Eintrag nicht angelegt werden konnte.
    try {
      await supabase.storage.from("pack-photos").remove([path]);
    } catch {
      // best effort — der 180d-cleanup-cron räumt notfalls nach
    }
    return { success: false, error: insErr.message };
  }

  // Session anfassen — hält updated_at frisch fürs Display-Stale-Fenster
  await supabase
    .from("pack_sessions")
    .update({ updated_at: new Date().toISOString() })
    .eq("id", sessionId);

  return { success: true, storagePath: path };
}

/**
 * Löscht ein einzelnes Pack-Foto (für "Foto entfernen"-Button bei mehreren Fotos pro Typ).
 */
export async function deletePackPhoto(
  photoId: string,
): Promise<{ success: boolean; error?: string }> {
  const profile = await requireProfile();
  if (!hasFeature(profile, "shipping")) return { success: false, error: "Forbidden" };
  const supabase = await createClient();
  const { data: photo } = await supabase
    .from("pack_photos")
    .select("storage_path")
    .eq("id", photoId)
    .single();
  if (photo?.storage_path) {
    await supabase.storage.from("pack-photos").remove([photo.storage_path]);
  }
  const { error } = await supabase.from("pack_photos").delete().eq("id", photoId);
  if (error) return { success: false, error: error.message };
  return { success: true };
}

/**
 * Notiz zu einer Bestellung in der Versand-Übersicht ("warum noch nicht raus?").
 * Eine aktuelle Notiz je Bestellnummer; leer speichern = Notiz löschen.
 * Gilt auch für Bestellungen ohne Pack-Session (daher eigene Tabelle).
 */
export type PackOrderFlag = "blocked" | "ready";

/**
 * Notiz UND Flag wohnen in derselben Zeile (pack_order_notes). Beide werden
 * unabhängig gesetzt — deshalb read-modify-write: den jeweils anderen Wert aus
 * der bestehenden Zeile übernehmen, statt ihn beim Upsert zu überschreiben
 * (PostgREST-Upsert nullt nicht übergebene Spalten!). Zeile wird gelöscht,
 * sobald weder Notiz noch Flag gesetzt sind.
 */
async function writePackOrderNoteRow(
  supabase: Awaited<ReturnType<typeof createClient>>,
  orderName: string,
  profileId: string,
  patch: { note?: string | null; flag?: PackOrderFlag | null },
): Promise<{ error?: string; note: string | null; flag: PackOrderFlag | null; updatedAt: string | null }> {
  const { data: existing, error: readErr } = await supabase
    .from("pack_order_notes")
    .select("note, flag")
    .eq("order_name", orderName)
    .maybeSingle();
  if (readErr) return { error: readErr.message, note: null, flag: null, updatedAt: null };

  const noteRaw = patch.note !== undefined ? patch.note : (existing?.note ?? null);
  const note = noteRaw && noteRaw.trim() ? noteRaw.trim() : null;
  const flag = ((patch.flag !== undefined ? patch.flag : existing?.flag) ?? null) as PackOrderFlag | null;

  if (!note && !flag) {
    const { error } = await supabase.from("pack_order_notes").delete().eq("order_name", orderName);
    if (error) return { error: error.message, note: null, flag: null, updatedAt: null };
    return { note: null, flag: null, updatedAt: null };
  }

  const updatedAt = new Date().toISOString();
  const { error } = await supabase
    .from("pack_order_notes")
    .upsert(
      { order_name: orderName, note, flag, updated_by: profileId, updated_at: updatedAt },
      { onConflict: "order_name" },
    );
  if (error) return { error: error.message, note: null, flag: null, updatedAt: null };
  return { note, flag, updatedAt };
}

export async function savePackOrderNote(
  orderName: string,
  note: string,
): Promise<{
  success: boolean;
  error?: string;
  note: string | null;
  flag?: PackOrderFlag | null;
  updatedAt?: string;
  updatedByName?: string | null;
}> {
  const profile = await requireProfile();
  if (!hasFeature(profile, "shipping")) return { success: false, error: "Forbidden", note: null };

  const clean = orderName.startsWith("#") ? orderName : `#${orderName}`;
  if (!/^#[A-Za-z0-9-]{2,30}$/.test(clean)) return { success: false, error: "Ungültige Bestellnummer", note: null };

  const trimmed = note.trim();
  if (trimmed.length > 500) return { success: false, error: "Notiz zu lang (max. 500 Zeichen)", note: null };

  const supabase = await createClient();
  const res = await writePackOrderNoteRow(supabase, clean, profile.id, { note: trimmed });
  if (res.error) return { success: false, error: res.error, note: null };

  revalidatePath("/pack");
  return {
    success: true,
    note: res.note,
    flag: res.flag,
    updatedAt: res.updatedAt ?? undefined,
    updatedByName: profile.display_name || profile.username || null,
  };
}

/**
 * Setzt (oder löscht mit null) das Freigabe-/Problem-Flag einer Bestellung.
 * blocked = Ware fehlt/in Klärung, ready = geklärt → erneut drucken.
 */
export async function setPackOrderFlag(
  orderName: string,
  flag: PackOrderFlag | null,
): Promise<{
  success: boolean;
  error?: string;
  note?: string | null;
  flag: PackOrderFlag | null;
  updatedAt?: string;
  updatedByName?: string | null;
}> {
  const profile = await requireProfile();
  if (!hasFeature(profile, "shipping")) return { success: false, error: "Forbidden", flag: null };

  const clean = orderName.startsWith("#") ? orderName : `#${orderName}`;
  if (!/^#[A-Za-z0-9-]{2,30}$/.test(clean)) return { success: false, error: "Ungültige Bestellnummer", flag: null };
  if (flag !== null && flag !== "blocked" && flag !== "ready") {
    return { success: false, error: "Ungültiger Status", flag: null };
  }

  const supabase = await createClient();
  const res = await writePackOrderNoteRow(supabase, clean, profile.id, { flag });
  if (res.error) return { success: false, error: res.error, flag: null };

  revalidatePath("/pack");
  return {
    success: true,
    note: res.note,
    flag: res.flag,
    updatedAt: res.updatedAt ?? undefined,
    updatedByName: profile.display_name || profile.username || null,
  };
}
