// Shopify Admin API client (GraphQL) — server-only

const SHOP_DOMAIN = process.env.SHOPIFY_SHOP_DOMAIN ?? "";
const ACCESS_TOKEN = process.env.SHOPIFY_ACCESS_TOKEN ?? "";
const API_VERSION = "2025-01";

function getGraphQLUrl() {
  return `https://${SHOP_DOMAIN}/admin/api/${API_VERSION}/graphql.json`;
}

// ── GraphQL fetch wrapper ─────────────────────────────────────

interface GraphQLResponse<T = unknown> {
  data?: T;
  errors?: { message: string }[];
  extensions?: { cost?: { throttleStatus?: { currentlyAvailable: number; restoreRate: number } } };
}

export async function shopifyGraphQL<T = unknown>(
  query: string,
  variables?: Record<string, unknown>,
  opts?: { allowPartialErrors?: boolean },
): Promise<GraphQLResponse<T>> {
  if (!SHOP_DOMAIN || !ACCESS_TOKEN) {
    throw new Error("SHOPIFY_SHOP_DOMAIN and SHOPIFY_ACCESS_TOKEN must be set");
  }

  let attempts = 0;
  const maxAttempts = 3;

  while (attempts < maxAttempts) {
    const res = await fetch(getGraphQLUrl(), {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Shopify-Access-Token": ACCESS_TOKEN,
      },
      body: JSON.stringify({ query, variables }),
    });

    if (res.status === 429) {
      const retryAfter = parseFloat(res.headers.get("Retry-After") ?? "2");
      await new Promise((r) => setTimeout(r, retryAfter * 1000));
      attempts++;
      continue;
    }

    if (!res.ok) {
      throw new Error(`Shopify API ${res.status}: ${await res.text()}`);
    }

    const json = (await res.json()) as GraphQLResponse<T>;
    // GraphQL-Level-Errors IMMER als Fehler durchschlagen — Shopify gibt bei
    // Access-Denied oft `{ data: { field: null }, errors: [...] }` zurück, was
    // mit der alten Logik (nur `!json.data`) fälschlich als Erfolg behandelt
    // wurde. Sicherheitsrelevant für Inventory-Mutationen: lieber laut
    // scheitern als stillschweigend NICHTS schreiben und Erfolg melden.
    //
    // AUSNAHME: bei opts.allowPartialErrors (z.B. bulk-read-queries, die oft
    // throttle/deprecation-warnungen in errors[] kriegen aber trotzdem
    // verwertbare data liefern), tolerieren wir errors solange data da ist.
    // Dann landen die meldungen nur im console.warn statt zu werfen.
    if (json.errors && json.errors.length > 0) {
      if (opts?.allowPartialErrors && json.data) {
        console.warn(
          `[shopifyGraphQL] partial errors (ignored, data present): ${json.errors.map((e) => e.message).join("; ")}`,
        );
      } else {
        throw new Error(
          `Shopify GraphQL error: ${json.errors.map((e) => e.message).join("; ")}`,
        );
      }
    }
    return json;
  }

  throw new Error("Shopify API rate limit exceeded after retries");
}

// ── Product search ────────────────────────────────────────────

export interface ShopifyProduct {
  id: string; // GID
  title: string;
  handle: string;
  variants: { edges: { node: ShopifyVariant }[] };
}

export interface ShopifyVariant {
  id: string; // GID
  title: string;
  inventoryPolicy: string;
  inventoryItem: { id: string };
}

export async function searchProductsByTitle(title: string): Promise<ShopifyProduct[]> {
  const query = `
    query searchProducts($q: String!) {
      products(first: 10, query: $q) {
        edges {
          node {
            id
            title
            handle
            variants(first: 50) {
              edges {
                node {
                  id
                  title
                  inventoryPolicy
                  inventoryItem { id }
                }
              }
            }
          }
        }
      }
    }
  `;

  const res = await shopifyGraphQL<{
    products: { edges: { node: ShopifyProduct }[] };
  }>(query, { q: `title:*${title}*` });

  return res.data?.products.edges.map((e) => e.node) ?? [];
}

// ── Metafields ────────────────────────────────────────────────

export async function setProductMetafields(
  productGid: string,
  metafields: { namespace: string; key: string; type: string; value: string }[],
) {
  const query = `
    mutation metafieldsSet($metafields: [MetafieldsSetInput!]!) {
      metafieldsSet(metafields: $metafields) {
        metafields { id namespace key value }
        userErrors { field message }
      }
    }
  `;

  const variables = {
    metafields: metafields.map((mf) => ({
      ownerId: productGid,
      namespace: mf.namespace,
      key: mf.key,
      type: mf.type,
      value: mf.value,
    })),
  };

  const res = await shopifyGraphQL<{
    metafieldsSet: { userErrors: { field: string; message: string }[] };
  }>(query, variables);

  const errors = res.data?.metafieldsSet.userErrors ?? [];
  if (errors.length > 0) {
    throw new Error(`Metafield error: ${errors.map((e) => e.message).join(", ")}`);
  }

  return res;
}

// ── Inventory policy ──────────────────────────────────────────

export async function updateVariantInventoryPolicy(
  variantGid: string,
  policy: "CONTINUE" | "DENY",
) {
  const query = `
    mutation updateVariant($input: ProductVariantInput!) {
      productVariantUpdate(input: $input) {
        productVariant { id inventoryPolicy }
        userErrors { field message }
      }
    }
  `;

  const res = await shopifyGraphQL<{
    productVariantUpdate: { userErrors: { field: string; message: string }[] };
  }>(query, { input: { id: variantGid, inventoryPolicy: policy } });

  const errors = res.data?.productVariantUpdate.userErrors ?? [];
  if (errors.length > 0) {
    throw new Error(`Variant update error: ${errors.map((e) => e.message).join(", ")}`);
  }

  return res;
}

// ── Fetch pre-order tagged orders ─────────────────────────────

export interface ShopifyOrder {
  id: string;
  name: string; // e.g. "#1234"
  createdAt: string;
  totalPriceSet: { shopMoney: { amount: string; currencyCode: string } };
  customer: { firstName: string | null; lastName: string | null; displayName: string | null; email: string } | null;
  billingAddress?: { firstName: string | null; lastName: string | null; name: string | null } | null;
  shippingAddress?: { firstName: string | null; lastName: string | null; name: string | null } | null;
  lineItems: { edges: { node: { title: string; quantity: number; variant: { title: string } | null } }[] };
}

export async function fetchOrdersByTag(tag: string, limit = 50): Promise<ShopifyOrder[]> {
  const query = `
    query preorders($q: String!, $first: Int!) {
      orders(first: $first, query: $q, sortKey: CREATED_AT, reverse: true) {
        edges {
          node {
            id
            name
            createdAt
            totalPriceSet { shopMoney { amount currencyCode } }
            customer { firstName lastName email }
            lineItems(first: 10) {
              edges {
                node {
                  title
                  quantity
                  variant { title }
                }
              }
            }
          }
        }
      }
    }
  `;

  const res = await shopifyGraphQL<{
    orders: { edges: { node: ShopifyOrder }[] };
  }>(query, { q: `tag:${tag}`, first: limit });

  return res.data?.orders.edges.map((e) => e.node) ?? [];
}

// ── Fetch orders by shipping country (CN23 / customs) ────────

export interface ShopifyCustomsLineItem {
  title: string;
  quantity: number;
  // Per-unit weight — Shopify returns grams via `variant.weight` + `weightUnit`.
  grams: number;
}

export interface ShopifyCustomsOrder {
  id: string; // GID (gid://shopify/Order/<numeric>)
  numericId: string; // numeric id only (for URLs)
  name: string; // "#1234"
  createdAt: string;
  displayFulfillmentStatus: string;
  displayFinancialStatus: string;
  shippingAddress: {
    name: string | null;
    firstName: string | null;
    lastName: string | null;
    address1: string | null;
    address2: string | null;
    zip: string | null;
    city: string | null;
    country: string | null;
    countryCode: string | null;
  } | null;
  subtotalPriceSet: { shopMoney: { amount: string; currencyCode: string } };
  totalPriceSet: { shopMoney: { amount: string; currencyCode: string } };
  lineItems: ShopifyCustomsLineItem[];
  totalQuantity: number;
  totalNetGrams: number;
}

interface CustomsOrderNode {
  id: string;
  name: string;
  createdAt: string;
  displayFulfillmentStatus: string;
  displayFinancialStatus: string;
  shippingAddress: {
    name: string | null;
    firstName: string | null;
    lastName: string | null;
    address1: string | null;
    address2: string | null;
    zip: string | null;
    city: string | null;
    country: string | null;
    countryCode: string | null;
  } | null;
  subtotalPriceSet: { shopMoney: { amount: string; currencyCode: string } };
  totalPriceSet: { shopMoney: { amount: string; currencyCode: string } };
  lineItems: {
    edges: {
      node: {
        title: string;
        quantity: number;
        variant: {
          inventoryItem: {
            measurement: {
              weight: { value: number; unit: string } | null;
            } | null;
          } | null;
        } | null;
      };
    }[];
  };
}

function gramsFromVariant(weight: number | null, unit: string | null): number {
  if (!weight || !unit) return 0;
  switch (unit.toUpperCase()) {
    case "GRAMS":
    case "G":
      return weight;
    case "KILOGRAMS":
    case "KG":
      return weight * 1000;
    case "POUNDS":
    case "LB":
      return weight * 453.592;
    case "OUNCES":
    case "OZ":
      return weight * 28.3495;
    default:
      return weight;
  }
}

function mapCustomsOrder(node: CustomsOrderNode): ShopifyCustomsOrder {
  const lineItems: ShopifyCustomsLineItem[] = node.lineItems.edges.map((e) => {
    const w = e.node.variant?.inventoryItem?.measurement?.weight ?? null;
    return {
      title: e.node.title,
      quantity: e.node.quantity,
      grams: gramsFromVariant(w?.value ?? null, w?.unit ?? null),
    };
  });
  const totalQuantity = lineItems.reduce((s, li) => s + li.quantity, 0);
  const totalNetGrams = lineItems.reduce((s, li) => s + li.grams * li.quantity, 0);
  const numericId = node.id.split("/").pop() ?? node.id;
  return {
    id: node.id,
    numericId,
    name: node.name,
    createdAt: node.createdAt,
    displayFulfillmentStatus: node.displayFulfillmentStatus,
    displayFinancialStatus: node.displayFinancialStatus,
    shippingAddress: node.shippingAddress,
    subtotalPriceSet: node.subtotalPriceSet,
    totalPriceSet: node.totalPriceSet,
    lineItems,
    totalQuantity,
    totalNetGrams,
  };
}

const CUSTOMS_ORDER_FIELDS = `
  id
  name
  createdAt
  displayFulfillmentStatus
  displayFinancialStatus
  shippingAddress {
    name firstName lastName address1 address2 zip city country countryCode
  }
  subtotalPriceSet { shopMoney { amount currencyCode } }
  totalPriceSet { shopMoney { amount currencyCode } }
  lineItems(first: 50) {
    edges { node {
      title
      quantity
      variant {
        inventoryItem {
          measurement { weight { value unit } }
        }
      }
    } }
  }
`;

export interface FetchOrdersByCountryDiagnostics {
  totalFetched: number;
  countryBreakdown: Record<string, number>;
  sampleAddresses: { orderName: string; countryCode: string | null; country: string | null; city: string | null }[];
  rawQuery?: string;
  graphqlErrors?: string[];
  pagesFetched?: number;
  firstPageEdgeCount?: number;
}

/**
 * Fetch recent orders shipping to a specific country (ISO-2 code, e.g. "CH").
 * Shopify's order search doesn't reliably support shipping-country filters,
 * so we fetch by date window and filter client-side. Paginates up to `maxPages`.
 */
