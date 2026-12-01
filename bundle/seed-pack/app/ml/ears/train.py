"""EARS: endemic-channel aberration detector (NHDW ML package).

WHO/EWARS "EARS" endemic channel (NOT the CDC C1/C2/C3 day-window variant):

    baseline (endemic_mean, endemic_sd) = mean + sd of the SAME ISO-week in
    the PRIOR years of history for this (woreda x disease) series.

    threshold  = endemic_mean + k * endemic_sd          (k = 3, param)
    outbreak_z = (observed - endemic_mean) / endemic_sd
    alarm_prob = clip( (observed - endemic_mean) / (2*k*endemic_sd), 0, 1 )

The predicted endemic level IS the forecast: pred_cases_mean = endemic_mean,
with a 95 % band of endemic_mean +/- 1.96*endemic_sd. One row per (woreda x
disease x ISO-week) so the surveillance widgets can draw the endemic channel
across the season (the reference ml_predictions is a per-week audit log).

Baseline choice is made PER TARGET WEEK, never per series
---------------------------------------------------------
For a target week (year Y, ISO-week W):

  * same-week-multi-year: used only when the series holds ISO-week W in at
    least `min_history_years - 1` years strictly before Y. The baseline is
    those prior-year values of week W.
  * rolling-<N>w-fallback: otherwise, the N weeks (`fallback_window`, 8)
    immediately preceding the target week (the `mart_idsr_outbreaks`
    convention).

Only weeks strictly before the target enter a baseline (no look-ahead). A series
spanning 2025-W27..2026-W27 has two calendar years but holds a prior-year value
only for week 27, so every other week uses the rolling fallback. The default
`min_history_years` is 3: a same-week baseline needs at least two prior seasons,
so its sd is estimated from data instead of a one-value Poisson floor.

Package contract (bundle/seed-pack/app/ml/_template): train(df, params) returns a fitted
mlflow.pyfunc.PythonModel; predict(context, model_input, params) emits the flat
forecast schema. The package NEVER emits alarm_flag (the platform derives it,
alarm_prob >= 0.5) and NEVER serializes attrs (extra columns are folded into the
attrs jsonb by the runner). Reference: docs/ewars-reference-models.md (EARS row).
Re-authored from the published spec; no third-party code copied.
"""
from __future__ import annotations

from datetime import date

import mlflow.pyfunc
import numpy as np
import pandas as pd

MODEL_NAME = "ears"
MODEL_VERSION = "v2"

# Canonical flat-schema columns (NO alarm_flag, NO attrs; see module docstring).
# Any additional columns the model returns are folded into attrs by the runner.
FLAT_COLUMNS = [
    "disease", "district", "year", "week",
    "pred_cases_mean", "pred_cases_sd", "pred_cases_lwr95",
    "pred_cases_median", "pred_cases_upr95",
    "endemic_mean", "endemic_sd", "outbreak_z",
    "alarm_threshold", "alarm_prob", "n_draws",
]


def _safe_sd(values: np.ndarray, mean: float) -> float:
    """Endemic sd with a Poisson floor when the sample is degenerate."""
    values = np.asarray(values, dtype=float)
    sd = float(np.std(values, ddof=1)) if values.size >= 2 else 0.0
    if not np.isfinite(sd) or sd <= 0.0:
        sd = float(np.sqrt(max(mean, 1.0)))
    return sd


def _week_index(year: int, week: int) -> int:
    """Absolute ISO-week number (Monday ordinal // 7), so weeks compare in time
    across year boundaries and 52/53-week years."""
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
                    fallback_window: int) -> tuple[np.ndarray, str]:
    """Baseline values + branch label for target row i. Uses only rows that lie
    strictly before the target week."""
    need_prior_years = max(1, int(min_history_years) - 1)
    same_week_prior = (weeks == weeks[i]) & (years < years[i]) & (idx < idx[i])
    if np.unique(years[same_week_prior]).size >= need_prior_years:
        return cases[same_week_prior], "same-week-multi-year"
    window = (idx >= idx[i] - fallback_window) & (idx < idx[i])
    return cases[window], f"rolling-{fallback_window}w-fallback"


class EarsModel(mlflow.pyfunc.PythonModel):
    """Endemic-channel detector. Stateless: baselines are derived from the
    full-history feature frame at predict() time (the batch query returns all
    weeks). Params (k, min_history_years, fallback_window) are frozen at
    train(); `k` may be overridden at predict time."""

    def __init__(self, k: float = 3.0, min_history_years: int = 3,
                 fallback_window: int = 8):
        self.k = float(k)
        self.min_history_years = int(min_history_years)
        self.fallback_window = int(fallback_window)
        self.name = MODEL_NAME
        self.version = MODEL_VERSION

    def predict(self, context, model_input, params=None):  # noqa: D401
        params = params or {}
        k = float(params.get("k", self.k))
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
                                             self.fallback_window)
                if base.size == 0:
                    # first week of a series: nothing precedes it, no alarm
                    mean = obs
                    sd = float(np.sqrt(max(obs, 1.0)))
                else:
                    mean = float(np.mean(base))
                    sd = _safe_sd(base, mean)

                threshold = mean + k * sd
                z = (obs - mean) / sd if sd > 0 else 0.0
                alarm_prob = float(np.clip((obs - mean) / (2.0 * k * sd), 0.0, 1.0)) if sd > 0 else 0.0
                rows.append({
                    "disease": disease, "district": district,
                    "year": int(years[i]), "week": int(weeks[i]),
                    "pred_cases_mean": mean, "pred_cases_sd": sd,
                    "pred_cases_lwr95": max(0.0, mean - 1.96 * sd),
                    "pred_cases_median": mean,
                    "pred_cases_upr95": mean + 1.96 * sd,
                    "endemic_mean": mean, "endemic_sd": sd,
                    "outbreak_z": z, "alarm_threshold": threshold,
                    "alarm_prob": alarm_prob, "n_draws": np.nan,
                    # extras -> folded into attrs jsonb by the runner
                    "observed_cases": obs, "baseline_kind": kind,
                    "n_baseline": int(base.size), "k": k,
                })

        return pd.DataFrame(rows)


def train(df: pd.DataFrame, params: dict) -> mlflow.pyfunc.PythonModel:
    """Return a fitted EARS pyfunc model. EARS is parameter-free; 'training'
    freezes hyperparameters. The runner logs + registers the returned instance
    and calls predict(context, feature_df) on every batch."""
    params = params or {}
    model = EarsModel(
        k=params.get("k", 3.0),
        min_history_years=params.get("min_history_years", 3),
        fallback_window=params.get("fallback_window", 8),
    )
    if model.predict(None, df).empty:
        raise ValueError("training frame produced zero forecast rows; check feature_spec.yaml scoping")
    return model
