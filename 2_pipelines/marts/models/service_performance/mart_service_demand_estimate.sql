/*
    mart_service_demand_estimate: one row per region x service indicator x
    month for the indicators a tracked commodity enables
    (commodity_reference.enables_indicator: MAL-RDT for malaria RDTs, MAL-TX-AL
    for artemether-lumefantrine, and so on). It holds the volume delivered and,
    where a hub stockout cut that month, an ESTIMATE of the demand. It is the
    one source of truth for both readers: the Service page's demand line and
    the Resource page's missed-services estimate (mart_stockout_service_impact
    sums est_missed_services from here).

        delivered          SUM(total_value) of the indicator in the region and
                           month (mart_hmis_indicator_coverage)
        days_out           the region's days without supply of the enabling
                           commodity that month (mart_supply_stockout_region_month,
                           hub days weighted by the hub's share of the region)
        days_with_stock    days_in_month - days_out
        estimated_demand   delivered / (1 - days_out / days_in_month)
                           = delivered x days_in_month / days_with_stock
                           where a stockout applies, else delivered
        est_missed_services estimated_demand - delivered
                           (= delivered / days_with_stock x days_out)

    Benishangul-Gumuz, MAL-RDT, June 2026: 1,122 RDTs delivered on 18.7 days
    with hub stock out of 30; 1,122 / 18.7 x 11.3 = 678 missed; estimated
    demand 1,800. The days are the published 1-decimal values, so the
    arithmetic can be checked by hand.

    Assumptions (stated in the method column, never hidden): demand is spread
    evenly over the month; services that need the commodity stop while the
    hub has no stock, i.e. facilities hold no buffer stock (the scenario states
    this as facility_buffer_days 0; HCMIS has no facility stock to check it);
    a region served by several hubs loses only the stocked-out hub's share.

    estimate_status says why an estimate is present or absent:
      no_stockout                   no hub serving the region was out: demand
                                    taken as delivered (est_missed 0)
      estimated                     days without stock derived from demand:
                                    the formula above
      not_estimated_inferred_month  the hub closed the month at zero but the
                                    days were not measured (month-end stock
                                    only): no estimate, never a 30-day stand-in
      not_estimated_full_month      no stock for the whole month: no delivered
                                    rate to scale
      not_estimated_no_hub_share    a stocked-out hub had no consumption, so its
                                    share of the region is unknown
      no_stock_data                 the month is outside the HCMIS stock data
    When two commodities enable one indicator (amlodipine and losartan for
    HTN-TX) the one with the most days out that month is applied
    (stockout_commodity), a conservative choice.

    Types. Every numeric output has a fixed precision: delivered,
    estimated_demand and est_missed_services numeric(14,1), days_out and
    days_with_stock numeric(6,1). The Postgres connector of Trino skips an
    unbounded numeric unless the session sets a decimal mapping, which only
    the gateway does; fixed precision keeps the columns visible to every
    client (SQL editor, exports).
*/
WITH enabled AS (
    SELECT DISTINCT enables_indicator AS indicator_id
    FROM {{ ref('commodity_reference') }}
    WHERE COALESCE(enables_indicator, '') <> ''
),
delivered AS (
    SELECT
        c.region_id,
        MIN(c.programme_id)                    AS programme_id,
        c.indicator_id,
        c.month_id,
        SUM(c.total_value)                     AS delivered,
        SUM(c.facilities_reporting)::bigint    AS facilities_reporting
    FROM {{ ref('mart_hmis_indicator_coverage') }} c
    JOIN enabled e ON e.indicator_id = c.indicator_id
    GROUP BY c.region_id, c.indicator_id, c.month_id
),
stockout AS (
    -- the enabling commodity with the most days out in the region that month
    SELECT DISTINCT ON (region_id, enables_indicator, month_id)
        region_id,
        enables_indicator AS indicator_id,
        month_id,
        commodity_name    AS stockout_commodity,
        commodity_id      AS stockout_commodity_id,
        hubs_out,
        weighted_days_out,
        duration_basis
    FROM {{ ref('mart_supply_stockout_region_month') }}
    WHERE enables_indicator IS NOT NULL
    ORDER BY region_id, enables_indicator, month_id,
             weighted_days_out DESC NULLS FIRST, commodity_name
),
as_of AS (
    SELECT MAX(as_of_date) AS as_of_date FROM {{ ref('mart_supply_stockout_days') }}
),
stock_months AS (
    -- months the HCMIS stock data covers; outside them no stockout can be ruled out
    SELECT DISTINCT month_id FROM {{ ref('mart_supply_stockout_days') }}
),
joined AS (
    SELECT
        d.*,
        TO_DATE(d.month_id || '-01', 'YYYY-MM-DD') AS month_start,
        EXTRACT(DAY FROM (TO_DATE(d.month_id || '-01', 'YYYY-MM-DD')
                          + INTERVAL '1 month' - INTERVAL '1 day'))::int AS days_in_month,
        s.stockout_commodity,
        s.stockout_commodity_id,
        s.hubs_out,
        s.weighted_days_out AS days_out,
        s.duration_basis,
        (s.indicator_id IS NOT NULL) AS stockout_applies,
        (sm.month_id IS NOT NULL)    AS stock_data
    FROM delivered d
    LEFT JOIN stock_months sm ON sm.month_id = d.month_id
    LEFT JOIN stockout s
           ON s.region_id = d.region_id
          AND s.indicator_id = d.indicator_id
          AND s.month_id = d.month_id
),
statused AS (
    SELECT
        j.*,
        CASE WHEN j.stockout_applies THEN j.days_in_month - j.days_out END AS days_with_stock,
        CASE
            WHEN NOT j.stock_data                           THEN 'no_stock_data'
            WHEN NOT j.stockout_applies                     THEN 'no_stockout'
            WHEN j.days_out IS NULL                         THEN 'not_estimated_no_hub_share'
            WHEN j.duration_basis <> 'derived_from_demand'  THEN 'not_estimated_inferred_month'
            WHEN j.days_in_month - j.days_out <= 0          THEN 'not_estimated_full_month'
            ELSE 'estimated'
        END AS estimate_status
    FROM joined j
)
SELECT
    s.region_id,
    s.programme_id,
    s.indicator_id,
    s.month_id,
    s.month_start,
    s.days_in_month,
    s.delivered::numeric(14,1)       AS delivered,
    s.facilities_reporting,
    s.stockout_applies,
    s.stockout_commodity,
    s.stockout_commodity_id,
    s.hubs_out,
    s.days_out::numeric(6,1)         AS days_out,
    s.days_with_stock::numeric(6,1)  AS days_with_stock,
    s.duration_basis,
    s.estimate_status,
    (s.estimate_status = 'estimated') AS is_estimate,
    (CASE s.estimate_status
        WHEN 'no_stockout' THEN s.delivered
        WHEN 'estimated'   THEN ROUND(s.delivered * s.days_in_month / s.days_with_stock)
    END)::numeric(14,1) AS estimated_demand,
    (CASE s.estimate_status
        WHEN 'no_stockout' THEN 0
        WHEN 'estimated'   THEN ROUND(s.delivered * s.days_in_month / s.days_with_stock - s.delivered)
    END)::numeric(14,1) AS est_missed_services,
    CASE s.estimate_status
        WHEN 'no_stockout'
            THEN 'No hub stockout in the month: demand taken as the volume delivered.'
        WHEN 'estimated'
            THEN 'Estimate, not a target or a count: delivered / (1 - days without stock / days in month). '
              || 'Assumes demand spread evenly over the month and services stopping while the hub had no stock '
              || '(no facility buffer stock); hub days weighted by the hub''s share of the region''s supply.'
        WHEN 'not_estimated_inferred_month'
            THEN 'Hub at zero stock at month end, days without stock not measured (month-end stock only): no estimate.'
        WHEN 'not_estimated_full_month'
            THEN 'No stock for the whole month, so no delivered rate to scale: no estimate.'
        WHEN 'no_stock_data'
            THEN 'No HCMIS stock data for the month: no estimate.'
        WHEN 'not_estimated_no_hub_share'
            THEN 'Stocked-out hub had no consumption this month; its share of the region is unknown: no estimate.'
    END AS method,
    a.as_of_date
FROM statused s
CROSS JOIN as_of a
