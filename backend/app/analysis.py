"""Analysis service: data policy -> one covariance estimate -> all risk outputs."""

from __future__ import annotations

from datetime import datetime, timedelta, timezone

import numpy as np

from . import calendar as cal
from .data_policy import (
    REMOVE_OR_REPLACE,
    DataIssue,
    DataPolicyError,
    ReturnWindow,
    build_return_window,
)
from .portfolio import Portfolio, InputIssue, PortfolioInputError
from .providers import PriceBatch, PriceProvider, instrument_issue
from .risk import (
    TRADING_DAYS_PER_YEAR,
    PortfolioRisk,
    annualize_covariance,
    correlation_from_covariance,
    portfolio_risk_from_returns,
    sample_covariance,
)

MODEL = {
    "id": "historical-sample-252",
    "version": "1.0.0",
    "status": "historical",
    "estimator": "Sample covariance (denominator n-1) of daily adjusted-close simple "
    "returns on complete-case aligned sessions",
    "label": "Historical annualized volatility (trailing 252 US trading sessions)",
    "note": "Historical estimate, not a forecast.",
    "annualization_factor": TRADING_DAYS_PER_YEAR,
    "volatility_units": "annualized standard deviation, as a fraction (0.15 = 15%)",
    "horizon": None,
    "limitations": [
        "Describes the past 252 sessions for a constant-weight hypothetical portfolio; "
        "it is not account performance and does not predict future losses.",
        "Volatility is not the probability or size of a loss, and excludes liquidity, "
        "jump and tail-dependence risk.",
        "A negative risk contribution is specific to this covariance estimate and is not "
        "guaranteed protection in a market crisis.",
    ],
}


def _holdings_block(symbols: list[str], risk: PortfolioRisk) -> list[dict]:
    rows = []
    for i, s in enumerate(symbols):
        frac = risk.risk_contribution_fraction
        rows.append(
            {
                "ticker": s,
                "weight": float(risk.weights[i]),
                "standalone_volatility": float(risk.standalone_volatility[i]),
                "risk_contribution": float(risk.risk_contribution[i]),
                "risk_contribution_fraction": None if frac is None else float(frac[i]),
            }
        )
    return rows


def _ranking(symbols: list[str], risk: PortfolioRisk) -> list[str]:
    order = sorted(range(len(symbols)), key=lambda i: (-risk.risk_contribution[i], symbols[i]))
    return [symbols[i] for i in order]


def _portfolio_block(symbols: list[str], risk: PortfolioRisk) -> dict:
    largest = None
    if risk.risk_contribution_fraction is not None:
        i = int(np.argmax(risk.risk_contribution))
        if risk.risk_contribution[i] > 0:
            largest = symbols[i]
    return {
        "volatility": risk.volatility,
        "largest_positive_contributor": largest,
        "contribution_fraction_unavailable_reason": (
            "Portfolio volatility is zero or negligible, so percentage contributions are undefined."
            if risk.risk_contribution_fraction is None
            else None
        ),
        "holdings": _holdings_block(symbols, risk),
        "ranking_by_risk_contribution": _ranking(symbols, risk),
    }


def _resolve_as_of(provider: PriceProvider, as_of: datetime | None) -> datetime:
    if as_of is None:
        as_of = provider.default_as_of() or datetime.now(timezone.utc)
    return as_of


def load_window(
    provider: PriceProvider, symbols: list[str], as_of: datetime
) -> tuple[PriceBatch, ReturnWindow]:
    """Fetch prices and apply the §5 policy; every per-symbol problem at once.

    Raises DataPolicyError (or the provider's ProviderUnavailableError).
    """
    try:
        last = cal.last_completed_session(as_of)
        cal.sessions_ending(last, 253)  # the whole window must be in calendar range
    except (ValueError, OverflowError):
        # Out of calendar range, or too extreme to convert to New York time.
        raise PortfolioInputError(
            [
                InputIssue(
                    "unsupported_as_of",
                    f"Analysis date {as_of.isoformat()} needs a 253-session window that starts "
                    f"before {cal.MIN_SUPPORTED_YEAR}, which the trading calendar does not cover.",
                )
            ]
        ) from None
    start = last - timedelta(days=400)  # ample buffer before the anchor session
    batch = provider.fetch(symbols, start, last)

    scope_issues = []
    for s in symbols:
        if s in batch.info and s in batch.adjusted_closes:
            problem = instrument_issue(batch.info[s])
            if problem:
                scope_issues.append(DataIssue(s, problem[0], problem[1], REMOVE_OR_REPLACE))
    flagged = {i.symbol for i in scope_issues}
    try:
        window = build_return_window(batch.adjusted_closes, symbols, as_of)
    except DataPolicyError as e:
        # One issue per symbol: an out-of-scope instrument is reported as that.
        err = DataPolicyError(scope_issues + [i for i in e.issues if i.symbol not in flagged])
        err.batch = batch
        raise err from None
    if scope_issues:
        err = DataPolicyError(scope_issues)
        err.batch = batch
        raise err
    return batch, window


