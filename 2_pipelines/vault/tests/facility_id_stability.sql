-- No previously resolved facility id changes. Every source identifier that
-- has ever been attached to a facility-id master (conformed_bk FAC-...) in the
-- insert-only identifier link must still resolve to that same master, unless
-- a steward decision now places it. A record that moves from a name-keyed
-- master to its facility id (the HCMIS repair of December 2026) is allowed:
-- it had no facility-id master before. A row returned here is an identifier
-- whose facility-id master changed or was lost.
-- Severity warn: a singular test over the resolution view must never stop the
-- conformed layer from loading; the vault log shows any row it returns.
{{ config(severity='warn') }}

WITH hist AS (
    SELECT DISTINCT l.identifier_namespace, l.identifier_value, h.conformed_bk
    FROM {{ ref('lnk_facility_identifier') }} l
    JOIN {{ ref('hub_facility_conformed') }} h USING (hk_facility_conformed)
    WHERE l.identifier_namespace <> 'NHDW.facility_id'
      AND h.conformed_bk LIKE 'FAC-%'
),
r AS (
    SELECT * FROM {{ ref('v_facility_resolution') }}
),
cur AS (
    SELECT 'DHIS2.uid' AS identifier_namespace, d.id AS identifier_value, r.conformed_bk, r.match_strategy
    FROM r JOIN {{ ref('hub_dhis2_org_unit') }} d ON d.hk_dhis2_org_unit = r.hk_source_facility
    WHERE r.source_system = 'DHIS2'
    UNION ALL
    SELECT 'HCMIS.institution_id', h.institution_id::text, r.conformed_bk, r.match_strategy
    FROM r JOIN {{ ref('hub_hcmis_facility') }} h ON h.hk_hcmis_facility = r.hk_source_facility
    WHERE r.source_system = 'HCMIS'
    UNION ALL
    SELECT 'MBRANA.id', h.id::text, r.conformed_bk, r.match_strategy
    FROM r JOIN {{ ref('hub_mbrana_facility') }} h ON h.hk_mbrana_facility = r.hk_source_facility
    WHERE r.source_system = 'mBrana.dbo'
    UNION ALL
    SELECT 'MFR.fhir_id', h.fhir_id, r.conformed_bk, r.match_strategy
    FROM r JOIN {{ ref('hub_mfr_facility') }} h ON h.hk_mfr_facility = r.hk_source_facility
    WHERE r.source_system = 'MFR.location'
    UNION ALL
    SELECT 'MFR.fhir_id', h.fhir_id, r.conformed_bk, r.match_strategy
    FROM r JOIN {{ ref('hub_mfr_organization') }} h ON h.hk_mfr_organization = r.hk_source_facility
    WHERE r.source_system = 'MFR.organization'
),
steward AS (
    SELECT DISTINCT identifier_namespace, identifier_value
    FROM cur WHERE match_strategy = 'steward_decision'
)
SELECT h.identifier_namespace, h.identifier_value,
       h.conformed_bk AS facility_id_master_before,
       STRING_AGG(DISTINCT c.conformed_bk, ', ') AS masters_now
FROM hist h
LEFT JOIN cur c
       ON c.identifier_namespace = h.identifier_namespace
      AND c.identifier_value = h.identifier_value
WHERE NOT EXISTS (SELECT 1 FROM steward s
                  WHERE s.identifier_namespace = h.identifier_namespace
                    AND s.identifier_value = h.identifier_value)
GROUP BY 1, 2, 3
HAVING COUNT(c.conformed_bk) = 0
    OR BOOL_OR(c.conformed_bk <> h.conformed_bk)
