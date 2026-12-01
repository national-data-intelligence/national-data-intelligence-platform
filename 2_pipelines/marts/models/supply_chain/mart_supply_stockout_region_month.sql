/*
    mart_supply_stockout_region_month: one row per region x commodity x month
    in which at least one hub serving the region closed the month at zero
    stock. It turns hub days without stock (mart_supply_stockout_days) into
    the region's days without supply, once, for the impact mart
    (mart_stockout_service_impact) and the demand estimate
    (mart_service_demand_estimate), so both read the same days.

    Hub share rule (as in mart_supply_region_stock and the impact mart): a
    hub carries this share of a region's supply of a commodity in a month

        share(hub, region, commodity, month)
            = weight x amc_hub / SUM over the region's hubs (weight x amc_hub)

    with weight from the epss_hub_catchment seed (the region's facility share
    of the hub's catchment) and amc_hub the hub's average monthly consumption
    at the month end, summed over supply modes. A region served by one hub
    (Benishangul-Gumuz from Assosa) has share 1.

        weighted_days_out = SUM over the region's stocked-out hubs (days_out x share)
        hub_days_out      = SUM over those hubs of their own days_out (unweighted)

    weighted_days_out is NULL when a stocked-out hub has no consumption that
    month (its share is unknown); a partial sum would understate it silently.
    duration_basis is 'derived_from_demand' when every stocked-out hub's month
    was derived from requested and issued quantities, else 'inferred_month'
    (the days are an upper bound; see mart_supply_stockout_days).
*/
{{ config(materialized='table') }}
WITH days AS (
    SELECT * FROM {{ ref('mart_supply_stockout_days') }}
),
share AS (
    SELECT
        c.region_id,
        c.hub_id,
        d.commodity_name,
        d.month_id,
        c.weight::numeric * d.amc
            / NULLIF(SUM(c.weight::numeric * d.amc)
                     OVER (PARTITION BY c.region_id, d.commodity_name, d.month_id), 0) AS share
    FROM {{ ref('epss_hub_catchment') }} c
    JOIN days d ON d.hub_id = c.hub_id
),
out_hubs AS (
    SELECT
        c.region_id,
        d.hub_id,
        d.hub_name,
        d.commodity_name,
        d.month_id,
        d.month_start,
        d.days_in_month,
        d.days_out,
        d.duration_basis,
        d.as_of_date,
        s.share
    FROM days d
    JOIN {{ ref('epss_hub_catchment') }} c ON c.hub_id = d.hub_id
    LEFT JOIN share s
           ON s.region_id = c.region_id
          AND s.hub_id = d.hub_id
          AND s.commodity_name = d.commodity_name
          AND s.month_id = d.month_id
    WHERE d.is_out
)
SELECT
    o.region_id,
    o.commodity_name,
    cr.commodity_id,
    cr.programme_id,
    NULLIF(cr.enables_indicator, '') AS enables_indicator,
    o.month_id,
    MIN(o.month_start)    AS month_start,
    MIN(o.days_in_month)  AS days_in_month,
    COUNT(*)              AS hubs_out_n,
    STRING_AGG(o.hub_name, ', ' ORDER BY o.hub_name) AS hubs_out,
    SUM(o.days_out)::numeric(6,1) AS hub_days_out,
    (CASE WHEN COUNT(o.share) = COUNT(*)
          THEN ROUND(SUM(o.days_out * o.share), 1) END)::numeric(6,1) AS weighted_days_out,
    CASE WHEN BOOL_AND(o.duration_basis = 'derived_from_demand')
         THEN 'derived_from_demand' ELSE 'inferred_month' END AS duration_basis,
    MAX(o.as_of_date)     AS as_of_date
FROM out_hubs o
LEFT JOIN {{ ref('commodity_reference') }} cr ON cr.commodity_name = o.commodity_name
GROUP BY o.region_id, o.commodity_name, cr.commodity_id, cr.programme_id, cr.enables_indicator, o.month_id
