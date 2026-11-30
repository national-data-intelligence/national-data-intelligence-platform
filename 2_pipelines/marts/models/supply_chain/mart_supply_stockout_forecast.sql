/*
    mart_supply_stockout_forecast: hub × commodity, point-in-time.

    For each EPSS hub (HCMIS environment) and commodity, projects the days to
    stockout from the stock on hand and the 12-month AMC at the hub's latest
    stock date. Used by BI Resource (days-to-stockout timeline, projected-out
    and out-of-stock counts).

    Grain rule: HCMIS reports one stock row per hub × item × supply mode
    (Central / Hub / Facility) × month end. Each mode row is a separate stock
    account with its own on-hand quantity AND its own consumption (they differ
    row to row; zero stock is reported in all three modes or none), so the hub's
    stock is the SUM across modes:

        soh_now = Σ soh over the modes at the latest date
        amc     = Σ amc12 over the modes at the latest date
        projected_days_remaining = soh_now / amc × 30

    This is the same hub total mart_supply_stockout_events uses to detect
    zero-stock months. The previous version kept one mode row per hub ×
    commodity (picked by date, then load time, then hash), so soh_now was about
    a third of the hub's stock and the days figure depended on which mode won.

    Pairs at zero stock stay in the model (status 'stockout'); the gateway
    leaves them out of the timeline and counts them as out of stock now.
*/
WITH env AS (
    SELECT h.hk_hcmis_environment,
           sat.environment_code AS hub_id,
           sat.name             AS hub_name
    FROM {{ source('nhdw_vault_raw', 'hub_hcmis_environment') }} h
    JOIN {{ source('nhdw_vault_business', 'v_sat_hcmis_environment_current') }} sat
        USING (hk_hcmis_environment)
),
facts AS (
    SELECT
        lnk.hk_hcmis_item,
        lnk.hk_hcmis_environment,
        d_sat.full_date::date AS as_of,
        sat.soh::numeric      AS soh,
        sat.amc12::numeric    AS amc12
    FROM {{ source('nhdw_vault_raw', 'lnk_hcmis_stock_event') }} lnk
    JOIN {{ source('nhdw_vault_business', 'v_sat_hcmis_stock_event_current') }} sat
        USING (hk_hcmis_stock_event)
    JOIN {{ source('nhdw_vault_business', 'v_sat_hcmis_date_current') }} d_sat
        USING (hk_hcmis_date)
),
latest_date AS (
    SELECT hk_hcmis_item, hk_hcmis_environment, MAX(as_of) AS as_of
    FROM facts
    GROUP BY 1, 2
),
latest AS (
    -- every mode row at the hub's latest date, summed to the hub
    SELECT
        f.hk_hcmis_item,
        f.hk_hcmis_environment,
        f.as_of,
        SUM(f.soh)   AS soh,
        SUM(f.amc12) AS amc12
    FROM facts f
    JOIN latest_date ld
      ON ld.hk_hcmis_item = f.hk_hcmis_item
     AND ld.hk_hcmis_environment = f.hk_hcmis_environment
     AND ld.as_of = f.as_of
    GROUP BY 1, 2, 3
),
item AS (
    SELECT h.hk_hcmis_item, sat.full_item_name AS commodity_name
    FROM {{ source('nhdw_vault_raw', 'hub_hcmis_item') }} h
    JOIN {{ source('nhdw_vault_business', 'v_sat_hcmis_item_current') }} sat
        USING (hk_hcmis_item)
)
SELECT
    item.commodity_name,
    latest.hk_hcmis_environment,
    env.hub_id,
    env.hub_name,
    latest.as_of,
    latest.soh AS soh_now,
    latest.amc12 AS amc,
    CASE WHEN latest.amc12 > 0
         THEN ROUND( (latest.soh / latest.amc12) * 30 )
         ELSE NULL END AS projected_days_remaining,
    CASE WHEN latest.amc12 > 0
         THEN (latest.as_of + (latest.soh / latest.amc12 * 30)::int)
         ELSE NULL END AS projected_stockout_date,
    CASE
        WHEN latest.soh = 0                        THEN 'stockout'
        WHEN latest.soh < latest.amc12             THEN 'risk'
        WHEN latest.soh < latest.amc12 * 2         THEN 'watch'
        ELSE 'ok'
    END AS status
FROM latest
JOIN item USING (hk_hcmis_item)
LEFT JOIN env USING (hk_hcmis_environment)
