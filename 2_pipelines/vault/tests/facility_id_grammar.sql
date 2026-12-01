-- Every facility id the resolution view extracts must be a whole id of the
-- entity-model grammar (build_sample.py:298 and :321; tier ids in
-- entity-model.yaml:57-66): FAC-{region}-{tier}-{6 hex} or the synthetic
-- FAC-{region}-{tier}-S{6 hex}, the pharmacy tier giving FAC-..-PH--{6 hex}.
-- A row returned here is an id that would mint a wrong master key.
-- Severity warn: a singular test over the resolution view must never stop the
-- conformed layer from loading; the vault log shows any row it returns.
{{ config(severity='warn') }}

SELECT source_system, hk_source_facility, facility_id
FROM {{ ref('v_facility_resolution') }}
WHERE facility_id IS NOT NULL
  AND facility_id !~ '^FAC-[A-Z]{2}-(?:PH-?|PHC|HP|HC|MC|GH|SH|DS)-S?[a-f0-9]{6}$'