def check_symbol(provider: PriceProvider, symbol: str, as_of: datetime | None = None) -> dict:
    """Lookup/validation for one ticker under the same rules as the analysis."""
    as_of = _resolve_as_of(provider, as_of)
    issues: list[dict] = []
    window = None
    batch = None
    try:
        batch, window = load_window(provider, [symbol], as_of)
    except DataPolicyError as e:
        issues = [i.as_dict() for i in e.issues]
        # Still fetch the description if the provider returned one.
        batch = getattr(e, "batch", None)
    info = None
    if batch is not None and symbol in batch.info:
        info = batch.info[symbol]
    return {
        "symbol": symbol,
        "valid": not issues,
        "name": info.name if info else None,
        "currency": info.currency if info else None,
        "instrument_type": info.instrument_type if info else None,
        "exchange": info.exchange if info else None,
        "observations": window.observations if window else None,
        "last_completed_session": cal.last_completed_session(as_of).isoformat(),
        "issues": issues,
    }


def analyze(
    provider: PriceProvider,
    baseline: Portfolio,
    scenario: Portfolio | None = None,
    as_of: datetime | None = None,
) -> dict:
    if scenario is not None and sorted(scenario.symbols) != sorted(baseline.symbols):
        raise PortfolioInputError(
            [
                InputIssue(
                    "scenario_universe",
                    "Scenario must use exactly the same tickers as the baseline "
                    "(set a weight to 0 instead of removing a holding).",
                )
            ]
        )
    as_of = _resolve_as_of(provider, as_of)
    symbols = baseline.symbols
    batch, window = load_window(provider, symbols, as_of)

    S = annualize_covariance(sample_covariance(window.returns))
    base_risk = portfolio_risk_from_returns(np.array(baseline.weights), window.returns)

    warnings: list[str] = []
    single = len(symbols) == 1
    if single:
        warnings.append("One holding: pairwise correlation analytics are not shown.")
    if base_risk.risk_contribution_fraction is not None and any(
        f < 0 for f in base_risk.risk_contribution_fraction
    ):
        warnings.append(
            "Some holdings have negative risk contributions, so positive contributions add "
            "up to more than 100%."
        )

    result = {
        "model": MODEL,
        "data": {
            "provider": provider.provider_id,
            "demo": provider.is_demo,
            "label": provider.data_label,
            "adjustment": batch.adjustment,
            "retrieved_at": batch.retrieved_at,
            "cache_hits": batch.cache_hits,
            "calendar": cal.CALENDAR_VERSION,
            "as_of": as_of.isoformat(),
            "last_completed_session": window.last_session.isoformat(),
            "anchor_session": window.anchor_session.isoformat(),
            "first_return_date": window.return_dates[0].isoformat(),
            "last_return_date": window.return_dates[-1].isoformat(),
            "observations": window.observations,
            "scheduled_returns": window.scheduled_returns,
            "dropped_dates": [d.isoformat() for d in window.dropped_dates],
            "missing_returns_by_symbol": window.missing_returns_by_symbol,
        },
        "symbols": symbols,
        "covariance_annualized": S.tolist(),
        "correlation": None if single else correlation_from_covariance(S),
        "correlation_unavailable_reason": "Correlation needs at least two holdings." if single else None,
        "baseline": _portfolio_block(symbols, base_risk),
        "scenario": None,
        "warnings": warnings,
    }

    if scenario is not None:
        # Same symbol order, same covariance matrix, same window as baseline.
        by_sym = dict(zip(scenario.symbols, scenario.weights))
        w_s = np.array([by_sym[s] for s in symbols])
        scen_risk = portfolio_risk_from_returns(w_s, window.returns)
        block = _portfolio_block(symbols, scen_risk)
        block["volatility_change"] = scen_risk.volatility - base_risk.volatility
        block["risk_contribution_change"] = {
            s: float(scen_risk.risk_contribution[i] - base_risk.risk_contribution[i])
            for i, s in enumerate(symbols)
        }
        result["scenario"] = block

    return result
