/*
    mart_supply_stockout_days: one row per HUB x commodity x month with the
    month-end stock, the quantities requested and issued, and how many days of
    that month the hub was without stock. It is the single definition of
    "days without stock": mart_supply_stockout_events (episodes),
    mart_supply_stockout_region_month (regions) and through them the impact and
    demand-estimate marts all read it.

    Grain and inputs. HCMIS holds month-end snapshots only (one stock date per
    month, the last day). Each supply mode row is its own stock account, so a
    hub's figures are the SUM over its modes at the month's stock date, as in
    mart_supply_region_stock and mart_supply_stockout_forecast.

    Rule (exact):
        is_out = closing stock (soh summed over modes) <= 0 at the month end.
        When is_out and requested > issued (requested > 0):
            duration_basis = 'derived_from_demand'
            days_out       = ROUND(days_in_month x (requested - issued) / requested, 1)
          The share of the month's demand that was not issued is the share of
          the month the hub had nothing to issue, assuming demand is spread
          evenly over the month.
        When is_out otherwise (requested does not exceed issued, or is
        missing): only the month-end stock says anything, so
            duration_basis = 'inferred_month'
            days_out       = days_in_month (the whole month, an upper bound;
                             the days without stock were not measured).
        Not out: days_out = 0, duration_basis NULL.
        days_with_stock = days_in_month - days_out.

    days_in_month is the calendar month's length (June = 30). The HCMIS
    generator works with 30-day months; the share (requested - issued) /
    requested is the same either way, so the estimate derived from it does not
    depend on the choice, and a calendar month places the start date on the
    real calendar. requested is standard_quantity_requested, issued is
    standard_issued (the hub's issues against requests).

    Limitation: a hub that ran out mid-month and was refilled before the month
    end closes above zero and is not detected (no within-month grain).

    as_of_date is the latest HCMIS stock date in the warehouse (the date every
    active episode is measured to).

    Types. Every numeric output has a fixed precision: soh, amc, requested and
    issued numeric(18,4) (the four decimal places HCMIS carries, so no value is
    rounded), days_out and days_with_stock numeric(6,1). The Postgres connector
    of Trino skips an unbounded numeric unless the session sets a decimal
    mapping, which only the gateway does; fixed precision keeps the columns
    visible to every client (SQL editor, exports).
*/
{{ config(materialized='table') }}
WITH item AS (
    SELECT h.hk_hcmis_item, sat.full_item_name AS commodity_name
    FROM {{ source('nhdw_vault_raw', 'hub_hcmis_item') }} h
    JOIN {{ source('nhdw_vault_business', 'v_sat_hcmis_item_current') }} sat
        USING (hk_hcmis_item)
),
env AS (
    SELECT h.hk_hcmis_environment,
           sat.environment_code AS hub_id,
           sat.name             AS hub_name
    FROM {{ source('nhdw_vault_raw', 'hub_hcmis_environment') }} h
    JOIN {{ source('nhdw_vault_business', 'v_sat_hcmis_environment_current') }} sat
        USING (hk_hcmis_environment)
    WHERE sat.environment_code IS NOT NULL AND sat.environment_code <> ''
),
rows_dated AS (
    SELECT
        env.hub_id,
        env.hub_name,
        item.commodity_name,
        d_sat.full_date::date AS stock_date,
        sat.soh::numeric                         AS soh,
        sat.amc12::numeric                       AS amc12,
        sat.standard_quantity_requested::numeric AS requested,
        sat.standard_issued::numeric             AS issued
    FROM {{ source('nhdw_vault_raw', 'lnk_hcmis_stock_event') }} lnk
    JOIN {{ source('nhdw_vault_business', 'v_sat_hcmis_stock_event_current') }} sat
        USING (hk_hcmis_stock_event)
    JOIN item USING (hk_hcmis_item)
    JOIN env  USING (hk_hcmis_environment)
    JOIN {{ source('nhdw_vault_business', 'v_sat_hcmis_date_current') }} d_sat
        USING (hk_hcmis_date)
),
month_end AS (
    -- the month's stock date (month-end snapshot); with daily rows this keeps
    -- the latest one instead of adding the days up
    SELECT hub_id, commodity_name, DATE_TRUNC('month', stock_date)::date AS month_start,
           MAX(stock_date) AS stock_date
    FROM rows_dated
    GROUP BY 1, 2, 3
),
monthly AS (
    SELECT
        r.hub_id,
        MAX(r.hub_name)      AS hub_name,
        r.commodity_name,
        m.month_start,
        m.stock_date,
        SUM(r.soh)           AS soh,
        SUM(r.amc12)         AS amc,
        SUM(r.requested)     AS requested,
        SUM(r.issued)        AS issued
    FROM rows_dated r
    JOIN month_end m
      ON m.hub_id = r.hub_id
     AND m.commodity_name = r.commodity_name
     AND m.stock_date = r.stock_date
    GROUP BY r.hub_id, r.commodity_name, m.month_start, m.stock_date
),
classified AS (
    SELECT
        m.*,
        EXTRACT(DAY FROM (m.month_start + INTERVAL '1 month' - INTERVAL '1 day'))::int AS days_in_month,
        (m.soh <= 0) AS is_out,
        CASE WHEN m.soh <= 0 AND m.requested > 0 AND m.requested > COALESCE(m.issued, 0)
                 THEN 'derived_from_demand'
             WHEN m.soh <= 0
                 THEN 'inferred_month'
        END AS duration_basis
    FROM monthly m
),
dayed AS (
    SELECT
        c.*,
        CASE c.duration_basis
            WHEN 'derived_from_demand'
                THEN ROUND(c.days_in_month * (c.requested - COALESCE(c.issued, 0)) / c.requested, 1)
            WHEN 'inferred_month'
                THEN c.days_in_month::numeric
            ELSE 0::numeric
        END AS days_out
    FROM classified c
)
SELECT
    hub_id,
    hub_name,
    commodity_name,
    TO_CHAR(month_start, 'YYYY-MM') AS month_id,
    month_start,
    stock_date,
    days_in_month,
    soh::numeric(18,4)                          AS soh,
    amc::numeric(18,4)                          AS amc,
    requested::numeric(18,4)                    AS requested,
    issued::numeric(18,4)                       AS issued,
    is_out,
    duration_basis,
    days_out::numeric(6,1)                      AS days_out,
    (days_in_month - days_out)::numeric(6,1)    AS days_with_stock,
    (SELECT MAX(stock_date) FROM monthly) AS as_of_date
FROM dayed
