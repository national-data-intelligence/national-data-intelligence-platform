/*
    mart_source_health: one row per source feed with the three dates that must
    never be mixed up, and one status word from a written rule. Backs the
    Overview source strip.

    Sources: DHIS2 (HMIS monthly), IDSR (weekly, through DHIS2), HCMIS,
    EthioEMR, MFR, eLMIS-hist, Climate, mBrana.

    Fields
      data_period_start / data_period_end
          First and last business date the warehouse holds for the source (the
          period the data describes), never a load time. MFR is a registry
          snapshot with no business period: NULL, with data_period_note.
      last_loaded_at
          Lake manifests (_manifest.json completed_at) are S3 objects the
          warehouse cannot read, so this is the best ingestion record the
          warehouse holds: the newest load time on the source's raw vault
          records, i.e. the latest load that brought a new or changed record
          into the warehouse. last_loaded_basis says so. A load that found
          nothing new leaves no trace here (the vault inserts only on change).
          The gateway can show the manifest time instead when it reads the lake.
      landing_copied_at
          When the bridge last copied the source into nhdw_landing (the landing
          load_ts). Used only for the Not connected rule; it is a copy time, not
          a refresh date, and must not be shown as one.
      source_last_changed_at
          The newest change time the source itself stamped on the data the
          warehouse holds, where the source carries one (DHIS2 lastUpdated,
          FHIR meta.lastUpdated, eLMIS modified date). NULL with
          source_last_changed_note where the source reports none (HCMIS, MFR,
          Climate, mBrana). Never a load time.
      snapshot_date
          For a snapshot source with no business period (the MFR registry):
          the date of the copy the warehouse holds (its last load).

    Status, first rule that applies:
      1. Not loaded     the warehouse holds no rows for the source.
      2. Archive        the data period ends before the reference period starts
                        (a frozen historical archive, not a late feed).
      3. Not connected  the bridge's latest run did not copy the source into
                        landing (its landing copy is more than an hour older
                        than the newest landing copy of any source): no
                        lake-to-landing path, so the warehouse copy cannot be
                        refreshed from the source.
      4. Behind source  the source changed after the last load
                        (source_last_changed_at > last_loaded_at). From the
                        warehouse alone this cannot fire, because the change
                        time read here comes from the loaded data; it fires
                        when a source-side change time is supplied.
      5. Current        otherwise.
    No rule uses the wall clock or the age of the data: a feed whose period
    ends with the reference period (June 2026) is not unhealthy for that.

    Reference period: the months of the HMIS monthly feed, from its first month
    to mart_idsr_reference_week.reference_period_end (Jul 2023 to Jun 2026 on
    the demo data).
*/
{{ config(materialized='table') }}

