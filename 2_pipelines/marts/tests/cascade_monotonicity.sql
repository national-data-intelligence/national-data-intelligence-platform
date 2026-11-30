-- Cascade funnels must be (near-)monotone: a step's value may not exceed the
-- value of the step it is a share of (base_step_order, same unit) within a
-- (region × programme × year) funnel. Guards the 2026-07-10 regression class
-- (TB-TX-SUCC 649 > TB-NOTIF 100 — a percentage element summed as a count).
-- On-treatment stocks have no base step and are not compared with the yearly
-- counts before them. 5% headroom tolerates seeded reporting noise at small
-- region-year grains; a unit-mixing bug overshoots by whole multiples.
SELECT s.*, b.value_total AS base_value
FROM {{ ref('mart_programme_cascade') }} s
JOIN {{ ref('mart_programme_cascade') }} b
  ON  b.region_id    = s.region_id
  AND b.programme_id = s.programme_id
  AND b.year_id      = s.year_id
  AND b.step_order   = s.base_step_order
WHERE s.value_total > b.value_total * 1.05
