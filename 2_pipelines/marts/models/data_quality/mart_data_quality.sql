/*
    mart_data_quality — source × period × geography × quality-dimension.

    One row per (source, period, region/woreda) carrying up to three
    quality dimensions, unioned across ALL SIX ingested sources so the
    Admin → Quality & lineage "Source pulse" covers the whole pipeline:

      • completeness — did the expected records / reports arrive?
      • timeliness   — did they arrive within the reporting deadline?
                       (left NULL where no deadline contract exists yet)
      • validity     — did values pass basic sanity (non-negative, in
                       range, recognised code / identifier)?

    Vault convention (why the FROMs below look mixed): hubs + links are read
    from nhdw_vault_raw (business keys + fact edges), but every SATELLITE
    attribute is read from its business-vault v_*_current view. Raw sats are
    insert-only — a changed record lands as a NEW row for the same hash key —
    so joining the raw sat would SUM/COUNT the same event once per historical
    version. The v_*_current views (SELECT DISTINCT ON (hk) … latest) expose
    the same columns as their raw sat, so only the FROM changes, not the SELECT.

    Per-source derivation (real data only — no fabrication; a dimension
    is NULL where the source carries no honest signal for it yet):

      DHIS2         mart_hmis_indicator_coverage — facilities reporting
                    vs expected  → completeness.
      HCMIS         stock events (raw link + business-vault current sat) —
                    item coverage → completeness; SOH ≥ 0 → validity.
      mBrana        USSD stock logs (raw link + business-vault current sat)
                    — facilities logging vs the registered USSD facility
                    base → completeness; quantity ≥ 0 → validity.
      EthioEMR      encounters (raw hub + business-vault current sat) —
                    facility-reference presence → completeness; recognised
                    FHIR status → validity.
      MFR           organizations (raw hub + business-vault current sat) —
                    share mapped to a national FAC-id → completeness;
                    non-empty name → validity.
      eLMIS-hist    historical R&R requisitions (raw link + business-vault
                    current sats) — MEASURED timeliness: submission time vs
                    the period's governed deadline; workflow reached a
                    submitted state → validity. completeness stays NULL (the
                    expected-report schedule is current-state only).
      IDSR          mart_idsr_reporting_woreda_week: weekly reports received
                    (complete data set registrations) against the woredas
                    assigned to the IDSR_WEEKLY dataSet give completeness;
                    reports_received counts reports, the confirmed case count
                    is in cases_reported. timeliness stays NULL (a registration
                    carries the time DHIS2 received it, not a submission time;
                    no deadline row exists for IDSR in reporting_deadlines).

    cases_reported is the case volume, IDSR only (NULL for every other
    source). It used to sit in reports_received for IDSR; it has its own
    column so reports_received always counts reports.

    This row used to be labelled 'EWARS/Climate'. It never held climate data
    or EWARS output, only IDSR case counts, so it now says IDSR. Climate is a
    separate directly-ingested source (hub_climate_week) with no row in this
    mart yet; the 'Climate' deadline in reporting_deadlines is kept for it.

    Source labels are clean, human-facing names (the raw '!'-prefixed
    record_source convention stays in the vault, not here).

    Consumed by:
      • Admin → Quality & lineage (source pulse, dimension scorecard)
      • Internal BI → Service Performance §3 outliers / compliance
      • Public dashboard → header completeness ticker
*/
WITH dhis2 AS (
    SELECT
        'DHIS2'::text                           AS source,
        month_id                                AS period_id,
        region_id,
        woreda_uid,
        AVG(coverage_pct)                       AS completeness_pct,
        NULL::numeric                           AS timeliness_pct,
        NULL::numeric                           AS validity_pct,
        SUM(facilities_reporting)::bigint       AS reports_received,
        SUM(facilities_expected)::bigint        AS reports_expected,
        NULL::bigint                            AS cases_reported
    FROM {{ ref('mart_hmis_indicator_coverage') }}
    GROUP BY 1,2,3,4
),
hcmis AS (
    -- completeness = ITEM CATALOGUE COVERAGE: distinct items with ≥1 stock
    -- event this month over the registered item base (hub_hcmis_item).
    -- Numerator ⊆ denominator ⇒ bounded [0,100]. (The previous
    -- items÷environments ratio compared two unrelated cardinalities and
    -- produced 178.9% — caught by the dbt expression_is_true test.)
    SELECT
        'HCMIS'::text                           AS source,
        TO_CHAR(d.full_date::date,'YYYY-MM')     AS period_id,
        NULL::text                              AS region_id,
        NULL::text                              AS woreda_uid,
        100.0 * COUNT(DISTINCT lnk.hk_hcmis_item)::numeric
              / GREATEST((SELECT COUNT(*) FROM {{ source('nhdw_vault_raw', 'hub_hcmis_item') }}), 1) AS completeness_pct,
        NULL::numeric                           AS timeliness_pct,
        100.0 * COUNT(*) FILTER (WHERE sat.soh ~ '^-?[0-9]+([.][0-9]+)?$' AND sat.soh::numeric >= 0)::numeric
              / GREATEST(COUNT(*), 1)           AS validity_pct,
        COUNT(*)::bigint                        AS reports_received,
        -- expected stays NULL: received counts stock EVENTS; the item
        -- catalogue is a different unit (it only bounds completeness_pct).
        NULL::bigint                            AS reports_expected,
        NULL::bigint                            AS cases_reported
    FROM {{ source('nhdw_vault_raw', 'lnk_hcmis_stock_event') }} lnk
    JOIN {{ source('nhdw_vault_business', 'v_sat_hcmis_stock_event_current') }} sat USING (hk_hcmis_stock_event)
    JOIN {{ source('nhdw_vault_business', 'v_sat_hcmis_date_current') }} d USING (hk_hcmis_date)
    GROUP BY 1,2
),
mbrana AS (
    -- USSD stock-on-hand logs. completeness = share of the registered USSD
    -- facility base that logged ≥1 event this period; validity = quantity ≥ 0.
    SELECT
        'mBrana'::text                          AS source,
        SUBSTRING(sat.date::text FROM 1 FOR 7)   AS period_id,      -- 'YYYY-MM'
        NULL::text                              AS region_id,
        NULL::text                              AS woreda_uid,
        100.0 * COUNT(DISTINCT lnk.hk_mbrana_ussd_facility)::numeric
              / GREATEST((SELECT COUNT(*)
                            FROM {{ source('nhdw_vault_raw', 'hub_mbrana_ussd_facility') }}), 1)
                                                AS completeness_pct,
        NULL::numeric                           AS timeliness_pct,
        100.0 * COUNT(*) FILTER (WHERE sat.quantity ~ '^-?[0-9]+([.][0-9]+)?$' AND sat.quantity::numeric >= 0)::numeric
              / GREATEST(COUNT(*), 1)           AS validity_pct,
        COUNT(*)::bigint                        AS reports_received,
        NULL::bigint                            AS reports_expected,
        NULL::bigint                            AS cases_reported
    FROM {{ source('nhdw_vault_raw', 'lnk_mbrana_stock_event') }} lnk
    JOIN {{ source('nhdw_vault_business', 'v_sat_mbrana_stock_event_current') }} sat USING (hk_mbrana_stock_event)
    WHERE sat.date::text ~ '^[0-9]{4}-[0-9]{2}'
    GROUP BY 1,2
),
ethioemr AS (
    -- FHIR encounters. completeness = share carrying a service-provider
    -- (facility) reference; validity = a recognised FHIR encounter status.
    SELECT
        'EthioEMR'::text                        AS source,
        TO_CHAR(enc.period_start::timestamp, 'YYYY-MM') AS period_id,
        SUBSTRING(enc.service_provider_reference FROM 'FAC-([A-Z]{2})-') AS region_id,
        NULL::text                              AS woreda_uid,
        100.0 * COUNT(*) FILTER (WHERE enc.service_provider_reference IS NOT NULL)::numeric
              / GREATEST(COUNT(*), 1)           AS completeness_pct,
        NULL::numeric                           AS timeliness_pct,
        100.0 * COUNT(*) FILTER (WHERE enc.status IN
                 ('planned','arrived','triaged','in-progress','onleave',
                  'finished','cancelled','entered-in-error','unknown'))::numeric
              / GREATEST(COUNT(*), 1)           AS validity_pct,
        COUNT(*)::bigint                        AS reports_received,
        NULL::bigint                            AS reports_expected,
        NULL::bigint                            AS cases_reported
    FROM (
        SELECT sat.period_start, sat.service_provider_reference, sat.status
        FROM {{ source('nhdw_vault_raw', 'hub_ethioemr_encounter') }} h
        JOIN {{ source('nhdw_vault_business', 'v_sat_ethioemr_encounter_current') }} sat
            USING (hk_ethioemr_encounter)
        WHERE sat.period_start IS NOT NULL
    ) enc
    GROUP BY 1,2,3
),
mfr AS (
    -- Facility registry (Phase-1 seed carries Organizations). completeness =
    -- share mapped to a national FAC-id; validity = a non-empty name.
    SELECT
        'MFR'::text                             AS source,
        NULL::text                              AS period_id,      -- reference data, point-in-time
        SUBSTRING(o.identifier FROM 'FAC-([A-Z]{2})-') AS region_id,
        NULL::text                              AS woreda_uid,
        100.0 * COUNT(*) FILTER (WHERE o.identifier ~ 'FAC-[A-Z]{2}-')::numeric
              / GREATEST(COUNT(*), 1)           AS completeness_pct,
        NULL::numeric                           AS timeliness_pct,
        100.0 * COUNT(*) FILTER (WHERE o.name IS NOT NULL AND o.name <> '')::numeric
              / GREATEST(COUNT(*), 1)           AS validity_pct,
        COUNT(*)::bigint                        AS reports_received,
        NULL::bigint                            AS reports_expected,
        NULL::bigint                            AS cases_reported
    FROM (
        SELECT sat.identifier::text AS identifier, sat.name
        FROM {{ source('nhdw_vault_raw', 'hub_mfr_organization') }} h
        JOIN {{ source('nhdw_vault_business', 'v_sat_mfr_organization_current') }} sat
            USING (hk_mfr_organization)
    ) o
    GROUP BY 1,3
),
idsr AS (
    -- Weekly notifiable-disease surveillance (IDSR, reported through DHIS2),
    -- one row per expected or reporting woreda x ISO week
    -- (mart_idsr_reporting_woreda_week). reports_received counts REPORTS: 1
    -- when the woreda's weekly report came in (a complete data set
    -- registration), 0 when it did not; reports_expected is 1 for a woreda
    -- assigned to the IDSR_WEEKLY dataSet. completeness_pct is 100 or 0 per
    -- woreda-week, so its average over a region-week is the region's
    -- completeness. A woreda that sent values without being assigned counts
    -- 0 of 0 (only assigned reports count). All three stay NULL while the
    -- assignment or the registrations are not wired. cases_reported carries the confirmed case
    -- count (used by the public small-cell rule), never reports_received.
    SELECT
        'IDSR'::text                            AS source,
        iso_week                                AS period_id,
        region_id                               AS region_id,
        woreda_uid                              AS woreda_uid,
        CASE WHEN is_expected AND is_received IS NOT NULL
             THEN CASE WHEN is_received THEN 100.0 ELSE 0.0 END END AS completeness_pct,
        NULL::numeric                           AS timeliness_pct,
        NULL::numeric                           AS validity_pct,
        CASE WHEN is_expected IS NOT NULL AND is_received IS NOT NULL
             THEN (CASE WHEN is_expected AND is_received THEN 1 ELSE 0 END)::bigint END AS reports_received,
        CASE WHEN is_expected IS NOT NULL AND is_received IS NOT NULL
             THEN (CASE WHEN is_expected THEN 1 ELSE 0 END)::bigint END AS reports_expected,
        cases_reported::bigint                  AS cases_reported
    FROM {{ ref('mart_idsr_reporting_woreda_week') }}
    WHERE is_expected OR case_values_reported > 0 OR cases_reported > 0
),
elmis AS (
    -- The ONE source with MEASURED timeliness. Every other source here lands
    -- as a bulk snapshot (a single load_ts instant), so a "% on time" built
    -- from its load stamp would measure the loader, not the reporter — which
    -- is why the rest stay NULL. eLMIS carries a real per-requisition
    -- submission time, so its number is observed.
    --
    -- Read from mart_elmis_hist_timeliness rather than recomputed: that model
    -- is the warehouse's definition of eLMIS on-time (its 79.8%/9-day-median
    -- baseline is a documented regression anchor), and a second computation
    -- here would be a second definition waiting to drift. This only rolls its
    -- month x programme grain up to the source x period grain of this mart.
    --
    -- completeness_pct and validity_pct stay NULL deliberately: the
    -- expected-report contract is the facility x programme reporting
    -- schedule, and the only copy of it is a CURRENT-state table with no
    -- validity dates — applying today's group membership to a 2017 period
    -- would invent an expectation rather than measure one.
    SELECT
        'eLMIS-hist'::text                      AS source,
        month_id                                AS period_id,
        NULL::text                              AS region_id,
        NULL::text                              AS woreda_uid,
        NULL::numeric                           AS completeness_pct,
        100.0 * SUM(on_time_requisitions)::numeric
              / GREATEST(SUM(requisitions), 1)  AS timeliness_pct,
        NULL::numeric                           AS validity_pct,
        SUM(requisitions)::bigint               AS reports_received,
        NULL::bigint                            AS reports_expected,
        NULL::bigint                            AS cases_reported
    FROM {{ ref('mart_elmis_hist_timeliness') }}
    GROUP BY 1,2
),
unioned AS (
    SELECT * FROM dhis2
    UNION ALL SELECT * FROM hcmis
    UNION ALL SELECT * FROM mbrana
    UNION ALL SELECT * FROM ethioemr
    UNION ALL SELECT * FROM mfr
    UNION ALL SELECT * FROM idsr
    UNION ALL SELECT * FROM elmis
)

-- Timeliness wiring: each source's reporting deadline comes from the governed
-- reporting_deadlines seed. timeliness_pct is REAL wherever a source carries
-- per-report arrival timestamps, and NULL where it does not — computing "% on
-- time" from a bulk load stamp would measure the loader, not the reporter.
-- Today that means eLMIS is measured (real per-requisition submission times)
-- and the other six stay NULL until their synthesizers stamp arrival per
-- report. Live ingest-freshness is monitored separately: the DQ detector
-- raises stale_ingest incidents against the dq_threshold SLAs.
SELECT
    u.*,
    dl.cadence              AS deadline_cadence,
    dl.deadline_offset_days AS deadline_offset_days,
    dl.grace_hours          AS deadline_grace_hours
FROM unioned u
LEFT JOIN {{ ref('reporting_deadlines') }} dl
       ON dl.source_key = u.source
