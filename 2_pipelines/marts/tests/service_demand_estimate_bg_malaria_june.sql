-- The Service page's demand line for the story month: Benishangul-Gumuz,
-- MAL-RDT, June 2026 must carry an estimate (the hub stockout cut testing
-- that month) and it must be delivered / (1 - days out / days in month).
-- Applies when the June stockout is in the data. Severity warn, as for the
-- Assosa pin: a data state, not a model invariant.
{{ config(severity='warn') }}

WITH dm AS (
    SELECT * FROM {{ ref('mart_service_demand_estimate') }}
    WHERE region_id = 'BG' AND indicator_id = 'MAL-RDT' AND month_id = '2026-06'
),
out_june AS (
    SELECT 1 FROM {{ ref('mart_supply_stockout_region_month') }}
    WHERE region_id = 'BG' AND enables_indicator = 'MAL-RDT' AND month_id = '2026-06'
)
SELECT 'no BG MAL-RDT June row' AS problem, NULL::numeric AS estimated_demand
WHERE EXISTS (SELECT 1 FROM out_june) AND NOT EXISTS (SELECT 1 FROM dm)
UNION ALL
SELECT 'no estimate: ' || dm.estimate_status, dm.estimated_demand
FROM dm
WHERE EXISTS (SELECT 1 FROM out_june)
  AND (dm.estimate_status <> 'estimated' OR dm.estimated_demand IS NULL)
UNION ALL
SELECT 'estimate off the formula', dm.estimated_demand
FROM dm
WHERE dm.estimate_status = 'estimated'
  AND dm.estimated_demand <> ROUND(dm.delivered / (1 - dm.days_out / dm.days_in_month))
