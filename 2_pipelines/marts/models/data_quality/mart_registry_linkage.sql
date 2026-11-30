/*
    mart_registry_linkage — one row per MFR facility, with whether the same
    facility exists as a DHIS2 facility org unit.

    The Overview card "Registry linkage, MFR to DHIS2" needs the MFR facility
    list as its denominator. mart_facility_capacity is built from the DHIS2
    facility list, so it cannot answer the question (every row there has a
    DHIS2 org unit by construction). This model starts from the registry side.

    Identity comes from v_facility_resolution, the business-vault owner of
    cross-source facility identity (steward decision, then the shared FAC-id,
    then the normalised name). An MFR facility is linked when a DHIS2 record
    resolves to the same conformed facility. Only DHIS2 facility org units
    (code FAC-...) count: the region, zone and woreda org units resolve by
    name and must not link to a facility of the same name.

    Grain: one row per conformed facility that has at least one MFR
    Organization record. Two MFR records that a steward merged into one
    facility count once.

    Lives in data_quality (bi_quality) rather than facility_distribution: it
    is a master-data linkage measure read next to the other source-quality
    measures, not a facility attribute.

    Consumed by: Internal BI Overview, ov-trust-mapping.
*/
WITH res AS (
    SELECT conformed_bk, source_system, source_name, source_code
    FROM {{ source('nhdw_vault_business', 'v_facility_resolution') }}
),
mfr AS (
    SELECT
        conformed_bk,
        MIN(source_name) AS facility_name,
        COUNT(*)         AS mfr_records
    FROM res
    WHERE source_system = 'MFR.organization'
    GROUP BY conformed_bk
),
dhis2 AS (
    SELECT conformed_bk, MIN(source_code) AS dhis2_org_unit_code
    FROM res
    WHERE source_system = 'DHIS2'
      AND source_code LIKE 'FAC-%'
    GROUP BY conformed_bk
)
SELECT
    m.conformed_bk                                     AS facility_bk,
    m.facility_name,
    -- Region token of the FAC-id; NULL when the facility resolved by name.
    SUBSTRING(m.conformed_bk FROM '^FAC-([A-Z]{2})-')  AS region_id,
    m.mfr_records::int                                 AS mfr_records,
    d.dhis2_org_unit_code,
    (d.conformed_bk IS NOT NULL)                       AS dhis2_linked
FROM mfr m
LEFT JOIN dhis2 d ON d.conformed_bk = m.conformed_bk
