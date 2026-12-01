/*
    DHIS2 dataSet org-unit assignment: the org units each dataSet expects a
    report from (HMIS_MONTHLY: every facility; IDSR_WEEKLY: the surveillance
    woredas). One row per (data_set_id, org_unit_id). It is the expected side
    of received against expected reports; the received side is
    stg_dhis2__complete_data_set_registrations.

    Source: the metadata ingest's dataSets `organisationUnits` list, which dlt
    lands as the child table data_sets__organisation_units (columns id,
    _dlt_parent_id, _dlt_list_idx, _dlt_id). The child rows carry no dataSet
    id of their own, so they are joined to their parent data_sets row on
    _dlt_parent_id = _dlt_id. The metadata pipeline replaces the table on
    every run; only the parent rows of each dataSet's latest load count, so
    a stale load left in the lake can never add an assignment.

    Materialisation: view, like every stg_ model.
*/
{{ config(materialized='view') }}

WITH src AS (
    SELECT id, _dlt_parent_id
    FROM {{ source('raw', 'dhis2__data_sets__organisation_units') }}
),
parent AS (
    SELECT id, code, last_updated, _dlt_id, _dlt_load_id
    FROM {{ source('raw', 'dhis2__data_sets') }}
),
latest_parent AS (
    SELECT
        id AS data_set_id,
        code AS data_set_code,
        _dlt_id,
        row_number() OVER (
            PARTITION BY id
            ORDER BY _dlt_load_id DESC, last_updated DESC NULLS LAST, _dlt_id
        ) AS rn
    FROM parent
),
assigned AS (
    SELECT DISTINCT
        p.data_set_id,
        p.data_set_code,
        s.id AS org_unit_id
    FROM src s
    INNER JOIN latest_parent p ON s._dlt_parent_id = p._dlt_id
    WHERE p.rn = 1
)
SELECT
    data_set_id,
    data_set_code,
    org_unit_id,
    now64() AS load_ts,
    {{ source_record_hash(['data_set_id', 'data_set_code', 'org_unit_id']) }} AS source_record_hash
FROM assigned
