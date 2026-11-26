# Outbreak: Farrington-style aberration detector

## What it predicts
For every (woreda × disease × ISO-week) it estimates the expected endemic count
and flags weeks whose observed count exceeds a Farrington-style threshold. It is
tuned to be more robust to seasonal noise than plain EARS via a week-window
baseline pool and a Poisson over-dispersion floor.

## Inputs
`bi_idsr.mart_ml_disease_input`: weekly `cases` per `woreda_uid × disease_code`
(zero-filled densified grid). Case counts only; climate is ignored.

## Method
- **Baseline pool**: chosen for the target week (see the next section) and
  summarised as `mean` and sample `sd`.
- **Over-dispersion spread** = `max(sd, sqrt(mean))` (Farrington variance floor).
- **Threshold** = `mean + z * spread` (default `z = 2`; `z` is overridable at
  predict time).
- **outbreak_z** = `(observed - mean) / spread`.
- **alarm_prob** = `clip((observed - mean) / (2*z*spread), 0, 1)`. The platform
  derives **alarm_flag** = `alarm_prob >= 0.5`; the package does not emit it.
- `pred_cases_sd` carries `spread`; `endemic_sd` carries the raw sample sd; the
  spread is also in `attrs.spread`.
- No winsorizing and no percentile thresholds: a Gaussian z-channel with a
  Poisson floor, matching the flat-schema convention.
- Extras (`observed_cases`, `baseline_kind`, `spread`, `n_baseline`, `z`) are
  folded into the `attrs` jsonb column by the runner.

## Baseline choice per target week (IMPORTANT)
The branch is chosen for **each target week**, not once per series:

- **Same-week, prior years** (`same-week-multi-year`): used only when the
  series holds the same ISO-week in at least `min_history_years - 1` years
  **before** the target year (default `min_history_years = 3`, so two prior
  seasons). The pool is the same ISO-week **+/-2 weeks** (`week_window`) in
  each of those years, counted in absolute weeks so a window around week 1
  reaches back into the previous December of that prior year, never into the
  weeks just before the target.
- **Rolling fallback** (`rolling-8w-fallback`): otherwise, the 8 weeks
  (`fallback_window`) immediately before the target week (the
  `mart_idsr_outbreaks` convention).

Only weeks strictly **before** the target week enter a baseline.
`attrs.baseline_kind` and `attrs.n_baseline` record the branch and pool size.
v1 chose the branch once per series by counting calendar years, so a
2025-W27..2026-W27 series ran the same-week branch with an empty pool on most
weeks (expected = observed, no alarm).

Empty baselines (the first week of a series) degrade to the observed value with
a Poisson spread and `alarm_prob = 0`.

## Limitations
- A detector, not a climate-lead forecaster (use `ewars_lite` for that).
- The variance floor is `sqrt(mean)` with no one-case minimum, so on a series
  with no recent cases a single case alarms. The published Farrington method
  adds a minimum-count rule (more than 5 cases in the last 4 weeks) that this
  package does not apply.
- On the current one-year history every week uses the rolling 8-week fallback;
  the seasonal pool activates once two prior seasons exist.
