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
# Percentage contributions are reported as null when portfolio volatility is
# at or below max(VOLATILITY_EPSILON, RELATIVE_VOLATILITY_EPSILON * gross),
# where gross = sum_i |w_i| * standalone_vol_i (the volatility with no
# diversification). The relative term makes the cutoff scale-aware, so a
# nearly hedged portfolio whose remaining volatility is rounding noise does not
# get meaningless shares. Signed contributions are still reported whenever
# volatility is positive.
VOLATILITY_EPSILON = 1e-12
RELATIVE_VOLATILITY_EPSILON = 1e-10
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


def _check_weights(w: np.ndarray, n: int) -> None:
    if w.ndim != 1 or w.size != n:
        raise RiskInputError("weights and covariance dimensions do not match")
    if not np.all(np.isfinite(w)):
        raise RiskInputError("weights must be finite")


def _attribute(w: np.ndarray, marginal: np.ndarray, variance: float, standalone: np.ndarray) -> PortfolioRisk:
    # PSD within tolerance can still give a tiny negative quadratic form.
    vol = float(np.sqrt(max(variance, 0.0)))
    if vol == 0.0:
        return PortfolioRisk(w, vol, standalone, np.zeros_like(w), None)
    rc = w * marginal / vol
    gross = float(np.abs(w) @ standalone)
    negligible = vol <= max(VOLATILITY_EPSILON, RELATIVE_VOLATILITY_EPSILON * gross)
    return PortfolioRisk(w, vol, standalone, rc, None if negligible else rc / vol)


def portfolio_risk(weights: np.ndarray, annual_cov: np.ndarray) -> PortfolioRisk:
    """Portfolio volatility and signed Euler risk attribution from a given matrix.

    Evaluating w'Sw on a precomputed matrix loses precision to cancellation for
    nearly hedged portfolios; prefer ``portfolio_risk_from_returns`` when the
    returns behind S are available.
    """
    w = np.asarray(weights, dtype=float)
    S = np.asarray(annual_cov, dtype=float)
    _check_weights(w, S.shape[0] if S.ndim == 2 else -1)
    check_covariance(S)
    marginal = S @ w
    standalone = np.sqrt(np.clip(np.diag(S), 0.0, None))
    return _attribute(w, marginal, float(w @ marginal), standalone)


def portfolio_risk_from_returns(weights: np.ndarray, returns: np.ndarray) -> PortfolioRisk:
    """Same quantities as ``portfolio_risk(w, 252 * sample_covariance(R))``.

    Computed from the centered portfolio return series p = R_c w instead of the
    quadratic form, so offsetting holdings cancel in the returns themselves:
        variance   = 252 * p'p / (n-1)
        (S w)_i    = 252 * R_c[:, i]'p / (n-1)
    Mathematically identical to the matrix route, numerically much more stable
    for nearly hedged portfolios. Use the same returns for every portfolio
    compared, so all results still derive from one covariance estimate.
    """
    R = np.asarray(returns, dtype=float)
    S = annualize_covariance(sample_covariance(R))  # also validates R
    w = np.asarray(weights, dtype=float)
    _check_weights(w, R.shape[1])
    check_covariance(S)
    centered = R - R.mean(axis=0)
    scale = TRADING_DAYS_PER_YEAR / (R.shape[0] - 1)
    p = centered @ w
    marginal = scale * (centered.T @ p)
    standalone = np.sqrt(np.clip(np.diag(S), 0.0, None))
    return _attribute(w, marginal, scale * float(p @ p), standalone)