WITH ref_period AS (
    SELECT TO_DATE(MIN(c.month_id) || '-01', 'YYYY-MM-DD') AS reference_period_start,
           MAX(rw.reference_period_end)                     AS reference_period_end
    FROM {{ ref('mart_hmis_indicator_coverage') }} c
    CROSS JOIN {{ ref('mart_idsr_reference_week') }} rw
),
de AS (
    SELECT hk_dhis2_data_element, (code LIKE 'IDSR-%') AS is_idsr
    FROM {{ source('nhdw_vault_business', 'v_sat_dhis2_data_element_current') }}
),
dhis2_loads AS (
    SELECT CASE WHEN de.is_idsr THEN 'IDSR' ELSE 'DHIS2' END AS source,
           COUNT(*)          AS rows_held,
           MAX(dv.load_ts)   AS last_loaded_at
    FROM {{ source('nhdw_vault_raw', 'lnk_dhis2_data_value') }} l
    JOIN {{ source('nhdw_vault_business', 'v_sat_dhis2_data_value_current') }} dv
        USING (hk_dhis2_data_value)
    JOIN de USING (hk_dhis2_data_element)
    GROUP BY 1
),
dhis2_landing AS (
    -- DHIS2 stamps lastUpdated on every value; the dataSet says HMIS or IDSR
    SELECT CASE WHEN ds.code = 'IDSR_WEEKLY' THEN 'IDSR' ELSE 'DHIS2' END AS source,
           MAX(v.last_updated) AS source_last_changed_at,
           MAX(v.load_ts)      AS landing_copied_at
    FROM {{ source('nhdw_landing', 'stg_dhis2__data_value_sets') }} v
    LEFT JOIN {{ source('nhdw_landing', 'stg_dhis2__data_sets') }} ds ON ds.id = v.data_set
    GROUP BY 1
),
per_source AS (
    -- DHIS2 (HMIS monthly)
    SELECT 'DHIS2'::text AS source,
           (SELECT TO_DATE(MIN(month_id) || '-01', 'YYYY-MM-DD') FROM {{ ref('mart_hmis_indicator_coverage') }}) AS data_period_start,
           (SELECT (TO_DATE(MAX(month_id) || '-01', 'YYYY-MM-DD') + INTERVAL '1 month' - INTERVAL '1 day')::date
              FROM {{ ref('mart_hmis_indicator_coverage') }})                    AS data_period_end,
           'HMIS monthly periods with reported values'::text                    AS data_period_note,
           (SELECT rows_held FROM dhis2_loads WHERE source = 'DHIS2')            AS rows_held,
           (SELECT last_loaded_at FROM dhis2_loads WHERE source = 'DHIS2')       AS last_loaded_at,
           (SELECT landing_copied_at FROM dhis2_landing WHERE source = 'DHIS2') AS landing_copied_at,
           (SELECT source_last_changed_at FROM dhis2_landing WHERE source = 'DHIS2') AS source_last_changed_at,
           'Newest DHIS2 lastUpdated on the HMIS data values held'::text         AS source_last_changed_note

    UNION ALL
    -- IDSR (weekly, through DHIS2)
    SELECT 'IDSR',
           (SELECT MIN(week_start) FROM {{ ref('mart_idsr_reporting_woreda_week') }}),
           (SELECT MAX(week_end)   FROM {{ ref('mart_idsr_reporting_woreda_week') }}),
           'IDSR weekly periods (ISO weeks, Monday to Sunday); the last week may run past the reference period end',
           (SELECT rows_held FROM dhis2_loads WHERE source = 'IDSR'),
           (SELECT last_loaded_at FROM dhis2_loads WHERE source = 'IDSR'),
           (SELECT landing_copied_at FROM dhis2_landing WHERE source = 'IDSR'),
           (SELECT source_last_changed_at FROM dhis2_landing WHERE source = 'IDSR'),
           'Newest DHIS2 lastUpdated on the IDSR data values held'

    UNION ALL
    -- HCMIS (month-end stock snapshots)
    SELECT 'HCMIS',
           (SELECT MIN(stock_date) FROM {{ ref('mart_supply_stockout_days') }}),
           (SELECT MAX(stock_date) FROM {{ ref('mart_supply_stockout_days') }}),
           'Month-end stock snapshot dates',
           (SELECT COUNT(*) FROM {{ source('nhdw_vault_business', 'v_sat_hcmis_stock_event_current') }}),
           (SELECT MAX(load_ts) FROM {{ source('nhdw_vault_business', 'v_sat_hcmis_stock_event_current') }}),
           (SELECT MAX(load_ts) FROM {{ source('nhdw_landing', 'stg_hcmiswdm__fact_dailyrecord') }}),
           NULL::timestamptz,
           'Not reported: HCMIS stamps no change time on stock records, and its synthesis marker is not ingested'

    UNION ALL
    -- EthioEMR (FHIR encounters)
    SELECT 'EthioEMR',
           (SELECT MIN(period_start::timestamptz)::date FROM {{ source('nhdw_vault_business', 'v_sat_ethioemr_encounter_current') }}),
           (SELECT MAX(period_start::timestamptz)::date FROM {{ source('nhdw_vault_business', 'v_sat_ethioemr_encounter_current') }}),
           'Encounter start dates',
           (SELECT COUNT(*) FROM {{ source('nhdw_vault_business', 'v_sat_ethioemr_encounter_current') }}),
           (SELECT MAX(load_ts) FROM {{ source('nhdw_vault_business', 'v_sat_ethioemr_encounter_current') }}),
           (SELECT MAX(load_ts) FROM {{ source('nhdw_landing', 'stg_ethioemr__encounter') }}),
           (SELECT MAX(meta_last_updated::timestamptz) FROM {{ source('nhdw_vault_business', 'v_sat_ethioemr_encounter_current') }}),
           'Newest FHIR meta.lastUpdated on the encounters held'

    UNION ALL
    -- MFR (facility registry: a snapshot, no business period)
    SELECT 'MFR',
           NULL::date,
           NULL::date,
           'Registry snapshot: a list of organisations with no business period',
           (SELECT COUNT(*) FROM {{ source('nhdw_vault_business', 'v_sat_mfr_organization_current') }}),
           (SELECT MAX(load_ts) FROM {{ source('nhdw_vault_business', 'v_sat_mfr_organization_current') }}),
           (SELECT MAX(load_ts) FROM {{ source('nhdw_landing', 'stg_mfr__organizations') }}),
           NULL::timestamptz,
           'Not reported: the registry records carry no change time in the warehouse'

    UNION ALL
    -- eLMIS-hist (historical requisitions, reporting periods)
    SELECT 'eLMIS-hist',
           (SELECT MIN(p.period_start::timestamptz)::date
              FROM {{ source('nhdw_vault_raw', 'lnk_elmis_hist_requisition') }} l
              JOIN {{ source('nhdw_vault_business', 'v_sat_elmis_hist_period_current') }} p USING (hk_elmis_hist_period)),
           (SELECT MAX(p.period_end::timestamptz)::date
              FROM {{ source('nhdw_vault_raw', 'lnk_elmis_hist_requisition') }} l
              JOIN {{ source('nhdw_vault_business', 'v_sat_elmis_hist_period_current') }} p USING (hk_elmis_hist_period)),
           'Reporting periods of the requisitions',
           (SELECT COUNT(*) FROM {{ source('nhdw_vault_business', 'v_sat_elmis_hist_requisition_current') }}),
           (SELECT MAX(load_ts) FROM {{ source('nhdw_vault_business', 'v_sat_elmis_hist_requisition_current') }}),
           (SELECT MAX(load_ts) FROM {{ source('nhdw_landing', 'stg_elmis_hist__history_requisition') }}),
           (SELECT MAX(modified_date::timestamptz) FROM {{ source('nhdw_vault_business', 'v_sat_elmis_hist_requisition_current') }}),
           'Newest requisition modified date held'

    UNION ALL
    -- Climate (weekly context series)
    SELECT 'Climate',
           (SELECT MIN(week_start::date) FROM {{ source('nhdw_vault_business', 'v_sat_climate_week_current') }}),
           (SELECT MAX(week_start::date) + 6 FROM {{ source('nhdw_vault_business', 'v_sat_climate_week_current') }}),
           'Climate weeks (Monday to Sunday)',
           (SELECT COUNT(*) FROM {{ source('nhdw_vault_business', 'v_sat_climate_week_current') }}),
           (SELECT MAX(load_ts) FROM {{ source('nhdw_vault_business', 'v_sat_climate_week_current') }}),
           (SELECT MAX(load_ts) FROM {{ source('nhdw_landing', 'stg_climate__weekly') }}),
           NULL::timestamptz,
           'Not reported: the climate series carries no change time'

    UNION ALL
    -- mBrana (USSD stock logs)
    SELECT 'mBrana',
           (SELECT MIN(date::date) FROM {{ source('nhdw_vault_business', 'v_sat_mbrana_stock_event_current') }}
             WHERE date::text ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}'),
           (SELECT MAX(date::date) FROM {{ source('nhdw_vault_business', 'v_sat_mbrana_stock_event_current') }}
             WHERE date::text ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}'),
           'USSD stock log dates',
           (SELECT COUNT(*) FROM {{ source('nhdw_vault_business', 'v_sat_mbrana_stock_event_current') }}),
           (SELECT MAX(load_ts) FROM {{ source('nhdw_vault_business', 'v_sat_mbrana_stock_event_current') }}),
           (SELECT MAX(load_ts) FROM {{ source('nhdw_landing', 'stg_mbrana__mflowussd_sohlogs') }}),
           NULL::timestamptz,
           'Not reported: the USSD logs carry no change time'
),
bridge AS (
    SELECT MAX(landing_copied_at) AS bridge_last_copied_at FROM per_source
),
statused AS (
    SELECT
        s.*,
        b.bridge_last_copied_at,
        r.reference_period_start,
        r.reference_period_end,
        CASE
            WHEN COALESCE(s.rows_held, 0) = 0
                THEN 'Not loaded'
            WHEN s.data_period_end < r.reference_period_start
                THEN 'Archive'
            WHEN s.landing_copied_at IS NULL
              OR s.landing_copied_at < b.bridge_last_copied_at - INTERVAL '1 hour'
                THEN 'Not connected'
            WHEN s.source_last_changed_at > s.last_loaded_at
                THEN 'Behind source'
            ELSE 'Current'
        END AS status
    FROM per_source s
    CROSS JOIN bridge b
    CROSS JOIN ref_period r
)
SELECT
    source,
    status,
    CASE status
        WHEN 'Not loaded'
            THEN 'The warehouse holds no rows for this source'
        WHEN 'Archive'
            THEN 'Data period ends before the reference period starts: a frozen historical archive'
        WHEN 'Not connected'
            THEN 'The latest bridge run did not copy this source into landing (no lake-to-landing path); the warehouse holds the copy loaded '
                 || TO_CHAR(last_loaded_at, 'DD Mon YYYY')
        WHEN 'Behind source'
            THEN 'The source changed after the last load'
        ELSE 'Loaded; no source change after the last load'
    END AS status_reason,
    data_period_start,
    data_period_end,
    data_period_note,
    rows_held,
    last_loaded_at,
    'Newest load time on the source''s raw vault records (the latest load that brought a new or changed record); lake manifests are not readable from the warehouse'::text
        AS last_loaded_basis,
    landing_copied_at,
    source_last_changed_at,
    source_last_changed_note,
    -- a snapshot source (no business period) is dated by the copy it holds
    CASE WHEN data_period_start IS NULL AND COALESCE(rows_held, 0) > 0
         THEN last_loaded_at::date END AS snapshot_date,
    reference_period_start,
    reference_period_end,
    bridge_last_copied_at
FROM statused
