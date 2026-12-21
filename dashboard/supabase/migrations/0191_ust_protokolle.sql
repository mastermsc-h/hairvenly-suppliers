-- Übertragungsprotokolle der USt-Voranmeldungen (DATEV-Datenübermittlungsprotokolle vom Steuerberater).
-- Datei liegt im privaten Bucket steuer-belege (ust-protokolle/<jahr>/…), die Kennzahlen werden beim
-- Hochladen ausgelesen (src/lib/steuer/ustva-protokoll.ts). Mehrere Protokolle je Zeitraum = berichtigte
-- Voranmeldung; maßgeblich ist das zuletzt übermittelte. Seite: /finances/transfers.
create table if not exists public.ust_protokolle (
  id uuid primary key default gen_random_uuid(),
  zeitraum text not null,                 -- 'YYYY-MM' oder 'Q1 2026'
  jahr int not null,
  uebermittelt_am date,
  steuernummer text,
  kennzahlen jsonb not null default '{}'::jsonb,  -- {"81": {"bemessung": 148280, "steuer": 28173.2}, ...}
  ergebnis numeric(12,2) not null,        -- Kz. 83: + Vorauszahlung, − Überschuss
  rechenprobe_ok boolean not null default true,
  pfad text not null,                     -- Bucket steuer-belege
  dateiname text not null,
  sha256 text not null unique,
  hochgeladen_von uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists ust_protokolle_jahr_zeitraum on public.ust_protokolle (jahr, zeitraum, uebermittelt_am);

alter table public.ust_protokolle enable row level security;
drop policy if exists ust_protokolle_admin on public.ust_protokolle;
create policy ust_protokolle_admin on public.ust_protokolle for all using (public.is_admin()) with check (public.is_admin());