export async function fetchOrdersByCountry(
  countryCode: string,
  daysBack = 180,
  maxPages = 20,
  diagnostics?: FetchOrdersByCountryDiagnostics,
): Promise<ShopifyCustomsOrder[]> {
  const since = new Date();
  since.setDate(since.getDate() - daysBack);
  const sinceStr = since.toISOString().slice(0, 10);

  const query = `
    query customsOrders($q: String!, $first: Int!, $after: String) {
      orders(first: $first, after: $after, query: $q, sortKey: CREATED_AT, reverse: true) {
        pageInfo { hasNextPage endCursor }
        edges { node { ${CUSTOMS_ORDER_FIELDS} } }
      }
    }
  `;

  const q = `created_at:>=${sinceStr}`;
  const target = countryCode.toUpperCase();
  const results: ShopifyCustomsOrder[] = [];
  let cursor: string | null = null;
  if (diagnostics) {
    diagnostics.rawQuery = q;
    diagnostics.pagesFetched = 0;
  }

  type CustomsResp = {
    orders: {
      pageInfo: { hasNextPage: boolean; endCursor: string };
      edges: { node: CustomsOrderNode }[];
    };
  };

  for (let page = 0; page < maxPages; page++) {
    const res: GraphQLResponse<CustomsResp> = await shopifyGraphQL<CustomsResp>(
      query,
      { q, first: 100, after: cursor },
    );

    const edges = res.data?.orders.edges ?? [];
    if (diagnostics) {
      diagnostics.pagesFetched = (diagnostics.pagesFetched ?? 0) + 1;
      if (page === 0) diagnostics.firstPageEdgeCount = edges.length;
      if (res.errors && res.errors.length > 0) {
        diagnostics.graphqlErrors = [
          ...(diagnostics.graphqlErrors ?? []),
          ...res.errors.map((e) => e.message),
        ];
      }
    }
    for (const e of edges) {
      const mapped = mapCustomsOrder(e.node);
      if (diagnostics) {
        diagnostics.totalFetched++;
        const cc = mapped.shippingAddress?.countryCode ?? "(none)";
        diagnostics.countryBreakdown[cc] = (diagnostics.countryBreakdown[cc] ?? 0) + 1;
        if (diagnostics.sampleAddresses.length < 10) {
          diagnostics.sampleAddresses.push({
            orderName: mapped.name,
            countryCode: mapped.shippingAddress?.countryCode ?? null,
            country: mapped.shippingAddress?.country ?? null,
            city: mapped.shippingAddress?.city ?? null,
          });
        }
      }
      const cc = mapped.shippingAddress?.countryCode?.toUpperCase();
      const cn = mapped.shippingAddress?.country?.toLowerCase();
      // Match both ISO code ("CH") and full country name ("Switzerland"/"Schweiz")
      if (cc === target || cn === "switzerland" || cn === "schweiz" || cn === "suisse") {
        results.push(mapped);
      }
    }

    if (!res.data?.orders.pageInfo.hasNextPage) break;
    cursor = res.data.orders.pageInfo.endCursor;
  }

  return results;
}

/** Fetch one order by numeric id (for PDF generation). */
export async function fetchOrderForCustoms(numericId: string): Promise<ShopifyCustomsOrder | null> {
  const gid = `gid://shopify/Order/${numericId}`;
  const query = `
    query customsOrder($id: ID!) {
      order(id: $id) { ${CUSTOMS_ORDER_FIELDS} }
    }
  `;
  const res = await shopifyGraphQL<{ order: CustomsOrderNode | null }>(query, { id: gid });
  if (!res.data?.order) return null;
  return mapCustomsOrder(res.data.order);
}

// ── Fetch returns from Shopify Returns API ───────────────────

export interface ShopifyReturn {
  id: string;
  name: string;
  status: string;
  order: { id: string; name: string } | null;
  returnLineItems: {
    edges: {
      node: {
        quantity: number;
        returnReason: string | null;
        fulfillmentLineItem: {
          lineItem: {
            title: string;
            variant: { title: string } | null;
            originalUnitPriceSet?: { shopMoney: { amount: string } } | null;
            product?: { collections?: { edges: { node: { title: string; handle: string } }[] } } | null;
          };
        } | null;
      };
    }[];
  };
  totalReturnLineItems: { count: number };
}

export interface ShopifyRefund {
  id: string;
  createdAt: string;
  totalRefundedSet: { shopMoney: { amount: string; currencyCode: string } };
  refundLineItems: {
    edges: {
      node: {
        quantity: number;
        subtotalSet?: { shopMoney: { amount: string; currencyCode: string } } | null;
        priceSet?: { shopMoney: { amount: string; currencyCode: string } } | null;
        totalTaxSet?: { shopMoney: { amount: string; currencyCode: string } } | null;
        lineItem: {
          title: string;
          variant: { title: string } | null;
          product?: { collections?: { edges: { node: { title: string; handle: string } }[] } } | null;
        };
      };
    }[];
  };
}

export async function fetchReturns(limit = 50): Promise<ShopifyReturn[]> {
  const query = `
    query fetchReturns($first: Int!) {
      returns(first: $first, sortKey: CREATED_AT, reverse: true) {
        edges {
          node {
            id
            name
            status
            order { id name }
            returnLineItems(first: 50) {
              edges {
                node {
                  quantity
                  returnReason
                  fulfillmentLineItem {
                    lineItem {
                      title
                      variant { title }
                      originalUnitPriceSet { shopMoney { amount } }
                      product {
                        collections(first: 10) {
                          edges { node { title handle } }
                        }
                      }
                    }
                  }
                }
              }
            }
            totalReturnLineItems { count }
          }
        }
      }
    }
  `;

  const res = await shopifyGraphQL<{
    returns: { edges: { node: ShopifyReturn }[] };
  }>(query, { first: limit });

  return res.data?.returns.edges.map((e) => e.node) ?? [];
}

export async function fetchOrdersWithRefunds(sinceDate: string, toDate?: string): Promise<{
  order: ShopifyOrder;
  refunds: ShopifyRefund[];
}[]> {
  const query = `
    query ordersWithRefunds($q: String!, $first: Int!, $after: String) {
      orders(first: $first, after: $after, query: $q, sortKey: UPDATED_AT, reverse: true) {
        pageInfo { hasNextPage endCursor }
        edges {
          node {
            id
            name
            createdAt
            updatedAt
            totalPriceSet { shopMoney { amount currencyCode } }
            customer { firstName lastName displayName email }
            billingAddress { firstName lastName name }
            shippingAddress { firstName lastName name }
            lineItems(first: 10) {
              edges {
                node {
                  title
                  quantity
                  variant { title }
                }
              }
            }
            refunds {
              id
              createdAt
              totalRefundedSet { shopMoney { amount currencyCode } }
              refundLineItems(first: 50) {
                edges {
                  node {
                    quantity
                    subtotalSet { shopMoney { amount currencyCode } }
                    priceSet { shopMoney { amount currencyCode } }
                    totalTaxSet { shopMoney { amount currencyCode } }
                    lineItem {
                      title
                      variant { title }
                      product {
                        collections(first: 10) {
                          edges { node { title handle } }
                        }
                      }
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
  `;

  // Erstattungen ändern die Bestellung → updated_at ≥ Beginn (mit 3 Tagen Puffer) begrenzt die Suche
  // auf Bestellungen, die im Zeitraum angefasst wurden; nach Erstattungsdatum wird unten gefiltert.
  // Das erwischt auch Erstattungen auf ALTE Bestellungen (deren updated_at springt mit).
  // Geprüft 16.11.2026: seit 1.10. dieselben 180 Erstattungen wie der vollständige Durchlauf,
  // 1 statt 13 Seiten. Der vollständige Durchlauf über alle je erstatteten Bestellungen brauchte
  // mit den schweren Feldern >130 s und ließ den Nacht-Cron seit 3.9.2026 jede Nacht abbrechen.
  // Gleiches Verfahren wie shopify-umsatz.ts (dort gegen Shopify-Analytics abgeglichen).
  const bufferFrom = new Date(`${sinceDate.slice(0, 10)}T00:00:00Z`);
  bufferFrom.setUTCDate(bufferFrom.getUTCDate() - 3);
  const q = `updated_at:>='${bufferFrom.toISOString().slice(0, 10)}' (financial_status:refunded OR financial_status:partially_refunded)`;

  type RefundOrderNode = ShopifyOrder & { updatedAt: string; refunds: ShopifyRefund[] };
  type RefundOrdersResponse = {
    orders: {
      pageInfo: { hasNextPage: boolean; endCursor: string };
      edges: { node: RefundOrderNode }[];
    };
  };

  const all: { order: ShopifyOrder; refunds: ShopifyRefund[] }[] = [];
  let cursor: string | null = null;
  const maxPages = 300; // Sicherheitsgrenze

  const toDateEnd = toDate ? `${toDate}T23:59:59Z` : null;

  for (let page = 0; page < maxPages; page++) {
    const vars: Record<string, unknown> = { q, first: 50, after: cursor };
    const res: GraphQLResponse<RefundOrdersResponse> = await shopifyGraphQL<RefundOrdersResponse>(query, vars);

    const edges = res.data?.orders.edges ?? [];

    for (const e of edges) {
      const node = e.node;
      // Filter refunds by actual refund date (client-side)
      const matchingRefunds = (node.refunds ?? []).filter((r) => {
        if (!r.createdAt) return false;
        if (r.createdAt < sinceDate) return false;
        if (toDateEnd && r.createdAt > toDateEnd) return false;
        return true;
      });

      if (matchingRefunds.length > 0) {
        all.push({ order: node, refunds: matchingRefunds });
      }
    }

    if (!res.data?.orders.pageInfo.hasNextPage || edges.length === 0) break;
    cursor = res.data.orders.pageInfo.endCursor;
  }

  return all;
}

// ── Collection helper ─────────────────────────────────────────

// Collections to ignore when picking the most specific one for a product.
const IGNORED_COLLECTIONS = new Set([
  "alle produkte", "alle", "best seller", "bestseller", "best selling products",
  "sale", "new", "neu", "newest", "newest products", "neuste produkte",
  "angebote", "home", "startseite", "all", "homepage",
  "unassigned",
]);

// PREFERRED: the specific sub-collections we show in analytics. When a product
// belongs to multiple collections, we always pick one of these if available,
// so returns and sales end up in the same bucket. Matched case-insensitively.
const PREFERRED_COLLECTIONS = new Set([
  // Russisch Glatt — specific ones
  "standard tapes russisch",
  "russische tapes (glatt)",
  "mini tapes glatt",
  "russische bondings (glatt)",
  "russische classic tressen (glatt)",
  "russische genius tressen (glatt)",
  "russische invisible tressen (glatt)",
  "russische invisible tressen / butterfly weft",
  "clip in extensions echthaar",
  // Usbekisch Wellig — specific with length
  "tapes wellig 45cm",
  "tapes wellig 55cm",
  "tapes wellig 65cm",
  "tapes wellig 85cm",
  "bondings wellig 65cm",
  "bondings wellig 85cm",
  "usbekische classic tressen (wellig)",
  "usbekische genius tressen (wellig)",
  // Ponytails + Zubehör
  "ponytail extensions",
  "ponytail extensions kaufen",
  "accessoires",
  "extensions zubehör",
]);

// Overarching parent collections that should be deprioritized because they
// double-count (e.g. "Usbekische Tapes (Wellig)" covers 45/55/65/85cm).
const PARENT_COLLECTIONS = new Set([
  "usbekische tapes (wellig)",
  "russische tapes (glatt)",         // parent when child "standard tapes russisch" exists
  "usbekische bondings (wellig)",
  "bondings",
  "tressen extensions",
  "usbekische tressen (wellig)",
  "russische tressen (glatt)",       // parent of genius/classic/invisible
]);

export function pickPrimaryCollection(
  collections: { title: string; handle: string }[] | undefined,
): { title: string; handle: string } | null {
  if (!collections || collections.length === 0) return null;

  const normalize = (c: { title: string; handle: string }) => c.title.toLowerCase().trim();

  // 1. Filter out truly irrelevant collections
  const eligible = collections.filter((c) => !IGNORED_COLLECTIONS.has(normalize(c)));
  if (eligible.length === 0) return collections[0];

  // 2. Prefer anything in the allow-list first
  const preferred = eligible.find((c) => PREFERRED_COLLECTIONS.has(normalize(c)));
  if (preferred) return preferred;

  // 3. Fallback: prefer non-parent collections over parents
  const nonParent = eligible.find((c) => !PARENT_COLLECTIONS.has(normalize(c)));
  return nonParent ?? eligible[0];
}

/**
 * Refine a collection using the product title when the Shopify-assigned
 * collection is a parent ("Usbekische Bondings (Wellig)") or a grouping
 * ("Best Selling Products") that doesn't match our specific categories.
 * Returns the specific Hairvenly collection name or the original if no refinement fits.
 */
