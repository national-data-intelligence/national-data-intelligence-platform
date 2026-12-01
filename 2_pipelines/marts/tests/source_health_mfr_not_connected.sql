-- The MFR registry copy in the warehouse is a direct landing load with no
-- lake-to-landing path, so the source strip must say Not connected and date
-- the registry snapshot by that copy, never Current and never undated.
-- Severity warn: when an MFR staging path is built this pin is expected to
-- change, and the warning says so without stopping the marts build.
{{ config(severity='warn') }}

SELECT source, status, snapshot_date
FROM {{ ref('mart_source_health') }}
WHERE source = 'MFR'
  AND (status <> 'Not connected'
       OR snapshot_date IS NULL
       OR snapshot_date <> (SELECT MAX(load_ts)::date FROM {{ source('nhdw_landing', 'stg_mfr__organizations') }}))
