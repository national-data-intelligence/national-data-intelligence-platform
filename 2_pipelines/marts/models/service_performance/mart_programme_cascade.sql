/*
    mart_programme_cascade — programme funnel attainment (annual × region).

    Computes cascade steps per programme by aggregating the appropriate
    HMIS indicators (from mart_hmis_indicator_coverage). The cascade map
    owns ONLY the funnel structure (which indicator is which step, keyed
    on the REAL seeded DHIS2 element codes — see data_elements);
    programme membership rides in from the parent mart, which reads it
    from v_programme_resolution — the business vault's single source of
    truth for the indicator → programme mapping:

      HIV   → HIV-TEST → HIV-POS → HIV-ART-NEW | HIV-ART-CURR → HIV-VL-SUPP
      TB    → TB-NOTIF → TB-TX-NEW → TB-TX-SUCC
      MNCH  → ANC1 → ANC4 → SBA → PNC1
      NCD   → HTN-SCRN → HTN-DX | HTN-TX → HTN-CTRL

    Every step carries its MEASUREMENT KIND (entity-model.yaml is the
    authority: calc + unit + denom per indicator):
      · flow           count element → annual SUM (flows add over time)
      · stock          count element → annual AVG of monthly totals (a stock
                       summed across months counts the same patients 12×;
                       HIV-ART-CURR and HTN-TX are people currently on
                       treatment)
      · rate_of_stock  pct_of element whose denominator is a stock
                       (HIV-VL-SUPP of HIV-ART-CURR, HTN-CTRL of HTN-TX).
                       The percentage is weighted by the denominator in the
                       same woreda-month, then applied to the annual average
                       of that stock. Same unit as the stock.
      · cohort_outcome pct_of element reported on last year's starts
                       (TB-TX-SUCC of TB-TX-NEW: treatment outcome is
                       reported about a year after the start). The success %
                       reported in year Y+1, weighted by each woreda's year-Y
                       starts, is applied to year-Y starts and stored in the
                       row for year Y (the cohort year). The newest cohort has
                       no outcome yet, so its value is NULL.

    Earlier versions applied every percentage to the PREVIOUS step:
    viral suppression to ART starts (not to people on ART), TB success to
    the same year's starts, and they compared the on-treatment stocks with
    yearly counts. Each step now names the step it is a share of
    (base_step_order, pct_of_base) and its unit (value_unit):
      · annual_count     people per year (flows, TB cohort outcome)
      · average_current  people on treatment, average of the monthly counts
    retention_pct_vs_entry (step vs step 1) is only filled for annual_count
    steps; an average_current step is not a share of a yearly count.

    The rates are measured where the percentage is reported (hospitals in
    the seeded data). Viral load and ART-current come from the same
    facilities; HTN-TX and TB-TX-NEW also include health centres, so the
    control and success rates are applied to a wider base than the one
    that reported them.
*/
WITH cascade_map (indicator_id, step_order, step_kind, base_indicator) AS (
    VALUES
        ('HIV-TEST',     1, 'flow',           NULL::text),
        ('HIV-POS',      2, 'flow',           'HIV-TEST'),
        ('HIV-ART-NEW',  3, 'flow',           'HIV-POS'),
        ('HIV-ART-CURR', 4, 'stock',          NULL),
        ('HIV-VL-SUPP',  5, 'rate_of_stock',  'HIV-ART-CURR'),
        ('TB-NOTIF',     1, 'flow',           NULL),
        ('TB-TX-NEW',    2, 'flow',           'TB-NOTIF'),
        ('TB-TX-SUCC',   3, 'cohort_outcome', 'TB-TX-NEW'),
        ('ANC1',         1, 'flow',           NULL),
        ('ANC4',         2, 'flow',           'ANC1'),
        ('SBA',          3, 'flow',           'ANC4'),
        ('PNC1',         4, 'flow',           'SBA'),
        ('HTN-SCRN',     1, 'flow',           NULL),
        ('HTN-DX',       2, 'flow',           'HTN-SCRN'),
        ('HTN-TX',       3, 'stock',          NULL),
        ('HTN-CTRL',     4, 'rate_of_stock',  'HTN-TX')
),
cov AS (
    -- Woreda-month rows of the cascade indicators only.
    SELECT
        c.region_id,
        c.programme_id,
        c.woreda_uid,
        c.month_id,
        SUBSTRING(c.month_id FROM 1 FOR 4) AS year_id,
        c.indicator_id,
        c.total_value,
        c.mean_value
    FROM {{ ref('mart_hmis_indicator_coverage') }} c
    WHERE c.indicator_id IN (SELECT indicator_id FROM cascade_map)
),
monthly AS (
    -- Regional monthly totals (sum across woredas is correct for counts AND
    -- stocks — patients at different facilities add up in space).
    SELECT region_id, programme_id, year_id, month_id, indicator_id,
           SUM(total_value) AS month_total
    FROM cov
    GROUP BY 1,2,3,4,5
),
annual AS (
    SELECT region_id, programme_id, year_id, indicator_id,
           SUM(month_total) AS flow_total,
           AVG(month_total) AS stock_avg
    FROM monthly
    GROUP BY 1,2,3,4
),
stock_rate AS (
    -- rate_of_stock: the reported % weighted by its denominator stock in the
    -- same woreda-month (percentages clamped to 0..100).
    SELECT p.region_id, p.year_id, p.indicator_id,
           SUM(LEAST(100.0, GREATEST(0.0, p.mean_value)) / 100.0 * b.total_value)
             / NULLIF(SUM(b.total_value), 0) AS rate
    FROM cov p
    JOIN cascade_map pm
      ON pm.indicator_id = p.indicator_id AND pm.step_kind = 'rate_of_stock'
    JOIN cov b
      ON  b.indicator_id = pm.base_indicator
      AND b.woreda_uid   = p.woreda_uid
      AND b.month_id     = p.month_id
    GROUP BY 1,2,3
),
woreda_year AS (
    SELECT woreda_uid, year_id, indicator_id, SUM(total_value) AS year_total
    FROM cov
    GROUP BY 1,2,3
),
cohort_rate AS (
    -- cohort_outcome: the % reported in year Y+1, weighted by the woreda's
    -- year-Y starts, keyed on the cohort year Y.
    SELECT s.region_id,
           (s.year_id::int - 1)::text AS year_id,
           s.indicator_id,
           SUM(LEAST(100.0, GREATEST(0.0, s.mean_value)) / 100.0 * c.year_total)
             / NULLIF(SUM(c.year_total), 0) AS rate
    FROM cov s
    JOIN cascade_map sm
      ON sm.indicator_id = s.indicator_id AND sm.step_kind = 'cohort_outcome'
    JOIN woreda_year c
      ON  c.indicator_id = sm.base_indicator
      AND c.woreda_uid   = s.woreda_uid
      AND c.year_id      = (s.year_id::int - 1)::text
    GROUP BY 1,2,3
),
steps AS (
    -- Counts read directly.
    SELECT a.region_id, a.programme_id, a.year_id, cm.step_order,
           cm.indicator_id, cm.step_kind, cm.base_indicator,
           CASE cm.step_kind WHEN 'flow' THEN a.flow_total ELSE a.stock_avg END AS step_value
    FROM annual a
    JOIN cascade_map cm ON cm.indicator_id = a.indicator_id
    WHERE cm.step_kind IN ('flow', 'stock')
    UNION ALL
    -- Percentages: one row per region-year of the denominator; NULL where
    -- the region reported no percentage (or, for a cohort, not yet).
    SELECT b.region_id, b.programme_id, b.year_id, cm.step_order,
           cm.indicator_id, cm.step_kind, cm.base_indicator,
           CASE cm.step_kind
                WHEN 'rate_of_stock' THEN r.rate * b.stock_avg
                ELSE k.rate * b.flow_total
           END AS step_value
    FROM cascade_map cm
    JOIN annual b ON b.indicator_id = cm.base_indicator
    LEFT JOIN stock_rate r
           ON  cm.step_kind    = 'rate_of_stock'
           AND r.region_id     = b.region_id
           AND r.year_id       = b.year_id
           AND r.indicator_id  = cm.indicator_id
    LEFT JOIN cohort_rate k
           ON  cm.step_kind    = 'cohort_outcome'
           AND k.region_id     = b.region_id
           AND k.year_id       = b.year_id
           AND k.indicator_id  = cm.indicator_id
    WHERE cm.step_kind IN ('rate_of_stock', 'cohort_outcome')
),
resolved AS (
    SELECT s.*,
           ROUND(s.step_value) AS value_total,
           CASE WHEN s.step_kind IN ('flow', 'cohort_outcome')
                THEN 'annual_count' ELSE 'average_current' END AS value_unit
    FROM steps s
)
SELECT
    r.region_id,
    r.programme_id,
    r.year_id,
    r.step_order,
    r.indicator_id AS step_indicator,
    r.value_total,
    r.value_unit,
    b.step_order   AS base_step_order,
    ROUND(100.0 * r.value_total::numeric / NULLIF(b.value_total, 0), 1) AS pct_of_base,
    CASE WHEN r.step_order = 1 THEN 100.0
         WHEN r.value_unit = 'annual_count'
         THEN ROUND( 100.0 * r.value_total::numeric
              / NULLIF(MAX(r.value_total) FILTER (WHERE r.step_order = 1) OVER
                       (PARTITION BY r.region_id, r.programme_id, r.year_id), 0),
              1)
    END AS retention_pct_vs_entry
FROM resolved r
LEFT JOIN resolved b
       ON  b.region_id    = r.region_id
       AND b.programme_id = r.programme_id
       AND b.year_id      = r.year_id
       AND b.indicator_id = r.base_indicator