export function refineCollection(
  collectionTitle: string | null | undefined,
  productTitle: string | null | undefined,
): string | null {
  const coll = (collectionTitle ?? "").toLowerCase().trim();
  const up = (productTitle ?? "").toUpperCase();
  if (!up) return collectionTitle ?? null;

  // helpers
  const hasLen = (n: number) => new RegExp(`\\b${n}\\s*CM\\b`).test(up);
  const isMini = /MINI\s*TAPE/.test(up);
  const isRussisch = /RUSSISCH|\bGLATT\b|\bRU\s+GLATT\b|STANDARD\s+RUSS/.test(up);
  const isUsbekisch = /USBEKISCH|\bWELLIG|\bUS\s+WELLIG/.test(up);

  // Parent "Usbekische Bondings (Wellig)" → split by length
  if (coll === "usbekische bondings (wellig)") {
    if (hasLen(65)) return "Bondings wellig 65cm";
    if (hasLen(85)) return "Bondings wellig 85cm";
    return "Usbekische Bondings (Wellig)"; // keep parent if no length
  }

  // Parent "Usbekische Tapes (Wellig)" → split by length
  if (coll === "usbekische tapes (wellig)") {
    if (hasLen(45)) return "Tapes Wellig 45cm";
    if (hasLen(55)) return "Tapes Wellig 55cm";
    if (hasLen(65)) return "Tapes Wellig 65cm";
    if (hasLen(85)) return "Tapes Wellig 85cm";
    return "Usbekische Tapes (Wellig)";
  }

  // Parent "Russische Tressen (Glatt)" → split by variant
  if (coll === "russische tressen (glatt)") {
    if (/GENIUS/.test(up)) return "Russische Genius Tressen (Glatt)";
    if (/INVISIBLE/.test(up)) return "Russische Invisible Tressen (Glatt)";
    if (/CLASSIC/.test(up)) return "Russische Classic Tressen (Glatt)";
    return "Russische Tressen (Glatt)";
  }
  if (coll === "usbekische tressen (wellig)") {
    if (/GENIUS/.test(up)) return "Usbekische Genius Tressen (Wellig)";
    if (/CLASSIC/.test(up)) return "Usbekische Classic Tressen (Wellig)";
    return "Usbekische Tressen (Wellig)";
  }

  // "Tressen Extensions" (global parent)
  if (coll === "tressen extensions") {
    if (isRussisch) {
      if (/GENIUS/.test(up)) return "Russische Genius Tressen (Glatt)";
      if (/INVISIBLE/.test(up)) return "Russische Invisible Tressen (Glatt)";
      if (/CLASSIC/.test(up)) return "Russische Classic Tressen (Glatt)";
    } else if (isUsbekisch) {
      if (/GENIUS/.test(up)) return "Usbekische Genius Tressen (Wellig)";
      if (/CLASSIC/.test(up)) return "Usbekische Classic Tressen (Wellig)";
    }
    return null; // drop if unknown
  }

  // "Best Selling Products", "Unassigned", "Haarpflegeprodukte" → figure out from title
  if (coll === "best selling products" || coll === "unassigned" || coll === "haarpflegeprodukte" || coll === "") {
    // Care / Zubehör
    if (/KLEBER|REMOVER|BÜRSTE|BUERSTE|SHAMPOO|CONDITIONER|FARBRING|SPRAY|TREATMENT|MASK|PFLEGE/.test(up)) {
      return "Extensions Zubehör";
    }
    // Russian products
    if (isRussisch) {
      if (isMini) return "Mini Tapes Glatt";
      if (/STANDARD.*TAPE|TAPE.*STANDARD|\bTAPE\b/.test(up) && !/MINI/.test(up)) return "Standard Tapes Russisch";
      if (/BONDING/.test(up)) return "Russische Bondings (Glatt)";
      if (/GENIUS.*TRESS|TRESS.*GENIUS/.test(up)) return "Russische Genius Tressen (Glatt)";
      if (/INVISIBLE/.test(up)) return "Russische Invisible Tressen (Glatt)";
      if (/CLASSIC/.test(up)) return "Russische Classic Tressen (Glatt)";
      if (/TRESS|WEFT/.test(up)) return "Russische Genius Tressen (Glatt)"; // default tressen
      if (/CLIP/.test(up)) return "Clip In Extensions Echthaar";
    }
    // Usbekisch products
    if (isUsbekisch || /\bUS\s+/.test(up)) {
      if (/\bTAPE/.test(up) && !/MINI/.test(up)) {
        if (hasLen(45)) return "Tapes Wellig 45cm";
        if (hasLen(55)) return "Tapes Wellig 55cm";
        if (hasLen(65)) return "Tapes Wellig 65cm";
        if (hasLen(85)) return "Tapes Wellig 85cm";
      }
      if (/BONDING/.test(up)) {
        if (hasLen(65)) return "Bondings wellig 65cm";
        if (hasLen(85)) return "Bondings wellig 85cm";
      }
      if (/GENIUS/.test(up)) return "Usbekische Genius Tressen (Wellig)";
      if (/CLASSIC/.test(up)) return "Usbekische Classic Tressen (Wellig)";
    }
    if (/PONYTAIL/.test(up)) return "Ponytail Extensions";
    if (/CLIP/.test(up)) return "Clip In Extensions Echthaar";
    return null; // couldn't determine
  }

  // Otherwise return the original collection title
  return collectionTitle ?? null;
}

// ── Fetch monthly sales per collection ────────────────────────

export async function fetchMonthlyCollectionSales(
  monthsOrFromDate: number | string = 12,
  toDate?: string,
): Promise<{
  month: string;
  collection: string;
  revenue: number;
  orderCount: number;
  itemCount: number;
}[]> {
  let startStr: string;
  if (typeof monthsOrFromDate === "string") {
    // Explicit from-date provided
    startStr = monthsOrFromDate;
  } else {
    const now = new Date();
    const startDate = new Date(now.getFullYear(), now.getMonth() - monthsOrFromDate, 1);
    startStr = `${startDate.getFullYear()}-${String(startDate.getMonth() + 1).padStart(2, "0")}-01`;
  }
  // Clamp optional upper bound for query filter
  const endFilter = toDate ? ` created_at:<=${toDate}` : "";

  const query = `
    query monthlyCollectionSales($q: String!, $first: Int!, $after: String) {
      orders(first: $first, after: $after, query: $q, sortKey: CREATED_AT, reverse: true) {
        pageInfo { hasNextPage endCursor }
        edges {
          node {
            id
            createdAt
            cancelledAt
            lineItems(first: 50) {
              edges {
                node {
                  title
                  quantity
                  originalTotalSet { shopMoney { amount } }
                  taxLines { priceSet { shopMoney { amount } } }
                  product {
                    title
                    collections(first: 10) {
                      edges { node { title handle } }
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
  `;

  type SalesResponse = {
    orders: {
      pageInfo: { hasNextPage: boolean; endCursor: string };
      edges: {
        node: {
          id: string;
          createdAt: string;
          cancelledAt: string | null;
          lineItems: {
            edges: {
              node: {
                title: string;
                quantity: number;
                originalTotalSet: { shopMoney: { amount: string } };
                taxLines: { priceSet: { shopMoney: { amount: string } } }[];
                product: { title?: string; collections: { edges: { node: { title: string; handle: string } }[] } } | null;
              };
            }[];
          };
        };
      }[];
    };
  };

  // aggregate: month -> collection -> stats
  const agg = new Map<string, Map<string, { revenue: number; orders: Set<string>; items: number }>>();
  let cursor: string | null = null;
  // 300 pages × 100 orders = up to 30,000 orders. Enough for >2 years of traffic.
  const maxPages = 300;

  for (let page = 0; page < maxPages; page++) {
    const vars: Record<string, unknown> = {
      q: `created_at:>=${startStr}${endFilter}`,
      first: 100,
      after: cursor,
    };
    const res: GraphQLResponse<SalesResponse> = await shopifyGraphQL<SalesResponse>(query, vars);
    const edges = res.data?.orders.edges ?? [];
    if (edges.length === 0) break;

    for (const e of edges) {
      const order = e.node;
      // Skip cancelled orders — Shopify's gross_sales excludes them.
      if (order.cancelledAt) continue;
      // Monat nach deutscher Zeit — die Abfrage (created_at:>=Datum) läuft ebenfalls in Shop-Zeit.
      // Mit UTC landeten Bestellungen der letzten Stunden eines Monats als Schnipsel im Vormonat,
      // und der Sync löschte dann diesen ganzen Vormonat (16.11.2026: Juli 2026 weg).
      const month = new Date(order.createdAt).toLocaleDateString("sv-SE", { timeZone: "Europe/Berlin" }).slice(0, 7) + "-01";
      const monthMap = agg.get(month) ?? new Map();

      for (const liEdge of order.lineItems.edges) {
        const li = liEdge.node;
        const collections = li.product?.collections?.edges?.map((c) => c.node);
        const primary = pickPrimaryCollection(collections);
        // Refine based on product title so parent/"Best Selling" items land in
        // their specific sub-collection (e.g. "Bondings wellig 65cm").
        const productTitle = li.product?.title || li.title || "";
        const refined = refineCollection(primary?.title ?? null, productTitle);
        const collName = refined ?? primary?.title ?? "Unassigned";

        const grossWithTax = parseFloat(li.originalTotalSet?.shopMoney?.amount ?? "0") || 0;
        // Subtract taxes from gross to match Shopify's "Gross Sales" metric (net of tax)
        const tax = (li.taxLines ?? []).reduce(
          (sum, tl) => sum + (parseFloat(tl.priceSet?.shopMoney?.amount ?? "0") || 0),
          0,
        );
        const amount = Math.max(0, grossWithTax - tax);
        const qty = li.quantity ?? 0;

        const entry = monthMap.get(collName) ?? { revenue: 0, orders: new Set<string>(), items: 0 };
        entry.revenue += amount;
        entry.orders.add(order.id);
        entry.items += qty;
        monthMap.set(collName, entry);
      }
      agg.set(month, monthMap);
    }

    if (!res.data?.orders.pageInfo.hasNextPage) break;
    cursor = res.data.orders.pageInfo.endCursor;
  }

  const result: { month: string; collection: string; revenue: number; orderCount: number; itemCount: number }[] = [];
  for (const [month, colls] of agg) {
    for (const [collection, stats] of colls) {
      result.push({
        month,
        collection,
        revenue: stats.revenue,
        orderCount: stats.orders.size,
        itemCount: stats.items,
      });
    }
  }
  return result;
}

// ── Fetch monthly sales per PRODUCT ───────────────────────────
// Same basis as fetchMonthlyCollectionSales (net of tax, cancelled orders
// excluded) but keyed by product title so we can compute a per-product
// return rate: refunded pieces / sold pieces.

