-- Aufgeteilter Betrag: ein Vorgang (z.B. 500 €) mit mehreren Positionen
-- (200 € Färben, 100 € Hochsetzen, 200 € Extensions) = mehrere Zeilen mit derselben vorgang_id.
-- Jede Position zählt in ihrem Bereich (Extensions → Verkauf, Färben → Salon).
alter table salon_einnahmen add column if not exists vorgang_id uuid;
create index if not exists salon_einnahmen_vorgang on salon_einnahmen (vorgang_id) where vorgang_id is not null;
