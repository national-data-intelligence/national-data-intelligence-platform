-- Stock sums by supply mode. HCMIS reports one row per hub x item x supply
-- mode x month end and each mode row is its own stock account, so:
--   national soh/amc (mart_resource_allocation) = SUM over every hub and mode
--   at each hub's latest date in the month;
--   region soh/amc (mart_supply_region_stock) summed over all regions = SUM over
--   the catchment hubs and modes (the catchment weights of a hub add to 1).
-- Recomputed from the vault for the latest month; returns rows that differ
-- beyond rounding (region values are rounded to 0.1 per region).
WITH f AS (
    SELECT isat.full_item_name AS commodity_name,
           esat.environment_code AS hub_id,
           lnk.hk_hcmis_environment,
           d.full_date::date AS full_date,
           TO_CHAR(d.full_date::date, 'YYYY-MM') AS month_id,
           s.soh::numeric AS soh, s.amc12::numeric AS amc12
    FROM {{ source('nhdw_vault_raw', 'lnk_hcmis_stock_event') }} lnk
    JOIN {{ source('nhdw_vault_business', 'v_sat_hcmis_stock_event_current') }} s USING (hk_hcmis_stock_event)
    JOIN {{ source('nhdw_vault_business', 'v_sat_hcmis_item_current') }} isat USING (hk_hcmis_item)
    LEFT JOIN {{ source('nhdw_vault_business', 'v_sat_hcmis_environment_current') }} esat USING (hk_hcmis_environment)
    JOIN {{ source('nhdw_vault_business', 'v_sat_hcmis_date_current') }} d USING (hk_hcmis_date)
),
m AS (SELECT MAX(month_id) AS month_id FROM f),
f_end AS (
    SELECT f.* FROM f
    JOIN (SELECT commodity_name, hk_hcmis_environment, month_id, MAX(full_date) AS full_date
          FROM f GROUP BY 1, 2, 3) e USING (commodity_name, hk_hcmis_environment, month_id, full_date)
    JOIN m USING (month_id)
),
nat_vault AS (
    SELECT commodity_name, SUM(soh) AS soh, SUM(amc12) AS amc FROM f_end GROUP BY 1
),
cat_vault AS (
    SELECT commodity_name, SUM(soh) AS soh, SUM(amc12) AS amc
    FROM f_end
    WHERE hub_id IN (SELECT DISTINCT hub_id FROM {{ ref('epss_hub_catchment') }})
    GROUP BY 1
),
reg AS (
    SELECT commodity_name, SUM(soh_eom_avg) AS soh, SUM(amc) AS amc, COUNT(*) AS n
    FROM {{ ref('mart_supply_region_stock') }} JOIN m USING (month_id)
    GROUP BY 1
)
SELECT 'national stock is not the sum over hubs and modes' AS failure, ra.commodity_name,
       ra.soh_eom_avg AS mart_value, v.soh AS vault_value
FROM {{ ref('mart_resource_allocation') }} ra
JOIN m USING (month_id)
JOIN nat_vault v USING (commodity_name)
WHERE ABS(ra.soh_eom_avg - v.soh) > 0.001 OR ABS(ra.amc - v.amc) > 0.001
UNION ALL
SELECT 'region stock does not add up to the hub and mode sum', reg.commodity_name, reg.soh, v.soh
FROM reg JOIN cat_vault v USING (commodity_name)
WHERE ABS(reg.soh - v.soh) > 0.05 * reg.n + 0.001 OR ABS(reg.amc - v.amc) > 0.05 * reg.n + 0.001
