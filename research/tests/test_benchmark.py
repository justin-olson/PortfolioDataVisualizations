from __future__ import annotations

from datetime import date

import benchmark  # noqa: F401  (puts backend on sys.path)
import numpy as np
import pandas as pd
import pytest
from sklearn.covariance import ledoit_wolf

from benchmark.config import Portfolio, load_prereg
from benchmark.evaluate import (block_bootstrap_upper, holdout_gate, qlike, select_on_development,
                                summarize)
from benchmark.grid import build_grid, sessions_between
from benchmark.models import forecast_variance, m0_sample, m1_ewma, m2_ledoit_wolf
from benchmark.walkforward import evaluate_origin, target_variance

from app.risk import sample_covariance

PRE = load_prereg()
RNG = np.random.default_rng(7)


# ---------------- pre-registration and grid ----------------

def test_prereg_weights_sum_to_one_and_use_panel():
    for p in PRE.portfolios:
        assert abs(sum(p.weights) - 1) < 1e-12
        assert set(p.symbols) <= set(PRE.symbols)
        assert p.group in PRE.groups
    assert {p.group for p in PRE.portfolios} == set(PRE.groups)


def test_grid_matches_preregistration():
    grid = build_grid(PRE)
    hold = [o for o in grid if o.split == "holdout"]
    dev = [o for o in grid if o.split == "development"]
    assert len(hold) == PRE.raw["walk_forward"]["holdout"]["expected_grid_origins"] == 35
    assert hold[0].targets[0] == date(2023, 1, 3)
    assert hold[-1].targets[-1] <= date(2025, 12, 31)
    assert dev[0].origin >= date(2005, 12, 1)
    assert dev[-1].targets[-1] <= date(2022, 12, 30) < hold[0].targets[0]
    sessions = sessions_between(date(2005, 1, 3), date(2025, 12, 31))
    pos = {d: i for i, d in enumerate(sessions)}
    for o in grid:
        assert len(o.targets) == 21
        assert pos[o.targets[0]] == pos[o.origin] + 1
        assert pos[o.targets[-1]] - pos[o.targets[0]] == 20
    for a, b in zip(grid, grid[1:]):  # contiguous, non-overlapping blocks
        assert pos[b.targets[0]] == pos[a.targets[-1]] + 1


# ---------------- models ----------------

def test_m0_is_production_estimator():
    x = RNG.standard_normal((252, 4)) * 0.01
    assert np.array_equal(m0_sample(x), sample_covariance(x))


def test_m1_is_the_production_forecast_estimator():
    # The product's forecast (app.risk.ewma_covariance) must be exactly the
    # estimator that passed the holdout, with the pre-registered parameters.
    from app.risk import EWMA_INIT_RETURNS, EWMA_LAMBDA, FORECAST_HORIZON_SESSIONS, ewma_covariance

    x = RNG.standard_normal((252, 4)) * 0.01
    assert np.array_equal(m1_ewma(x), ewma_covariance(x))
    assert (EWMA_LAMBDA, EWMA_INIT_RETURNS) == (0.94, 20)
    assert FORECAST_HORIZON_SESSIONS == PRE.raw["walk_forward"]["horizon_sessions"]


def test_product_forecast_matches_benchmark_forecast_variance():
    # The product evaluates w' C w from the portfolio return series instead of
    # the matrix; on every benchmark portfolio it must give the benchmark's f.
    from app.risk import forecast_volatility_from_returns

    x = RNG.standard_normal((252, len(PRE.symbols))) @ RNG.standard_normal((len(PRE.symbols),) * 2) * 0.003
    col = {s: i for i, s in enumerate(PRE.symbols)}
    for p in PRE.portfolios:
        R = x[:, [col[s] for s in p.symbols]]
        w = np.array(p.weights)
        f = forecast_variance(m1_ewma(R), w)
        assert forecast_volatility_from_returns(w, R).daily_variance == pytest.approx(f, rel=1e-12)


def test_product_forecast_scope_matches_preregistered_panel():
    # The app tells users when a portfolio is outside what was tested; its copy
    # of the panel must match the frozen pre-registration.
    from app.analysis import (BENCHMARK_MAX_HOLDINGS, BENCHMARK_MIN_HOLDINGS, BENCHMARK_PORTFOLIOS,
                              BENCHMARK_SYMBOLS, _forecast_scope_notes)

    assert BENCHMARK_PORTFOLIOS == {p.id: dict(zip(p.symbols, p.weights)) for p in PRE.portfolios}
    assert BENCHMARK_SYMBOLS == set(PRE.symbols)
    sizes = [len(p.symbols) for p in PRE.portfolios]
    assert (BENCHMARK_MIN_HOLDINGS, BENCHMARK_MAX_HOLDINGS) == (min(sizes), max(sizes))
    for p in PRE.portfolios:
        assert _forecast_scope_notes(list(p.symbols), list(p.weights)) == []


