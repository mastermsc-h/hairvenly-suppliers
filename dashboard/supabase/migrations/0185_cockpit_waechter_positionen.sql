-- Finanzwächter-Mindmap: frei verschobene Positionen der Bubbles (Anteil an Breite/Höhe, 0–1), je Nutzer.
alter table cockpit_waechter add column if not exists positionen jsonb not null default '{}'::jsonb;
