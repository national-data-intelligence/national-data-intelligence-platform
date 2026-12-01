/*
    mart_idsr_outbreaks — outbreak EPISODES per (region × disease), derived
    from the weekly IDSR surveillance fact with an EARS-style threshold.

    Method (standard aberration detection, region grain):
      1. Aggregate mart_idsr_disease_weekly to region × disease × week and
         zero-fill it onto a calendar week spine. The weekly mart drops zero
         weeks, so without the spine the "previous 8 rows" reach back more
         than 8 weeks and skip the zero weeks of rare diseases. The spine runs
         to the anchor week (the last complete week of the reference period,
         mart_idsr_reference_week); the partial week after it is not tested.
      2. Baseline per week = mean + 2·stddev of 8 calendar weeks that end
         3 weeks before it (weeks t-10 to t-3; same region × disease). The
         2-week guard band between the baseline and the tested week is the
         EARS C2/C3 lag: without it the first weeks of a surge enter the
         baseline of the next ones, the threshold climbs with the surge, and
         one continuous surge breaks into several short episodes (BG malaria,
         weeks 22 to 26 of 2026, read as three episodes and its last two weeks
         were never flagged). The first 10 weeks of the span never flag.
      3. A week is IN OUTBREAK when new_cases exceeds
         GREATEST(baseline, per-disease floor) — the floor stops 2-case
         "outbreaks" of rare diseases from flagging on noise.
      4. Consecutive flagged weeks collapse into ONE episode (islands via
         the week_start − rank·7d trick). Episode metrics: totals, CFR,
         peak week; status = 'active' while the episode's last flagged week
         is within 14 days of the anchor week, else 'contained'.

    Duration: duration_days = elapsed days from the start (Monday) of the
    first flagged week to the end (Sunday) of the last flagged week, the same
    for active and contained episodes; weeks_active counts the flagged weeks.
    last_week_cases = the region × disease cases in the episode's own last
    flagged week. anchor_week_cases and partial_week_cases are filled for
    active episodes only (the region × disease cases in the anchor week and in
    the partial week after it), so a contained episode never shows today's count.

    Consumed by: dz-outbreaks-table (Internal BI · Disease Surveillance) —
    which previously mis-bound to the raw weekly fact.

    ML enrichment (predicted trajectory / alarm probability per episode from
    ops_ml.ml_predictions) joins in when task #27 lands that table — the
    surveillance-derived episode list is the stable spine it attaches to.
*/
WITH ref AS (
    SELECT reference_period_end, anchor_week_start, partial_week_start
    FROM {{ ref('mart_idsr_reference_week') }}
),
observed AS (
    SELECT
        region_id,
        disease_code,
        week_start,
        SUM(new_cases) AS new_cases,
        SUM(deaths)    AS deaths
    FROM {{ ref('mart_idsr_disease_weekly') }}
    GROUP BY region_id, disease_code, week_start
),
series AS (
    -- Every region × disease that ever reported a case or death.
    SELECT region_id, disease_code, MAX(disease_label) AS disease_label
    FROM {{ ref('mart_idsr_disease_weekly') }}
    GROUP BY region_id, disease_code
),
weeks AS (
    -- Monday spine from the first observed week to the anchor week. Built
    -- here rather than read from mart_ml_disease_input so the episode list
    -- keeps the weekly mart's region key and does not depend on the ML
    -- feature frame.
    SELECT gs::date AS week_start
    FROM (SELECT MIN(week_start) AS lo FROM {{ ref('mart_idsr_disease_weekly') }}) bounds
    CROSS JOIN ref
    CROSS JOIN generate_series(bounds.lo, ref.anchor_week_start, interval '1 week') gs
),
weekly AS (
    -- A week with no row in the weekly mart had no cases (zero rows are
    -- dropped there), so it enters the baseline as 0.
    SELECT
        s.region_id,
        s.disease_code,
        s.disease_label,
        TO_CHAR(w.week_start, 'IYYY-"W"IW') AS iso_week,
        w.week_start,
        COALESCE(o.new_cases, 0) AS new_cases,
        COALESCE(o.deaths, 0)    AS deaths
    FROM series s
    CROSS JOIN weeks w
    LEFT JOIN observed o
           ON  o.region_id    = s.region_id
           AND o.disease_code = s.disease_code
           AND o.week_start   = w.week_start
),
floors (disease_code, floor_cases) AS (
    -- Minimum weekly cases before a threshold breach may flag. Rare/severe
    -- immediately-notifiable diseases keep a low floor.
    VALUES ('MAL', 30), ('TB', 20), ('MEN', 10), ('TYPH', 10), ('MEA', 10),
           ('CHOL', 5), ('DENG', 10), ('RELF', 10), ('NNT', 3), ('YF', 3)
),
baselined AS (
    SELECT
        w.*,
        COUNT(*)        OVER base8 AS prior_weeks,
        AVG(new_cases)  OVER base8 AS base_mean,
        STDDEV_SAMP(new_cases) OVER base8 AS base_sd
    FROM weekly w
    WINDOW base8 AS (
        -- 8 weeks ending 3 weeks before the tested week (2-week guard band)
        PARTITION BY region_id, disease_code
        ORDER BY week_start
        ROWS BETWEEN 10 PRECEDING AND 3 PRECEDING
    )
),
flagged AS (
    SELECT
        b.*,
        ROUND(GREATEST(b.base_mean + 2 * COALESCE(b.base_sd, 0),
                       f.floor_cases)::numeric, 1) AS threshold
    FROM baselined b
    JOIN floors f USING (disease_code)
    WHERE b.prior_weeks >= 8
      AND b.new_cases > GREATEST(b.base_mean + 2 * COALESCE(b.base_sd, 0),
                                 f.floor_cases)
),
islands AS (
    -- Consecutive flagged weeks share one group key.
    SELECT
        f.*,
        f.week_start
          - (ROW_NUMBER() OVER (PARTITION BY region_id, disease_code
                                ORDER BY week_start) * 7)::int AS episode_key
    FROM flagged f
),
episodes AS (
    SELECT
        region_id,
        disease_code,
        MAX(disease_label)             AS disease_label,
        MIN(week_start)                AS declared_date,
        MIN(iso_week)                  AS declared_week,
        MAX(week_start)                AS last_flagged_date,
        MAX(iso_week)                  AS last_flagged_week,
        COUNT(*)                       AS weeks_active,
        SUM(new_cases)                 AS cases_total,
        SUM(deaths)                    AS deaths_total,
        MAX(new_cases)                 AS peak_week_cases,
        ROUND(AVG(threshold), 1)       AS avg_threshold
    FROM islands
    GROUP BY region_id, disease_code, episode_key
),
statused AS (
    SELECT
        e.*,
        CASE WHEN e.last_flagged_date >= ref.anchor_week_start - 14
             THEN 'active' ELSE 'contained' END AS status,
        ref.reference_period_end,
        ref.anchor_week_start,
        ref.partial_week_start
    FROM episodes e
    CROSS JOIN ref
)
SELECT
    s.region_id || '-' || s.disease_code || '-' ||
      TO_CHAR(s.declared_date, 'IYYY"W"IW')        AS outbreak_id,
    s.region_id,
    s.disease_code,
    s.disease_label,
    s.declared_week,
    s.declared_date,
    s.last_flagged_week,
    s.last_flagged_date,
    s.weeks_active,
    s.cases_total,
    s.deaths_total,
    ROUND(100.0 * s.deaths_total / NULLIF(s.cases_total, 0), 2) AS cfr_pct,
    s.peak_week_cases,
    s.avg_threshold,
    s.status,
    (s.last_flagged_date + 7 - s.declared_date)    AS duration_days,
    lw.new_cases                                   AS last_week_cases,
    CASE WHEN s.status = 'active' THEN COALESCE(aw.new_cases, 0) END AS anchor_week_cases,
    CASE WHEN s.status = 'active' AND s.partial_week_start IS NOT NULL
         THEN COALESCE(pw.new_cases, 0) END        AS partial_week_cases,
    s.anchor_week_start,
    s.partial_week_start,
    s.reference_period_end
FROM statused s
LEFT JOIN observed lw
       ON lw.region_id = s.region_id AND lw.disease_code = s.disease_code
      AND lw.week_start = s.last_flagged_date
LEFT JOIN observed aw
       ON aw.region_id = s.region_id AND aw.disease_code = s.disease_code
      AND aw.week_start = s.anchor_week_start
LEFT JOIN observed pw
       ON pw.region_id = s.region_id AND pw.disease_code = s.disease_code
      AND pw.week_start = s.partial_week_start
ORDER BY s.declared_date DESC, s.cases_total DESC
