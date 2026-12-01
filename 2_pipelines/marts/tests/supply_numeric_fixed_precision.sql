-- Every numeric column of the stockout day, region-month, event, impact and
-- demand-estimate marts has a fixed precision. Trino's Postgres connector
-- skips an unbounded numeric column unless the session sets a decimal
-- mapping (only the gateway does), so an unbounded column would vanish from
-- the SQL editor and exports.
-- Returns one row per unbounded numeric column.
SELECT c.table_name, c.column_name
FROM information_schema.columns c
WHERE c.data_type = 'numeric'
  AND c.numeric_precision IS NULL
  AND (
        (c.table_schema = '{{ ref("mart_supply_stockout_events").schema }}'
         AND c.table_name = '{{ ref("mart_supply_stockout_events").identifier }}')
     OR (c.table_schema = '{{ ref("mart_stockout_service_impact").schema }}'
         AND c.table_name = '{{ ref("mart_stockout_service_impact").identifier }}')
     OR (c.table_schema = '{{ ref("mart_supply_stockout_days").schema }}'
         AND c.table_name = '{{ ref("mart_supply_stockout_days").identifier }}')
     OR (c.table_schema = '{{ ref("mart_supply_stockout_region_month").schema }}'
         AND c.table_name = '{{ ref("mart_supply_stockout_region_month").identifier }}')
     OR (c.table_schema = '{{ ref("mart_service_demand_estimate").schema }}'
         AND c.table_name = '{{ ref("mart_service_demand_estimate").identifier }}')
  )
