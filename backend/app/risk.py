"""Pure risk calculations: returns, covariance, correlation, attribution.

All reported risk outputs derive from one annualized covariance matrix S.
Nothing here rounds, normalizes weights, or drops holdings.

Definitions (spec Appendix A):
    daily simple return  r_t = P_t / P_{t-1} - 1
    C                    sample covariance of aligned returns, denominator n-1
    S                    = 252 * C  (annualized)
    sigma_p              = sqrt(w' S w)
    standalone vol_i     = sqrt(S_ii)
    RC_i                 = w_i (S w)_i / sigma_p      (sum_i RC_i = sigma_p)
    fraction_i           = RC_i / sigma_p             (sum_i fraction_i = 1)
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np

TRADING_DAYS_PER_YEAR = 252
# At or below this portfolio volatility (annualized, as a fraction) percentage
# contributions are reported as null. Signed contributions are still reported
# whenever volatility is positive.
VOLATILITY_EPSILON = 1e-12
# Variances at or below this (annualized) make correlation undefined.
VARIANCE_EPSILON = 1e-20
# Eigenvalue tolerance, relative to the largest absolute eigenvalue, when
# checking that a covariance matrix is positive semidefinite.
PSD_RELATIVE_TOLERANCE = 1e-10


class RiskInputError(ValueError):
    """Inputs that the risk engine cannot use (shape, finiteness, too few rows)."""


def simple_returns(prices: np.ndarray) -> np.ndarray:
    """Simple returns of consecutive rows. ``prices`` is (T, N); result is (T-1, N).

    NaN in either endpoint propagates to NaN, so a missing close invalidates
    both the return ending on it and the return starting from it.
    """
    prices = np.asarray(prices, dtype=float)
    if prices.ndim != 2:
        raise RiskInputError("prices must be a 2-D array (sessions x assets)")
    return prices[1:] / prices[:-1] - 1.0


def sample_covariance(returns: np.ndarray) -> np.ndarray:
    """Centered sample covariance with denominator n-1 on complete rows only."""
    returns = np.asarray(returns, dtype=float)
    if returns.ndim != 2:
        raise RiskInputError("returns must be a 2-D array (observations x assets)")
    if not np.all(np.isfinite(returns)):
        raise RiskInputError("returns must be complete-case and finite")
    n = returns.shape[0]
    if n < 2:
        raise RiskInputError("at least two return observations are required")
    centered = returns - returns.mean(axis=0)
    cov = centered.T @ centered / (n - 1)
    return (cov + cov.T) / 2.0  # exact symmetry


def annualize_covariance(daily_cov: np.ndarray) -> np.ndarray:
    return np.asarray(daily_cov, dtype=float) * TRADING_DAYS_PER_YEAR


def check_covariance(cov: np.ndarray) -> None:
    cov = np.asarray(cov, dtype=float)
    if cov.ndim != 2 or cov.shape[0] != cov.shape[1]:
        raise RiskInputError("covariance must be square")
    if not np.all(np.isfinite(cov)):
        raise RiskInputError("covariance must be finite")
    if not np.array_equal(cov, cov.T):
        raise RiskInputError("covariance must be symmetric")
    eig = np.linalg.eigvalsh(cov)
    scale = max(float(np.max(np.abs(eig))), 1.0e-300)
    if eig.min() < -PSD_RELATIVE_TOLERANCE * scale:
        raise RiskInputError("covariance must be positive semidefinite")


def correlation_from_covariance(cov: np.ndarray) -> list[list[float | None]]:
    """Correlation matrix; entries involving a zero-variance asset are None.

    Diagonal entries are exactly 1 where defined. Perfect correlations between
    distinct assets are retained (only clipped to [-1, 1] against rounding).
    """
    cov = np.asarray(cov, dtype=float)
    var = np.diag(cov)
    n = cov.shape[0]
    out: list[list[float | None]] = []
    for i in range(n):
        row: list[float | None] = []
        for j in range(n):
            if var[i] <= VARIANCE_EPSILON or var[j] <= VARIANCE_EPSILON:
                row.append(None)
            elif i == j:
                row.append(1.0)
            else:
                rho = cov[i, j] / np.sqrt(var[i] * var[j])
                row.append(float(np.clip(rho, -1.0, 1.0)))
        out.append(row)
    return out


@dataclass(frozen=True)
class PortfolioRisk:
    weights: np.ndarray
    volatility: float  # annualized, fraction (0.15 == 15%)
    standalone_volatility: np.ndarray
    risk_contribution: np.ndarray  # annualized vol units; sums to volatility
    risk_contribution_fraction: np.ndarray | None  # sums to 1; None if vol ~ 0


def portfolio_risk(weights: np.ndarray, annual_cov: np.ndarray) -> PortfolioRisk:
    """Portfolio volatility and signed Euler risk attribution under one matrix."""
    w = np.asarray(weights, dtype=float)
    S = np.asarray(annual_cov, dtype=float)
    if w.ndim != 1 or S.shape != (w.size, w.size):
        raise RiskInputError("weights and covariance dimensions do not match")
    if not np.all(np.isfinite(w)):
        raise RiskInputError("weights must be finite")
    check_covariance(S)

    marginal = S @ w
    variance = float(w @ marginal)
    # PSD within tolerance can still give a tiny negative quadratic form.
    variance = max(variance, 0.0)
    vol = float(np.sqrt(variance))
    standalone = np.sqrt(np.clip(np.diag(S), 0.0, None))

    if vol == 0.0:
        return PortfolioRisk(w, vol, standalone, np.zeros_like(w), None)
    rc = w * marginal / vol
    frac = None if vol <= VOLATILITY_EPSILON else rc / vol
    return PortfolioRisk(w, vol, standalone, rc, frac)
