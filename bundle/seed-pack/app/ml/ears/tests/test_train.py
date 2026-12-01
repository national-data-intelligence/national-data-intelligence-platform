"""EARS package self-test: tiny frame -> train() -> predict() -> flat schema.
Asserts the canonical forecast surface, that alarm_flag/attrs are NOT emitted,
the per-week baseline branches, no look-ahead, alarm behaviour and predict-time
param override. Offline; no DB/network."""
from __future__ import annotations

import sys
from datetime import date
from pathlib import Path

import numpy as np
import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from train import FLAT_COLUMNS, EarsModel, train  # noqa: E402


def _row(yr, wk, cases, woreda="WoR001", disease="MEAS"):
    return {
        "woreda_uid": woreda, "disease_code": disease,
        "year": yr, "week": wk,
        "week_start": pd.Timestamp(date.fromisocalendar(yr, wk, 1)),
        "cases": int(cases),
        "rainfall_mm": 5.0, "temp_celsius": 22.0,
        "humidity_pct": 60.0, "population": None,
    }


def _frame(n_years: int, n_weeks: int = 20, seed: int = 0) -> pd.DataFrame:
    rng = np.random.default_rng(seed)
    return pd.DataFrame([_row(yr, wk, rng.poisson(10))
                         for yr in range(2022, 2022 + n_years)
                         for wk in range(1, n_weeks + 1)])


def _span_frame(values) -> pd.DataFrame:
    """Consecutive ISO weeks from 2025-W27 (the live shape: 53 weeks to 2026-W27)."""
    start = date.fromisocalendar(2025, 27, 1)
    rows = []
    for j, v in enumerate(values):
        y, w, _ = date.fromordinal(start.toordinal() + 7 * j).isocalendar()
        rows.append(_row(y, w, v))
    return pd.DataFrame(rows)


def _poisson_span(seed: int = 1, n: int = 53) -> pd.DataFrame:
    return _span_frame(np.random.default_rng(seed).poisson(10, n))


def _key(out, year, week):
    return out[(out["year"] == year) & (out["week"] == week)].iloc[0]


def test_train_returns_pyfunc_model():
    import mlflow.pyfunc
    m = train(_frame(1), {"k": 3.0})
    assert isinstance(m, (EarsModel, mlflow.pyfunc.PythonModel))
    assert m.k == 3.0


def test_flat_schema_and_no_forbidden_columns():
    df = _frame(1)
    out = train(df, {}).predict(None, df)
    assert not out.empty and len(out) == len(df)
    for c in FLAT_COLUMNS:
        assert c in out.columns, f"missing canonical column {c}"
    assert "alarm_flag" not in out.columns          # platform derives it
    assert "attrs" not in out.columns               # runner folds extras
    assert not out.duplicated(["disease", "district", "year", "week"]).any()
    assert out["alarm_prob"].between(0, 1).all()


def test_two_calendar_years_53_weeks_uses_rolling_fallback():
    df = _poisson_span()
    assert len(df) == 53 and df["year"].nunique() == 2
    out = train(df, {}).predict(None, df)
    assert set(out["baseline_kind"]) == {"rolling-8w-fallback"}
    # only the first week has no preceding data; every later week has a baseline
    assert (out["n_baseline"].iloc[1:] > 0).all()
    assert (out["n_baseline"].iloc[8:] == 8).all()
    same = np.isclose(out["pred_cases_mean"], out["observed_cases"])
    assert same.sum() <= 5, f"expected == observed on {same.sum()} of 53 weeks"
    # with min_history_years=2 only 2026-W27 has a prior-year week 27
    loose = train(df, {"min_history_years": 2}).predict(None, df)
    multi = loose[loose["baseline_kind"] == "same-week-multi-year"]
    assert list(zip(multi["year"], multi["week"])) == [(2026, 27)]
    assert int(multi["n_baseline"].iloc[0]) == 1


def test_no_look_ahead():
    df = _poisson_span()
    m = train(df, {})
    full = m.predict(None, df)
    cut = 30
    # (a) predictions up to week `cut` equal those from the truncated history
    trunc = m.predict(None, df.iloc[:cut + 1])
    cols = ["pred_cases_mean", "pred_cases_sd", "alarm_threshold", "alarm_prob"]
    np.testing.assert_allclose(full.iloc[:cut + 1][cols].to_numpy(float),
                               trunc[cols].to_numpy(float))
    # (b) inflating later weeks never changes earlier predictions
    bumped = df.copy()
    bumped.loc[bumped.index[cut + 1:], "cases"] *= 50
    later = m.predict(None, bumped)
    np.testing.assert_allclose(full.iloc[:cut + 1][cols].to_numpy(float),
                               later.iloc[:cut + 1][cols].to_numpy(float))
    # (c) same holds on a multi-year series: an earlier year never sees a later one
    multi = _frame(3, n_weeks=52)
    mm = train(multi, {})
    a = mm.predict(None, multi)
    b = mm.predict(None, multi[multi["year"] < 2024])
    first_two = a[a["year"] < 2024]
    np.testing.assert_allclose(first_two[cols].to_numpy(float), b[cols].to_numpy(float))


def test_true_multi_year_uses_same_week_branch():
    df = _frame(3, n_weeks=52)
    out = train(df, {}).predict(None, df)
    last = out[out["year"] == 2024]
    assert set(last["baseline_kind"]) == {"same-week-multi-year"}
    assert (last["n_baseline"] == 2).all()
    early = out[out["year"] < 2024]
    assert set(early["baseline_kind"]) == {"rolling-8w-fallback"}
    # baseline of 2024-W10 = the 2022 and 2023 week-10 values
    row = _key(out, 2024, 10)
    prior = df[(df["week"] == 10) & (df["year"] < 2024)]["cases"].mean()
    assert np.isclose(row["endemic_mean"], prior)
    # with min_history_years=2 one prior year is enough
    loose = train(df, {"min_history_years": 2}).predict(None, df)
    assert set(loose[loose["year"] >= 2023]["baseline_kind"]) == {"same-week-multi-year"}


def test_single_spike_fires_alarm():
    values = [9, 10, 11] * 18                     # 54 values, steady level ~10
    values[40] = 60
    df = _span_frame(values[:53])
    out = train(df, {}).predict(None, df)
    flagged = out.index[out["alarm_prob"] >= 0.5].tolist()
    assert flagged == [40], flagged
    assert out.loc[40, "alarm_prob"] == 1.0
    assert out.loc[40, "endemic_mean"] < 12


def test_flat_series_no_alarm():
    df = _span_frame([10] * 53)
    out = train(df, {}).predict(None, df)
    assert (out["alarm_prob"] == 0).all()
    assert np.isclose(out["endemic_mean"], 10).all()


def test_alarm_param_override():
    df = _poisson_span()
    df.loc[df.index[-1], "cases"] = 500
    m = train(df, {})
    loose = m.predict(None, df, params={"k": 1.0})
    strict = m.predict(None, df, params={"k": 30.0})
    assert (loose["alarm_prob"] >= 0.5).any()       # spike alarms at low k
    assert (strict["alarm_prob"] <= loose["alarm_prob"] + 1e-9).all()


if __name__ == "__main__":
    test_train_returns_pyfunc_model()
    test_flat_schema_and_no_forbidden_columns()
    test_two_calendar_years_53_weeks_uses_rolling_fallback()
    test_no_look_ahead()
    test_true_multi_year_uses_same_week_branch()
    test_single_spike_fires_alarm()
    test_flat_series_no_alarm()
    test_alarm_param_override()
    print("ears self-tests passed")
