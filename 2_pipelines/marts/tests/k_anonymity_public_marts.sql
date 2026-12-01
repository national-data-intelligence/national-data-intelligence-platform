-- K-anonymity contract: every group in a `bi_public.*` mart must
-- represent at least 5 facilities. Public marts enforce this in their
-- SQL via `HAVING ... >= 5`; this test catches regressions where a
-- future model forgets the gate.
--
-- Returns rows when the test FAILS (any group with n < 5 published).

SELECT 'bi_facility_distribution_public' AS mart, region_name AS group_key, n_facilities
FROM {{ ref('bi_facility_distribution_public') }}
WHERE n_facilities < 5

UNION ALL

SELECT 'mart_supply_stockout_public' AS mart, region_name AS group_key, n_facilities
FROM {{ ref('mart_supply_stockout_public') }}
WHERE n_facilities < 5

UNION ALL

SELECT 'mart_public_summary' AS mart, region_id AS group_key, facilities_reporting AS n_facilities
FROM {{ ref('mart_public_summary') }}
WHERE facilities_reporting < 5

UNION ALL

SELECT 'mart_public_indicator_kpis' AS mart, region_id AS group_key, facilities_reporting AS n_facilities
FROM {{ ref('mart_public_indicator_kpis') }}
WHERE facilities_reporting < 5

UNION ALL

-- Data-quality scorecard: the gate is the source's own count (cases for IDSR,
-- reports or records for the other sources). Recomputed from the internal
-- mart, because the public cell does not carry the IDSR case count.
SELECT 'mart_public_data_quality' AS mart,
       p.source || ' ' || p.period_id || ' ' || COALESCE(p.region_id, '-') AS group_key,
       g.gate_count AS n_facilities
FROM {{ ref('mart_public_data_quality') }} p
JOIN (
    SELECT source, period_id, region_id,
           SUM(CASE WHEN source = 'IDSR' THEN cases_reported ELSE reports_received END) AS gate_count
    FROM {{ ref('mart_data_quality') }}
    WHERE period_id IS NOT NULL
    GROUP BY 1, 2, 3
) g
  ON g.source = p.source
 AND g.period_id = p.period_id
 AND g.region_id IS NOT DISTINCT FROM p.region_id
WHERE g.gate_count < 5
