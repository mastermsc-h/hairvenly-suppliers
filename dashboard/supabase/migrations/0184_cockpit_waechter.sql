-- Finanzwächter-Mindmap: welche Wächter jemand an den Hauptwächter gekettet hat (Reihenfolge = Anzeige).
create table if not exists cockpit_waechter (
  user_id uuid primary key references profiles(id) on delete cascade,
  aktiv text[] not null default array['ust', 'zahlungen', 'konto'],
  geaendert_am timestamptz not null default now()
);
alter table cockpit_waechter enable row level security;
-- keine Policies: Zugriff nur über service_role (Server)
