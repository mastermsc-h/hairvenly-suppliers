-- Exakte Monatszahlen aus der DATEV-Lohnabrechnung (Import: scripts/lohn-import.mjs, Parser src/lib/lohn/datev.ts).
-- Liegen sie für einen Monat vor, rechnen Gehaltskonto-Vorschau (Kontoumsätze) und Personalkosten-Prognose
-- (Mitarbeiter) damit statt mit Schätzungen.
create table if not exists public.lohnabrechnungen (
  monat text primary key check (monat ~ '^\d{4}-\d{2}$'),
  personen jsonb not null,   -- [{name, auszahlung, brutto, eintritt, austritt}]
  kassen jsonb not null,     -- [{kasse, betrag}]  Beitragsnachweise
  lohnsteuer numeric,        -- Gesamtbetrag Lohnsteuer-Anmeldung (Kz. 83)
  netto_summe numeric not null,
  kk_summe numeric not null,
  quelle text,
  importiert_am timestamptz not null default now()
);
alter table public.lohnabrechnungen enable row level security;
drop policy if exists lohnabrechnungen_admin on public.lohnabrechnungen;
create policy lohnabrechnungen_admin on public.lohnabrechnungen for all using (public.is_admin()) with check (public.is_admin());
