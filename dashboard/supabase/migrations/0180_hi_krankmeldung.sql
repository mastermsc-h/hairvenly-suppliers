-- Hi: Krankmeldungen (AU-Bescheinigungen) als Vorschlagsart
alter table public.hi_vorschlaege drop constraint if exists hi_vorschlaege_art_check;
alter table public.hi_vorschlaege add constraint hi_vorschlaege_art_check
  check (art in ('steuerposten', 'zahltermin', 'annahme', 'eintrag', 'dokument', 'krankmeldung'));
