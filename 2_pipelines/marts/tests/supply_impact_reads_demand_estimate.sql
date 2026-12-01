-- One source of truth: the Resource impact's missed services are the Service
-- demand estimate's missed services for the same region, commodity and
-- window, and its estimated demand is the baseline plus the missed services.
-- Returns one row per (region, commodity) that disagrees.
WITH imp AS (
    SELECT * FROM {{ ref('mart_stockout_service_impact') }}
),
dem AS (
    SELECT de.region_id, de.stockout_commodity AS commodity_name,
           SUM(de.est_missed_services) AS est_missed_services,
           SUM(de.estimated_demand)    AS estimated_demand,
           SUM(de.delivered)           AS delivered
    FROM {{ ref('mart_service_demand_estimate') }} de
    JOIN (SELECT DISTINCT window_start_month, window_end_month FROM imp) w
      ON de.month_id BETWEEN w.window_start_month AND w.window_end_month
    WHERE de.estimate_status = 'estimated'
    GROUP BY 1, 2
)
SELECT i.region_id, i.commodity_name, i.est_missed_services, d.est_missed_services AS demand_model_missed
FROM imp i
LEFT JOIN dem d
       ON d.region_id = i.region_id
      AND d.commodity_name = i.commodity_name
WHERE i.est_missed_services IS NOT NULL
  AND (d.est_missed_services IS DISTINCT FROM i.est_missed_services
       OR i.estimated_demand IS DISTINCT FROM i.baseline_delivered + i.est_missed_services
       OR i.baseline_delivered IS DISTINCT FROM d.delivered)
