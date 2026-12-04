// Backfill pack_sessions.customer_name for existing rows from Shopify.
// Source is shippingAddress.name (read_customers scope not available) — same
// fallback as mapPackOrder() in src/lib/shopify.ts. New sessions already store
// the name on creation (getOrCreatePackSession); this is for historical rows.
//
// Usage: cd dashboard && node scripts/backfill-customer-names.mjs [--dry] [--all]
//   --dry  : only report what would change, write nothing
//   --all  : also refresh rows that already have a name (default: only null)

import fs from "fs";
import { createClient } from "@supabase/supabase-js";

const env = fs.readFileSync(".env.local", "utf8").split("\n").reduce((a, l) => {
  const m = l.match(/^([A-Z_]+)=(.*)$/);
  if (m) a[m[1]] = m[2].trim().replace(/^["']|["']$/g, "");
  return a;
}, {});

const SHOP = env.SHOPIFY_SHOP_DOMAIN;
const TOK = env.SHOPIFY_ACCESS_TOKEN;
const SB_URL = env.NEXT_PUBLIC_SUPABASE_URL;
const SB_KEY = env.SUPABASE_SERVICE_ROLE_KEY;
if (!SHOP || !TOK || !SB_URL || !SB_KEY) {
  console.error("Missing env vars.");
  process.exit(1);
}

const args = process.argv.slice(2);
const dry = args.includes("--dry");
const all = args.includes("--all");
const BATCH = 50; // IDs pro nodes()-Query — bleibt gut unter dem Shopify-Kostenlimit
const sb = createClient(SB_URL, SB_KEY);

async function gql(query, variables) {
  for (let attempts = 0; attempts < 4; attempts++) {
    const res = await fetch(`https://${SHOP}/admin/api/2025-01/graphql.json`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": TOK },
      body: JSON.stringify({ query, variables }),
    });
    if (res.status === 429) {
      await new Promise((r) => setTimeout(r, parseFloat(res.headers.get("Retry-After") ?? "2") * 1000));
      continue;
    }
    if (!res.ok) throw new Error(`Shopify ${res.status}: ${await res.text()}`);
    const json = await res.json();
    if (json.errors) {
      // throttled → kurz warten und erneut
      if (JSON.stringify(json.errors).toLowerCase().includes("throttled")) {
        await new Promise((r) => setTimeout(r, 2000));
        continue;
      }
      throw new Error("GraphQL: " + JSON.stringify(json.errors));
    }
    return json.data;
  }
  throw new Error("Shopify retries exhausted");
}

function oneName(a) {
  if (!a) return "";
  return a.name || [a.firstName, a.lastName].filter(Boolean).join(" ").trim() || "";
}
// Lieferadresse zuerst, dann Rechnungsadresse (z.B. Abholung/digital ohne Lieferadresse)
function pickName(node) {
  return oneName(node.shippingAddress) || oneName(node.billingAddress) || null;
}

// Alle betroffenen Sessions laden (seitenweise)
let from = 0;
const PAGE = 1000;
const rows = [];
for (;;) {
  let q = sb
    .from("pack_sessions")
    .select("id, shopify_order_id, customer_name")
    .not("shopify_order_id", "is", null)
    .order("id", { ascending: true })
    .range(from, from + PAGE - 1);
  if (!all) q = q.is("customer_name", null);
  const { data, error } = await q;
  if (error) throw error;
  if (!data || data.length === 0) break;
  rows.push(...data);
  if (data.length < PAGE) break;
  from += PAGE;
}

console.log(`${rows.length} Sessions zu verarbeiten${dry ? " (DRY RUN)" : ""}${all ? " (--all)" : ""}`);

let updated = 0;
let noName = 0;
let notFound = 0;

for (let i = 0; i < rows.length; i += BATCH) {
  const slice = rows.slice(i, i + BATCH);
  const ids = slice.map((r) => `gid://shopify/Order/${r.shopify_order_id}`);
  const data = await gql(
    `query($ids: [ID!]!) {
       nodes(ids: $ids) {
         ... on Order {
           id
           shippingAddress { name firstName lastName }
           billingAddress { name firstName lastName }
         }
       }
     }`,
    { ids },
  );
  const nameByNumeric = new Map();
  for (const node of data.nodes ?? []) {
    if (!node || !node.id) continue;
    const numeric = Number(node.id.split("/").pop());
    nameByNumeric.set(numeric, pickName(node));
  }

  for (const r of slice) {
    const name = nameByNumeric.get(Number(r.shopify_order_id));
    if (name === undefined) {
      notFound++;
      continue;
    }
    if (!name) {
      noName++;
      continue;
    }
    if (r.customer_name === name) continue;
    if (!dry) {
      const { error } = await sb.from("pack_sessions").update({ customer_name: name }).eq("id", r.id);
      if (error) {
        console.error("update failed", r.id, error.message);
        continue;
      }
    }
    updated++;
  }
  process.stdout.write(`\r  ${Math.min(i + BATCH, rows.length)}/${rows.length} — updated ${updated}, ohne Name ${noName}, nicht gefunden ${notFound}   `);
  await new Promise((r) => setTimeout(r, 400)); // Rate-Limit schonen
}

console.log(`\nFertig. ${updated} aktualisiert, ${noName} ohne Shipping-Name, ${notFound} in Shopify nicht gefunden.`);
