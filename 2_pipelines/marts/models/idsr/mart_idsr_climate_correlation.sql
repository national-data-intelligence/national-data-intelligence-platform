/*
    mart_idsr_climate_correlation: one row per geography x disease with the
    rainfall to cases correlation, the lag, the variable and the weeks it uses.

    geography_level = 'region'
        The region x disease value of mart_idsr_climate_drivers: Pearson
        correlation of weekly cases with rainfall L calendar weeks earlier, L
        the candidate lag (0, 2, 4 or 8 weeks) with the largest absolute value.

    geography_level = 'national' (region_id NULL)
        Pooled within-region correlation at ONE common lag. For each candidate
        lag, every region series is standardised on its own weeks (cases and
        lagged rainfall as z-scores within the region), the products are pooled
        over all regions and weeks, and the lag with the largest absolute pooled
        value is kept. This weights each region by its number of week pairs,
        keeps one lag for the country, and removes the differences in case
        level and rainfall level between regions that a correlation of national
        totals would mix in. It replaces the plain mean of each region's best-lag
        value, which mixes different lags and is not a national correlation.

    Both levels use complete weeks only, to the anchor week of
    mart_idsr_reference_week (analysis_start to analysis_end; n_week_pairs).
    The synthetic IDSR generator couples malaria to rainfall lagged 7 weeks;
    the value is descriptive context, not evidence.
*/
WITH ref AS (
    SELECT anchor_week_start FROM {{ ref('mart_idsr_reference_week') }}
),
d AS (
    SELECT region_id, disease_code, programme_id, disease_label, week_start,
           cases, rainfall_mm, rainfall_lag_correlation, lag_weeks,
           analysis_start, analysis_end, n_week_pairs
    FROM {{ ref('mart_idsr_climate_drivers') }}
),
region_climate AS (
    SELECT DISTINCT region_id, week_start, rainfall_mm
    FROM d
    WHERE rainfall_mm IS NOT NULL
),
regional AS (
    SELECT DISTINCT
        'region'::text            AS geography_level,
        region_id,
        disease_code,
        programme_id,
        disease_label,
        'rainfall_mm'::text       AS climate_variable,
        lag_weeks,
        rainfall_lag_correlation  AS correlation,
        n_week_pairs::bigint      AS n_week_pairs,
        1::bigint                 AS n_regions,
        analysis_start,
        analysis_end,
        'Pearson correlation of weekly cases with rainfall L weeks earlier; L is the strongest of 0, 2, 4, 8 weeks by absolute value'::text AS method
    FROM d
    WHERE rainfall_lag_correlation IS NOT NULL
),
pairs AS (
    SELECT c.region_id, c.disease_code, l.lag_weeks, c.week_start,
           c.cases::numeric AS cases, rl.rainfall_mm AS rain_lag
    FROM d c
    CROSS JOIN ref
    CROSS JOIN (SELECT UNNEST(ARRAY[0, 2, 4, 8]) AS lag_weeks) l
    JOIN region_climate rl
      ON rl.region_id = c.region_id
     AND rl.week_start = c.week_start - 7 * l.lag_weeks
    WHERE c.week_start <= ref.anchor_week_start
),
standardised AS (
    SELECT p.*,
           (cases - AVG(cases) OVER s) / NULLIF(STDDEV_POP(cases) OVER s, 0)          AS z_cases,
           (rain_lag - AVG(rain_lag) OVER s) / NULLIF(STDDEV_POP(rain_lag) OVER s, 0) AS z_rain
    FROM pairs p
    WINDOW s AS (PARTITION BY region_id, disease_code, lag_weeks)
),
pooled AS (
    SELECT disease_code, lag_weeks,
           SUM(z_cases * z_rain) / COUNT(*) AS c,
           COUNT(*)                         AS n_week_pairs,
           COUNT(DISTINCT region_id)        AS n_regions,
           MIN(week_start)                  AS analysis_start,
           MAX(week_start)                  AS analysis_end
    FROM standardised
    WHERE z_cases IS NOT NULL AND z_rain IS NOT NULL
    GROUP BY 1, 2
),
national AS (
    SELECT DISTINCT ON (p.disease_code)
        'national'::text          AS geography_level,
        NULL::text                AS region_id,
        p.disease_code,
        lbl.programme_id,
        lbl.disease_label,
        'rainfall_mm'::text       AS climate_variable,
        p.lag_weeks,
        ROUND(p.c::numeric, 3)    AS correlation,
        p.n_week_pairs::bigint    AS n_week_pairs,
        p.n_regions::bigint       AS n_regions,
        p.analysis_start,
        p.analysis_end,
        'Pooled within-region correlation at one common lag: cases and lagged rainfall standardised within each region, pooled over regions; the lag is the strongest of 0, 2, 4, 8 weeks by absolute value'::text AS method
    FROM pooled p
    JOIN (SELECT disease_code, MAX(programme_id) AS programme_id, MAX(disease_label) AS disease_label
          FROM d GROUP BY 1) lbl USING (disease_code)
    ORDER BY p.disease_code, ABS(p.c) DESC, p.lag_weeks
)
SELECT * FROM regional
UNION ALL
SELECT * FROM national
