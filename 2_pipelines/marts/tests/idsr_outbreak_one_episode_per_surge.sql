-- One episode per continuous surge. The bg-malaria-2026 scenario
-- (0_external/sources/scenarios/bg-malaria-2026.json, idsr block) raises
-- malaria in one Benishangul-Gumuz woreda from ISO week 22 to week 27 of 2026;
-- the complete weeks of that surge inside the reference period are weeks 22 to
-- 26 (25 May to 28 June 2026). Region-grain episode detection must read them
-- as ONE episode that runs to the anchor week, not as several short ones.
-- Applies only when the scenario surge is in the data (BG malaria in week 22
-- above 50 cases); otherwise returns nothing. Returns a row on failure.
WITH r AS (SELECT * FROM {{ ref('mart_idsr_reference_week') }}),
scenario AS (
    SELECT 1 AS present
    FROM {{ ref('mart_idsr_disease_weekly') }}
    WHERE region_id = 'BG' AND disease_code = 'MAL' AND week_start = DATE '2026-05-25'
    HAVING SUM(new_cases) > 50
),
ep AS (
    SELECT o.*
    FROM {{ ref('mart_idsr_outbreaks') }} o CROSS JOIN r
    WHERE o.region_id = 'BG' AND o.disease_code = 'MAL'
      AND o.last_flagged_date >= DATE '2026-05-25'
      AND o.declared_date <= r.anchor_week_start
)
SELECT 'surge weeks are not one episode' AS failure, c.n::text AS detail
FROM (SELECT COUNT(*) AS n FROM ep) c
WHERE c.n <> 1 AND EXISTS (SELECT 1 FROM scenario)
UNION ALL
SELECT 'surge episode does not cover week 22 to the anchor week',
       ep.outbreak_id || ' ' || ep.declared_date::text || ' to ' || ep.last_flagged_date::text
FROM ep CROSS JOIN r CROSS JOIN scenario
WHERE ep.declared_date > DATE '2026-05-25' OR ep.last_flagged_date <> r.anchor_week_start
UNION ALL
SELECT 'surge episode is not active', ep.outbreak_id
FROM ep CROSS JOIN scenario
WHERE ep.status <> 'active'
