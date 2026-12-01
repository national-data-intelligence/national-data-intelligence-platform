-- The anchor week is the last complete ISO week inside the reference period:
-- it ends on or before reference_period_end and the next week does not.
-- For the bg-malaria-2026 demo data (reference period ending 30 June 2026)
-- that is the week of 22 to 28 June 2026. Returns a row on failure.
WITH r AS (SELECT * FROM {{ ref('mart_idsr_reference_week') }})
SELECT 'anchor week ends after the reference period end' AS failure, r.anchor_week_start
FROM r WHERE r.anchor_week_end > r.reference_period_end
UNION ALL
SELECT 'a later complete week exists inside the reference period', r.anchor_week_start
FROM r WHERE r.anchor_week_start + 13 <= r.reference_period_end
         AND r.feed_last_week_start > r.anchor_week_start
UNION ALL
SELECT 'demo reference period ending 2026-06-30 must anchor on 2026-06-22', r.anchor_week_start
FROM r WHERE r.reference_period_end = DATE '2026-06-30'
         AND r.anchor_week_start <> DATE '2026-06-22'
UNION ALL
SELECT 'anchor week has no IDSR rows', r.anchor_week_start
FROM r WHERE NOT EXISTS (SELECT 1 FROM {{ ref('mart_idsr_disease_weekly') }} w
                         WHERE w.week_start = r.anchor_week_start)