export async function fetchMonthlyProductSales(
  monthsOrFromDate: number | string = 12,
  toDate?: string,
): Promise<{
  month: string;
  productTitle: string;
  collection: string;
  revenue: number;
  orderCount: number;
  itemCount: number;
}[]> {
  let startStr: string;
  if (typeof monthsOrFromDate === "string") {
    startStr = monthsOrFromDate;
  } else {
    const now = new Date();
    const startDate = new Date(now.getFullYear(), now.getMonth() - monthsOrFromDate, 1);
    startStr = `${startDate.getFullYear()}-${String(startDate.getMonth() + 1).padStart(2, "0")}-01`;
  }
  const endFilter = toDate ? ` created_at:<=${toDate}` : "";

  const query = `
    query monthlyProductSales($q: String!, $first: Int!, $after: String) {
      orders(first: $first, after: $after, query: $q, sortKey: CREATED_AT, reverse: true) {
        pageInfo { hasNextPage endCursor }
        edges {
          node {
            id
            createdAt
            cancelledAt
            lineItems(first: 50) {
              edges {
                node {
                  title
                  quantity
                  originalTotalSet { shopMoney { amount } }
                  taxLines { priceSet { shopMoney { amount } } }
                  product {
                    title
                    collections(first: 10) { edges { node { title handle } } }
                  }
                }
              }
            }
          }
        }
      }
    }
  `;

  type Resp = {
    orders: {
      pageInfo: { hasNextPage: boolean; endCursor: string };
      edges: {
        node: {
          id: string;
          createdAt: string;
          cancelledAt: string | null;
          lineItems: {
            edges: {
              node: {
                title: string;
                quantity: number;
                originalTotalSet: { shopMoney: { amount: string } };
                taxLines: { priceSet: { shopMoney: { amount: string } } }[];
                product: { title?: string; collections: { edges: { node: { title: string; handle: string } }[] } } | null;
              };
            }[];
          };
        };
      }[];
    };
  };

  // month -> "product<NUL>collection" -> stats
  const agg = new Map<string, Map<string, { revenue: number; orders: Set<string>; items: number }>>();
  let cursor: string | null = null;
  const maxPages = 300;

  for (let page = 0; page < maxPages; page++) {
    const vars: Record<string, unknown> = {
      q: `created_at:>=${startStr}${endFilter}`,
      first: 100,
      after: cursor,
    };
    const res: GraphQLResponse<Resp> = await shopifyGraphQL<Resp>(query, vars);
    const edges = res.data?.orders.edges ?? [];
    if (edges.length === 0) break;

    for (const e of edges) {
      const order = e.node;
      if (order.cancelledAt) continue;
      // Monat nach deutscher Zeit — die Abfrage (created_at:>=Datum) läuft ebenfalls in Shop-Zeit.
      // Mit UTC landeten Bestellungen der letzten Stunden eines Monats als Schnipsel im Vormonat,
      // und der Sync löschte dann diesen ganzen Vormonat (16.11.2026: Juli 2026 weg).
      const month = new Date(order.createdAt).toLocaleDateString("sv-SE", { timeZone: "Europe/Berlin" }).slice(0, 7) + "-01";
      const monthMap = agg.get(month) ?? new Map();

      for (const liEdge of order.lineItems.edges) {
        const li = liEdge.node;
        const collections = li.product?.collections?.edges?.map((c) => c.node);
        const primary = pickPrimaryCollection(collections);
        // Match the return_items side, which stores the LINE ITEM title.
        const productTitle = li.title || li.product?.title || "";
        if (!productTitle) continue;
        const refined = refineCollection(primary?.title ?? null, li.product?.title || productTitle);
        const collName = refined ?? primary?.title ?? "Unassigned";

        const grossWithTax = parseFloat(li.originalTotalSet?.shopMoney?.amount ?? "0") || 0;
        const tax = (li.taxLines ?? []).reduce(
          (sum, tl) => sum + (parseFloat(tl.priceSet?.shopMoney?.amount ?? "0") || 0),
          0,
        );
        const amount = Math.max(0, grossWithTax - tax);
        const qty = li.quantity ?? 0;

        const key = `${productTitle}\u0000${collName}`;
        const entry = monthMap.get(key) ?? { revenue: 0, orders: new Set<string>(), items: 0 };
        entry.revenue += amount;
        entry.orders.add(order.id);
        entry.items += qty;
        monthMap.set(key, entry);
      }
      agg.set(month, monthMap);
    }

    if (!res.data?.orders.pageInfo.hasNextPage) break;
    cursor = res.data.orders.pageInfo.endCursor;
  }

  const result: { month: string; productTitle: string; collection: string; revenue: number; orderCount: number; itemCount: number }[] = [];
  for (const [month, products] of agg) {
    for (const [key, stats] of products) {
      const [productTitle, collection] = key.split("\u0000");
      result.push({
        month,
        productTitle,
        collection,
        revenue: stats.revenue,
        orderCount: stats.orders.size,
        itemCount: stats.items,
      });
    }
  }
  return result;
}

// ── Fetch monthly revenue totals ───────────────────────────────

export async function fetchMonthlyRevenue(
  monthsOrFromDate: number | string = 12,
  toDate?: string,
): Promise<{ month: string; revenue: number; orderCount: number }[]> {
  let startStr: string;
  if (typeof monthsOrFromDate === "string") {
    startStr = monthsOrFromDate;
  } else {
    const now = new Date();
    const startDate = new Date(now.getFullYear(), now.getMonth() - monthsOrFromDate, 1);
    startStr = `${startDate.getFullYear()}-${String(startDate.getMonth() + 1).padStart(2, "0")}-01`;
  }
  const endFilter = toDate ? ` created_at:<=${toDate}` : "";

  const query = `
    query monthlyRevenue($q: String!, $first: Int!, $after: String) {
      orders(first: $first, after: $after, query: $q, sortKey: CREATED_AT, reverse: true) {
        pageInfo { hasNextPage endCursor }
        edges {
          node {
            createdAt
            cancelledAt
            totalPriceSet { shopMoney { amount } }
          }
        }
      }
    }
  `;

  type MonthlyResponse = {
    orders: {
      pageInfo: { hasNextPage: boolean; endCursor: string };
      edges: {
        node: {
          createdAt: string;
          cancelledAt: string | null;
          totalPriceSet: { shopMoney: { amount: string } };
        };
      }[];
    };
  };

  const berlinYm = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Berlin" });
  const monthly = new Map<string, { revenue: number; orderCount: number }>();
  let cursor: string | null = null;
  const maxPages = 150; // up to 37500 orders per call

  for (let page = 0; page < maxPages; page++) {
    const vars: Record<string, unknown> = {
      q: `created_at:>=${startStr}${endFilter}`,
      first: 250,
      after: cursor,
    };
    const res = await shopifyGraphQL<MonthlyResponse>(query, vars);
    const edges = res.data?.orders.edges ?? [];

    for (const e of edges) {
      if (e.node.cancelledAt) continue;
      // Deutsche Zeit wie der Shopify-Filter (created_at:>=YYYY-MM-DD gilt in Shop-Zeitzone) —
      // nach UTC landeten Bestellungen vom 1. vor 02:00 im Vormonat und überschrieben ihn
      const month = berlinYm.format(new Date(e.node.createdAt)).slice(0, 7); // "YYYY-MM"
      const amount = parseFloat(e.node.totalPriceSet.shopMoney.amount) || 0;
      const existing = monthly.get(month) ?? { revenue: 0, orderCount: 0 };
      existing.revenue += amount;
      existing.orderCount += 1;
      monthly.set(month, existing);
    }

    if (!res.data?.orders.pageInfo.hasNextPage || edges.length === 0) break;
    cursor = res.data.orders.pageInfo.endCursor;
  }

  // Monate vor dem Startmonat können nur Randstummel sein — nie zurückgeben
  return Array.from(monthly.entries())
    .filter(([month]) => month >= startStr.slice(0, 7))
    .map(([month, v]) => ({ month: `${month}-01`, revenue: v.revenue, orderCount: v.orderCount }))
    .sort((a, b) => a.month.localeCompare(b.month));
}

// ── Order Metafield Setter (für Pack-QR) ──────────────────────

/**
 * Setzt ein Metafield auf einer Order. Owner-ID = Order-GID.
 * Wird genutzt um QR-SVG inline im Lieferschein-Liquid einzubinden.
 */
export async function setOrderMetafield(
  orderGid: string,
  namespace: string,
  key: string,
  type: string,
  value: string,
): Promise<void> {
  const query = `
    mutation metafieldsSet($metafields: [MetafieldsSetInput!]!) {
      metafieldsSet(metafields: $metafields) {
        metafields { id namespace key }
        userErrors { field message }
      }
    }
  `;
  const res = await shopifyGraphQL<{
    metafieldsSet: { userErrors: { field: string[]; message: string }[] };
  }>(query, {
    metafields: [{ ownerId: orderGid, namespace, key, type, value }],
  });
  const errors = res.data?.metafieldsSet.userErrors ?? [];
  if (errors.length > 0) {
    throw new Error(`Order metafield set failed: ${errors.map((e) => e.message).join(", ")}`);
  }
}

// ── Pack-Verifikations-System: Order-Fetching für /pack ───────

export interface PackOrderLineItem {
  title: string;                  // Produkt-Titel
  variantTitle: string | null;    // Variant-Titel (z.B. "25 (10 Tapes)")
  quantity: number;
  barcode: string | null;         // EAN aus variant.barcode
  variantId: string | null;       // GID der Variante (für Fulfillment)
  inventoryItemId: string | null; // für spätere Inventory-Updates
  imageUrl: string | null;
  fulfillmentOrderLineItemId: string | null; // GID — wird beim Fulfill benötigt
  collectionHandles: string[];    // Shopify-Collections des Produkts (für Auto-Skip Foto-Pflicht)
}

export interface PackOrder {
  id: string;                     // GID
  numericId: string;              // numeric only
  name: string;                   // "#22264"
  numberClean: string;            // "22264"
  createdAt: string;
  displayFinancialStatus: string;
  displayFulfillmentStatus: string;
  customerName: string | null;
  customerEmail: string | null;
  shippingAddress: {
    name: string | null;
    address1: string | null;
    address2: string | null;
    zip: string | null;
    city: string | null;
    country: string | null;
  } | null;
  lineItems: PackOrderLineItem[];
  totalQuantity: number;
  fulfillmentOrders: { id: string; status: string }[]; // für Auto-Fulfill
  hasPackQr: boolean;             // ob custom.pack_qr_svg metafield bereits gesetzt ist
  tags: string[];                 // Shopify-Tags (z.B. 'Ware nicht vorhanden', 'Warte auf Rückmeldung')
}

interface PackOrderNode {
  id: string;
  name: string;
  createdAt: string;
  cancelledAt?: string | null;
  displayFinancialStatus: string;
  displayFulfillmentStatus: string;
  email: string | null;
  tags?: string[];
  shippingAddress: {
    name: string | null;
    firstName: string | null;
    lastName: string | null;
    address1: string | null;
    address2: string | null;
    zip: string | null;
    city: string | null;
    country: string | null;
  } | null;
  billingAddress?: {
    name: string | null;
    firstName: string | null;
    lastName: string | null;
  } | null;
  lineItems: {
    edges: {
      node: {
        title: string;
        quantity: number;
        currentQuantity?: number;
        unfulfilledQuantity?: number; // noch NICHT versendete Menge (für Teil-Ausführung)
        image: { url: string } | null;
        variant: {
          id: string;
          title: string | null;
          barcode: string | null;
          image: { url: string } | null;
          inventoryItem: { id: string } | null;
          product: {
            featuredImage: { url: string } | null;
            collections?: { edges: { node: { handle: string } }[] };
          } | null;
        } | null;
      };
    }[];
  };
  fulfillmentOrders?: {
    edges: { node: { id: string; status: string } }[];
  };
  packQrMetafield: { value: string } | null;
}

// Hinweis: customer-name fehlt (read_customers scope) — wir nehmen shippingAddress.name als Fallback.
//
// Wir haben ZWEI fragment-varianten:
//   PACK_ORDER_FIELDS_SLIM — für list-queries (kein collections, kein fulfillmentOrders)
//   PACK_ORDER_FIELDS      — für single-order detail (alles)
// Hintergrund: collections+fulfillmentOrders multiplizieren den Shopify-query-cost.
// Bei `orders(first: 100)` knallt das durch das 1000-Limit.
const PACK_ORDER_FIELDS_SLIM = `
  id
  name
  createdAt
  cancelledAt
  displayFinancialStatus
  displayFulfillmentStatus
  email
  tags
  shippingAddress { name firstName lastName address1 address2 zip city country }
  billingAddress { name firstName lastName }
  lineItems(first: 50) {
    edges { node {
      title
      quantity
      currentQuantity
      unfulfilledQuantity
      image { url }
      variant {
        id
        title
        barcode
        image { url }
        inventoryItem { id }
        product { featuredImage { url } }
      }
    } }
  }
  packQrMetafield: metafield(namespace: "custom", key: "pack_qr_svg") { value }
`;

const PACK_ORDER_FIELDS = `
  id
  name
  createdAt
  cancelledAt
  displayFinancialStatus
  displayFulfillmentStatus
  email
  shippingAddress { name firstName lastName address1 address2 zip city country }
  billingAddress { name firstName lastName }
  lineItems(first: 50) {
    edges { node {
      title
      quantity
      currentQuantity
      image { url }
      variant {
        id
        title
        barcode
        image { url }
        inventoryItem { id }
        product {
          featuredImage { url }
          collections(first: 25) { edges { node { handle } } }
        }
      }
    } }
  }
  fulfillmentOrders(first: 10) {
    edges { node { id status } }
  }
  packQrMetafield: metafield(namespace: "custom", key: "pack_qr_svg") { value }
`;

