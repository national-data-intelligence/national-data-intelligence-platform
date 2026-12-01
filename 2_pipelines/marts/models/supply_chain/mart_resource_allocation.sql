/*
    mart_resource_allocation — month × commodity grain, NATIONAL.

    The HCMIS stock-event link carries no facility FK (grain is
    item × environment × mode × date), so this mart aggregates across
    all 19 stocking environments — there is no per-facility or
    per-woreda cut here. The gateway fetchers (rm-hero/rm-statboard/
    rm-forecast/rm-order-next/rm-wastage) consume it as national
    (geo_col=None).

    Aggregates HCMIS Fact.DailyRecord (consumption + AMC) into a
    monthly view used by:
      - BI Resource §1 hero card / status board
      - BI Resource §3 drug-stock heatmap

    Metrics:
      • amc                 national average monthly consumption (12-month
                            moving): the SUM of amc12 over every hub and
                            supply mode at the month's latest stock date
      • soh_eom_avg         national stock on hand at the month's latest stock
                            date: the SUM over every hub and supply mode (each
                            mode row is its own stock account, as in
                            mart_supply_region_stock and the forecast)
      • mos                 months of stock = soh_eom_avg / amc
      • stockout_days       days in the month with ≥1 zero-SOH stock event
                            anywhere in the country (bounded 0..31; at the
                            monthly grain of the feed it can only be 0 or 1)
      • received            units received in the month (quantity column)
      • wastage_units       units expired + damaged in the month (quantity
                            columns)
      • received_amount, wastage_amount   the same flows in the HCMIS Amount
                            columns (value, not units)
    An earlier version averaged soh and amc over every hub-mode row (a
    per-row mean, not national stock) and summed the Amount columns as
    "units". The mos ratio is the same either way when every row carries both
    soh and amc; the wastage rate (wastage_units / received) is unchanged
    because both sides moved to units.

    Satellite reads go through the current-record views (sats are
    insert-only — raw-sat joins double-count once history accumulates).
*/
WITH item AS (
    SELECT
        h.hk_hcmis_item,
        sat.full_item_name AS commodity_name
    FROM {{ source('nhdw_vault_raw', 'hub_hcmis_item') }} h
    JOIN {{ source('nhdw_vault_business', 'v_sat_hcmis_item_current') }} sat
        USING (hk_hcmis_item)
),
month_facts AS (
    SELECT
        item.commodity_name,
        lnk.hk_hcmis_environment,
        d_sat.full_date::date       AS full_date,
        TO_CHAR(d_sat.full_date::date, 'YYYY-MM') AS month_id,
        sat.amc12::numeric          AS amc12,
        sat.soh::numeric            AS soh,
        sat.received::numeric       AS qty_received,
        sat.expired::numeric        AS qty_expired,
        sat.damaged::numeric        AS qty_damaged,
        sat.amount_received::numeric AS amount_received,
        sat.amount_expired::numeric AS amount_expired,
        sat.amount_damaged::numeric AS amount_damaged
    FROM {{ source('nhdw_vault_raw', 'lnk_hcmis_stock_event') }} lnk
    JOIN {{ source('nhdw_vault_business', 'v_sat_hcmis_stock_event_current') }} sat
        USING (hk_hcmis_stock_event)
    JOIN item USING (hk_hcmis_item)
    JOIN {{ source('nhdw_vault_business', 'v_sat_hcmis_date_current') }} d_sat
        USING (hk_hcmis_date)
),
month_end AS (
    -- each hub's latest stock date in the month (end-of-month stock)
    SELECT commodity_name, hk_hcmis_environment, month_id, MAX(full_date) AS full_date
    FROM month_facts
    GROUP BY 1, 2, 3
),
stock AS (
    -- national stock and consumption: SUM over hubs and supply modes
    SELECT mf.month_id, mf.commodity_name,
           SUM(mf.amc12) AS amc,
           SUM(mf.soh)   AS soh
    FROM month_facts mf
    JOIN month_end me USING (commodity_name, hk_hcmis_environment, month_id, full_date)
    GROUP BY 1, 2
),
flows AS (
    -- flows in the month: every row counts
    SELECT month_id, commodity_name,
           SUM(qty_received)                     AS received,
           SUM(qty_expired + qty_damaged)        AS wastage_units,
           SUM(amount_received)                  AS received_amount,
           SUM(amount_expired + amount_damaged)  AS wastage_amount,
           COUNT(DISTINCT full_date) FILTER (WHERE soh = 0) AS stockout_days
    FROM month_facts
    GROUP BY 1, 2
)
SELECT
    f.month_id,
    f.commodity_name,
    cr.programme_id,
    st.amc,
    st.soh   AS soh_eom_avg,
    f.received,
    f.wastage_units,
    f.stockout_days,
    CASE WHEN st.amc > 0
         THEN ROUND(st.soh / st.amc, 2)
         ELSE NULL END AS mos,
    f.received_amount,
    f.wastage_amount
FROM flows f
JOIN stock st USING (month_id, commodity_name)
LEFT JOIN {{ ref('commodity_reference') }} cr ON cr.commodity_name = f.commodity_name
