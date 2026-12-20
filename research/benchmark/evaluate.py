"""QLIKE, paired differences, calibration, block bootstrap and the §6 gate."""

from __future__ import annotations

import math

import numpy as np

from .config import Portfolio
from .walkforward import OriginResult

CANDIDATES = ("M1", "M2")
DELTA_BAR = -0.02
CAL_LOW, CAL_HIGH = 0.80, 1.25
GROUP_MAX_DELTA = 0.05
MIN_HOLDOUT_ORIGINS = 30
BOOT_BLOCK, BOOT_REPS, BOOT_SEED, BOOT_LEVEL = 3, 10_000, 2026, 95.0


def qlike(f: float, y: float) -> float:
    if not (f > 0 and y >= 0):
        raise ValueError("QLIKE needs f > 0 and y >= 0")
    return math.log(f) + y / f


def per_origin_delta(r: OriginResult, model: str, pids: list[str]) -> float:
    """Equal-weight average over ``pids`` of L(model) - L(M0) at one origin."""
    return float(np.mean([qlike(r.f[model][p], r.y[p]) - qlike(r.f["M0"][p], r.y[p]) for p in pids]))


def per_origin_qlike(r: OriginResult, model: str, pids: list[str]) -> float:
    return float(np.mean([qlike(r.f[model][p], r.y[p]) for p in pids]))


def calibration_ratio(results: list[OriginResult], model: str, pids: list[str]) -> float:
    f = sum(r.f[model][p] for r in results for p in pids)
    y = sum(r.y[p] for r in results for p in pids)
    return f / y


def block_bootstrap_upper(deltas: np.ndarray, block: int = BOOT_BLOCK, reps: int = BOOT_REPS,
                          seed: int = BOOT_SEED, level: float = BOOT_LEVEL) -> float:
    """Upper endpoint of a one-sided moving-block bootstrap interval for the mean.

    Blocks of ``block`` contiguous origins start uniformly at one of the
    n-block+1 positions; ceil(n/block) blocks are concatenated and truncated
    to n. Returns the ``level`` percentile of the replicate means.
    """
    d = np.asarray(deltas, dtype=float)
    n = d.size
    if n < block:
        raise ValueError("too few origins for the block bootstrap")
    rng = np.random.default_rng(seed)
    nb = math.ceil(n / block)
    starts = rng.integers(0, n - block + 1, size=(reps, nb))
    idx = (starts[:, :, None] + np.arange(block)).reshape(reps, nb * block)[:, :n]
    return float(np.percentile(d[idx].mean(axis=1), level))


def summarize(results: list[OriginResult], portfolios: list[Portfolio], groups: list[str],
              bootstrap: bool) -> dict:
    """Primary and secondary statistics over matched origins."""
    matched = [r for r in results if r.matched]
    pids = [p.id for p in portfolios]
    out: dict = {
        "grid_origins": len(results),
        "matched_origins": len(matched),
        "excluded_origins": [
            {"origin": r.origin.origin.isoformat(), "reasons": r.reasons} for r in results if not r.matched
        ],
        "models": {},
        "per_origin": [],
    }
    if not matched:
        return out
    for m in ("M0", *CANDIDATES):
        q = np.array([per_origin_qlike(r, m, pids) for r in matched])
        pairs_f = np.array([r.f[m][p] for r in matched for p in pids])
        pairs_y = np.array([r.y[p] for r in matched for p in pids])
        entry = {
            "mean_qlike": float(q.mean()),
            "calibration_ratio": calibration_ratio(matched, m, pids),
            "forecast_mse": float(np.mean((pairs_f - pairs_y) ** 2)),
            "mean_predicted_annual_vol": float(np.mean(np.sqrt(252 * pairs_f))),
            "mean_realized_annual_vol": float(np.mean(np.sqrt(252 * pairs_y))),
            "groups": {},
        }
        for g in groups:
            gp = [p.id for p in portfolios if p.group == g]
            entry["groups"][g] = {"mean_qlike": float(np.mean([per_origin_qlike(r, m, gp) for r in matched])),
                                  "calibration_ratio": calibration_ratio(matched, m, gp)}
            if m != "M0":
                entry["groups"][g]["mean_delta"] = float(np.mean([per_origin_delta(r, m, gp) for r in matched]))
        if m != "M0":
            deltas = np.array([per_origin_delta(r, m, pids) for r in matched])
            entry["mean_delta"] = float(deltas.mean())
            if bootstrap:
                entry["bootstrap_upper_95"] = block_bootstrap_upper(deltas)
        out["models"][m] = entry
    for r in matched:
        out["per_origin"].append({
            "origin": r.origin.origin.isoformat(),
            **{f"qlike_{m}": per_origin_qlike(r, m, pids) for m in ("M0", *CANDIDATES)},
            **{f"delta_{m}": per_origin_delta(r, m, pids) for m in CANDIDATES},
        })
    return out


def select_on_development(dev: dict) -> dict:
    """Pre-registered rule: eligible if mean Delta <= -0.02 and calibration in range;
    pick the eligible model with lower mean QLIKE; otherwise no candidate."""
    checks = {}
    for m in CANDIDATES:
        e = dev["models"][m]
        checks[m] = {
            "mean_delta": e["mean_delta"],
            "delta_ok": e["mean_delta"] <= DELTA_BAR,
            "calibration_ratio": e["calibration_ratio"],
            "calibration_ok": CAL_LOW <= e["calibration_ratio"] <= CAL_HIGH,
        }
        checks[m]["eligible"] = checks[m]["delta_ok"] and checks[m]["calibration_ok"]
    eligible = [m for m in CANDIDATES if checks[m]["eligible"]]
    chosen = min(eligible, key=lambda m: dev["models"][m]["mean_qlike"]) if eligible else None
    return {"checks": checks, "candidate": chosen}


def holdout_gate(hold: dict, candidate: str | None) -> dict:
    """All five pre-registered promotion criteria for the frozen candidate."""
    if candidate is None:
        return {"candidate": None, "promoted": False,
                "note": "No candidate passed development; M0 remains the default."}
    e = hold["models"][candidate]
    crit = {
        "1_min_origins": {"value": hold["matched_origins"], "pass": hold["matched_origins"] >= MIN_HOLDOUT_ORIGINS},
        "2_mean_delta": {"value": e["mean_delta"], "pass": e["mean_delta"] <= DELTA_BAR},
        "3_bootstrap_upper": {"value": e["bootstrap_upper_95"], "pass": e["bootstrap_upper_95"] < 0},
        "4_calibration": {"value": e["calibration_ratio"], "pass": CAL_LOW <= e["calibration_ratio"] <= CAL_HIGH},
        "5_group_max_delta": {"value": max(g["mean_delta"] for g in e["groups"].values()),
                              "pass": all(g["mean_delta"] <= GROUP_MAX_DELTA for g in e["groups"].values())},
    }
    return {"candidate": candidate, "criteria": crit, "promoted": all(c["pass"] for c in crit.values())}
