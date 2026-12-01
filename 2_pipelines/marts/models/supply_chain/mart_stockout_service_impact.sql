/*
    mart_stockout_service_impact: what stockouts COST in services, per
    (region × commodity).

    Fills the honest NULLs rm-stockout-impact shipped with: the missed-service
    estimate needs a commodity → service linkage AND that service's regional
    volume, two different source systems (HCMIS supply, DHIS2 HMIS), joined
    here through the commodity_reference seed's `enables_indicator`.

    Window: the 12 months ending at the latest month of the HCMIS stock data
    (window_start_month .. window_end_month, both returned), not the build
    date, so the window always covers 12 months of data. Episode months are
    clipped to the window (an episode that started before it counts only its
    months inside it). days_out = months × 30, as in mart_supply_stockout_events.

    Hub share rule: an episode is a stockout at ONE hub, and a region served by
    several hubs only loses the part of its supply that hub carries. A hub's
    share of a region's supply of a commodity is

        share(hub, region, commodity) = weight · amc_hub / Σ over the region's hubs (weight · amc_hub)

    with weight from the epss_hub_catchment seed (the region's facility share
    of that hub's catchment) and amc_hub the hub's average monthly consumption
    in the window (summed across supply modes). This is the same allocation
    mart_supply_region_stock uses to build region stock. A region with one hub
    (BG from Assosa) gets share 1; a hub's episode is never charged at full
    weight to every region it serves.

        weighted_days_out_12m = Σ episodes (days in window × share)
        est_missed_services   ≈ (regional monthly service volume / 30)
                                × weighted_days_out_12m
        service_disruption_pct = est_missed_services / (12 × monthly volume)

    days_out_12m stays the unweighted hub days out (what the hubs went
    through); hubs_out names them. Commodities with no clean service linkage
    (empty enables: ORS, paracetamol, LLIN campaigns, insulin) keep
    est_missed_services NULL: the estimate is derived or absent, never
    guessed. Clearly an ESTIMATE; consumers must label it so.
    facilities_affected stays out entirely (supply has no facility grain).

    service_link_status says why an estimate is present or absent, so a NULL
    is never shown without its reason:
      mapped                the commodity enables a service indicator and the
                            region reported that indicator in the window
      no_service_indicator  the commodity has no service indicator in the
                            commodity_reference seed (no DHIS2 indicator
                            counts the service it enables)
      no_service_volume     the commodity is mapped to an indicator, but the
                            region reported no volume for it in the window
      no_hub_share          mapped with volume, but a stocked-out hub had no
                            consumption in the window, so its share of the
                            region's supply is unknown
      no_reference          the commodity is not in the commodity_reference seed
    service_link_note is the same reason in words, for display.
*/
WITH item AS (
    SELECT h.hk_hcmis_item, sat.full_item_name AS commodity_name
    FROM {{ source('nhdw_vault_raw', 'hub_hcmis_item') }} h
    JOIN {{ source('nhdw_vault_business', 'v_sat_hcmis_item_current') }} sat
        USING (hk_hcmis_item)
),
env AS (
    SELECT h.hk_hcmis_environment, sat.environment_code AS hub_id
    FROM {{ source('nhdw_vault_raw', 'hub_hcmis_environment') }} h
    JOIN {{ source('nhdw_vault_business', 'v_sat_hcmis_environment_current') }} sat
        USING (hk_hcmis_environment)
    WHERE sat.environment_code IS NOT NULL AND sat.environment_code <> ''
),
hub_month AS (
    -- hub × commodity × month consumption; each supply mode row is its own
    -- stock account, so the hub's consumption is their sum.
    SELECT
        env.hub_id,
        item.commodity_name,
        TO_CHAR(d_sat.full_date::date, 'YYYY-MM') AS month_id,
        SUM(sat.amc12::numeric) AS amc_hub
    FROM {{ source('nhdw_vault_raw', 'lnk_hcmis_stock_event') }} lnk
    JOIN {{ source('nhdw_vault_business', 'v_sat_hcmis_stock_event_current') }} sat
        USING (hk_hcmis_stock_event)
    JOIN item USING (hk_hcmis_item)
    JOIN env  USING (hk_hcmis_environment)
    JOIN {{ source('nhdw_vault_business', 'v_sat_hcmis_date_current') }} d_sat
        USING (hk_hcmis_date)
    GROUP BY 1, 2, 3
),
bounds AS (
    SELECT
        TO_CHAR(TO_DATE(MAX(month_id) || '-01', 'YYYY-MM-DD') - INTERVAL '11 months', 'YYYY-MM')
                       AS window_start_month,
        MAX(month_id)  AS window_end_month
    FROM hub_month
),
hub_amc AS (
    SELECT hm.hub_id, hm.commodity_name, AVG(hm.amc_hub) AS amc_hub
    FROM hub_month hm
    CROSS JOIN bounds b
    WHERE hm.month_id BETWEEN b.window_start_month AND b.window_end_month
    GROUP BY 1, 2
),
supply_share AS (
    SELECT
        c.region_id,
        c.hub_id,
        ha.commodity_name,
        c.weight::numeric * ha.amc_hub
            / NULLIF(SUM(c.weight::numeric * ha.amc_hub)
                     OVER (PARTITION BY c.region_id, ha.commodity_name), 0) AS share
    FROM {{ ref('epss_hub_catchment') }} c
    JOIN hub_amc ha ON ha.hub_id = c.hub_id
),
episodes AS (
    -- episode months inside the window; month index = year × 12 + month
    SELECT
        e.region_id,
        e.hub_id,
        e.hub_name,
        e.commodity_name,
        (LEAST(LEFT(e.episode_end_month, 4)::int * 12 + RIGHT(e.episode_end_month, 2)::int,
               LEFT(b.window_end_month, 4)::int * 12 + RIGHT(b.window_end_month, 2)::int)
         - GREATEST(LEFT(e.episode_start_month, 4)::int * 12 + RIGHT(e.episode_start_month, 2)::int,
                    LEFT(b.window_start_month, 4)::int * 12 + RIGHT(b.window_start_month, 2)::int)
         + 1) AS months_in_window
    FROM {{ ref('mart_supply_stockout_events') }} e
    CROSS JOIN bounds b
    WHERE e.episode_end_month   >= b.window_start_month
      AND e.episode_start_month <= b.window_end_month
),
events AS (
    SELECT
        ep.region_id,
        ep.commodity_name,
        SUM(ep.months_in_window * 30) AS days_out_12m,
        -- NULL when any episode has no share (hub without consumption in the
        -- window): a partial sum would understate the estimate silently.
        CASE WHEN COUNT(s.share) = COUNT(*)
             THEN SUM(ep.months_in_window * 30 * s.share) END AS weighted_days_out_12m,
        STRING_AGG(DISTINCT ep.hub_name, ', ' ORDER BY ep.hub_name) AS hubs_out
    FROM episodes ep
    LEFT JOIN supply_share s
           ON s.region_id = ep.region_id
          AND s.hub_id = ep.hub_id
          AND s.commodity_name = ep.commodity_name
    GROUP BY 1, 2
),
volume AS (
    -- avg monthly regional service volume per enabled indicator, same window
    SELECT
        m.region_id,
        m.indicator_id,
        AVG(m.month_total) AS monthly_volume
    FROM (
        SELECT region_id, indicator_id, month_id, SUM(total_value) AS month_total
        FROM {{ ref('mart_hmis_indicator_coverage') }}
        GROUP BY 1, 2, 3
    ) m
    CROSS JOIN bounds b
    WHERE m.month_id BETWEEN b.window_start_month AND b.window_end_month
    GROUP BY 1, 2
)
SELECT
    e.region_id,
    e.commodity_name,
    cr.commodity_id,
    cr.programme_id,
    cr.enables_indicator,
    e.days_out_12m,
    ROUND(e.weighted_days_out_12m, 1) AS weighted_days_out_12m,
    e.hubs_out,
    b.window_start_month,
    b.window_end_month,
    ROUND(v.monthly_volume) AS monthly_service_volume,
    CASE WHEN v.monthly_volume IS NOT NULL
         THEN ROUND(v.monthly_volume / 30.0 * e.weighted_days_out_12m)
         ELSE NULL END AS est_missed_services,
    CASE WHEN v.monthly_volume IS NOT NULL AND v.monthly_volume > 0
         THEN ROUND(100.0 * (v.monthly_volume / 30.0 * e.weighted_days_out_12m)
                    / (v.monthly_volume * 12), 1)
         ELSE NULL END AS service_disruption_pct,
    CASE
        WHEN cr.commodity_id IS NULL                  THEN 'no_reference'
        WHEN COALESCE(cr.enables_indicator, '') = ''  THEN 'no_service_indicator'
        WHEN v.monthly_volume IS NULL                 THEN 'no_service_volume'
        WHEN e.weighted_days_out_12m IS NULL          THEN 'no_hub_share'
        ELSE 'mapped'
    END AS service_link_status,
    CASE
        WHEN cr.commodity_id IS NULL
            THEN 'Commodity not in the commodity reference'
        WHEN COALESCE(cr.enables_indicator, '') = ''
            THEN 'No service indicator in DHIS2 for this commodity'
        WHEN v.monthly_volume IS NULL
            THEN 'No ' || cr.enables_indicator || ' volume reported in the region in the window'
        WHEN e.weighted_days_out_12m IS NULL
            THEN 'Stocked-out hub had no consumption in the window; its share of the region is unknown'
        ELSE 'Estimated from ' || cr.enables_indicator || ' volume'
    END AS service_link_note
FROM events e
CROSS JOIN bounds b
LEFT JOIN {{ ref('commodity_reference') }} cr
       ON cr.commodity_name = e.commodity_name
LEFT JOIN volume v
       ON v.region_id = e.region_id
      AND v.indicator_id = cr.enables_indicator
