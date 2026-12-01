/*
    mart_idsr_climate_drivers — epi-week × region × disease × climate grain.

    Cross-tabs the weekly disease signal (mart_idsr_disease_weekly) against the
    weekly meteorological drivers (Climate raw vault: hub_climate_week +
    sat_climate_week) and computes:
      · rainfall / temperature anomalies as z-scores within each region,
        over the region's climate weeks (each week counted once),
      · the strongest lagged correlation between weekly cases and rainfall
        over candidate lags {0,2,4,8} weeks per region × disease.

    Weekly spine: each region × disease series is zero-filled onto every
    calendar week of the feed (the weekly mart drops weeks without cases), so
    the rows are complete weeks of the series and a lag of L weeks is L
    calendar weeks: rainfall is joined at week_start - 7·L, not taken from
    the L-th previous row.

    Analysis window: the correlation uses complete weeks only, from the first
    week that has rainfall L weeks earlier to the anchor week of
    mart_idsr_reference_week; analysis_start, analysis_end and n_week_pairs
    describe the pairs behind the chosen lag. The partial week after the
    anchor stays in the rows (is_partial_week) but not in the correlation.
    climate_variable names the driver the correlation uses.

    National: this mart is region grain. The national value is not the plain
    mean of regional best-lag correlations; it is the pooled within-region
    correlation at one common lag in mart_idsr_climate_correlation.

    The synthetic IDSR generator couples malaria to rainfall lagged 7 weeks,
    so the correlation recovers that coupling; it is descriptive context.

    Climate now flows through the full pipeline (source → lake → staging → bridge
    → raw vault), so this reads nhdw_vault_raw rather than a landing table.

    Consumed by: Internal BI · Disease Surveillance §4 (cases vs rainfall,
    climate correlation, z-score grid, risk bands) + the EWARS-lite climate model.
*/
WITH ref AS (
    SELECT reference_period_end, anchor_week_start
    FROM {{ ref('mart_idsr_reference_week') }}
),
observed AS (
    SELECT region_id, disease_code, week_start, SUM(new_cases) AS cases
    FROM {{ ref('mart_idsr_disease_weekly') }}
    GROUP BY 1, 2, 3
),
series AS (
    SELECT region_id, disease_code,
           MAX(programme_id)  AS programme_id,
           MAX(disease_label) AS disease_label
    FROM {{ ref('mart_idsr_disease_weekly') }}
    GROUP BY 1, 2
),
weeks AS (
    -- calendar spine over the whole feed, partial week included
    SELECT gs::date AS week_start
    FROM (SELECT MIN(week_start) AS lo, MAX(week_start) AS hi
          FROM {{ ref('mart_idsr_disease_weekly') }}) b
    CROSS JOIN generate_series(b.lo, b.hi, interval '1 week') gs
),
cases AS (
    SELECT s.region_id, s.disease_code, s.programme_id, s.disease_label,
           TO_CHAR(w.week_start, 'IYYY-"W"IW') AS iso_week,
           w.week_start,
           COALESCE(o.cases, 0) AS cases
    FROM series s
    CROSS JOIN weeks w
    LEFT JOIN observed o
           ON o.region_id = s.region_id AND o.disease_code = s.disease_code
          AND o.week_start = w.week_start
),
climate AS (
    -- Satellite via the current-record view (insert-only sats; a bare sat
    -- join double-counts once history accumulates). The hub stays: it
    -- carries the region_id/iso_week business key.
    SELECT h.region_id,
           s.week_start::date       AS week_start,
           s.rainfall_mm::numeric  AS rainfall_mm,
           s.temp_celsius::numeric AS temp_celsius,
           s.humidity_pct::numeric AS humidity_pct
    FROM {{ source('nhdw_vault_raw', 'hub_climate_week') }} h
    JOIN {{ source('nhdw_vault_business', 'v_sat_climate_week_current') }} s USING (hk_climate_week)
),
climate_z AS (
    SELECT cl.*,
        (rainfall_mm - AVG(rainfall_mm) OVER (PARTITION BY region_id))
            / NULLIF(STDDEV_POP(rainfall_mm) OVER (PARTITION BY region_id), 0)
            AS rainfall_anomaly_z,
        (temp_celsius - AVG(temp_celsius) OVER (PARTITION BY region_id))
            / NULLIF(STDDEV_POP(temp_celsius) OVER (PARTITION BY region_id), 0)
            AS temp_anomaly_z
    FROM climate cl
),
pairs AS (
    -- complete weeks x candidate lag x rainfall L calendar weeks earlier
    SELECT c.region_id, c.disease_code, l.lag_weeks, c.week_start,
           c.cases, rl.rainfall_mm AS rain_lag
    FROM cases c
    CROSS JOIN ref
    CROSS JOIN (SELECT UNNEST(ARRAY[0, 2, 4, 8]) AS lag_weeks) l
    JOIN climate rl
      ON rl.region_id = c.region_id
     AND rl.week_start = c.week_start - 7 * l.lag_weeks
    WHERE c.week_start <= ref.anchor_week_start
      AND rl.rainfall_mm IS NOT NULL
),
corr_by_lag AS (
    SELECT region_id, disease_code, lag_weeks,
           CORR(cases, rain_lag) AS c,
           MIN(week_start)       AS analysis_start,
           MAX(week_start)       AS analysis_end,
           COUNT(*)              AS n_week_pairs
    FROM pairs
    GROUP BY 1, 2, 3
    HAVING CORR(cases, rain_lag) IS NOT NULL
),
best_lag AS (
    SELECT DISTINCT ON (region_id, disease_code)
           region_id, disease_code,
           lag_weeks AS best_lag_weeks, c AS best_corr,
           analysis_start, analysis_end, n_week_pairs
    FROM corr_by_lag
    ORDER BY region_id, disease_code, ABS(c) DESC, lag_weeks
)
SELECT
    a.iso_week,
    a.week_start,
    a.region_id,
    a.programme_id,
    a.disease_label,
    a.cases,
    -- ROUND in Postgres is round(numeric, int); window/aggregate math (esp. CORR,
    -- which always returns double precision) yields doubles, so cast every arg to
    -- numeric uniformly rather than only where a double happens to leak through.
    ROUND(cz.rainfall_mm::numeric, 1)        AS rainfall_mm,
    ROUND(cz.rainfall_anomaly_z::numeric, 3) AS rainfall_anomaly_z,
    ROUND(cz.temp_celsius::numeric, 1)       AS temp_celsius,
    ROUND(cz.temp_anomaly_z::numeric, 3)     AS temp_anomaly_z,
    ROUND(cz.humidity_pct::numeric, 1)       AS humidity_pct,
    ROUND(b.best_corr::numeric, 3)           AS rainfall_lag_correlation,
    b.best_lag_weeks                         AS lag_weeks,
    a.disease_code,
    CASE WHEN b.best_corr IS NOT NULL THEN 'rainfall_mm' END AS climate_variable,
    b.analysis_start,
    b.analysis_end,
    b.n_week_pairs,
    (a.week_start + 6) > ref.reference_period_end AS is_partial_week
FROM cases a
CROSS JOIN ref
LEFT JOIN climate_z cz
  ON cz.region_id = a.region_id AND cz.week_start = a.week_start
LEFT JOIN best_lag b
  ON b.region_id = a.region_id AND b.disease_code = a.disease_code
