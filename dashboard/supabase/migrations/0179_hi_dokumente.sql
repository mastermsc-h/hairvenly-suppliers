-- Hi: Dokumente in den Chat ziehen (Zahlungsnachweise, Rechnungen, Zoll, Steuerbescheide …)
-- Eingang: privater Bucket, Upload per signierter Upload-URL (Server Action, nur Admin),
-- Lesen nur per service_role. Zugeordnete Dateien werden in order-files bzw. steuer-belege kopiert.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('hi-eingang', 'hi-eingang', false, 26214400,
        array['application/pdf','image/jpeg','image/png','image/webp','image/gif','image/heic','image/heif'])
on conflict (id) do nothing;

-- Belege zu Steuerposten (Bescheide, Zahlungsaufforderungen …)
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('steuer-belege', 'steuer-belege', false, 26214400,
        array['application/pdf','image/jpeg','image/png','image/webp','image/gif','image/heic','image/heif'])
on conflict (id) do nothing;

alter table public.steuer_posten add column if not exists dokumente jsonb not null default '[]'::jsonb;
comment on column public.steuer_posten.dokumente is 'Belege: [{pfad (Bucket steuer-belege), name, am}]';

alter table public.hi_vorschlaege drop constraint if exists hi_vorschlaege_art_check;
alter table public.hi_vorschlaege add constraint hi_vorschlaege_art_check
  check (art in ('steuerposten', 'zahltermin', 'annahme', 'eintrag', 'dokument'));
