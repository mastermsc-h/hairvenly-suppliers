-- Einmalig verschobene Gehaltstermine für die Gehaltskonto-Vorschau (Kontoumsätze → Auffälligkeiten).
-- person = Name wie in der Überweisung („mehmet cakmak“, klein), fuer_monat = Monat, in dem die Zahlung
-- sonst gebucht würde (YYYY-MM), neues_datum = tatsächlicher Termin.
create table if not exists public.gehalt_termin_aenderungen (
  id uuid primary key default gen_random_uuid(),
  person text not null,
  fuer_monat text not null check (fuer_monat ~ '^\d{4}-\d{2}$'),
  neues_datum date not null,
  notiz text,
  created_at timestamptz not null default now(),
  unique (person, fuer_monat)
);
alter table public.gehalt_termin_aenderungen enable row level security;
drop policy if exists gehalt_termin_aenderungen_admin on public.gehalt_termin_aenderungen;
create policy gehalt_termin_aenderungen_admin on public.gehalt_termin_aenderungen for all using (public.is_admin()) with check (public.is_admin());

insert into public.gehalt_termin_aenderungen (person, fuer_monat, neues_datum, notiz) values
  ('mehmet cakmak', '2027-01', '2026-12-31', 'Manager: Dezember-Gehalt diesmal schon im Dezember (mit Bonus)'),
  ('mustafa can',   '2027-01', '2026-12-31', 'Manager: Dezember-Gehalt diesmal schon im Dezember (mit Bonus)')
on conflict (person, fuer_monat) do update set neues_datum = excluded.neues_datum, notiz = excluded.notiz;
