/*
    mart_stockout_service_impact: what stockouts COST in services, per
    (region x commodity), over the 12 months ending at the latest month of the
    HCMIS stock data (window_start_month .. window_end_month, both returned).

    Days. From mart_supply_stockout_region_month, which reads the one
    definition of days without stock (mart_supply_stockout_days):
      days_out_12m           SUM of the stocked-out hubs' own days in the
                             window (what the hubs went through, unweighted)
      weighted_days_out_12m  SUM of the region's days without supply: hub days
                             x the hub's share of the region's supply (weight x
                             amc of the hub over the region's hubs, per month)
      estimate_basis         'derived_from_demand' when every stockout month in
                             the window has days derived from requested and
                             issued quantities, 'inferred_month' when none has
                             (month-end stock only, each month counted whole),
                             'mixed' otherwise
    hubs_out names the hubs.

    Missed services. Read from mart_service_demand_estimate, the same model
    the Service page's demand line reads (one source of truth): the sum of
    est_missed_services over the window's months in which this commodity was
    the region's stockout commodity and the estimate could be made
    (estimate_status 'estimated'). The baseline is the volume delivered on
    the days with stock in the stockout month itself:

        est_missed = delivered in the month / days with stock x days without stock

    Benishangul-Gumuz, Malaria RDT, June 2026: 1,122 / 18.7 x 11.3 = 678.
    baseline_delivered, baseline_days_with_stock and days_out_estimated carry
    the three inputs; estimated_demand = baseline_delivered + est_missed.
    Months whose days were not measured (inferred_month) get no estimate: a
    whole month counted as 30 days at an average volume would put a number on
    something the data does not show. est_missed_services is NULL when no
    month in the window could be estimated. Clearly an ESTIMATE; consumers
    must label it so. monthly_service_volume (the average monthly regional
    volume of the enabled indicator in the window) is kept as context only;
    it is no longer the estimate's baseline.

        service_disruption_pct = est_missed_services / (12 x monthly_service_volume)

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
                            consumption, so its share of the region's supply
                            is unknown
      no_reference          the commodity is not in the commodity_reference seed
    A mapped row without an estimate (its stockout days were not measured)
    says so in service_link_note, the same reason in words, for display.

    Types. Every numeric output has a fixed precision: days and percentages
    numeric(6,1), service counts numeric(14,1), the average volume
    numeric(14,0). The Postgres connector of Trino skips an unbounded numeric
    unless the session sets a decimal mapping, which only the gateway does;
    fixed precision keeps the columns visible to every client (SQL editor,
    exports).
*/
WITH days AS (
    SELECT * FROM {{ ref('mart_supply_stockout_days') }}
),
bounds AS (
    SELECT
        TO_CHAR(TO_DATE(MAX(month_id) || '-01', 'YYYY-MM-DD') - INTERVAL '11 months', 'YYYY-MM')
                       AS window_start_month,
        MAX(month_id)  AS window_end_month
    FROM days
),
region_month AS (
    SELECT rm.*
    FROM {{ ref('mart_supply_stockout_region_month') }} rm
    CROSS JOIN bounds b
    WHERE rm.month_id BETWEEN b.window_start_month AND b.window_end_month
),
events AS (
    SELECT
        region_id,
        commodity_name,
        SUM(hub_days_out) AS days_out_12m,
        -- NULL when any month has no share (hub without consumption): a
        -- partial sum would understate the days silently.
        CASE WHEN COUNT(weighted_days_out) = COUNT(*)
             THEN SUM(weighted_days_out) END AS weighted_days_out_12m,
        COUNT(*) FILTER (WHERE duration_basis = 'derived_from_demand') AS months_derived,
        COUNT(*) FILTER (WHERE duration_basis = 'inferred_month')      AS months_inferred
    FROM region_month
    GROUP BY 1, 2
),
hubs AS (
    SELECT c.region_id, d.commodity_name,
           STRING_AGG(DISTINCT d.hub_name, ', ' ORDER BY d.hub_name) AS hubs_out
    FROM days d
    JOIN {{ ref('epss_hub_catchment') }} c ON c.hub_id = d.hub_id
    CROSS JOIN bounds b
    WHERE d.is_out
      AND d.month_id BETWEEN b.window_start_month AND b.window_end_month
    GROUP BY 1, 2
),
estimated AS (
    -- the demand model's months for this commodity: one source of truth
    SELECT
        de.region_id,
        de.stockout_commodity AS commodity_name,
        COUNT(*)                   AS months_estimated,
        SUM(de.est_missed_services) AS est_missed_services,
        SUM(de.estimated_demand)    AS estimated_demand,
        SUM(de.delivered)           AS baseline_delivered,
        SUM(de.days_with_stock)     AS baseline_days_with_stock,
        SUM(de.days_out)            AS days_out_estimated
    FROM {{ ref('mart_service_demand_estimate') }} de
    CROSS JOIN bounds b
    WHERE de.estimate_status = 'estimated'
      AND de.month_id BETWEEN b.window_start_month AND b.window_end_month
    GROUP BY 1, 2
),
volume AS (
    -- avg monthly regional service volume per enabled indicator, same window
    -- (context only; not the estimate's baseline)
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
),
assembled AS (
    SELECT
        e.*,
        h.hubs_out,
        cr.commodity_id,
        cr.programme_id,
        cr.enables_indicator,
        v.monthly_volume,
        x.months_estimated,
        x.est_missed_services,
        x.estimated_demand,
        x.baseline_delivered,
        x.baseline_days_with_stock,
        x.days_out_estimated,
        CASE
            WHEN cr.commodity_id IS NULL                  THEN 'no_reference'
            WHEN COALESCE(cr.enables_indicator, '') = ''  THEN 'no_service_indicator'
            WHEN v.monthly_volume IS NULL                 THEN 'no_service_volume'
            WHEN e.weighted_days_out_12m IS NULL          THEN 'no_hub_share'
            ELSE 'mapped'
        END AS service_link_status
    FROM events e
    LEFT JOIN hubs h
           ON h.region_id = e.region_id
          AND h.commodity_name = e.commodity_name
    LEFT JOIN {{ ref('commodity_reference') }} cr
           ON cr.commodity_name = e.commodity_name
    LEFT JOIN volume v
           ON v.region_id = e.region_id
          AND v.indicator_id = cr.enables_indicator
    LEFT JOIN estimated x
           ON x.region_id = e.region_id
          AND x.commodity_name = e.commodity_name
)
SELECT
    a.region_id,
    a.commodity_name,
    a.commodity_id,
    a.programme_id,
    a.enables_indicator,
    a.days_out_12m::numeric(6,1)                    AS days_out_12m,
    ROUND(a.weighted_days_out_12m, 1)::numeric(6,1) AS weighted_days_out_12m,
    a.hubs_out,
    b.window_start_month,
    b.window_end_month,
    ROUND(a.monthly_volume)::numeric(14,0) AS monthly_service_volume,
    (CASE WHEN a.service_link_status = 'mapped' THEN a.est_missed_services END)::numeric(14,1) AS est_missed_services,
    CASE WHEN a.service_link_status = 'mapped' AND a.monthly_volume > 0
              AND a.est_missed_services IS NOT NULL
         THEN ROUND(100.0 * a.est_missed_services / (a.monthly_volume * 12), 1)
    END::numeric(6,1) AS service_disruption_pct,
    a.service_link_status,
    CASE
        WHEN a.service_link_status = 'no_reference'
            THEN 'Commodity not in the commodity reference'
        WHEN a.service_link_status = 'no_service_indicator'
            THEN 'No service indicator in DHIS2 for this commodity'
        WHEN a.service_link_status = 'no_service_volume'
            THEN 'No ' || a.enables_indicator || ' volume reported in the region in the window'
        WHEN a.service_link_status = 'no_hub_share'
            THEN 'Stocked-out hub had no consumption in the window; its share of the region is unknown'
        WHEN a.est_missed_services IS NOT NULL
            THEN 'Estimated from ' || a.enables_indicator || ' delivered on the days with stock in the stockout month'
        ELSE 'Days without stock not measured (month-end stock only): no estimate'
    END AS service_link_note,
    CASE WHEN a.months_inferred = 0 THEN 'derived_from_demand'
         WHEN a.months_derived = 0  THEN 'inferred_month'
         ELSE 'mixed' END AS estimate_basis,
    a.months_derived,
    a.months_inferred,
    COALESCE(a.months_estimated, 0) AS months_estimated,
    (CASE WHEN a.service_link_status = 'mapped' THEN a.baseline_delivered END)::numeric(14,1)      AS baseline_delivered,
    (CASE WHEN a.service_link_status = 'mapped' THEN a.baseline_days_with_stock END)::numeric(6,1) AS baseline_days_with_stock,
    (CASE WHEN a.service_link_status = 'mapped' THEN a.days_out_estimated END)::numeric(6,1)       AS days_out_estimated,
    (CASE WHEN a.service_link_status = 'mapped' THEN a.estimated_demand END)::numeric(14,1)        AS estimated_demand,
    CASE WHEN a.service_link_status = 'mapped' AND a.est_missed_services IS NOT NULL
         THEN a.enables_indicator || ' delivered on the days with stock in the stockout month'
    END AS baseline_label
FROM assembled a
CROSS JOIN bounds b
