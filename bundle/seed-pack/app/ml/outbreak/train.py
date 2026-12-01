"""Outbreak: Farrington-style aberration detector (NHDW ML package).

Per (woreda x disease) weekly series:

    baseline (mean, raw_sd) = the reference weeks of the target week: in each
    PRIOR year, the same ISO-week +/- `week_window` (default 2), counted in
    absolute weeks so the window crosses year boundaries correctly.
    over-dispersion spread = max(raw_sd, sqrt(mean))   (Farrington variance floor)
    threshold  = mean + z * spread                     (z = 2, param)
    outbreak_z = (observed - mean) / spread
    alarm_prob = clip( (observed - mean) / (2*z*spread), 0, 1 )   (ears scaling)

The channel width `spread` is reported as `pred_cases_sd`; `endemic_sd` carries
the raw sample sd. NO winsorizing, NO percentile thresholds: a Gaussian
z-channel with a Poisson over-dispersion floor. One row per (woreda x disease x
ISO-week).

Baseline choice is made PER TARGET WEEK, never per series
---------------------------------------------------------
For a target week (year Y, ISO-week W):

  * same-week-multi-year: used only when ISO-week W is present in at least
    `min_history_years - 1` years strictly before Y. The baseline pools the
    +/- `week_window` reference weeks around W in each of those prior years.
  * rolling-<N>w-fallback: otherwise, the N weeks (`fallback_window`, 8)
    immediately preceding the target week (the `mart_idsr_outbreaks`
    convention).

Only weeks strictly before the target enter a baseline (no look-ahead). The
default `min_history_years` is 3 (two prior seasons), in line with Farrington's
requirement of several reference years before a seasonal baseline is trusted.

Package contract (bundle/seed-pack/app/ml/_template): the package NEVER emits alarm_flag
(platform derives alarm_prob >= 0.5) and NEVER serializes attrs (extra columns
are folded into attrs jsonb by the runner). Reference:
docs/ewars-reference-models.md (Outbreak row) + WHO EWARS Phase-3 outbreak
module. Re-authored from the published spec; no code copied.
"""
from __future__ import annotations

from datetime import date

import mlflow.pyfunc
import numpy as np
import pandas as pd

MODEL_NAME = "outbreak"
MODEL_VERSION = "v2"

FLAT_COLUMNS = [
    "disease", "district", "year", "week",
    "pred_cases_mean", "pred_cases_sd", "pred_cases_lwr95",
    "pred_cases_median", "pred_cases_upr95",
    "endemic_mean", "endemic_sd", "outbreak_z",
    "alarm_threshold", "alarm_prob", "n_draws",
]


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


def choose_baseline(cases: np.ndarray, years: np.ndarray, weeks: np.ndarray,
                    idx: np.ndarray, i: int, min_history_years: int,
                    week_window: int, fallback_window: int) -> tuple[np.ndarray, str]:
    """Baseline values + branch label for target row i. Uses only rows that lie
    strictly before the target week."""
    need_prior_years = max(1, int(min_history_years) - 1)
    prior_years = np.unique(years[(weeks == weeks[i]) & (years < years[i])])
    if prior_years.size >= need_prior_years:
        pool = np.zeros(len(cases), dtype=bool)
        for py in prior_years:
            centre = _week_index(int(py), int(weeks[i]))
            pool |= (idx >= centre - week_window) & (idx <= centre + week_window)
        pool &= idx < idx[i]
        return cases[pool], "same-week-multi-year"
    window = (idx >= idx[i] - fallback_window) & (idx < idx[i])
    return cases[window], f"rolling-{fallback_window}w-fallback"


class OutbreakModel(mlflow.pyfunc.PythonModel):
    def __init__(self, z: float = 2.0, week_window: int = 2,
                 min_history_years: int = 3, fallback_window: int = 8):
        self.z = float(z)
        self.week_window = int(week_window)
        self.min_history_years = int(min_history_years)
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
            g = g.reset_index(drop=True)
            cases = g["cases"].to_numpy(dtype=float)
            weeks = g["week"].to_numpy(dtype=int)
            years = g["year"].to_numpy(dtype=int)
            idx = week_indices(years, weeks)

            for i in range(len(g)):
                obs = float(cases[i])
                base, kind = choose_baseline(cases, years, weeks, idx, i,
                                             self.min_history_years,
                                             self.week_window,
                                             self.fallback_window)
                if base.size == 0:
                    # first week of a series: nothing precedes it, no alarm
                    mean = obs
                    raw_sd = float(np.sqrt(max(obs, 1.0)))
                else:
                    mean = float(np.mean(base))
                    raw_sd = float(np.std(base, ddof=1)) if base.size >= 2 else 0.0

                spread = max(raw_sd, float(np.sqrt(max(mean, 1e-9))))
                threshold = mean + z * spread
                z_score = (obs - mean) / spread if spread > 0 else 0.0
                alarm_prob = float(np.clip((obs - mean) / (2.0 * z * spread), 0.0, 1.0)) if spread > 0 else 0.0
                rows.append({
                    "disease": disease, "district": district,
                    "year": int(years[i]), "week": int(weeks[i]),
                    "pred_cases_mean": mean, "pred_cases_sd": spread,
                    "pred_cases_lwr95": max(0.0, mean - 1.96 * spread),
                    "pred_cases_median": mean,
                    "pred_cases_upr95": mean + 1.96 * spread,
                    "endemic_mean": mean, "endemic_sd": raw_sd,
                    "outbreak_z": z_score, "alarm_threshold": threshold,
                    "alarm_prob": alarm_prob, "n_draws": np.nan,
                    "observed_cases": obs, "baseline_kind": kind,
                    "spread": spread, "n_baseline": int(base.size), "z": z,
                })

        return pd.DataFrame(rows)


def train(df: pd.DataFrame, params: dict) -> mlflow.pyfunc.PythonModel:
    """Return a fitted Outbreak pyfunc model (parameter-free; freezes knobs)."""
    params = params or {}
    model = OutbreakModel(
        z=params.get("z", 2.0),
        week_window=params.get("week_window", 2),
        min_history_years=params.get("min_history_years", 3),
        fallback_window=params.get("fallback_window", 8),
    )
    if model.predict(None, df).empty:
        raise ValueError("training frame produced zero forecast rows; check feature_spec.yaml scoping")
    return model
