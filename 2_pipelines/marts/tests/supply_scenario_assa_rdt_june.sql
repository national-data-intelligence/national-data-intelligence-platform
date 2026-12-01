-- Scenario pin (bg-malaria-2026): EPSS Assosa Hub ran out of Malaria RDTs in
-- June 2026, 11.3 days without stock, out from 19 June, measured to 30 June;
-- Benishangul-Gumuz is served by Assosa alone, so the region lost the same
-- 11.3 days and the June missed tests are 1,122 / 18.7 x 11.3 = 678.
-- Applies when the June episode is in the data. Severity warn: before the
-- HCMIS refresh that carries the demand in requested, the data gives another
-- duration; the warning says so without stopping the marts build.
{{ config(severity='warn') }}

WITH ev AS (
    SELECT * FROM {{ ref('mart_supply_stockout_events') }}
    WHERE hub_id = 'ASSA'
      AND commodity_name = 'Malaria RDT pf/pv'
      AND episode_start_month = '2026-06'
),
dm AS (
    SELECT * FROM {{ ref('mart_service_demand_estimate') }}
    WHERE region_id = 'BG' AND indicator_id = 'MAL-RDT' AND month_id = '2026-06'
)
SELECT 'days_out' AS check_name, ev.days_out::text AS got, '11.3' AS expected FROM ev WHERE ev.days_out <> 11.3
UNION ALL
SELECT 'stockout_start_date', ev.stockout_start_date::text, '2026-06-19' FROM ev
WHERE ev.stockout_start_date IS DISTINCT FROM DATE '2026-06-19'
UNION ALL
SELECT 'duration_basis', ev.duration_basis, 'derived_from_demand' FROM ev
WHERE ev.duration_basis <> 'derived_from_demand'
UNION ALL
SELECT 'as_of_date', ev.as_of_date::text, '2026-06-30' FROM ev
WHERE ev.as_of_date IS DISTINCT FROM DATE '2026-06-30'
UNION ALL
SELECT 'region days_out', dm.days_out::text, '11.3' FROM dm
WHERE EXISTS (SELECT 1 FROM ev) AND dm.days_out IS DISTINCT FROM 11.3
UNION ALL
SELECT 'missed tests', dm.est_missed_services::text, 'delivered / 18.7 x 11.3' FROM dm
WHERE EXISTS (SELECT 1 FROM ev)
  AND dm.est_missed_services IS DISTINCT FROM ROUND(dm.delivered / 18.7 * 11.3)
