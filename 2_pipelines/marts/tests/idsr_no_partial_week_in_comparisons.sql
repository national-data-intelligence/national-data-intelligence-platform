-- No partial week in a complete-week comparison. The partial week (ends after
-- the reference period end) is kept in mart_idsr_disease_weekly and flagged,
-- but the episode list, the 4-week windows of the outbreak response and
-- priority concern marts, and the climate correlation all stop at the anchor
-- week. Recomputes the windows from the weekly mart and returns any row that
-- disagrees.
WITH r AS (SELECT * FROM {{ ref('mart_idsr_reference_week') }}),
wk AS (
    SELECT w.region_id, w.disease_code,
           SUM(w.new_cases) FILTER (WHERE w.week_start BETWEEN r.window_4w_start AND r.anchor_week_start) AS c4,
           SUM(w.new_cases) FILTER (WHERE w.week_start BETWEEN r.window_prior_4w_start AND r.window_prior_4w_end) AS p4
    FROM {{ ref('mart_idsr_disease_weekly') }} w CROSS JOIN r
    WHERE NOT w.is_partial_week
    GROUP BY 1, 2
)
SELECT 'partial week flagged before the anchor' AS failure, w.region_id, w.disease_code, w.week_start::text AS detail
FROM {{ ref('mart_idsr_disease_weekly') }} w CROSS JOIN r
WHERE w.is_partial_week AND w.week_start <= r.anchor_week_start
UNION ALL
SELECT 'complete week flagged partial or vice versa', w.region_id, w.disease_code, w.week_start::text
FROM {{ ref('mart_idsr_disease_weekly') }} w CROSS JOIN r
WHERE (w.week_start > r.anchor_week_start) <> w.is_partial_week
UNION ALL
SELECT 'episode flagged after the anchor week', o.region_id, o.disease_code, o.last_flagged_date::text
FROM {{ ref('mart_idsr_outbreaks') }} o CROSS JOIN r
WHERE o.last_flagged_date > r.anchor_week_start
UNION ALL
SELECT 'priority concern 4-week window differs from complete weeks', p.region_id, p.disease_code,
       p.cases_4w::text || ' vs ' || COALESCE(wk.c4, 0)::text
FROM {{ ref('mart_priority_concern') }} p
LEFT JOIN wk USING (region_id, disease_code)
WHERE p.cases_4w <> COALESCE(wk.c4, 0) OR p.cases_prior_4w <> COALESCE(wk.p4, 0)
UNION ALL
SELECT 'priority concern not anchored on the anchor week', p.region_id, p.disease_code, p.as_of_week::text
FROM {{ ref('mart_priority_concern') }} p CROSS JOIN r
WHERE p.as_of_week <> r.anchor_week_start
UNION ALL
SELECT 'climate correlation uses a week after the anchor', c.region_id, c.disease_code, c.analysis_end::text
FROM {{ ref('mart_idsr_climate_correlation') }} c CROSS JOIN r
WHERE c.analysis_end > r.anchor_week_start
