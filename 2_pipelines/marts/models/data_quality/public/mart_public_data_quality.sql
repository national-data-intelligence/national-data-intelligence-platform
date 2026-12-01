/*
    mart_public_data_quality — public Open-Data projection of mart_data_quality
    at SOURCE × period × region grain (woreda dropped to enlarge groups).

    A transparency scorecard: reporting completeness, timeliness and validity
    by source system, period and region across the six national data feeds
    (DHIS2, HCMIS, mBrana, EthioEMR, MFR, IDSR). The eLMIS historical
    archive is deliberately NOT published here (see the WHERE clause). A
    dimension stays NULL
    where the source carries no honest signal for it (matching the internal
    mart — no fabrication). k-anonymity: a cell is published only when it
    aggregates >= 5 units of the source's own count: received reports or
    records for every source except IDSR, and confirmed CASES for IDSR. The
    IDSR count is cases because an IDSR cell describes notifiable-disease
    cases in a region and week; a cell with 1 to 4 cases is withheld whatever
    its report count. The IDSR reports_received column used to hold the case
    count; keying the rule on cases_reported keeps the suppression it always
    applied, while reports_received now publishes the IDSR report count.

    Materialised as a TABLE so Trino's PG connector introspects the aggregate
    columns reliably. Lives under data_quality/public/ so it picks up
    +schema: bi_public from dbt_project.yml.

    Consumed by 6_access-points/dashboards/public/ (Open Data catalogue).
*/
{{ config(materialized='table') }}

SELECT
    source,
    period_id,
    region_id,
    ROUND(AVG(completeness_pct), 1)  AS completeness_pct,
    ROUND(AVG(timeliness_pct), 1)    AS timeliness_pct,
    ROUND(AVG(validity_pct), 1)      AS validity_pct,
    SUM(reports_received)::bigint    AS reports_received
FROM {{ ref('mart_data_quality') }}
WHERE period_id IS NOT NULL
  -- eLMIS-hist is excluded on purpose. It is a foreign (Zambian) historical
  -- archive carried for supply-chain feature work — the data dictionary marks
  -- it internal-dashboards-only, and it never joins the entity model.
  -- Publishing it on Ethiopia's national transparency scorecard would present
  -- another country's reporting record as this country's.
  AND source <> 'eLMIS-hist'
GROUP BY 1, 2, 3
HAVING SUM(CASE WHEN source = 'IDSR' THEN cases_reported ELSE reports_received END) >= 5
ORDER BY source, period_id, region_id
