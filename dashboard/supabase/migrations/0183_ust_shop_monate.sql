-- Umsatzsteuer je Monat: Shop-Umsätze direkt in der Datenbank je Monat (deutsche Zeit) und Länderklasse
-- summieren, statt ~12.000 Bestellzeilen seitenweise in den Server zu laden (Ladezeit Vorauszahlungen/Liquidität).
create or replace function ust_shop_monate(p_von timestamptz, p_bis timestamptz, p_eu text[])
returns table (monat text, de numeric, eu numeric, dritt numeric)
language sql stable security invoker as $$
  select to_char(created_at at time zone 'Europe/Berlin', 'YYYY-MM') as monat,
    coalesce(sum(umsatz_eur) filter (where coalesce(land, 'DE') = 'DE'), 0),
    coalesce(sum(umsatz_eur) filter (where coalesce(land, 'DE') <> 'DE' and coalesce(land, 'DE') = any(p_eu)), 0),
    coalesce(sum(umsatz_eur) filter (where coalesce(land, 'DE') <> 'DE' and not (coalesce(land, 'DE') = any(p_eu))), 0)
  from kunden_bestellungen
  where created_at >= p_von and created_at < p_bis and not coalesce(storniert, false)
  group by 1;
$$;
