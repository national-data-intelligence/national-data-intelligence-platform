-- Days without stock follow the written rule everywhere they appear.
-- 1. A month that closed at zero with requested > issued has
--    days_out = ROUND(days_in_month x (requested - issued) / requested, 1);
--    any other closing-zero month counts in full (inferred), and a month that
--    did not close at zero has 0 days.
-- 2. An episode's days_out is the sum of its months' days, and its severity
--    bands those days (Moderate up to 31, High 32 to 62, Critical over 62).
-- 3. A derived episode starts on the day its first month's stock ran out.
-- Returns one row per violation.
WITH d AS (SELECT * FROM {{ ref('mart_supply_stockout_days') }}),
month_rule AS (
    SELECT 'month' AS check_name, hub_id || ' ' || commodity_name || ' ' || month_id AS what
    FROM d
    WHERE days_out IS DISTINCT FROM (
        CASE WHEN soh <= 0 AND requested > 0 AND requested > COALESCE(issued, 0)
                 THEN ROUND(days_in_month * (requested - COALESCE(issued, 0)) / requested, 1)
             WHEN soh <= 0 THEN days_in_month::numeric
             ELSE 0 END)
),
episode_days AS (
    SELECT e.episode_id, e.hub_id, e.commodity_name, e.days_out, e.severity,
           e.stockout_start_date, e.duration_basis, e.episode_start_month,
           SUM(d.days_out) AS month_days,
           MIN(d.month_start) FILTER (WHERE d.month_id = e.episode_start_month) AS first_start,
           MIN(d.days_in_month - d.days_out) FILTER (WHERE d.month_id = e.episode_start_month) AS first_days_with_stock,
           MIN(d.days_in_month) FILTER (WHERE d.month_id = e.episode_start_month) AS first_dim
    FROM {{ ref('mart_supply_stockout_events') }} e
    JOIN d ON d.hub_id = e.hub_id
          AND d.commodity_name = e.commodity_name
          AND d.month_id BETWEEN e.episode_start_month AND e.episode_end_month
    GROUP BY 1, 2, 3, 4, 5, 6, 7, 8
),
episode_rule AS (
    SELECT 'episode days' AS check_name, episode_id::text AS what
    FROM episode_days WHERE days_out <> month_days
    UNION ALL
    SELECT 'episode severity', episode_id::text
    FROM episode_days
    WHERE severity <> CASE WHEN days_out > 62 THEN 'Critical'
                           WHEN days_out > 31 THEN 'High' ELSE 'Moderate' END
    UNION ALL
    SELECT 'episode start', episode_id::text
    FROM episode_days
    WHERE duration_basis = 'derived_from_demand'
      AND stockout_start_date <> first_start + LEAST(FLOOR(first_days_with_stock)::int, first_dim - 1)
)
SELECT * FROM month_rule
UNION ALL
SELECT * FROM episode_rule