def test_m1_recursion_by_hand():
    x = RNG.standard_normal((30, 3)) * 0.01
    c = sample_covariance(x[:20])  # centered n-1 seed
    for r in x[20:]:
        c = 0.94 * c + 0.06 * np.outer(r, r)  # zero-mean updates
    assert np.allclose(m1_ewma(x), c, rtol=0, atol=1e-18)


def test_m1_updates_are_not_demeaned():
    x = RNG.standard_normal((40, 2)) * 0.01
    shifted = x.copy()
    shifted[20:] += 0.05  # a mean shift after the seed changes the zero-mean EWMA
    assert not np.allclose(m1_ewma(x), m1_ewma(shifted))


def test_m2_matches_sklearn_and_textbook_formula():
    x = RNG.standard_normal((252, 5)) * 0.01
    got = m2_ledoit_wolf(x)
    assert np.allclose(got, ledoit_wolf(x)[0], rtol=0, atol=1e-18)
    # Ledoit-Wolf (2004) written out: centered, denominator n, target mu*I.
    n, p = x.shape
    xc = x - x.mean(0)
    s = xc.T @ xc / n
    mu = np.trace(s) / p
    d2 = np.sum((s - mu * np.eye(p)) ** 2)
    b2 = sum(np.sum((np.outer(r, r) - s) ** 2) for r in xc) / n**2
    shrink = min(b2, d2) / d2
    assert np.allclose(got, shrink * mu * np.eye(p) + (1 - shrink) * s, rtol=1e-10, atol=0)


# ---------------- evaluation ----------------

def test_qlike_minimized_at_truth_and_rejects_bad_input():
    assert qlike(2.0, 2.0) < qlike(1.5, 2.0) and qlike(2.0, 2.0) < qlike(2.5, 2.0)
    with pytest.raises(ValueError):
        qlike(0.0, 1.0)


def test_bootstrap_is_deterministic_and_sensible():
    d = np.full(35, -0.05) + RNG.standard_normal(35) * 0.01
    a, b = block_bootstrap_upper(d), block_bootstrap_upper(d)
    assert a == b and d.mean() < a < 0
    assert block_bootstrap_upper(np.full(35, 0.1)) == pytest.approx(0.1)


def _dev(m1_delta, m1_cal, m2_delta, m2_cal, m1_q=-9.0, m2_q=-9.1):
    return {"models": {"M1": {"mean_delta": m1_delta, "calibration_ratio": m1_cal, "mean_qlike": m1_q},
                       "M2": {"mean_delta": m2_delta, "calibration_ratio": m2_cal, "mean_qlike": m2_q}}}


def test_selection_rule():
    assert select_on_development(_dev(-0.01, 1.0, -0.01, 1.0))["candidate"] is None
    assert select_on_development(_dev(-0.05, 1.3, -0.01, 1.0))["candidate"] is None  # miscalibrated
    assert select_on_development(_dev(-0.05, 1.0, -0.01, 1.0))["candidate"] == "M1"
    assert select_on_development(_dev(-0.05, 1.0, -0.06, 1.0))["candidate"] == "M2"  # lower QLIKE


def _hold(n, delta, upper, cal, groups):
    return {"matched_origins": n, "models": {"M1": {
        "mean_delta": delta, "bootstrap_upper_95": upper, "calibration_ratio": cal,
        "groups": {g: {"mean_delta": v} for g, v in groups.items()}}}}


def test_holdout_gate_requires_all_five():
    good = dict(n=35, delta=-0.05, upper=-0.01, cal=1.0, groups={"a": -0.1, "b": 0.04})
    assert holdout_gate(_hold(**good), "M1")["promoted"]
    for k, v in [("n", 29), ("delta", -0.019), ("upper", 0.0), ("cal", 0.79), ("groups", {"a": -0.1, "b": 0.06})]:
        assert not holdout_gate(_hold(**{**good, k: v}), "M1")["promoted"], k
    assert not holdout_gate(_hold(**good), None)["promoted"]


# ---------------- walk-forward on synthetic prices ----------------

def _synthetic(symbols, start=date(2004, 1, 2), end=date(2007, 12, 31)):
    days = sessions_between(start, end)
    idx = pd.to_datetime(days)
    return {s: pd.Series(100 * np.cumprod(1 + RNG.standard_normal(len(days)) * 0.01), index=idx) for s in symbols}


PF = [Portfolio("A", "g", ("X", "Y"), (0.6, 0.4)), Portfolio("B", "g", ("Y", "Z"), (0.5, 0.5))]
ORIGIN = next(o for o in build_grid(PRE) if o.origin.year == 2006)


def test_target_variance_by_hand():
    prices = _synthetic(["X", "Y", "Z"])
    y, why = target_variance(prices, PF[0], ORIGIN)
    days = [ORIGIN.origin, *ORIGIN.targets]
    p = np.column_stack([prices[s][pd.to_datetime(days)].to_numpy() for s in ("X", "Y")])
    port = (p[1:] / p[:-1] - 1) @ np.array([0.6, 0.4])
    assert why is None and y == pytest.approx(np.mean(port**2), rel=1e-14)


