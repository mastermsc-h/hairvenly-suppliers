-- Mehrere Arten in einem Eintrag (z.B. 500 € für Färben + Hochsetzen zusammen).
-- art_ids = alle gewählten Arten; art_id bleibt die erste, art_name der zusammengesetzte
-- Schnappschuss ("Färben / Balayage / Strähnen + Hochsetzen").
alter table salon_einnahmen add column if not exists art_ids uuid[];
update salon_einnahmen set art_ids = array[art_id] where art_ids is null and art_id is not null;
