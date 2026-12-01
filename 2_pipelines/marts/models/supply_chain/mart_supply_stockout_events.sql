/*
    mart_supply_stockout_events: one row per stockout EPISODE x affected region.

    An episode = a contiguous run of months in which a (hub, commodity) closed
    at zero stock, detected at the HUB grain (that is where the physical
    stockout happens: HCMIS stock summed across supply modes per hub x
    commodity x month, then collapsed with gaps-and-islands). Each hub episode
    is then attributed to every region in the hub's CATCHMENT (epss_hub_catchment
    seed, generated from entity-model.yaml: Adama serves Oromia AND Central
    Ethiopia), so a region-scoped user sees the hub outages that threaten
    their supply. hub_id/hub_name carry the physical location. Backs rm-events.

    Duration comes from mart_supply_stockout_days (the one definition of days
    without stock; its header states the rule):
      days_out        sum of the episode months' days without stock. For a
                      month derived from demand it is days_in_month x
                      (requested - issued) / requested; for an inferred month
                      it is the whole month (an upper bound).
      duration_basis  'derived_from_demand' when every month of the episode
                      was derived from requested and issued quantities;
                      'inferred_month' when any month is known only from its
                      month-end stock (then days_out is an upper bound).
      stockout_start_date
                      derived episodes only: the day the stock ran out, the
                      first month's start + the whole days the stock lasted
                      (days_in_month - days_out of that month). Assosa RDT,
                      June 2026: 30 - 11.3 = 18.7 days of stock, out from
                      19 June. NULL for inferred episodes (not measured).
      as_of_date      the latest HCMIS stock date; an active episode's days
                      run to this date ("11.3 days to 30 Jun 2026, still out").

    severity names the disruption by its days without stock:
      Moderate  up to 31 days (one month or less)
      High      32 to 62 days (up to two months)
      Critical  more than 62 days
    The bands are calendar-month lengths in days, so an inferred episode keeps
    the band its month count gave before (1 month Moderate, 2 High, 3+
    Critical) and a derived episode is banded on its measured days.

    Types. days_out is numeric(6,1) and requested_units / issued_units are
    numeric(14,1): fixed precision, so every Trino client reads them (the
    Postgres connector skips an unbounded numeric unless the session sets a
    decimal mapping, which only the gateway does).
*/
WITH days AS (
    SELECT * FROM {{ ref('mart_supply_stockout_days') }}
),
flagged AS (
    SELECT *,
        CASE WHEN is_out THEN 1 ELSE 0 END AS out_flag,
        ROW_NUMBER() OVER (PARTITION BY hub_id, commodity_name ORDER BY month_id) AS rn,
        ROW_NUMBER() OVER (PARTITION BY hub_id, commodity_name, is_out ORDER BY month_id) AS rn_out
    FROM days
),
grouped AS (
    SELECT *, (rn - rn_out) AS island
    FROM flagged
    WHERE is_out
),
episodes AS (
    SELECT
        hub_id,
        MAX(hub_name)                AS hub_name,
        commodity_name,
        MIN(month_id)                AS episode_start_month,
        MAX(month_id)                AS episode_end_month,
        COUNT(*)                     AS months_out,
        SUM(days_out)                AS days_out,
        CASE WHEN BOOL_AND(duration_basis = 'derived_from_demand')
             THEN 'derived_from_demand' ELSE 'inferred_month' END AS duration_basis,
        SUM(requested)               AS requested_units,
        SUM(issued)                  AS issued_units,
        MAX(as_of_date)              AS as_of_date
    FROM grouped
    GROUP BY hub_id, commodity_name, island
),
dated AS (
    -- the episode's first month carries the start of the stockout
    SELECT
        e.*,
        CASE WHEN e.duration_basis = 'derived_from_demand'
             -- capped at the month's last day (a closing-zero month is out by then)
             THEN (f.month_start + LEAST(FLOOR(f.days_in_month - f.days_out)::int, f.days_in_month - 1))
        END AS stockout_start_date
    FROM episodes e
    JOIN grouped f
      ON f.hub_id = e.hub_id
     AND f.commodity_name = e.commodity_name
     AND f.month_id = e.episode_start_month
),
latest AS (SELECT MAX(month_id) AS m FROM days)
SELECT
    ROW_NUMBER() OVER (ORDER BY c.region_id, e.commodity_name, e.episode_start_month, e.hub_id) AS episode_id,
    c.region_id,
    e.hub_id,
    e.hub_name,
    e.commodity_name,
    cr.programme_id,
    e.episode_start_month,
    e.episode_end_month,
    e.months_out,
    e.days_out::numeric(6,1)          AS days_out,
    CASE WHEN e.days_out > 62 THEN 'Critical'
         WHEN e.days_out > 31 THEN 'High'
         ELSE 'Moderate' END AS severity,
    e.episode_end_month AS last_flagged_month,
    CASE WHEN e.episode_end_month = latest.m THEN 'active' ELSE 'resolved' END AS status,
    e.duration_basis,
    e.stockout_start_date,
    e.as_of_date,
    e.requested_units::numeric(14,1)  AS requested_units,
    e.issued_units::numeric(14,1)     AS issued_units,
    CASE e.duration_basis
        WHEN 'derived_from_demand'
            THEN 'Days without stock derived from unmet demand: days in month x (requested - issued) / requested (HCMIS, summed over supply modes)'
        ELSE 'At zero stock at month end; days without stock not measured, each month counted in full (upper bound)'
    END AS duration_note
FROM dated e
JOIN {{ ref('epss_hub_catchment') }} c ON c.hub_id = e.hub_id
LEFT JOIN {{ ref('commodity_reference') }} cr ON cr.commodity_name = e.commodity_name
CROSS JOIN latest