def test_no_lookahead_future_prices_do_not_change_forecasts():
    prices = _synthetic(["X", "Y", "Z"])
    base = evaluate_origin(prices, PF, ORIGIN)
    shocked = {s: v.copy() for s, v in prices.items()}
    for v in shocked.values():
        v[v.index.date > ORIGIN.origin] *= 3.0  # only the future changes
    after = evaluate_origin(shocked, PF, ORIGIN)
    assert base.matched and after.matched
    assert base.f == after.f


def test_origin_excluded_for_all_portfolios_on_missing_target():
    prices = _synthetic(["X", "Y", "Z"])
    prices["Z"] = prices["Z"].drop(pd.Timestamp(ORIGIN.targets[5]))
    r = evaluate_origin(prices, PF, ORIGIN)
    assert not r.matched and any("B target" in x for x in r.reasons)
    s = summarize([r], PF, ["g"], bootstrap=False)
    assert s["matched_origins"] == 0 and s["excluded_origins"][0]["origin"] == ORIGIN.origin.isoformat()


def test_origin_excluded_when_window_fails_policy():
    prices = _synthetic(["X", "Y", "Z"])
    w = prices["X"]
    gap = (w.index.date <= ORIGIN.origin) & (w.index.date > date(ORIGIN.origin.year - 1, 6, 1))
    prices["X"] = w[~gap | (np.arange(len(w)) % 10 != 0)]  # ~10% missing closes in window
    r = evaluate_origin(prices, PF, ORIGIN)
    assert not r.matched and any("A window" in x for x in r.reasons)


# ---------------- review fixes: thin holdout, guard order, verify ----------------

def test_gate_fails_cleanly_with_zero_or_few_matched_origins():
    prices = _synthetic(["X", "Y", "Z"])
    origins = [o for o in build_grid(PRE) if o.origin.year == 2006][:2]
    results = [evaluate_origin(prices, PF, o) for o in origins]
    s = summarize(results, PF, ["g"], bootstrap=True)  # 2 origins < one block of 3
    assert s["matched_origins"] == 2 and s["models"]["M1"]["bootstrap_upper_95"] is None
    gate = holdout_gate(s, "M1")
    assert not gate["promoted"] and gate["criteria"]["3_bootstrap_upper"] == {"value": None, "pass": False}
    assert "Inconclusive" in gate["note"]
    empty = summarize([], PF, ["g"], bootstrap=True)
    gate0 = holdout_gate(empty, "M1")
    assert not gate0["promoted"] and gate0["matched_origins"] == 0
    assert all(c["value"] is None for k, c in gate0["criteria"].items() if k != "1_min_origins")


def _guarded_main(monkeypatch, tmp_path, dev_artifact, step, hold_artifact=None):
    import json as _json

    from benchmark import run as runmod

    dev, hold = tmp_path / "dev.json", tmp_path / "hold.json"
    dev.write_text(_json.dumps(dev_artifact))
    if hold_artifact is not None:
        hold.write_text(_json.dumps(hold_artifact))
    calls = []
    monkeypatch.setattr(runmod, "DEV_OUT", dev)
    monkeypatch.setattr(runmod, "HOLD_OUT", hold)
    monkeypatch.setattr(runmod, "RESULTS", tmp_path)
    monkeypatch.setattr(runmod, "_require_clean_tree", lambda: None)
    monkeypatch.setattr(runmod, "_committed_and_clean", lambda p: True)
    monkeypatch.setattr(runmod.data_mod, "load", lambda pre: ({}, {"snapshot_sha256": "snap",
                                                                    "downloaded_at_utc": "t", "yfinance_version": "v"}))
    monkeypatch.setattr(runmod, "_holdout", lambda *a: calls.append(a) or {"gate": {}, "code_commit": "new", "x": 2})
    return runmod, calls, hold


def test_holdout_refuses_mismatched_inputs_before_any_evaluation(monkeypatch, tmp_path):
    bad = {"prereg_sha256": "other", "data_snapshot_sha256": "snap", "selection": {"candidate": "M1"}}
    runmod, calls, hold = _guarded_main(monkeypatch, tmp_path, bad, "holdout")
    with pytest.raises(SystemExit, match="prereg_sha256"):
        runmod.main(["holdout"])
    assert calls == [] and not hold.exists()


def test_verify_compares_without_overwriting(monkeypatch, tmp_path):
    dev = {"prereg_sha256": PRE.sha256, "data_snapshot_sha256": "snap", "selection": {"candidate": "M1"}}
    committed = {**dev, "code_commit": "old", "x": 1, "gate": {}}
    runmod, calls, hold = _guarded_main(monkeypatch, tmp_path, dev, "verify", committed)
    before = hold.read_text()
    with pytest.raises(SystemExit):
        runmod.main(["verify"])  # x differs -> failure
    assert len(calls) == 1 and hold.read_text() == before
    with pytest.raises(SystemExit, match="one-shot"):
        runmod.main(["holdout"])  # existing result is never replaced
    assert hold.read_text() == before
