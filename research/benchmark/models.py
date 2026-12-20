"""M0/M1/M2 daily covariance estimators on one aligned return window.

Each takes the complete-case (n, p) return matrix produced by the production
data policy and returns a daily covariance held constant over the horizon.
"""

from __future__ import annotations

import numpy as np
from sklearn.covariance import ledoit_wolf

from app.risk import EWMA_INIT_RETURNS, EWMA_LAMBDA, check_covariance, ewma_covariance, sample_covariance


def m0_sample(returns: np.ndarray) -> np.ndarray:
    """Production estimator: centered sample covariance, denominator n-1."""
    return sample_covariance(returns)


def m1_ewma(returns: np.ndarray, lam: float = EWMA_LAMBDA, init: int = EWMA_INIT_RETURNS) -> np.ndarray:
    """EWMA covariance: the production ``app.risk.ewma_covariance``.

    Mean convention (pre-registered): the seed is the production centered n-1
    sample covariance of the first ``init`` retained returns; every later
    update is zero-mean, C <- lam*C + (1-lam) r r' with r not demeaned. Only
    retained (complete-case) returns update the estimate, so a dropped
    session gets no update. The code moved to the backend after M1 was
    promoted, unchanged, so the product serves the estimator that was tested.
    """
    return ewma_covariance(returns, lam, init)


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
