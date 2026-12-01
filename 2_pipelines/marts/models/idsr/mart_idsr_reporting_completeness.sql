/*
    mart_idsr_reporting_completeness: IDSR weekly reporting completeness per
    region x ISO week, from the expected list (the IDSR_WEEKLY dataSet
    assignment) and the reports received (complete data set registrations).
    Built from mart_idsr_reporting_woreda_week, whose header states the rules.

        expected_reports      woreda-weeks the region's assigned woredas owe
        received_reports      of those, woreda-weeks with a registration
        received_with_cases   received reports with at least one case
        received_zero_cases   received reports that recorded no case (explicit zero)
        not_received          expected_reports - received_reports (no submission)
        completeness_pct      100 x received_reports / expected_reports
                              (NULL while the assignment or the registrations
                              are not wired, or nothing was expected)

    A national figure is the sum of the region rows (expected and received add
    up; the percentage is recomputed from the sums, never averaged).
    is_anchor_week marks the last complete week (mart_idsr_reference_week);
    the partial week after the reference period end is kept and flagged
    (is_partial_week) so a headline can leave it out.
*/
WITH ww AS (
    SELECT * FROM {{ ref('mart_idsr_reporting_woreda_week') }}
)
SELECT
    region_id,
    iso_week,
    week_start,
    MAX(week_end)                                                    AS week_end,
    COUNT(*) FILTER (WHERE is_expected)                              AS expected_reports,
    CASE WHEN BOOL_OR(is_received IS NOT NULL)
         THEN COUNT(*) FILTER (WHERE is_expected AND is_received) END AS received_reports,
    CASE WHEN BOOL_OR(is_received IS NOT NULL)
         THEN COUNT(*) FILTER (WHERE is_expected AND report_status = 'received_with_cases') END AS received_with_cases,
    CASE WHEN BOOL_OR(is_received IS NOT NULL)
         THEN COUNT(*) FILTER (WHERE is_expected AND report_status = 'received_zero_cases') END AS received_zero_cases,
    CASE WHEN BOOL_OR(is_received IS NOT NULL)
         THEN COUNT(*) FILTER (WHERE is_expected AND report_status = 'not_received') END AS not_received,
    CASE WHEN BOOL_OR(is_received IS NOT NULL)
         THEN COUNT(*) FILTER (WHERE values_without_registration) END AS values_without_registration,
    CASE WHEN BOOL_OR(is_received IS NOT NULL)
         THEN COUNT(*) FILTER (WHERE is_received AND is_expected IS NOT TRUE) END AS received_not_expected,
    CASE WHEN BOOL_OR(is_received IS NOT NULL) AND COUNT(*) FILTER (WHERE is_expected) > 0
         THEN ROUND(100.0 * COUNT(*) FILTER (WHERE is_expected AND is_received)
                    / COUNT(*) FILTER (WHERE is_expected), 1) END   AS completeness_pct,
    SUM(cases_reported)::bigint                                      AS cases_reported,
    BOOL_OR(is_partial_week)                                         AS is_partial_week,
    BOOL_OR(is_anchor_week)                                          AS is_anchor_week,
    BOOL_OR(is_after_anchor)                                         AS is_after_anchor,
    MAX(anchor_week_start)                                           AS anchor_week_start,
    MAX(reference_period_end)                                        AS reference_period_end
FROM ww
GROUP BY region_id, iso_week, week_start
