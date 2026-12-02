-- Analyse der DATEV-Übermittlungsprotokolle 01–10/2026 (02.12.2026):
-- 1) Kz. 81 = in JEDEM Monat nur Shopify Deutschland netto → Salon-Dienstleistungen fehlen ganzjährig,
--    nicht nur Jul–Okt. Salon-Eingänge Treatwell-Konto Jan–Okt 435.493,88 € brutto → 69.532,64 € USt.
update steuer_posten
set zeitraum = 'Salon Jan–Okt 2026',
    soll_betrag = 69532.64,
    soll_schaetzung = true,
    notiz = 'Salon-Umsätze Jan–Okt 2026 nicht in den USt-Voranmeldungen (Kz. 81 = nur Shopify DE; 435.493,88 € brutto lt. Treatwell-Konto: Jan–Jun 41.272,18 €, Jul–Okt 28.260,46 € USt). Berichtigte VAs durch Steuerberater; nach Zahlung hier Ist eintragen.',
    updated_at = now()
where art = 'ust_nachzahlung' and zeitraum = 'Salon Jul–Okt 2026' and ist_betrag = 0;

-- 2) Zoll-Abbuchungen, deren EUSt in keiner Kz. 62 steckt → erwartete Erstattung (EUSt-Anteil geschätzt:
--    DHL 89,8 %, Carl Ungewitter 86,9 % wie die exakt gemeldete März-Rechnung).
--    DHL ZIT7557741 794,64 · ZIT7611945 17.058,43 · ZIT7700622 4.790,35 · ZIT7751025 2.188,69 ·
--    Carl Ungewitter RG 26 32728 19.882,07 (= 44.714,18 € abgebucht).
insert into steuer_posten (art, zeitraum, jahr, richtung, soll_betrag, soll_schaetzung, faellig_am, notiz)
select 'ust_nachzahlung', 'EUSt nicht abgezogen 2026', 2026, 'erstattung', 39578.68, true, '2027-01-11',
       'EUSt nicht in den Voranmeldungen 2026 (Kz. 62) gefunden: DHL ZIT7557741 (15.04.), ZIT7611945 (05.05.), ZIT7700622 (10.06.), ZIT7751025 (29.06.), Carl Ungewitter RG 26 32728 (15.05.) — zusammen 44.714,18 € abgebucht, davon ≈ 39.578,68 € EUSt. Mit berichtigten VAs / Jahreserklärung nachholen; DHL 13.01. (3.938,69 €) evtl. Rechnung 2025, nicht enthalten. Fälligkeit geschätzt.'
where not exists (select 1 from steuer_posten where art = 'ust_nachzahlung' and zeitraum = 'EUSt nicht abgezogen 2026');
