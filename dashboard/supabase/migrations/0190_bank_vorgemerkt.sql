-- Vorgemerkte (noch nicht gebuchte) Umsätze per FinTS (MT942 / "statement_pending").
-- Bewusst NICHT in bank_transactions: oft ohne endgültiges Buchungsdatum, Betrag kann sich bis
-- zur Buchung ändern → dort wären sie nach der Buchung doppelt. Je Konto ersetzt jeder Abruf
-- die komplette Liste (was gebucht wurde, fällt automatisch raus).
create table if not exists bank_vorgemerkt (
  id                bigserial primary key,
  account_iban      text not null,
  booking_date      date not null,
  value_date        date,
  amount            numeric(14,2) not null,
  currency          text not null default 'EUR',
  counterparty_name text,
  counterparty_iban text,
  purpose           text,
  posting_text      text,
  abgerufen_am      timestamptz not null default now()
);
create index if not exists bank_vorgemerkt_konto on bank_vorgemerkt (account_iban);

alter table bank_vorgemerkt enable row level security;
drop policy if exists "Admin read bank_vorgemerkt" on bank_vorgemerkt;
create policy "Admin read bank_vorgemerkt" on bank_vorgemerkt
  for select to authenticated using (is_admin());
-- Schreiben nur über die Service-Role (Ingest-Route)
