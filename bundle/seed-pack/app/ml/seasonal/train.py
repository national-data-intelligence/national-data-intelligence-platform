"""Seasonal: seasonal-profile expectation + aberration channel (NHDW package).

Per (woreda x disease) weekly series, builds a seasonal profile from prior
years and scales it by the recent level, then flags weeks above
`mu + z*spread`.

    profile[W]  = mean of PRIOR years' cases at ISO-week W
    level_ratio = clip( mean(cases in the N weeks before the target) /
                        mean(prior years' cases at those same ISO-weeks),
                        0.3, 3 )                         (N = fallback_window)
    mu[W]       = profile[W] * level_ratio               (the expected level)
    spread[W]   = sd of prior years' cases at ISO-week W  (Poisson-floored)
    threshold   = mu + z * spread                          (z = 2, param)
    outbreak_z  = (observed - mu) / spread
    alarm_prob  = clip( (observed - mu) / (2*z*spread), 0, 1 )

One row per (woreda x disease x ISO-week).

Baseline choice is made PER TARGET WEEK, never per series
---------------------------------------------------------
For a target week (year Y, ISO-week W):

  * same-week-multi-year: used only when the series holds ISO-week W in at
    least `min_history_years - 1` years strictly before Y (the profile above).
  * rolling-<N>w-fallback: otherwise there is no prior season to build a
    profile from, so the expectation is the mean of the N weeks (8)
    immediately preceding the target week, spread = max(their sd,
    sqrt(max(mu, 1))) (a Poisson floor, as a handful of weeks under-estimates
    count variance), level_ratio = 1.

Only weeks strictly before the target enter the profile, the level ratio or
the fallback window (no look-ahead). This replaces the earlier single-year
centred smoother, which averaged the target week with the weeks after it. The
default `min_history_years` is 3 (two prior seasons) so the profile sd is
estimated from data.

Package contract (bundle/seed-pack/app/ml/_template): NEVER emits alarm_flag (platform
derives alarm_prob >= 0.5) and NEVER serializes attrs (extras folded by runner).
Reference: docs/ewars-reference-models.md (Seasonal row). Re-authored from the
published spec; no code copied.
"""
from __future__ import annotations

from datetime import date

import mlflow.pyfunc
import numpy as np
import pandas as pd

MODEL_NAME = "seasonal"
MODEL_VERSION = "v2"

FLAT_COLUMNS = [
    "disease", "district", "year", "week",
    "pred_cases_mean", "pred_cases_sd", "pred_cases_lwr95",
    "pred_cases_median", "pred_cases_upr95",
    "endemic_mean", "endemic_sd", "outbreak_z",
    "alarm_threshold", "alarm_prob", "n_draws",
]


def _floor_sd(sd: float, mu: float) -> float:
    if not np.isfinite(sd) or sd <= 0.0:
        return float(np.sqrt(max(mu, 1.0)))
    return float(sd)


def _week_index(year: int, week: int) -> int:
    """Absolute ISO-week number (Monday ordinal // 7)."""
    try:
        return date.fromisocalendar(int(year), int(week), 1).toordinal() // 7
    except ValueError:  # week 53 in a 52-week year: count on from week 1
        return date.fromisocalendar(int(year), 1, 1).toordinal() // 7 + int(week) - 1


def week_indices(years: np.ndarray, weeks: np.ndarray) -> np.ndarray:
    cache: dict[tuple[int, int], int] = {}
    out = np.empty(len(years), dtype=np.int64)
    for j, (y, w) in enumerate(zip(years, weeks)):
        key = (int(y), int(w))
        if key not in cache:
            cache[key] = _week_index(*key)
        out[j] = cache[key]
    return out


