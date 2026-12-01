/*
    mart_idsr_reference_week: ONE row that defines the reference period end and
    the weeks every weekly disease summary is anchored on. Every disease mart
    (and the gateway) reads the anchor from here, so it is defined once.

    reference_period_end
        The last day of the latest month in the monthly HMIS feed
        (mart_hmis_indicator_coverage). The monthly sources (HMIS service data,
        HCMIS stock) end with that month, so it is the end of the period the
        dashboards report on. Fallback when the HMIS feed is empty: the last
        day of the last calendar month the weekly IDSR periods fully cover.

    anchor week (the last complete week)
        The latest ISO week (Monday to Sunday) that ends on or before
        reference_period_end and is present in the weekly IDSR feed. Disease
        summaries, comparisons, rankings, episode status and four-week totals
        use this week and the complete weeks before it.

    partial week
        The ISO week that starts on or before reference_period_end but ends
        after it (for a period ending on a Tuesday: two of its seven days are
        inside the period). Its data is kept in the weekly marts and flagged
        (is_partial_week); it never enters a complete-week comparison. NULL
        when the period ends on a Sunday or the feed has no such week.

    Four-week windows: current = the anchor week and the 3 weeks before it
    (window_4w_start to anchor_week_end); previous = the 4 weeks before that.
*/
WITH hmis AS (
    SELECT (TO_DATE(MAX(month_id) || '-01', 'YYYY-MM-DD')
            + INTERVAL '1 month' - INTERVAL '1 day')::date AS end_from_hmis
    FROM {{ ref('mart_hmis_indicator_coverage') }}
),
idsr AS (
    -- Weekly DHIS2 periods are IDSR only (HMIS is monthly). Read from the
    -- period decoder, not from mart_idsr_disease_weekly, which reads this model.
    SELECT MAX(start_date)::date AS feed_last_week_start,
           (DATE_TRUNC('month', MAX(start_date) + INTERVAL '7 days')
            - INTERVAL '1 day')::date AS end_from_idsr
    FROM {{ source('nhdw_vault_business', 'sat_dhis2_period_resolved') }}
    WHERE period_type = 'weekly'
),
ref_end AS (
    SELECT COALESCE(h.end_from_hmis, i.end_from_idsr) AS reference_period_end,
           CASE WHEN h.end_from_hmis IS NOT NULL
                THEN 'HMIS monthly feed: last day of the latest reported month'
                ELSE 'IDSR weekly feed: last day of the last full calendar month covered'
           END AS reference_end_source,
           i.feed_last_week_start
    FROM hmis h CROSS JOIN idsr i
),
anchored AS (
    SELECT r.*,
           -- Monday of the week that ends on or before the period end, capped
           -- at the feed's last week (a feed that stops early anchors on its own
           -- last week).
           LEAST((DATE_TRUNC('week', r.reference_period_end + 1) - INTERVAL '7 days')::date,
                 r.feed_last_week_start) AS anchor_week_start,
           CASE WHEN EXTRACT(ISODOW FROM r.reference_period_end) <> 7
                 AND r.feed_last_week_start >= DATE_TRUNC('week', r.reference_period_end)::date
                THEN DATE_TRUNC('week', r.reference_period_end)::date
           END AS partial_week_start
    FROM ref_end r
)
SELECT
    reference_period_end,
    reference_end_source,
    anchor_week_start,
    (anchor_week_start + 6)                         AS anchor_week_end,
    TO_CHAR(anchor_week_start, 'IYYY-"W"IW')        AS anchor_iso_week,
    (anchor_week_start - 21)                        AS window_4w_start,
    (anchor_week_start - 49)                        AS window_prior_4w_start,
    (anchor_week_start - 22)                        AS window_prior_4w_end,
    partial_week_start,
    (partial_week_start + 6)                        AS partial_week_end,
    TO_CHAR(partial_week_start, 'IYYY-"W"IW')       AS partial_iso_week,
    (reference_period_end - partial_week_start + 1) AS partial_week_days_in_period,
    feed_last_week_start
FROM anchored
