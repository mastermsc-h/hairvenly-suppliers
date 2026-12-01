-- Geprüfte (abgehakte) Warnungen zu Lieferantenzahlungen.
-- Die Warnungen selbst werden bei jedem Seitenaufruf aus den Kontoumsätzen berechnet
-- (src/lib/bank/zahlungs-pruefung.ts); hier steht nur, welche jemand schon geprüft hat.
-- schluessel = "<regel>:<bank_transaction_id>"
create table if not exists public.zahlungs_warnungen_quittiert (
  schluessel text primary key,
  notiz text,
  quittiert_von uuid references public.profiles(id) on delete set null,
  quittiert_am timestamptz not null default now()
);

alter table public.zahlungs_warnungen_quittiert enable row level security;

drop policy if exists "Admin manage zahlungs_warnungen_quittiert" on public.zahlungs_warnungen_quittiert;
create policy "Admin manage zahlungs_warnungen_quittiert" on public.zahlungs_warnungen_quittiert
  for all to authenticated using (is_admin()) with check (is_admin());
