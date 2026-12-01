/*
    DHIS2 complete data set registrations: one row per received report
    (dataSet x period x org unit x attribute option combo). With the dataSet
    assignment (stg_dhis2__data_sets__organisation_units) it gives received
    against expected reports, and it separates a report that came in with
    zero cases from one that never came in.

    Source: nhdw_staging.raw_dhis2__complete_data_set_registrations, written
    by the data-value-sets ingest job as a full snapshot on every run. Only
    the latest load counts (a stale load left in the lake must not bring back
    a withdrawn registration); within it, the latest last_updated wins.

    completion_date is the time DHIS2 recorded for the registration. For the
    synthetic IDSR data it is the time the generator pushed the registration,
    not a submission time, so it does not measure timeliness.
    `completed` is kept as delivered (a registration can be held with
    completed = false); consumers decide what counts as received.

    Materialisation: view, like every stg_ model.
*/
{{ config(materialized='view') }}

WITH src AS (
    SELECT
        data_set,
        period,
        org_unit,
        attribute_option_combo,
        completion_date,
        stored_by,
        completed,
        last_updated,
        last_updated_by,
        _dlt_load_id
    FROM {{ source('raw', 'dhis2__complete_data_set_registrations') }}
),
latest_load AS (
    SELECT max(_dlt_load_id) AS load_id FROM src
),
hashed AS (
    SELECT *, {{ source_record_hash(['data_set','period','org_unit','attribute_option_combo','completion_date','stored_by','completed','last_updated','last_updated_by']) }} AS source_record_hash
    FROM src
    WHERE _dlt_load_id IN (SELECT load_id FROM latest_load)
),
deduped AS (
    SELECT
        *,
        row_number() OVER (
            PARTITION BY data_set, period, org_unit, attribute_option_combo
            ORDER BY last_updated DESC NULLS LAST, source_record_hash
        ) AS rn
    FROM hashed
)
SELECT
    data_set,
    period,
    org_unit,
    attribute_option_combo,
    completion_date,
    stored_by,
    completed,
    last_updated,
    last_updated_by,
    now64() AS load_ts,
    source_record_hash
FROM deduped
WHERE rn = 1