class SeasonalModel(mlflow.pyfunc.PythonModel):
    def __init__(self, z: float = 2.0, min_history_years: int = 3,
                 ratio_lo: float = 0.3, ratio_hi: float = 3.0,
                 fallback_window: int = 8):
        self.z = float(z)
        self.min_history_years = int(min_history_years)
        self.ratio_lo = float(ratio_lo)
        self.ratio_hi = float(ratio_hi)
        self.fallback_window = int(fallback_window)
        self.name = MODEL_NAME
        self.version = MODEL_VERSION

    def predict(self, context, model_input, params=None):  # noqa: D401
        params = params or {}
        z = float(params.get("z", self.z))
        df = model_input.copy()
        df["year"] = df["year"].astype(int)
        df["week"] = df["week"].astype(int)
        df["cases"] = pd.to_numeric(df["cases"], errors="coerce").fillna(0.0).astype(float)
        df = df.sort_values(["woreda_uid", "disease_code", "year", "week"])

        rows = []
        for (district, disease), g in df.groupby(["woreda_uid", "disease_code"], sort=False):
            rows.extend(self._series(g.reset_index(drop=True), district, disease, z))
        return pd.DataFrame(rows)

    def _series(self, g, district, disease, z):
        cases = g["cases"].to_numpy(dtype=float)
        weeks = g["week"].to_numpy(dtype=int)
        years = g["year"].to_numpy(dtype=int)
        idx = week_indices(years, weeks)
        need_prior_years = max(1, self.min_history_years - 1)
        fw = self.fallback_window
        out = []
        for i in range(len(g)):
            obs = float(cases[i])
            same_week_prior = (weeks == weeks[i]) & (years < years[i]) & (idx < idx[i])
            recent = (idx >= idx[i] - fw) & (idx < idx[i])
            if np.unique(years[same_week_prior]).size >= need_prior_years:
                # MULTI-YEAR BRANCH: prior-year profile scaled by the recent level
                base = cases[same_week_prior]
                profile = float(np.mean(base))
                sd = float(np.std(base, ddof=1)) if base.size >= 2 else 0.0
                ratio = self._level_ratio(cases, years, weeks, idx, i, recent)
                mu = profile * ratio
                kind = "same-week-multi-year"
            else:
                # FALLBACK BRANCH: rolling preceding-N-week window
                base = cases[recent]
                ratio = 1.0
                kind = f"rolling-{fw}w-fallback"
                if base.size == 0:
                    # first week of a series: nothing precedes it, no alarm
                    profile = obs
                    sd = float(np.sqrt(max(obs, 1.0)))
                else:
                    profile = float(np.mean(base))
                    sd = float(np.std(base, ddof=1)) if base.size >= 2 else 0.0
                mu = profile
                # a few recent weeks under-estimate count variance: Poisson floor
                sd = max(sd, float(np.sqrt(max(mu, 1.0))))
            out.append(self._row(district, disease, int(years[i]), int(weeks[i]),
                                 obs, mu, _floor_sd(sd, mu), z, kind, profile,
                                 ratio, int(base.size)))
        return out

    def _level_ratio(self, cases, years, weeks, idx, i, recent) -> float:
        """Recent level vs the prior-year level at the same ISO-weeks, from the
        N weeks before the target only. 1.0 when either side is empty or zero."""
        if not recent.any():
            return 1.0
        cur_mean = float(np.mean(cases[recent]))
        ref_weeks = np.unique(weeks[recent])
        ref = np.isin(weeks, ref_weeks) & (years < years[i]) & (idx < idx[i]) & ~recent
        if not ref.any():
            return 1.0
        ref_mean = float(np.mean(cases[ref]))
        if ref_mean <= 0:
            return 1.0
        return float(np.clip(cur_mean / ref_mean, self.ratio_lo, self.ratio_hi))

    def _row(self, district, disease, year, week, obs, mu, spread, z, kind,
             profile, ratio, n_baseline):
        z_score = (obs - mu) / spread if spread > 0 else 0.0
        alarm_prob = float(np.clip((obs - mu) / (2.0 * z * spread), 0.0, 1.0)) if spread > 0 else 0.0
        return {
            "disease": disease, "district": district, "year": year, "week": week,
            "pred_cases_mean": mu, "pred_cases_sd": spread,
            "pred_cases_lwr95": max(0.0, mu - 1.96 * spread),
            "pred_cases_median": mu, "pred_cases_upr95": mu + 1.96 * spread,
            "endemic_mean": mu, "endemic_sd": spread,
            "outbreak_z": z_score, "alarm_threshold": mu + z * spread,
            "alarm_prob": alarm_prob, "n_draws": np.nan,
            "observed_cases": obs, "baseline_kind": kind,
            "profile": profile, "level_ratio": ratio,
            "n_baseline": n_baseline, "z": z,
        }


def train(df: pd.DataFrame, params: dict) -> mlflow.pyfunc.PythonModel:
    """Return a fitted Seasonal pyfunc model (parameter-free; freezes knobs)."""
    params = params or {}
    model = SeasonalModel(
        z=params.get("z", 2.0),
        min_history_years=params.get("min_history_years", 3),
        ratio_lo=params.get("ratio_lo", 0.3),
        ratio_hi=params.get("ratio_hi", 3.0),
        fallback_window=params.get("fallback_window", 8),
    )
    if model.predict(None, df).empty:
        raise ValueError("training frame produced zero forecast rows; check feature_spec.yaml scoping")
    return model
