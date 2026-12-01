-- mart_ml_disease_input.programme_id must follow the same disease to
-- programme map as mart_idsr_disease_weekly (the two carry the map inline).
-- Returns each disease whose programme differs.
SELECT DISTINCT i.disease_code, i.programme_id AS ml_programme, w.programme_id AS weekly_programme
FROM {{ ref('mart_ml_disease_input') }} i
JOIN (SELECT DISTINCT disease_code, programme_id FROM {{ ref('mart_idsr_disease_weekly') }}) w
  USING (disease_code)
WHERE i.programme_id IS DISTINCT FROM w.programme_id
