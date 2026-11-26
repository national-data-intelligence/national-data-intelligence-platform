# Seasonal: seasonal-profile expectation channel

## What it predicts
For every (woreda × disease × ISO-week) it estimates the **expected seasonal
level**, the shape of a normal year scaled to recent activity, and flags weeks
that rise materially above it.

## Inputs
`bi_idsr.mart_ml_disease_input`: weekly `cases` per `woreda_uid × disease_code`.
Case counts only.

## Method (same-week branch)
- **Profile** `profile[W]` = mean of prior years' cases at ISO-week `W`.
- **Level ratio** = `clip(mean(cases in the 8 weeks before the target) /
  mean(prior years' cases at those same ISO-weeks), 0.3, 3)`: rescales the
  profile to recent activity. 1.0 when either side is empty or zero.
- **Expected** `mu[W] = profile[W] * level_ratio`.
- **Spread** = sd of prior years' cases at week `W` (floored at
  `sqrt(max(mu, 1))` when the sd is zero).
- **Threshold** = `mu + z * spread` (default `z = 2`; overridable at predict
  time).
- **outbreak_z** = `(observed - mu) / spread`;
  **alarm_prob** = `clip((observed - mu) / (2*z*spread), 0, 1)`. The platform
  derives **alarm_flag** = `alarm_prob >= 0.5`; the package does not emit it.
- Extras (`observed_cases`, `baseline_kind`, `profile`, `level_ratio`,
  `n_baseline`, `z`) are folded into the `attrs` jsonb column by the runner.

## Baseline choice per target week (IMPORTANT)
The branch is chosen for **each target week**, not once per series:

- **Same-week, prior years** (`same-week-multi-year`): the method above, used
  only when the series holds the same ISO-week in at least
  `min_history_years - 1` years **before** the target year (default
  `min_history_years = 3`, so two prior seasons).
- **Rolling fallback** (`rolling-8w-fallback`): otherwise there is no prior
  season to build a profile from. Expected = mean of the 8 weeks
  (`fallback_window`) immediately before the target week, spread =
  `max(sd, sqrt(max(mu, 1)))` (a Poisson floor, since a few weeks under-state
  count variance), `level_ratio = 1`.

Only weeks strictly **before** the target week enter the profile, the level
ratio or the fallback window. v1 chose the branch once per series by counting
calendar years, compared each week with other years including later ones, and
its level ratio used the whole current year; its single-year fallback was a
centred smoother that averaged the target week with the weeks after it. All of
these used information that is not available on the day of the alert.

## Limitations
- Captures seasonality and level, not climate-driven lead time (use
  `ewars_lite`).
- On the current one-year history every week uses the rolling fallback, so
  until two prior seasons exist this model detects sharp local rises only and
  cannot tell an unusual season from a normal one.