function mapPackOrder(node: PackOrderNode, opts: { onlyUnfulfilled?: boolean } = {}): PackOrder {
  const numericId = node.id.split("/").pop() ?? node.id;
  const numberClean = node.name.replace(/^#/, "");

  // Mengenbasis pro Position:
  //  - Standard: currentQuantity (Bestellmenge minus refunded/removed).
  //  - onlyUnfulfilled (Teil-Ausführung): unfulfilledQuantity = noch NICHT
  //    versendete Menge → bereits versandte Artikel fliegen raus, nur die
  //    "nachzusendenden" Positionen bleiben.
  const qtyOf = (n: PackOrderNode["lineItems"]["edges"][number]["node"]) =>
    opts.onlyUnfulfilled
      ? n.unfulfilledQuantity ?? n.currentQuantity ?? n.quantity
      : n.currentQuantity ?? n.quantity;

  const lineItems: PackOrderLineItem[] = node.lineItems.edges
    // currentQuantity === 0 → gehört nicht mehr in den Karton. Fallback auf
    // quantity, falls das Feld mal fehlt (defensive).
    .filter((e) => qtyOf(e.node) > 0)
    .map((e) => {
      const v = e.node.variant;
      const imageUrl =
        e.node.image?.url ?? v?.image?.url ?? v?.product?.featuredImage?.url ?? null;
      return {
        title: e.node.title,
        variantTitle: v?.title ?? null,
        quantity: qtyOf(e.node),
        barcode: v?.barcode ?? null,
        variantId: v?.id ?? null,
        inventoryItemId: v?.inventoryItem?.id ?? null,
        imageUrl,
        fulfillmentOrderLineItemId: null, // wird separat geholt für Auto-Fulfill
        collectionHandles: v?.product?.collections?.edges.map((c) => c.node.handle) ?? [],
      };
    });

  // Customer-Name aus shippingAddress (read_customers scope nicht verfügbar);
  // Fallback auf billingAddress, falls keine Lieferadresse vorhanden ist
  // (z.B. Abholung / rein digitale Bestellung).
  const sa = node.shippingAddress;
  const ba = node.billingAddress;
  const customerName =
    sa?.name ||
    [sa?.firstName, sa?.lastName].filter(Boolean).join(" ").trim() ||
    ba?.name ||
    [ba?.firstName, ba?.lastName].filter(Boolean).join(" ").trim() ||
    null;

  return {
    id: node.id,
    numericId,
    name: node.name,
    numberClean,
    createdAt: node.createdAt,
    displayFinancialStatus: node.displayFinancialStatus,
    displayFulfillmentStatus: node.displayFulfillmentStatus,
    customerName: customerName || null,
    customerEmail: node.email ?? null,
    shippingAddress: node.shippingAddress
      ? {
          name: node.shippingAddress.name,
          address1: node.shippingAddress.address1,
          address2: node.shippingAddress.address2,
          zip: node.shippingAddress.zip,
          city: node.shippingAddress.city,
          country: node.shippingAddress.country,
        }
      : null,
    lineItems,
    totalQuantity: lineItems.reduce((s, li) => s + li.quantity, 0),
    fulfillmentOrders: node.fulfillmentOrders?.edges.map((e) => ({ id: e.node.id, status: e.node.status })) ?? [],
    hasPackQr: !!(node.packQrMetafield && node.packQrMetafield.value && node.packQrMetafield.value.length > 0),
    tags: node.tags ?? [],
  };
}

/**
 * Tags die Bestellungen aus dem Pack-Workflow ausschließen — z.B. wenn auf
 * Kundenrückmeldung gewartet wird, oder die Bestellung manuell gestoppt ist.
 * Erweiterbar — neue Tag-Werte hier eintragen.
 */
export const PACK_SKIP_TAGS = [
  "Warte auf Rückmeldung",
] as const;

function buildPackOrderQuery(): string {
  const skipTags = PACK_SKIP_TAGS.map((t) => `-tag:"${t}"`).join(" AND ");
  // status:open = weder storniert noch archiviert. Ohne das tauchte ein
  // stornierter 0-€-Entwurf (#27405: Position entfernt, "Fulfillment nicht
  // erforderlich") als "bezahlt & versandbereit" auf — Shopify zählt ihn
  // technisch als paid + unfulfilled.
  // financial_status:paid ODER partially_refunded — eine teilweise erstattete
  // Bestellung (z.B. 1 von 2 Artikeln storniert) ist für den Rest trotzdem
  // bezahlt und muss raus. mapPackOrder filtert erstattete Positionen via
  // currentQuantity ohnehin raus; bleibt keine Position → fällt die Order weg.
  return `status:open AND (financial_status:paid OR financial_status:partially_refunded) AND fulfillment_status:unfulfilled${skipTags ? ` AND ${skipTags}` : ""}`;
}

/**
 * Fetch unfulfilled, paid orders — these need to be packed.
 * Sorted oldest-first (FIFO) so the oldest orders are packed first.
 * Excludes orders tagged with PACK_SKIP_TAGS.
 *
 * Shopify gibt max. 250 Orders pro GraphQL-Seite → bei 300+ offenen
 * Bestellungen MUSS paginiert werden (sonst sah man nur die ersten 100/250).
 * Wir holen seitenweise (100/Seite, cost-sicher mit lineItems(50)) bis
 * hasNextPage false ist. `maxTotal` ist nur eine Sicherheits-Obergrenze gegen
 * Endlos-Schleifen; standardmäßig faktisch unbegrenzt (bis Shopify fertig ist).
 */
export async function fetchUnfulfilledPaidOrders(maxTotal = 5000): Promise<PackOrder[]> {
  const query = `
    query packQueue($q: String!, $first: Int!, $after: String) {
      orders(first: $first, query: $q, sortKey: CREATED_AT, reverse: false, after: $after) {
        edges { cursor node { ${PACK_ORDER_FIELDS_SLIM} } }
        pageInfo { hasNextPage endCursor }
      }
    }
  `;
  const q = buildPackOrderQuery();
  const PAGE = 100; // cost-sicher (jede Order zieht lineItems(first:50))
  const maxPages = Math.ceil(maxTotal / PAGE) + 1;
  const out: PackOrder[] = [];
  let cursor: string | null = null;

  for (let page = 0; page < maxPages; page++) {
    const res: GraphQLResponse<{
      orders: {
        edges: { node: PackOrderNode }[];
        pageInfo: { hasNextPage: boolean; endCursor: string };
      };
    }> = await shopifyGraphQL(query, { q, first: PAGE, after: cursor });

    const edges = res.data?.orders.edges ?? [];
    for (const e of edges) {
      // Doppelter Schutz zur Query (Shopifys Suchindex hinkt manchmal nach):
      // storniert → raus; nach currentQuantity-Filter keine Position mehr → raus
      // (nichts zu packen, z.B. alle Artikel entfernt/erstattet).
      if (e.node.cancelledAt) continue;
      const mapped = mapPackOrder(e.node);
      if (mapped.lineItems.length > 0) out.push(mapped);
    }

    if (out.length >= maxTotal) break;
    if (!res.data?.orders.pageInfo.hasNextPage) break;
    cursor = res.data.orders.pageInfo.endCursor;
  }

  return out;
}

/**
 * Fetch TEILWEISE ausgeführte, bezahlte Bestellungen (fulfillment_status:partial).
 * Diese fallen aus fetchUnfulfilledPaidOrders raus (dort nur :unfulfilled), obwohl
 * noch Artikel zu versenden sind — z.B. wenn eine Position fehlte, der Rest aber
 * schon raus ist. Es werden NUR die noch offenen (unfulfilledQuantity > 0)
 * Positionen zurückgegeben; bereits versandte Artikel sind rausgefiltert.
 * Bestellungen ohne offene Position (alles versandt/erstattet) fallen weg.
 */
export async function fetchPartiallyFulfilledPaidOrders(maxTotal = 1000): Promise<PackOrder[]> {
  const query = `
    query packPartial($q: String!, $first: Int!, $after: String) {
      orders(first: $first, query: $q, sortKey: CREATED_AT, reverse: false, after: $after) {
        edges { cursor node { ${PACK_ORDER_FIELDS_SLIM} } }
        pageInfo { hasNextPage endCursor }
      }
    }
  `;
  const q = `status:open AND (financial_status:paid OR financial_status:partially_refunded) AND fulfillment_status:partial`;
  const PAGE = 100;
  const maxPages = Math.ceil(maxTotal / PAGE) + 1;
  const out: PackOrder[] = [];
  let cursor: string | null = null;

  for (let page = 0; page < maxPages; page++) {
    const res: GraphQLResponse<{
      orders: {
        edges: { node: PackOrderNode }[];
        pageInfo: { hasNextPage: boolean; endCursor: string };
      };
    }> = await shopifyGraphQL(query, { q, first: PAGE, after: cursor });

    const edges = res.data?.orders.edges ?? [];
    for (const e of edges) {
      if (e.node.cancelledAt) continue;
      const mapped = mapPackOrder(e.node, { onlyUnfulfilled: true });
      if (mapped.lineItems.length > 0) out.push(mapped); // nur mit offener Position
    }

    if (out.length >= maxTotal) break;
    if (!res.data?.orders.pageInfo.hasNextPage) break;
    cursor = res.data.orders.pageInfo.endCursor;
  }

  return out;
}

/**
 * Fetch unfulfilled, NOT-yet-paid orders (offen, wartet auf Zahlung).
 * Financial-Status pending/authorized/partially_paid — also alles was noch
 * nicht vollständig bezahlt ist, aber auch noch nicht storniert/erstattet.
 */
export async function fetchUnfulfilledUnpaidOrders(limit = 250): Promise<PackOrder[]> {
  // Neueste zuerst — sonst füllen uralte Karteileichen (financial_status
  // pending seit Jahren) das Limit und die aktuellen unbezahlten fehlen.
  // Client teilt danach in "aktuell (≤14d)" und aufklappbare "ältere".
  const query = `
    query unpaidQueue($q: String!, $first: Int!) {
      orders(first: $first, query: $q, sortKey: CREATED_AT, reverse: true) {
        edges { node { ${PACK_ORDER_FIELDS_SLIM} } }
      }
    }
  `;
  const skipTags = PACK_SKIP_TAGS.map((t) => `-tag:"${t}"`).join(" AND ");
  // Nicht bezahlt = pending/authorized/partially_paid (nicht storniert/erstattet).
  // Keine Zeitgrenze — auch uralte offene Bestellungen sollen sichtbar sein
  // (werden farblich als überfällig markiert, damit man sie canceln kann).
  const q =
    `status:open AND fulfillment_status:unfulfilled AND (financial_status:pending OR financial_status:authorized OR financial_status:partially_paid)` +
    (skipTags ? ` AND ${skipTags}` : "");
  const res = await shopifyGraphQL<{ orders: { edges: { node: PackOrderNode }[] } }>(
    query,
    { q, first: limit },
  );
  // Doppelter Schutz wie bei der bezahlt-Liste: storniert / keine Position → raus.
  return (res.data?.orders.edges ?? [])
    .filter((e) => !e.node.cancelledAt)
    .map((e) => mapPackOrder(e.node))
    .filter((o) => o.lineItems.length > 0);
}

/**
 * Fetch alle bezahlten Orders der letzten N Tage — egal ob fulfilled oder nicht.
 * Wird genutzt für QR-Backfill (auch alte/fulfilled orders sollen QR im Lieferschein haben).
 */
export async function fetchRecentPaidOrders(daysBack = 30, limit = 250): Promise<PackOrder[]> {
  const since = new Date();
  since.setDate(since.getDate() - daysBack);
  const sinceStr = since.toISOString().slice(0, 10);
  const query = `
    query recentPaid($q: String!, $first: Int!) {
      orders(first: $first, query: $q, sortKey: CREATED_AT, reverse: true) {
        edges { node { ${PACK_ORDER_FIELDS_SLIM} } }
      }
    }
  `;
  const q = `financial_status:paid AND created_at:>=${sinceStr}`;
  const res = await shopifyGraphQL<{ orders: { edges: { node: PackOrderNode }[] } }>(
    query,
    { q, first: limit },
  );
  return res.data?.orders.edges.map((e) => mapPackOrder(e.node)) ?? [];
}

// ── Variant-Liste für Barcode-Drucken ──────────────────────────

export interface BarcodeVariant {
  productTitle: string;
  variantTitle: string | null;
  barcode: string;
  collectionHandles: string[];
  imageUrl: string | null;
}

interface BarcodeProductsResponse {
  products: {
    edges: {
      node: {
        title: string;
        featuredImage: { url: string } | null;
        collections: { edges: { node: { handle: string } }[] };
        variants: {
          edges: {
            node: {
              title: string | null;
              barcode: string | null;
              image: { url: string } | null;
            };
          }[];
        };
      };
    }[];
    pageInfo: { hasNextPage: boolean; endCursor: string | null };
  };
}

/**
 * Holt alle Produkt-Varianten mit Barcode für die Etiketten-Druckseite.
 * Paginiert bis alle Produkte geladen sind.
 */
export async function fetchAllVariantsForBarcodes(): Promise<BarcodeVariant[]> {
  const out: BarcodeVariant[] = [];
  let cursor: string | null = null;

  while (true) {
    const query = `
      query barcodeVariants($cursor: String) {
        products(first: 250, after: $cursor) {
          edges {
            node {
              title
              featuredImage { url }
              collections(first: 10) { edges { node { handle } } }
              variants(first: 50) {
                edges { node { title barcode image { url } } }
              }
            }
          }
          pageInfo { hasNextPage endCursor }
        }
      }
    `;
    const res: GraphQLResponse<BarcodeProductsResponse> = await shopifyGraphQL<BarcodeProductsResponse>(
      query,
      { cursor },
      { allowPartialErrors: true },
    );

    const products = res.data?.products.edges.map((e) => e.node) ?? [];
    for (const p of products) {
      const handles = p.collections.edges.map((c) => c.node.handle);
      for (const ve of p.variants.edges) {
        const v = ve.node;
        if (!v.barcode || !v.barcode.trim()) continue;
        out.push({
          productTitle: p.title,
          variantTitle: v.title && v.title !== "Default Title" ? v.title : null,
          barcode: v.barcode.trim(),
          collectionHandles: handles,
          imageUrl: v.image?.url ?? p.featuredImage?.url ?? null,
        });
      }
    }
    const pageInfo = res.data?.products.pageInfo;
    if (!pageInfo?.hasNextPage) break;
    cursor = pageInfo.endCursor;
  }
  return out;
}

/**
 * Wie BarcodeVariant, aber für den Audit erweitert: enthält ALLE Varianten,
 * auch die ohne Barcode (hasBarcode=false), plus produktHandle für Deep-Links.
 */
export interface AuditVariant extends BarcodeVariant {
  hasBarcode: boolean;
  productHandle: string;
  productId: string;
  variantId: string;
  sku: string | null;
}

interface AuditProductsResponse {
  products: {
    edges: {
      node: {
        id: string;
        handle: string;
        title: string;
        featuredImage: { url: string } | null;
        collections: { edges: { node: { handle: string } }[] };
        variants: {
          edges: {
            node: {
              id: string;
              title: string | null;
              barcode: string | null;
              sku: string | null;
              image: { url: string } | null;
            };
          }[];
        };
      };
    }[];
    pageInfo: { hasNextPage: boolean; endCursor: string | null };
  };
}

/**
 * Holt ALLE Produkt-Varianten für den Barcode-Audit, inklusive der
 * Varianten ohne Barcode (hasBarcode=false). Liefert zusätzlich
 * produktHandle/IDs für Deep-Links zur Shopify-Admin.
 */
export async function fetchAllVariantsForAudit(): Promise<AuditVariant[]> {
  const out: AuditVariant[] = [];
  let cursor: string | null = null;

  while (true) {
    const query = `
      query auditVariants($cursor: String) {
        products(first: 250, after: $cursor) {
          edges {
            node {
              id
              handle
              title
              featuredImage { url }
              collections(first: 10) { edges { node { handle } } }
              variants(first: 50) {
                edges { node { id title barcode sku image { url } } }
              }
            }
          }
          pageInfo { hasNextPage endCursor }
        }
      }
    `;
    const res: GraphQLResponse<AuditProductsResponse> = await shopifyGraphQL<AuditProductsResponse>(
      query,
      { cursor },
      { allowPartialErrors: true },
    );

    const products = res.data?.products.edges.map((e) => e.node) ?? [];
    for (const p of products) {
      const handles = p.collections.edges.map((c) => c.node.handle);
      for (const ve of p.variants.edges) {
        const v = ve.node;
        const trimmed = v.barcode?.trim() ?? "";
        out.push({
          productTitle: p.title,
          productHandle: p.handle,
          productId: p.id,
          variantId: v.id,
          variantTitle: v.title && v.title !== "Default Title" ? v.title : null,
          barcode: trimmed,
          hasBarcode: trimmed.length > 0,
          sku: v.sku?.trim() || null,
          collectionHandles: handles,
          imageUrl: v.image?.url ?? p.featuredImage?.url ?? null,
        });
      }
    }
    const pageInfo = res.data?.products.pageInfo;
    if (!pageInfo?.hasNextPage) break;
    cursor = pageInfo.endCursor;
  }
  return out;
}

// ── Zubehör (Nicht-Extensions-Produkte) ─────────────────────────

export interface AccessoryVariant {
  productTitle: string;
  variantTitle: string | null;
  sku: string | null;
  barcode: string | null;
  inventoryQuantity: number;
  imageUrl: string | null;
  price: string | null;
}

export interface AccessoryGroup {
  slug: string;    // url-slug (collection handle bzw. "teststraehnen")
  title: string;   // anzeige-name
  variants: AccessoryVariant[];
}

/**
 * Gruppen im Zubehör-Bereich. Die Quelle ist bewusst pro Gruppe wählbar:
 * - "collection": Shopify-Kollektion per Handle
 * - "titleQuery": Produktsuche (für "Extensions Zubehör" — die gleichnamige
 *   Kollektion wurde in Shopify gelöscht, die Produkte tragen aber alle
 *   "Zubehör" im Titel)
 * - "product": ein einzelnes Produkt mit vielen Varianten (Teststrähnen)
 */
export type AccessorySource =
  | { kind: "collection" }
  | { kind: "titleQuery"; query: string }
  | { kind: "product"; gid: string };

export const ACCESSORY_COLLECTIONS: { slug: string; title: string; source: AccessorySource }[] = [
  { slug: "extensions-zubehoer", title: "Extensions Zubehör", source: { kind: "titleQuery", query: "title:*Zubehör*" } },
  { slug: "blessed-haarpflege", title: "Blessed Haarpflege", source: { kind: "collection" } },
  { slug: "sonstige-haarpflege", title: "Sonstige Haarpflege", source: { kind: "collection" } },
  { slug: "teststraehnen", title: "Teststrähnen", source: { kind: "product", gid: "gid://shopify/Product/12117166850312" } },
];

interface AccessoryProductNode {
  title: string;
  featuredImage: { url: string } | null;
  variants: {
    edges: {
      node: {
        title: string | null;
        sku: string | null;
        barcode: string | null;
        inventoryQuantity: number | null;
        price: string | null;
        image: { url: string } | null;
      };
    }[];
  };
}

function accessoryVariantsFromProduct(p: AccessoryProductNode): AccessoryVariant[] {
  return p.variants.edges.map((ve) => ({
    productTitle: p.title,
    variantTitle: ve.node.title && ve.node.title !== "Default Title" ? ve.node.title : null,
    sku: ve.node.sku?.trim() || null,
    barcode: ve.node.barcode?.trim() || null,
    inventoryQuantity: ve.node.inventoryQuantity ?? 0,
    imageUrl: ve.node.image?.url ?? p.featuredImage?.url ?? null,
    price: ve.node.price ?? null,
  }));
}

/**
 * Holt alle Zubehör-Produkte: die drei Kollektionen plus das
 * Teststrähnen-Produkt als eigene Gruppe. Live aus Shopify.
 */
export async function fetchAccessoryGroups(): Promise<AccessoryGroup[]> {
  // Variant-Felder einmal definiert — identisch für alle drei Quellen
  const VARIANT_FIELDS = `
    title
    featuredImage { url }
    variants(first: 50) {
      edges { node { title sku barcode inventoryQuantity price image { url } } }
    }`;

  const groups = await Promise.all(
    ACCESSORY_COLLECTIONS.map(async (col): Promise<AccessoryGroup> => {
      let products: AccessoryProductNode[] = [];

      if (col.source.kind === "product") {
        const res = await shopifyGraphQL<{ product: AccessoryProductNode | null }>(
          `query { product(id: "${col.source.gid}") { ${VARIANT_FIELDS} } }`,
          undefined,
          { allowPartialErrors: true },
        );
        if (res.data?.product) products = [res.data.product];
      } else if (col.source.kind === "titleQuery") {
        const res = await shopifyGraphQL<{ products: { edges: { node: AccessoryProductNode }[] } }>(
          `query($q: String!) { products(first: 100, query: $q) { edges { node { ${VARIANT_FIELDS} } } } }`,
          { q: col.source.query },
          { allowPartialErrors: true },
        );
        products = res.data?.products.edges.map((e) => e.node) ?? [];
      } else {
        const res = await shopifyGraphQL<{
          collectionByHandle: { products: { edges: { node: AccessoryProductNode }[] } } | null;
        }>(
          `query($handle: String!) {
            collectionByHandle(handle: $handle) {
              products(first: 100) { edges { node { ${VARIANT_FIELDS} } } }
            }
          }`,
          { handle: col.slug },
          { allowPartialErrors: true },
        );
        if (!res.data?.collectionByHandle) {
          // Kollektion in Shopify gelöscht/umbenannt — nicht still leer lassen
          console.warn(`[fetchAccessoryGroups] Kollektion "${col.slug}" nicht gefunden.`);
        }
        products = res.data?.collectionByHandle?.products.edges.map((e) => e.node) ?? [];
      }

      const variants = products.flatMap(accessoryVariantsFromProduct);
      variants.sort((a, b) =>
        a.productTitle.localeCompare(b.productTitle) ||
        (a.variantTitle ?? "").localeCompare(b.variantTitle ?? ""),
      );
      return { slug: col.slug, title: col.title, variants };
    }),
  );

  return groups;
}

export async function fetchAllCollectionHandles(): Promise<{ handle: string; title: string }[]> {
  const query = `
    {
      collections(first: 100) {
        edges { node { handle title } }
      }
    }
  `;
  const res = await shopifyGraphQL<{
    collections: { edges: { node: { handle: string; title: string } }[] };
  }>(query);
  return (res.data?.collections.edges.map((e) => e.node) ?? []).sort((a, b) =>
    a.title.localeCompare(b.title),
  );
}

// ── Schlanke Query für /pack/print-all (mit collections) ────────

export interface PrintAllOrder {
  name: string;
  numberClean: string;
  createdAt: string;
  subtotalPrice: string;          // Summe Positionen (nach Positions-Rabatten)
  totalDiscounts: string;         // Order-Rabatt (z.B. Rabattcode)
  shippingPrice: string;          // Versandkosten
  totalPrice: string;             // Endbetrag inkl. Versand, z.B. "201.99"
  currency: string;               // z.B. "EUR"
  shippingAddress: {
    name: string | null;
    address1: string | null;
    zip: string | null;
    city: string | null;
    country: string | null;
  } | null;
  lineItems: {
    title: string;
    variantTitle: string | null;
    quantity: number;
    collectionHandles: string[];
    unitPrice: string;            // rabattierter Stückpreis
    lineTotal: string;            // rabattierter Zeilenpreis (unit × qty)
  }[];
}

/**
 * Holt offene Bestellungen für die Massen-Druck-Seite. Inkludiert collections(first:5)
 * pro Variante damit isExtension korrekt erkannt wird, ohne den Query-Cost zu sprengen.
 */
interface PrintAllNode {
  name: string;
  createdAt: string;
  displayFulfillmentStatus?: string;
  subtotalPriceSet: { shopMoney: { amount: string; currencyCode: string } } | null;
  currentSubtotalPriceSet: { shopMoney: { amount: string; currencyCode: string } } | null;
  totalDiscountsSet: { shopMoney: { amount: string; currencyCode: string } } | null;
  currentTotalDiscountsSet: { shopMoney: { amount: string; currencyCode: string } } | null;
  totalShippingPriceSet: { shopMoney: { amount: string; currencyCode: string } } | null;
  totalPriceSet: { shopMoney: { amount: string; currencyCode: string } };
  currentTotalPriceSet: { shopMoney: { amount: string; currencyCode: string } } | null;
  shippingAddress: PrintAllOrder["shippingAddress"];
  lineItems: {
    edges: {
      node: {
        title: string;
        quantity: number;
        currentQuantity?: number;
        unfulfilledQuantity?: number;
        discountedUnitPriceSet: { shopMoney: { amount: string; currencyCode: string } } | null;
        variant: {
          title: string | null;
          product: { collections: { edges: { node: { handle: string } }[] } } | null;
        } | null;
      };
    }[];
  };
}

/**
 * Lädt Bestellungen für den Lieferschein-Druck.
 * - `orderName` gesetzt → GENAU diese eine Bestellung (direkt per name-Query,
 *   wird IMMER gefunden, egal wie weit hinten sie in der Liste steht → fixt
 *   den Einzeldruck per Drucker-Icon bei >50 offenen Bestellungen).
 * - sonst → ALLE offenen bezahlten Bestellungen, paginiert (Shopify gibt max.
 *   250/Seite; bei 300+ sah man vorher nur die ersten 50).
 */
export async function fetchOrdersForPrintAll(
  opts: { orderName?: string; maxTotal?: number } = {},
): Promise<PrintAllOrder[]> {
  const query = `
    query printAll($q: String!, $first: Int!, $after: String) {
      orders(first: $first, query: $q, sortKey: CREATED_AT, reverse: false, after: $after) {
        edges {
          cursor
          node {
            name
            createdAt
            displayFulfillmentStatus
            subtotalPriceSet { shopMoney { amount currencyCode } }
            currentSubtotalPriceSet { shopMoney { amount currencyCode } }
            totalDiscountsSet { shopMoney { amount currencyCode } }
            currentTotalDiscountsSet { shopMoney { amount currencyCode } }
            totalShippingPriceSet { shopMoney { amount currencyCode } }
            totalPriceSet { shopMoney { amount currencyCode } }
            currentTotalPriceSet { shopMoney { amount currencyCode } }
            shippingAddress { name address1 zip city country }
            lineItems(first: 30) {
              edges {
                node {
                  title
                  quantity
                  currentQuantity
                  unfulfilledQuantity
                  discountedUnitPriceSet { shopMoney { amount currencyCode } }
                  variant {
                    title
                    product {
                      collections(first: 5) { edges { node { handle } } }
                    }
                  }
                }
              }
            }
          }
        }
        pageInfo { hasNextPage endCursor }
      }
    }
  `;
  const single = opts.orderName ? opts.orderName.replace(/^#/, "") : null;
  // Einzeldruck ohne Status-Filter → auch Nachdruck fulfilled/archivierter geht.
  const q = single ? `name:${single}` : buildPackOrderQuery();
  const maxTotal = opts.maxTotal ?? 5000;
  const PAGE = single ? 1 : 100;
  const maxPages = single ? 1 : Math.ceil(maxTotal / PAGE) + 1;

  const nodes: PrintAllNode[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < maxPages; page++) {
    const res: GraphQLResponse<{
      orders: {
        edges: { node: PrintAllNode }[];
        pageInfo: { hasNextPage: boolean; endCursor: string };
      };
    }> = await shopifyGraphQL(query, { q, first: PAGE, after: cursor });
    for (const e of res.data?.orders.edges ?? []) nodes.push(e.node);
    if (single || nodes.length >= maxTotal) break;
    if (!res.data?.orders.pageInfo.hasNextPage) break;
    cursor = res.data.orders.pageInfo.endCursor;
  }

  return nodes.map((o) => {
    // Teilweise ausgeführt: nur die noch NICHT versandten Positionen auf den
    // Nachsende-Lieferschein (unfulfilledQuantity), sonst currentQuantity.
    const isPartial = o.displayFulfillmentStatus === "PARTIALLY_FULFILLED";
    const qtyOf = (n: PrintAllNode["lineItems"]["edges"][number]["node"]) =>
      isPartial ? n.unfulfilledQuantity ?? n.currentQuantity ?? n.quantity : n.currentQuantity ?? n.quantity;

    const lineItems = o.lineItems.edges
      // Zurückgegebene/erstattete/entfernte (bzw. bereits versandte) Positionen
      // NICHT auf den Lieferschein.
      .filter((le) => qtyOf(le.node) > 0)
      .map((le) => {
        const li = le.node;
        const qty = qtyOf(li);
        const unit = parseFloat(li.discountedUnitPriceSet?.shopMoney.amount ?? "0");
        const unitStr = li.discountedUnitPriceSet?.shopMoney.amount ?? "0";
        return {
          title: li.title,
          variantTitle: li.variant?.title && li.variant.title !== "Default Title" ? li.variant.title : null,
          quantity: qty,
          collectionHandles: li.variant?.product?.collections.edges.map((c) => c.node.handle) ?? [],
          unitPrice: unitStr,
          lineTotal: (unit * qty).toFixed(2),
        };
      });

    // Bei Teil-Ausführung passen die Order-Summen (volle Bestellung) nicht zu
    // den gezeigten Positionen → aus den gezeigten Zeilen neu rechnen, damit der
    // Nachsende-Lieferschein in sich stimmig ist (kein Versand/Rabatt doppelt).
    const shownSubtotal = lineItems.reduce((s, li) => s + parseFloat(li.lineTotal), 0).toFixed(2);

    return {
      name: o.name,
      numberClean: o.name.replace(/^#/, ""),
      createdAt: o.createdAt,
      // current* = Beträge NACH Rückgabe/Erstattung (Fallback = Original,
      // damit nicht-erstattete Bestellungen identisch bleiben). So passt die
      // Summe zu den (ebenfalls current-gefilterten) Positionen.
      subtotalPrice: isPartial ? shownSubtotal : (o.currentSubtotalPriceSet ?? o.subtotalPriceSet)?.shopMoney.amount ?? "0",
      totalDiscounts: isPartial ? "0" : (o.currentTotalDiscountsSet ?? o.totalDiscountsSet)?.shopMoney.amount ?? "0",
      shippingPrice: isPartial ? "0" : o.totalShippingPriceSet?.shopMoney.amount ?? "0",
      totalPrice: isPartial ? shownSubtotal : (o.currentTotalPriceSet ?? o.totalPriceSet)?.shopMoney.amount ?? "0",
      currency: o.totalPriceSet?.shopMoney.currencyCode ?? "EUR",
      shippingAddress: o.shippingAddress,
      lineItems,
    };
  });
}

// ── Produkt-Lookup per Barcode (für /pack/scanner) ─────────────

export interface ProductLookupResult {
  productTitle: string;
  variantTitle: string | null;
  barcode: string;
  imageUrl: string | null;
  collectionTitles: string[];
  productHandle: string;
  variantId: string;
}

/**
 * Sucht ein Produkt per Barcode. Returns null wenn nichts gefunden.
 * Bei mehreren Treffern (= Daten-Bug in Shopify) gibt's das erste.
 */
export async function lookupProductByBarcode(
  barcode: string,
): Promise<ProductLookupResult[] | null> {
  const clean = barcode.trim();
  if (!clean) return null;
  const query = `
    query byBarcode($q: String!) {
      products(first: 5, query: $q) {
        edges {
          node {
            handle
            title
            featuredImage { url }
            collections(first: 10) { edges { node { title } } }
            variants(first: 50) {
              edges { node { id title barcode image { url } } }
            }
          }
        }
      }
    }
  `;
  const res = await shopifyGraphQL<{
    products: {
      edges: {
        node: {
          handle: string;
          title: string;
          featuredImage: { url: string } | null;
          collections: { edges: { node: { title: string } }[] };
          variants: { edges: { node: { id: string; title: string | null; barcode: string | null; image: { url: string } | null } }[] };
        };
      }[];
    };
  }>(query, { q: `barcode:${clean}` });

  const products = res.data?.products.edges.map((e) => e.node) ?? [];
  const matches: ProductLookupResult[] = [];
  for (const p of products) {
    for (const ve of p.variants.edges) {
      const v = ve.node;
      if (v.barcode?.trim() === clean) {
        matches.push({
          productTitle: p.title,
          variantTitle: v.title && v.title !== "Default Title" ? v.title : null,
          barcode: clean,
          imageUrl: v.image?.url ?? p.featuredImage?.url ?? null,
          collectionTitles: p.collections.edges.map((c) => c.node.title),
          productHandle: p.handle,
          variantId: v.id,
        });
      }
    }
  }
  return matches.length > 0 ? matches : null;
}

/**
 * Heuristik: hat die strasse mind. ein digit? Wenn nein → wahrscheinlich
 * fehlt die hausnummer und DHL akzeptiert die adresse nicht.
 */
export function addressLooksIncomplete(address1: string | null | undefined): boolean {
  if (!address1) return true;
  const trimmed = address1.trim();
  if (trimmed.length < 3) return true;
  return !/\d/.test(trimmed);
}

/**
 * Aktualisiert die Lieferadresse einer Order via orderUpdate-Mutation.
 * Funktioniert für noch nicht ausgeführte Bestellungen.
 */
export interface ShippingAddressUpdate {
  address1?: string;
  address2?: string;
  city?: string;
  zip?: string;
  country?: string;
}

export async function updateOrderShippingAddress(
  orderGid: string,
  update: ShippingAddressUpdate,
): Promise<{ success: boolean; error?: string }> {
  const query = `
    mutation orderUpdate($input: OrderInput!) {
      orderUpdate(input: $input) {
        order { id }
        userErrors { field message }
      }
    }
  `;
  // Nur gesetzte Felder mitsenden (sonst überschreibt Shopify mit null)
  const shippingAddress: Record<string, string> = {};
  if (update.address1 !== undefined) shippingAddress.address1 = update.address1;
  if (update.address2 !== undefined) shippingAddress.address2 = update.address2;
  if (update.city !== undefined) shippingAddress.city = update.city;
  if (update.zip !== undefined) shippingAddress.zip = update.zip;
  if (update.country !== undefined) shippingAddress.country = update.country;

  const res = await shopifyGraphQL<{
    orderUpdate: { userErrors: { field: string[] | null; message: string }[] };
  }>(query, { input: { id: orderGid, shippingAddress } });
  const errors = res.data?.orderUpdate.userErrors ?? [];
  if (errors.length > 0) return { success: false, error: errors.map((e) => e.message).join("; ") };
  return { success: true };
}

/**
 * Hängt einen Kommentar an die Order-Note an. Bestehende Notes bleiben erhalten.
 * Format: '[Hairvenly Pack-System, <timestamp> von <user>] <comment>'
 */
export async function appendOrderNote(
  orderGid: string,
  comment: string,
  userName?: string | null,
): Promise<{ success: boolean; error?: string }> {
  // 1) Existing note holen
  const fetchQ = `query order($id: ID!) { order(id: $id) { id note } }`;
  const fetchRes = await shopifyGraphQL<{
    order: { id: string; note: string | null } | null;
  }>(fetchQ, { id: orderGid });
  const currentNote = fetchRes.data?.order?.note ?? "";
  const ts = new Date().toLocaleString("de-DE", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
  const author = userName ? ` von ${userName}` : "";
  const newEntry = `[Hairvenly Pack-System, ${ts}${author}]\n${comment.trim()}`;
  const combined = currentNote ? `${currentNote}\n\n${newEntry}` : newEntry;

  // 2) Speichern via orderUpdate
  const updateQ = `
    mutation orderUpdate($input: OrderInput!) {
      orderUpdate(input: $input) {
        order { id }
        userErrors { field message }
      }
    }
  `;
  const res = await shopifyGraphQL<{
    orderUpdate: { userErrors: { field: string[] | null; message: string }[] };
  }>(updateQ, { input: { id: orderGid, note: combined } });
  const errors = res.data?.orderUpdate.userErrors ?? [];
  if (errors.length > 0) return { success: false, error: errors.map((e) => e.message).join("; ") };
  return { success: true };
}

/**
 * Fügt einer Order einen oder mehrere Tags hinzu (z.B. "Ware nicht vorhanden").
 * Idempotent — bestehende Tags bleiben.
 */
export async function addOrderTags(
  orderGid: string,
  tags: string[],
): Promise<{ success: boolean; error?: string }> {
  const query = `
    mutation addTags($id: ID!, $tags: [String!]!) {
      tagsAdd(id: $id, tags: $tags) {
        node { id }
        userErrors { field message }
      }
    }
  `;
  const res = await shopifyGraphQL<{
    tagsAdd: { userErrors: { field: string[] | null; message: string }[] };
  }>(query, { id: orderGid, tags });
  const errors = res.data?.tagsAdd.userErrors ?? [];
  if (errors.length > 0) return { success: false, error: errors.map((e) => e.message).join("; ") };
  return { success: true };
}

/** Fetch one order by name (e.g. "#22264" or "22264") for Pack-Modus. */
export async function fetchOrderForPack(orderName: string): Promise<PackOrder | null> {
  const clean = orderName.replace(/^#/, "");
  const query = `
    query packOrder($q: String!) {
      orders(first: 1, query: $q) {
        edges { node { ${PACK_ORDER_FIELDS} } }
      }
    }
  `;
  const res = await shopifyGraphQL<{ orders: { edges: { node: PackOrderNode }[] } }>(
    query,
    { q: `name:#${clean}` },
  );
  const node = res.data?.orders.edges[0]?.node;
  return node ? mapPackOrder(node) : null;
}

// ── Auto-Fulfillment nach Pack-Verifikation ──────────────────

/**
 * Markiert eine Order als ausgeführt (fulfilled) in Shopify.
 * Nutzt fulfillmentCreate (GraphQL) — fulfillt alle offenen Mengen aller
 * fulfillmentOrders der Order in einem Rutsch.
 */
export async function fulfillOrderInShopify(
  fulfillmentOrderIds: string[],
  notifyCustomer = true,
): Promise<{ success: boolean; fulfillmentId?: string; errors?: string[] }> {
  const query = `
    mutation fulfillmentCreate($fulfillment: FulfillmentInput!) {
      fulfillmentCreate(fulfillment: $fulfillment) {
        fulfillment { id status }
        userErrors { field message }
      }
    }
  `;
  const variables = {
    fulfillment: {
      lineItemsByFulfillmentOrder: fulfillmentOrderIds.map((id) => ({ fulfillmentOrderId: id })),
      notifyCustomer,
    },
  };
  const res = await shopifyGraphQL<{
    fulfillmentCreate: {
      fulfillment: { id: string; status: string } | null;
      userErrors: { field: string[] | null; message: string }[];
    };
  }>(query, variables);

  const errors = res.data?.fulfillmentCreate.userErrors ?? [];
  if (errors.length > 0) {
    return { success: false, errors: errors.map((e) => e.message) };
  }
  return {
    success: true,
    fulfillmentId: res.data?.fulfillmentCreate.fulfillment?.id,
  };
}

// ── Ensure metafield definitions exist ────────────────────────

export async function ensureMetafieldDefinitions() {
  const definitions = [
    { namespace: "custom", key: "restock_date", type: "date", name: "Restock Date", description: "Expected restock date for pre-order products" },
    { namespace: "custom", key: "preorder_enabled", type: "boolean", name: "Pre-order Enabled", description: "Whether pre-ordering is enabled for this product" },
  ];

  for (const def of definitions) {
    const query = `
      mutation createDef($definition: MetafieldDefinitionInput!) {
        metafieldDefinitionCreate(definition: $definition) {
          createdDefinition { id }
          userErrors { field message }
        }
      }
    `;

    const res = await shopifyGraphQL<{
      metafieldDefinitionCreate: { userErrors: { field: string; message: string }[] };
    }>(query, {
      definition: {
        name: def.name,
        namespace: def.namespace,
        key: def.key,
        type: def.type,
        description: def.description,
        ownerType: "PRODUCT",
      },
    });

    // Ignore "already exists" errors
    const errors = (res.data?.metafieldDefinitionCreate.userErrors ?? []).filter(
      (e) => !e.message.includes("already exists") && !e.message.includes("already been taken"),
    );
    if (errors.length > 0) {
      console.warn(`Metafield definition ${def.key}:`, errors);
    }
  }
}

// ── Inventory-Anpassung (fuer Salon-Verbrauch) ─────────────────

let cachedPrimaryLocationId: string | null = null;

/**
 * Liefert die primaere Shopify-Location-GID (gecached pro Prozess).
 * Nimmt die erste Location aus locations(first: 1) — Hairvenly hat nur eine.
 */
export async function getPrimaryShopifyLocationId(): Promise<string> {
  if (cachedPrimaryLocationId) return cachedPrimaryLocationId;
  const envOverride = process.env.SHOPIFY_LOCATION_ID;
  if (envOverride) {
    cachedPrimaryLocationId = envOverride.startsWith("gid://")
      ? envOverride
      : `gid://shopify/Location/${envOverride}`;
    return cachedPrimaryLocationId;
  }
  const res = await shopifyGraphQL<{ locations: { edges: { node: { id: string } }[] } }>(
    `query { locations(first: 1) { edges { node { id } } } }`,
  );
  const id = res.data?.locations.edges[0]?.node.id;
  if (!id) throw new Error("Keine Shopify-Location gefunden");
  cachedPrimaryLocationId = id;
  return id;
}

/**
 * Findet die inventoryItemId zu einem Barcode (erste passende Variante).
 */
export async function findInventoryItemIdByBarcode(barcode: string): Promise<string | null> {
  const clean = barcode.trim();
  if (!clean) return null;
  const query = `
    query byBarcode($q: String!) {
      products(first: 5, query: $q) {
        edges { node { variants(first: 50) { edges { node { barcode inventoryItem { id } } } } } }
      }
    }
  `;
  const res = await shopifyGraphQL<{
    products: {
      edges: { node: { variants: { edges: { node: { barcode: string | null; inventoryItem: { id: string } | null } }[] } } }[];
    };
  }>(query, { q: `barcode:${clean}` });
  for (const p of res.data?.products.edges ?? []) {
    for (const ve of p.node.variants.edges) {
      if (ve.node.barcode?.trim() === clean && ve.node.inventoryItem?.id) {
        return ve.node.inventoryItem.id;
      }
    }
  }
  return null;
}

/**
 * Passt den Shopify-Lagerbestand direkt ueber inventoryItemId an.
 */
export async function adjustShopifyInventoryByItemId(
  inventoryItemId: string,
  delta: number,
  reason: string = "other",
  name: "available" | "on_hand" = "available",
): Promise<{ ok: boolean; error?: string }> {
  if (delta === 0) return { ok: true };
  try {
    const locationId = await getPrimaryShopifyLocationId();
    const mutation = `
      mutation adjust($input: InventoryAdjustQuantitiesInput!) {
        inventoryAdjustQuantities(input: $input) {
          inventoryAdjustmentGroup { createdAt reason }
          userErrors { field message }
        }
      }
    `;
    const res = await shopifyGraphQL<{
      inventoryAdjustQuantities: {
        inventoryAdjustmentGroup: { createdAt: string; reason: string } | null;
        userErrors: { field: string[]; message: string }[];
      };
    }>(mutation, {
      input: {
        reason,
        name,
        changes: [{ delta, inventoryItemId, locationId }],
      },
    });
    const payload = res.data?.inventoryAdjustQuantities;
    const errs = payload?.userErrors ?? [];
    if (errs.length > 0) return { ok: false, error: errs.map((e) => e.message).join("; ") };
    // Härtung: wenn Shopify die Mutation auf null gesetzt hat (z.B. Access
    // Denied ohne Errors-Array, oder einfach keine Group zurückgegeben),
    // dürfen wir NICHT als Erfolg melden — das hatte zu 58 falsch
    // gemeldeten Pushes geführt.
    if (!payload || !payload.inventoryAdjustmentGroup) {
      return { ok: false, error: "Shopify hat die Inventory-Mutation nicht bestätigt (keine AdjustmentGroup zurück) — vermutlich fehlendes write_inventory Scope oder die Variante ist am Standort nicht aktiviert." };
    }
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * Passt den Shopify-Lagerbestand fuer einen Barcode um delta an.
 */
export async function adjustShopifyInventoryByBarcode(
  barcode: string,
  delta: number,
  reason: string = "other",
): Promise<{ ok: boolean; error?: string }> {
  if (delta === 0) return { ok: true };
  const invItemId = await findInventoryItemIdByBarcode(barcode);
  if (!invItemId) return { ok: false, error: `Kein InventoryItem fuer Barcode ${barcode}` };
  return adjustShopifyInventoryByItemId(invItemId, delta, reason);
}

// ── Picker: alle Varianten (mit oder ohne Barcode) ─────────────

export interface SalonPickableVariant {
  variantId: string;
  inventoryItemId: string | null;
  productTitle: string;
  variantTitle: string | null;
  barcode: string | null;
  imageUrl: string | null;
  collectionHandles: string[];
  collectionTitles: string[];
  productHandle: string;
}

let cachedSalonVariants: { ts: number; data: SalonPickableVariant[] } | null = null;
const SALON_VARIANTS_TTL_MS = 10 * 60 * 1000; // 10 min

/**
 * Holt alle Produkt-Varianten fuer den Salon-Picker — mit oder ohne Barcode.
 * Gecached fuer 10 min.
 */
export async function fetchAllSalonVariants(force = false): Promise<SalonPickableVariant[]> {
  if (!force && cachedSalonVariants && Date.now() - cachedSalonVariants.ts < SALON_VARIANTS_TTL_MS) {
    return cachedSalonVariants.data;
  }
  const out: SalonPickableVariant[] = [];
  let cursor: string | null = null;

  while (true) {
    const query = `
      query salonPicker($cursor: String) {
        products(first: 100, after: $cursor) {
          edges {
            node {
              handle
              title
              featuredImage { url }
              collections(first: 10) { edges { node { handle title } } }
              variants(first: 50) {
                edges { node { id title barcode image { url } inventoryItem { id } } }
              }
            }
          }
          pageInfo { hasNextPage endCursor }
        }
      }
    `;
    interface SalonPickerResp {
      products: {
        edges: {
          node: {
            handle: string;
            title: string;
            featuredImage: { url: string } | null;
            collections: { edges: { node: { handle: string; title: string } }[] };
            variants: {
              edges: {
                node: {
                  id: string;
                  title: string | null;
                  barcode: string | null;
                  image: { url: string } | null;
                  inventoryItem: { id: string } | null;
                };
              }[];
            };
          };
        }[];
        pageInfo: { hasNextPage: boolean; endCursor: string | null };
      };
    }
    const res: GraphQLResponse<SalonPickerResp> = await shopifyGraphQL<SalonPickerResp>(
      query,
      { cursor },
    );

    const products = res.data?.products.edges.map((e) => e.node) ?? [];
    for (const p of products) {
      const handles = p.collections.edges.map((c) => c.node.handle);
      const titles = p.collections.edges.map((c) => c.node.title);
      for (const ve of p.variants.edges) {
        const v = ve.node;
        out.push({
          variantId: v.id,
          inventoryItemId: v.inventoryItem?.id ?? null,
          productTitle: p.title,
          variantTitle: v.title && v.title !== "Default Title" ? v.title : null,
          barcode: v.barcode?.trim() ? v.barcode.trim() : null,
          imageUrl: v.image?.url ?? p.featuredImage?.url ?? null,
          collectionHandles: handles,
          collectionTitles: titles,
          productHandle: p.handle,
        });
      }
    }
    const pageInfo = res.data?.products.pageInfo;
    if (!pageInfo?.hasNextPage) break;
    cursor = pageInfo.endCursor;
  }

  cachedSalonVariants = { ts: Date.now(), data: out };
  return out;
}



/**
 * Viele Barcodes auf einmal → Produkt-/Variantenname (für die Fehlscan-
 * Auswertung der Pack-Statistik). Gebündelt per OR-Query in Paketen à 40,
 * statt einer Shopify-Abfrage pro Barcode. Unbekannte Codes fehlen im Ergebnis.
 */
export async function lookupTitlesByBarcodes(
  barcodes: string[],
): Promise<Record<string, { productTitle: string; variantTitle: string | null }>> {
  const clean = Array.from(new Set(barcodes.map((b) => b.trim()).filter((b) => /^[A-Za-z0-9-]{4,}$/.test(b))));
  const out: Record<string, { productTitle: string; variantTitle: string | null }> = {};
  for (let i = 0; i < clean.length; i += 40) {
    const chunk = clean.slice(i, i + 40);
    const q = chunk.map((b) => `barcode:${b}`).join(" OR ");
    const res = await shopifyGraphQL<{
      productVariants: { edges: { node: { barcode: string | null; title: string | null; product: { title: string } } }[] };
    }>(
      `query byBarcodes($q: String!) {
        productVariants(first: 100, query: $q) {
          edges { node { barcode title product { title } } }
        }
      }`,
      { q },
    );
    for (const e of res.data?.productVariants.edges ?? []) {
      const bc = e.node.barcode?.trim();
      if (!bc || !chunk.includes(bc) || out[bc]) continue;
      out[bc] = {
        productTitle: e.node.product.title,
        variantTitle: e.node.title && e.node.title !== "Default Title" ? e.node.title : null,
      };
    }
  }
  return out;
}
