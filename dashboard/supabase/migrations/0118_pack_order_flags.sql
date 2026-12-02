-- Freigabe-/Problem-Status pro Bestellung ("Tag neben der Notiz"), für den
-- Nachsende-Workflow: Ware fehlte → mit Kunde geklärt → wieder zum Drucken frei.
--   flag = 'blocked'  → 🔴 Ware fehlt / in Klärung (Problem offen)
--   flag = 'ready'    → 🟢 Geklärt – erneut drucken (springt in die Nachsende-Gruppe)
--   flag = NULL       → kein besonderer Status
--
-- Der Status wohnt in derselben Zeile wie die Notiz (pack_order_notes), damit er
-- "neben der Notiz" sitzt. Dafür muss note nullable werden: eine Zeile darf jetzt
-- auch NUR ein Flag ohne Notiztext tragen (und umgekehrt). Zeile wird gelöscht,
-- sobald weder Notiz noch Flag gesetzt sind (Logik in der Server-Action).

alter table public.pack_order_notes
  alter column note drop not null;

-- Alte Längen-Prüfung (1..500, verbot leere/null) ersetzen durch eine, die
-- NULL erlaubt und nur die Obergrenze prüft.
alter table public.pack_order_notes
  drop constraint if exists pack_order_notes_note_check;
alter table public.pack_order_notes
  add constraint pack_order_notes_note_len
  check (note is null or char_length(note) <= 500);

alter table public.pack_order_notes
  add column if not exists flag text
  check (flag is null or flag in ('blocked', 'ready'));

comment on column public.pack_order_notes.flag is
  'Nachsende-Status: blocked = Ware fehlt/in Klärung, ready = geklärt, erneut drucken, NULL = keiner';
