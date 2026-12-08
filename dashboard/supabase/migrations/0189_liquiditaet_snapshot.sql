-- Täglicher Stand der Liquiditätsvorschau (User 08.12.2026: „Chart ändert sich jeden Tag — wie kommt das?“).
-- Pro Tag ein Stand (wird beim Öffnen der Seite überschrieben, damit der letzte Stand des Tages zählt);
-- die Seite vergleicht mit dem jüngsten Stand vor heute und zeigt „Seit … geändert“.
create table if not exists liquiditaet_snapshot (
  tag date primary key,
  daten jsonb not null,
  updated_at timestamptz not null default now()
);
alter table liquiditaet_snapshot enable row level security;
drop policy if exists "liquiditaet_snapshot admin lesen" on liquiditaet_snapshot;
create policy "liquiditaet_snapshot admin lesen" on liquiditaet_snapshot
  for select to authenticated using (is_admin());
drop policy if exists "liquiditaet_snapshot admin schreiben" on liquiditaet_snapshot;
create policy "liquiditaet_snapshot admin schreiben" on liquiditaet_snapshot
  for all to authenticated using (is_admin()) with check (is_admin());
