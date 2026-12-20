"""M0/M1/M2 daily covariance estimators on one aligned return window.

Each takes the complete-case (n, p) return matrix produced by the production
data policy and returns a daily covariance held constant over the horizon.
"""

from __future__ import annotations

import numpy as np
from sklearn.covariance import ledoit_wolf

from app.risk import check_covariance, sample_covariance

EWMA_LAMBDA = 0.94
EWMA_INIT_RETURNS = 20


def m0_sample(returns: np.ndarray) -> np.ndarray:
    """Production estimator: centered sample covariance, denominator n-1."""
    return sample_covariance(returns)


def m1_ewma(returns: np.ndarray, lam: float = EWMA_LAMBDA, init: int = EWMA_INIT_RETURNS) -> np.ndarray:
    """EWMA covariance.

    Mean convention (pre-registered): the seed is the production centered n-1
    sample covariance of the first ``init`` retained returns; every later
    update is zero-mean, C <- lam*C + (1-lam) r r' with r not demeaned. Only
    retained (complete-case) returns update the estimate, so a dropped
    session gets no update.
    """
    r = np.asarray(returns, dtype=float)
    if r.ndim != 2 or r.shape[0] <= init:
        raise ValueError(f"EWMA needs more than {init} returns")
    cov = sample_covariance(r[:init])
    for row in r[init:]:
        cov = lam * cov + (1.0 - lam) * np.outer(row, row)
    return (cov + cov.T) / 2.0


def m2_ledoit_wolf(returns: np.ndarray) -> np.ndarray:
    """scikit-learn's Ledoit-Wolf (2004) linear shrinkage toward mu*I.

    Centered (assume_centered=False); the empirical covariance inside it uses
    denominator n, as published. Symmetrized against float round-off.
    """
    cov, _ = ledoit_wolf(np.asarray(returns, dtype=float), assume_centered=False)
    return (cov + cov.T) / 2.0


MODELS = {"M0": m0_sample, "M1": m1_ewma, "M2": m2_ledoit_wolf}


def forecast_variance(cov: np.ndarray, weights: np.ndarray) -> float:
    """f = w' C w in daily variance units; requires a valid, positive result."""
    check_covariance(cov)
    w = np.asarray(weights, dtype=float)
    f = float(w @ cov @ w)
    if not np.isfinite(f) or f <= 0.0:
        raise ValueError(f"non-positive forecast variance {f}")
    return f
