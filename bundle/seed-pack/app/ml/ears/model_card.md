# EARS: endemic-channel aberration detector

## What it predicts
For every (woreda × disease × ISO-week) it estimates the **endemic level**,
the number of cases you would normally expect that week, and flags weeks whose
observed count sits abnormally far above that level (an aberration or possible
outbreak signal).

## Inputs
`bi_idsr.mart_ml_disease_input`: weekly `cases` per `woreda_uid × disease_code`
(zero-filled densified grid), plus region climate and population. EARS itself
uses only the case counts; it ignores climate.

## Method
- **Endemic baseline** = mean and standard deviation of the baseline weeks
  chosen for the target week (see the next section).
- **Threshold** = `endemic_mean + k * endemic_sd` (default `k = 3`; `k` is
  overridable at predict time via the deployment params).
- **outbreak_z** = `(observed - endemic_mean) / endemic_sd`.
- **alarm_prob** = `clip((observed - endemic_mean) / (2*k*endemic_sd), 0, 1)`.
  The platform derives **alarm_flag** = `alarm_prob >= 0.5`; the package does
  not emit it.
- The predicted endemic level is also the forecast: `pred_cases_mean =
  endemic_mean`, 95 % band `endemic_mean +/- 1.96*endemic_sd`.
- One row per (woreda × disease × ISO-week); extra context (`observed_cases`,
  `baseline_kind`, `n_baseline`, `k`) is folded into the `attrs` jsonb column
  by the runner.

## Baseline choice per target week (IMPORTANT)
The branch is chosen for **each target week**, not once per series:

- **Same-week, prior years** (`same-week-multi-year`): used only when the
  series holds the same ISO-week in at least `min_history_years - 1` years
  **before** the target year (default `min_history_years = 3`, so two prior
  seasons). The baseline is those prior-year values.
- **Rolling fallback** (`rolling-8w-fallback`): otherwise, the 8 weeks
  (`fallback_window`) immediately before the target week, the same convention
  as `mart_idsr_outbreaks`.

Only weeks strictly **before** the target week enter a baseline, so a week is
never scored against a later week. `attrs.baseline_kind` and
`attrs.n_baseline` record the branch and the number of baseline values.

Why per week: a series covering 2025-W27 to 2026-W27 spans two calendar years
but holds a prior-year value only for week 27. Choosing the branch per series
(the v1 behaviour) left 51 of 53 weeks with an empty baseline, where expected
was set equal to observed and no alarm could fire. Why two prior seasons: with
one prior season the baseline is a single value, its sd is only the Poisson
floor, and one noisy week drives the alarm.

When the window is empty (the first week of a series) the baseline degrades
to the observed value with a Poisson sd `sqrt(max(obs, 1))` and
`alarm_prob = 0`.

## Limitations
- A detector, not a climate-driven forecaster: it cannot anticipate outbreaks
  before cases rise. Use `ewars_lite` for climate-lead early warning.
- With rolling 8-week baselines (current data), a sustained real rise inflates
  its own baseline and can be under-flagged; same-week baselines are stronger
  once two prior seasons exist.
- `endemic_sd` is floored at `sqrt(max(mean, 1))` only when the sample sd is
  zero. Sparse series (mostly zero weeks) therefore have small sds and can
  alarm on two or three cases.
- Alarms are per woreda. Taking the maximum over woredas for a national view
  flags a week whenever any one woreda alarms.
