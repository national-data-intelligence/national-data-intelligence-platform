/*
    mart_idsr_reporting_woreda_week: one row per IDSR woreda x ISO week of the
    weekly feed, saying whether a report was expected, whether it came in, and
    whether a report that came in carried cases or explicit zeros. It is the
    woreda-week grain of IDSR reporting completeness; the region x week totals
    are in mart_idsr_reporting_completeness and the IDSR row of
    mart_data_quality is built from this model.

    Expected (the denominator): the IDSR_WEEKLY dataSet assignment, i.e. the
    woredas DHIS2 expects a weekly report from
    (nhdw_landing.stg_dhis2__data_sets__organisation_units, data_set_code
    'IDSR_WEEKLY'), times every week of the weekly feed (the weekly periods of
    the DHIS2 period decoder; weekly DHIS2 periods are IDSR only).

    Received: a complete data set registration for that dataSet, woreda and
    week (nhdw_landing.stg_dhis2__complete_data_set_registrations), unless it
    is held with completed = false. DHIS2 records a registration when a report
    is marked complete, so it is the receipt record of the report itself,
    independent of what values the report carries.

    Explicit zero against no submission, kept apart:
      received_with_cases   a report came in with at least one case
      received_zero_cases   a report came in and recorded no case (the
                            generator writes explicit 0 values; DHIS2 keeps
                            them because the case elements carry
                            zeroIsSignificant)
      not_received          no registration: the woreda did not report
    values_without_registration flags a woreda-week with data values but no
    registration (a data-entry state DHIS2 allows; it does not count as
    received).

    Wiring: the assignment and the registrations reach the warehouse through
    the DHIS2 ingest (metadata and data-value-sets jobs), the staging layer
    and the bridge. While either landing table is absent or holds no IDSR
    rows, is_expected or is_received is NULL (not false) and no completeness
    is computed from it: a feed that is not wired is not a 0% feed. Rows are
    still produced for every woreda with IDSR values, so the case counts stay
    available to mart_data_quality.

    The anchor week and the partial week come from mart_idsr_reference_week:
    complete-week summaries use the anchor week and the weeks before it; the
    partial week after the reference period end is kept and flagged.
*/
{%- set asg_src = source('nhdw_landing', 'stg_dhis2__data_sets__organisation_units') -%}
{%- set reg_src = source('nhdw_landing', 'stg_dhis2__complete_data_set_registrations') -%}
{%- set asg_rel = adapter.get_relation(database=asg_src.database, schema=asg_src.schema, identifier=asg_src.identifier) if execute else none -%}
{%- set reg_rel = adapter.get_relation(database=reg_src.database, schema=reg_src.schema, identifier=reg_src.identifier) if execute else none -%}
WITH assignment AS (
    {% if asg_rel is not none -%}
    SELECT DISTINCT data_set_id, org_unit_id
    FROM {{ asg_src }}
    WHERE data_set_code = 'IDSR_WEEKLY'
    {%- else -%}
    -- landing table not created yet (the DHIS2 assignment is not wired)
    SELECT NULL::text AS data_set_id, NULL::text AS org_unit_id WHERE FALSE
    {%- endif %}
),
registrations AS (
    {% if reg_rel is not none -%}
    SELECT DISTINCT r.org_unit, r.period
    FROM {{ reg_src }} r
    WHERE r.data_set IN (SELECT data_set_id FROM assignment)
      AND LOWER(COALESCE(r.completed::text, 'true')) NOT IN ('false', 'f', '0')
    {%- else -%}
    -- landing table not created yet (registrations are not wired)
    SELECT NULL::text AS org_unit, NULL::text AS period WHERE FALSE
    {%- endif %}
),
wired AS (
    SELECT EXISTS (SELECT 1 FROM assignment)    AS assignment_loaded,
           EXISTS (SELECT 1 FROM registrations) AS registrations_loaded
),
ou AS (                                        -- woreda org units (level 4)
    SELECT h.hk_dhis2_org_unit,
           h.id                                  AS org_unit_id,
           sat.code                              AS woreda_uid,
           SPLIT_PART(sat.path, '/', 5)          AS woreda_dhis2_uid,
           sat.name                              AS woreda_name,
           SUBSTRING(sat.code FROM '^WOR-([A-Z]{2})-') AS region_id
    FROM {{ source('nhdw_vault_raw', 'hub_dhis2_org_unit') }} h
    JOIN {{ source('nhdw_vault_business', 'v_sat_dhis2_org_unit_current') }} sat
        USING (hk_dhis2_org_unit)
    WHERE sat.code LIKE 'WOR-%'
),
pe AS (                                        -- weekly periods (the IDSR feed)
    SELECT h.hk_dhis2_period,
           h.period                              AS period_code,
           p.start_date::date                    AS week_start
    FROM {{ source('nhdw_vault_raw', 'hub_dhis2_period') }} h
    JOIN {{ source('nhdw_vault_business', 'sat_dhis2_period_resolved') }} p
        USING (hk_dhis2_period)
    WHERE p.period_type = 'weekly'
),
de AS (
    SELECT sat.hk_dhis2_data_element,
           SPLIT_PART(sat.code, '-', 3) AS metric          -- 'C' cases | 'D' deaths
    FROM {{ source('nhdw_vault_business', 'v_sat_dhis2_data_element_current') }} sat
    WHERE sat.code LIKE 'IDSR-%'
),
vals AS (
    SELECT dv_lnk.hk_dhis2_org_unit,
           dv_lnk.hk_dhis2_period,
           COUNT(dv_sat.value)                                               AS values_reported,
           COUNT(dv_sat.value) FILTER (WHERE de.metric = 'C')                AS case_values_reported,
           COUNT(*) FILTER (WHERE de.metric = 'C' AND dv_sat.value ~ '^0+([.]0+)?$') AS zero_case_values,
           COALESCE(SUM(dv_sat.value::numeric) FILTER (
               WHERE de.metric = 'C' AND dv_sat.value ~ '^-?[0-9]+([.][0-9]+)?$'), 0)::bigint AS cases_reported
    FROM {{ source('nhdw_vault_raw', 'lnk_dhis2_data_value') }} dv_lnk
    JOIN {{ source('nhdw_vault_business', 'v_sat_dhis2_data_value_current') }} dv_sat
        USING (hk_dhis2_data_value)
    JOIN de USING (hk_dhis2_data_element)
    GROUP BY 1, 2
),
woredas AS (
    -- assigned woredas, plus any woreda that sent IDSR values
    SELECT ou.*, (a.org_unit_id IS NOT NULL) AS assigned
    FROM ou
    LEFT JOIN (SELECT DISTINCT org_unit_id FROM assignment) a
           ON a.org_unit_id = ou.org_unit_id
    WHERE a.org_unit_id IS NOT NULL
       OR ou.hk_dhis2_org_unit IN (SELECT v.hk_dhis2_org_unit FROM vals v
                                   JOIN pe USING (hk_dhis2_period))
),
spine AS (
    SELECT w.*, pe.hk_dhis2_period, pe.period_code, pe.week_start
    FROM woredas w
    CROSS JOIN pe
),
joined AS (
    SELECT
        s.*,
        COALESCE(v.values_reported, 0)      AS values_reported,
        COALESCE(v.case_values_reported, 0) AS case_values_reported,
        COALESCE(v.zero_case_values, 0)     AS zero_case_values,
        COALESCE(v.cases_reported, 0)       AS cases_reported,
        (r.org_unit IS NOT NULL)            AS has_registration
    FROM spine s
    LEFT JOIN vals v
           ON v.hk_dhis2_org_unit = s.hk_dhis2_org_unit
          AND v.hk_dhis2_period = s.hk_dhis2_period
    LEFT JOIN registrations r
           ON r.org_unit = s.org_unit_id
          AND r.period = s.period_code
)
SELECT
    TO_CHAR(j.week_start, 'IYYY-"W"IW')                 AS iso_week,
    j.week_start,
    (j.week_start + 6)                                  AS week_end,
    j.region_id,
    j.woreda_uid,
    j.woreda_dhis2_uid,
    j.woreda_name,
    CASE WHEN wd.assignment_loaded THEN j.assigned END          AS is_expected,
    CASE WHEN wd.registrations_loaded THEN j.has_registration END AS is_received,
    CASE
        WHEN NOT wd.registrations_loaded THEN NULL
        WHEN j.has_registration AND j.cases_reported > 0 THEN 'received_with_cases'
        WHEN j.has_registration                          THEN 'received_zero_cases'
        ELSE 'not_received'
    END                                                 AS report_status,
    j.values_reported,
    j.case_values_reported,
    j.zero_case_values,
    j.cases_reported,
    CASE WHEN wd.registrations_loaded
         THEN (NOT j.has_registration AND j.values_reported > 0) END AS values_without_registration,
    (j.week_start + 6) > rw.reference_period_end        AS is_partial_week,
    (j.week_start = rw.anchor_week_start)               AS is_anchor_week,
    (j.week_start > rw.anchor_week_start)               AS is_after_anchor,
    rw.anchor_week_start,
    rw.reference_period_end
FROM joined j
CROSS JOIN wired wd
CROSS JOIN {{ ref('mart_idsr_reference_week') }} rw
