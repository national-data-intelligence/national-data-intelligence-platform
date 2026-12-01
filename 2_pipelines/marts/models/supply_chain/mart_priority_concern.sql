/*
    mart_priority_concern: one row per (region x disease) with recent cases,
    the response stock that matters for it, and a priority band from written
    rules. Backs the Overview's Priority concerns and the priority reason on
    the Resource page's outbreak table, so both read the same rules.

    Built on mart_supply_outbreak_response, which is one row per region x
    disease x response commodity. Cases repeat on every commodity row there;
    here they are taken once per concern, and the commodities become evidence:
    the mapped commodity with the fewest months of stock, and how many mapped
    commodities sit under 1 and under 3 months.

    Rules (one place; the UI only reads the result):
      rising     cases in the last 4 weeks at least 20% above the previous 4
                 weeks AND at least 5 cases more. The floor keeps 1 to 3 cases
                 from reading as a tripling.
      Immediate  rising, and a mapped response commodity under 1 month.
      This week  rising, and a mapped response commodity under 3 months, or no
                 response commodity is tracked for the disease (readiness
                 cannot be checked).
      Monitor    everything else, including any concern that is not rising.
    A disease with no tracked commodity never reads as a supply problem; its
    reason says the commodity is not tracked.

    Stock is the region's catchment-blended months of stock in the latest
    month (mart_supply_region_stock); it is region context, not woreda stock.
    It is a monthly observation (stock_month), not a weekly one.

    Weeks: every case count here is anchored on the last complete week of the
    reference period (mart_idsr_reference_week): cases_4w is the anchor week
    and the 3 weeks before it, cases_prior_4w the 4 weeks before those, and
    the hotspot woreda is ranked over the same 4 weeks. as_of_week is that
    anchor week. The partial week after the anchor (for a 30 June end, the
    week of 29 June) never enters the rule; its count is carried separately
    as cases_partial_week, labelled with partial_week_start and
    partial_week_days_in_period.
*/
WITH concern AS (
    SELECT
        o.region_id,
        o.disease_code,
        MAX(o.disease_label)                                  AS disease_label,
        MAX(o.cases_4w)                                       AS cases_4w,
        COALESCE(MAX(o.cases_prior_4w), 0)                    AS cases_prior_4w,
        COALESCE(MAX(o.deaths_4w), 0)                         AS deaths_4w,
        COUNT(o.commodity_name)                               AS n_commodities_mapped,
        COUNT(*) FILTER (WHERE o.mos < 1)                     AS n_commodities_under_1m,
        COUNT(*) FILTER (WHERE o.mos < 3)                     AS n_commodities_under_3m,
        MIN(o.mos)                                            AS worst_mos
    FROM {{ ref('mart_supply_outbreak_response') }} o
    GROUP BY 1, 2
),
worst AS (
    -- the mapped commodity with the fewest months of stock (ties by name)
    SELECT DISTINCT ON (o.region_id, o.disease_code)
        o.region_id, o.disease_code,
        o.commodity_name AS worst_commodity_name,
        o.commodity_role AS worst_commodity_role,
        o.supply_status  AS worst_supply_status
    FROM {{ ref('mart_supply_outbreak_response') }} o
    WHERE o.commodity_name IS NOT NULL AND o.mos IS NOT NULL
    ORDER BY o.region_id, o.disease_code, o.mos, o.commodity_name
),
latest AS (
    SELECT anchor_week_start AS wk, anchor_week_end, reference_period_end,
           partial_week_start, partial_week_days_in_period
    FROM {{ ref('mart_idsr_reference_week') }}
),
weeks_single AS (
    -- region x disease cases in the anchor week and in the partial week
    SELECT w.region_id, w.disease_code,
           SUM(w.new_cases) FILTER (WHERE w.week_start = l.wk)                 AS cases_anchor_week,
           SUM(w.new_cases) FILTER (WHERE w.week_start = l.partial_week_start) AS cases_partial_week
    FROM {{ ref('mart_idsr_disease_weekly') }} w
    CROSS JOIN latest l
    WHERE w.week_start = l.wk OR w.week_start = l.partial_week_start
    GROUP BY 1, 2
),
woreda AS (
    -- the woreda with the most cases in the last 4 weeks for the concern
    SELECT DISTINCT ON (w.region_id, w.disease_code)
        w.region_id, w.disease_code,
        w.woreda_uid  AS hotspot_woreda_uid,
        w.woreda_name AS hotspot_woreda_name,
        SUM(w.new_cases) AS hotspot_cases_4w,
        MAX(w.programme_id) AS programme_id
    FROM {{ ref('mart_idsr_disease_weekly') }} w
    CROSS JOIN latest
    WHERE w.week_start > latest.wk - INTERVAL '28 days'
      AND w.week_start <= latest.wk
    GROUP BY w.region_id, w.disease_code, w.woreda_uid, w.woreda_name
    ORDER BY w.region_id, w.disease_code, SUM(w.new_cases) DESC, w.woreda_name
),
stock_month AS (
    SELECT MAX(month_id) AS m FROM {{ ref('mart_supply_region_stock') }}
),
banded AS (
    SELECT
        c.*,
        w.worst_commodity_name,
        w.worst_commodity_role,
        COALESCE(w.worst_supply_status,
                 CASE WHEN c.n_commodities_mapped = 0 THEN 'no_countermeasure' ELSE 'no_stock_data' END)
                                                              AS worst_supply_status,
        CASE WHEN c.cases_prior_4w > 0
             THEN ROUND(100.0 * (c.cases_4w - c.cases_prior_4w) / c.cases_prior_4w, 1)
        END                                                   AS change_pct,
        (c.cases_4w >= 1.2 * c.cases_prior_4w
         AND c.cases_4w - c.cases_prior_4w >= 5)              AS rising,
        h.hotspot_woreda_uid,
        h.hotspot_woreda_name,
        h.hotspot_cases_4w,
        h.programme_id,
        (SELECT wk FROM latest)                               AS as_of_week,
        (SELECT m FROM stock_month)                           AS stock_month,
        (SELECT reference_period_end FROM latest)             AS reference_period_end,
        (SELECT wk FROM latest)                               AS anchor_week_start,
        (SELECT anchor_week_end FROM latest)                  AS anchor_week_end,
        COALESCE(ws.cases_anchor_week, 0)                     AS cases_anchor_week,
        (SELECT partial_week_start FROM latest)               AS partial_week_start,
        (SELECT partial_week_days_in_period FROM latest)      AS partial_week_days_in_period,
        CASE WHEN (SELECT partial_week_start FROM latest) IS NOT NULL
             THEN COALESCE(ws.cases_partial_week, 0) END      AS cases_partial_week
    FROM concern c
    LEFT JOIN worst  w USING (region_id, disease_code)
    LEFT JOIN woreda h USING (region_id, disease_code)
    LEFT JOIN weeks_single ws USING (region_id, disease_code)
),
ruled AS (
    SELECT
        b.*,
        CASE
            WHEN b.rising AND b.worst_mos < 1                                  THEN 'Immediate'
            WHEN b.rising AND (b.worst_mos < 3 OR b.n_commodities_mapped = 0)  THEN 'This week'
            ELSE 'Monitor'
        END AS priority_band
    FROM banded b
)
SELECT
    r.*,
    CASE r.priority_band WHEN 'Immediate' THEN 1 WHEN 'This week' THEN 2 ELSE 3 END AS priority_order,
    -- the reason is assembled from the same fields the rule reads
    CONCAT_WS('; ',
        CASE
            WHEN r.cases_prior_4w = 0
                THEN 'New activity: ' || r.cases_4w::bigint || ' cases in 4 weeks'
            WHEN r.change_pct > 0
                THEN 'Cases up ' || ROUND(r.change_pct)::bigint || '% on the previous 4 weeks ('
                     || r.cases_4w::bigint || ' vs ' || r.cases_prior_4w::bigint || ')'
            WHEN r.change_pct < 0
                THEN 'Cases down ' || ROUND(-r.change_pct)::bigint || '% on the previous 4 weeks ('
                     || r.cases_4w::bigint || ' vs ' || r.cases_prior_4w::bigint || ')'
            ELSE 'Cases level with the previous 4 weeks (' || r.cases_4w::bigint || ')'
        END,
        CASE
            WHEN r.n_commodities_mapped = 0
                THEN 'no response commodity tracked'
            WHEN r.worst_mos IS NULL
                THEN 'no stock data for its response commodities'
            ELSE r.worst_commodity_name || ' at ' || TO_CHAR(r.worst_mos, 'FM990.0')
                 || ' months of stock in the region'
        END
    ) AS priority_reason
FROM ruled r
