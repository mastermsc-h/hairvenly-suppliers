-- Kundenname (Vor- + Nachname) an der Pack-Session speichern, damit das Archiv
-- ihn anzeigen und durchsuchbar machen kann, ohne pro Seitenaufruf Shopify zu
-- fragen. Quelle ist shippingAddress.name (read_customers-Scope fehlt) — wird
-- beim Anlegen der Session persistiert und für Bestandszeilen per Skript
-- (scripts/backfill-customer-names.mjs) nachgezogen.
alter table pack_sessions
  add column if not exists customer_name text;

comment on column pack_sessions.customer_name is
  'Kundenname zum Pack-Zeitpunkt (aus Shopify shippingAddress.name). Snapshot, wird nicht live aktualisiert.';
