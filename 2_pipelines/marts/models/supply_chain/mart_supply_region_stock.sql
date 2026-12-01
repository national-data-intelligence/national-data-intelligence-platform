/*
    mart_supply_region_stock — month × commodity × REGION months-on-hand.

    The HCMIS stock-event grain is item × environment × mode × date; each
    environment is an EPSS hub. Hubs are warehouses, not regions: real EPSS
    hubs supply multi-region CATCHMENTS (Central Ethiopia and South West
    Ethiopia have no hub of their own — they are served from Adama/Shashemene/
    Hawassa and Jimma/Sodo). Attributing stock to the hub's HOME region left
    CE and SW absent from every regional supply signal (the 2026-07-10
    "0% readiness" defect on the Overview map).

    Regional attribution now rides the epss_hub_catchment seed (GENERATED from
    entity-model.yaml `serves` lists — single source of truth): a hub's stock
    and consumption are allocated to its served regions by facility-share
    weight (Σ weights = 1 per hub, so nothing is double-counted), then
    mos = Σ(w·soh) / Σ(w·amc) per region. A region served by several hubs
    blends them; all 14 regions are covered.

    Supply modes: HCMIS reports one stock row per hub x item x supply mode
    (Central / Hub / Facility) x month end, and each mode row is its own stock
    account with its own consumption. A hub's stock and consumption are the
    SUM over its modes, as in mart_supply_stockout_events and
    mart_supply_stockout_forecast. (An earlier version averaged the modes, so
    soh_eom_avg and amc were a third of the hub totals; mos, a ratio of the
    two, is the same either way.) If a month holds more than one stock
    date, the month's latest date is used (end-of-month stock).

    Backs rm-stock-heatmap and the readiness leg of dz-region-map.
    The national counterpart is mart_resource_allocation (same mode rule).
*/
WITH item AS (
    SELECT h.hk_hcmis_item, sat.full_item_name AS commodity_name
    FROM {{ source('nhdw_vault_raw', 'hub_hcmis_item') }} h
    JOIN {{ source('nhdw_vault_business', 'v_sat_hcmis_item_current') }} sat
        USING (hk_hcmis_item)
),
env AS (
    -- environment_code = the canonical EPSS hub id (CENT/ADAMA/…)
    SELECT h.hk_hcmis_environment, sat.environment_code AS hub_id
    FROM {{ source('nhdw_vault_raw', 'hub_hcmis_environment') }} h
    JOIN {{ source('nhdw_vault_business', 'v_sat_hcmis_environment_current') }} sat
        USING (hk_hcmis_environment)
    WHERE sat.environment_code IS NOT NULL AND sat.environment_code <> ''
),
facts AS (
    SELECT
        item.commodity_name,
        env.hub_id,
        d_sat.full_date::date                     AS full_date,
        TO_CHAR(d_sat.full_date::date, 'YYYY-MM') AS month_id,
        sat.amc12::numeric AS amc12,
        sat.soh::numeric   AS soh
    FROM {{ source('nhdw_vault_raw', 'lnk_hcmis_stock_event') }} lnk
    JOIN {{ source('nhdw_vault_business', 'v_sat_hcmis_stock_event_current') }} sat
        USING (hk_hcmis_stock_event)
    JOIN item USING (hk_hcmis_item)
    JOIN env  USING (hk_hcmis_environment)
    JOIN {{ source('nhdw_vault_business', 'v_sat_hcmis_date_current') }} d_sat
        USING (hk_hcmis_date)
),
month_end AS (
    SELECT hub_id, commodity_name, month_id, MAX(full_date) AS full_date
    FROM facts
    GROUP BY 1, 2, 3
),
hub_month AS (
    -- One row per hub x commodity x month: the SUM over the supply modes at
    -- the month's latest stock date, so a hub's weight applies once to its
    -- whole stock.
    SELECT f.hub_id, f.commodity_name, f.month_id,
           SUM(f.soh)   AS soh_hub,
           SUM(f.amc12) AS amc_hub
    FROM facts f
    JOIN month_end me USING (hub_id, commodity_name, month_id, full_date)
    GROUP BY 1, 2, 3
)
SELECT
    hm.month_id,
    hm.commodity_name,
    cr.programme_id,
    c.region_id,
    ROUND(SUM(c.weight::numeric * hm.soh_hub)::numeric, 1) AS soh_eom_avg,
    ROUND(SUM(c.weight::numeric * hm.amc_hub)::numeric, 1) AS amc,
    CASE WHEN SUM(c.weight::numeric * hm.amc_hub) > 0
         THEN ROUND((SUM(c.weight::numeric * hm.soh_hub)
                     / SUM(c.weight::numeric * hm.amc_hub))::numeric, 2)
         ELSE NULL END AS mos
FROM hub_month hm
JOIN {{ ref('epss_hub_catchment') }} c ON c.hub_id = hm.hub_id
LEFT JOIN {{ ref('commodity_reference') }} cr ON cr.commodity_name = hm.commodity_name
GROUP BY 1, 2, 3, 4
