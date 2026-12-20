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
    EWMA_INIT_RETURNS,
    EWMA_LAMBDA,
    FORECAST_HORIZON_SESSIONS,
    TRADING_DAYS_PER_YEAR,
    PortfolioRisk,
    VolatilityForecast,
    annualize_covariance,
    correlation_from_covariance,
    ewma_covariance,
    forecast_volatility,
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

# The milestone 3 benchmark panel (research/preregistration/m3-benchmark.json),
# used only to say when a portfolio is outside what was tested. A research test
# checks these against the frozen pre-registration.
BENCHMARK_SYMBOLS = frozenset(
    "SPY EFA IWM QQQ XLK XLF XLE XLV XLP AAPL MSFT JPM XOM JNJ AGG IEF TLT GLD".split()
)
BENCHMARK_MIN_HOLDINGS = 2
BENCHMARK_MAX_HOLDINGS = 6

FORECAST_MODEL = {
    "id": "ewma-0.94-21d",
    "version": "1.0.0",
    "status": "validated",
    "estimator": f"EWMA covariance (lambda {EWMA_LAMBDA}) of the same daily returns: seeded with the "
    f"sample covariance of the first {EWMA_INIT_RETURNS} returns, then updated with each later "
    "return without subtracting a mean",
    "label": f"Estimated volatility, next {FORECAST_HORIZON_SESSIONS} trading days",
    "annualized_label": "Annualized equivalent",
    "note": "Forecast of how much the portfolio may fluctuate, not of returns or losses.",
    "horizon_sessions": FORECAST_HORIZON_SESSIONS,
    "lambda": EWMA_LAMBDA,
    "init_returns": EWMA_INIT_RETURNS,
    "annualization_factor": TRADING_DAYS_PER_YEAR,
    "volatility_units": "standard deviation as a fraction (0.03 = 3%); horizon value is not annualized",
    "evidence": {
        "document": "docs/research/m3-results.md",
        "summary": "Passed all five pre-registered criteria on an untouched 2023-2025 holdout "
        "(35 monthly origins): mean QLIKE improvement of 0.169 over the historical estimate, "
        "forecast/realized variance ratio 1.04.",
    },
    "limitations": [
        "Validated only as a portfolio volatility forecast over the next 21 trading days. It says "
        "nothing about returns or loss size, and the risk table, heatmap and network still use the "
        "historical estimate.",
        "Tested on 8 portfolios of 2 to 6 long-lived, liquid US stocks and ETFs. Not tested on "
        "small caps, single volatile names, recent listings or larger portfolios.",
        "One 3-year holdout. Most of the gain came from reacting quickly to volatility shifts, "
        "and the statistical margin was thin.",
        "Volatility can change abruptly; a forecast is not a guarantee.",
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


FORECAST_UNAVAILABLE = (
    "The forecast variance is zero or not positive for these weights, so no forecast is shown."
)


def _add_forecast(block: dict, fc: VolatilityForecast | None) -> None:
    block["forecast"] = (
        None
        if fc is None
        else {
            "daily_variance": fc.daily_variance,
            "horizon_sessions": fc.horizon_sessions,
            "horizon_volatility": fc.horizon_volatility,
            "annualized_volatility": fc.annualized_volatility,
        }
    )
    block["forecast_unavailable_reason"] = FORECAST_UNAVAILABLE if fc is None else None


def _forecast_scope_notes(symbols: list[str]) -> list[str]:
    """Plain statements of how this portfolio differs from what the benchmark tested."""
    notes = []
    n = len(symbols)
    if not BENCHMARK_MIN_HOLDINGS <= n <= BENCHMARK_MAX_HOLDINGS:
        notes.append(
            f"The benchmark tested portfolios of {BENCHMARK_MIN_HOLDINGS} to "
            f"{BENCHMARK_MAX_HOLDINGS} holdings; this one has {n}."
        )
    outside = [s for s in symbols if s not in BENCHMARK_SYMBOLS]
    if outside:
        notes.append(
            f"{len(outside)} of {n} holdings were not among the benchmark's "
            f"{len(BENCHMARK_SYMBOLS)} securities."
        )
    return notes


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
    # Forward forecast: one EWMA matrix on the same window, for every portfolio.
    C_fc = ewma_covariance(window.returns)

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
        "forecast_model": FORECAST_MODEL,
        "forecast_scope_notes": _forecast_scope_notes(symbols),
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
    base_fc = forecast_volatility(np.array(baseline.weights), C_fc)
    _add_forecast(result["baseline"], base_fc)

    if scenario is not None:
        # Same symbol order, same covariance matrices, same window as baseline.
        by_sym = dict(zip(scenario.symbols, scenario.weights))
        w_s = np.array([by_sym[s] for s in symbols])
        scen_risk = portfolio_risk_from_returns(w_s, window.returns)
        block = _portfolio_block(symbols, scen_risk)
        block["volatility_change"] = scen_risk.volatility - base_risk.volatility
        block["risk_contribution_change"] = {
            s: float(scen_risk.risk_contribution[i] - base_risk.risk_contribution[i])
            for i, s in enumerate(symbols)
        }
        scen_fc = forecast_volatility(w_s, C_fc)
        _add_forecast(block, scen_fc)
        block["forecast_change"] = (
            None
            if base_fc is None or scen_fc is None
            else {
                "horizon_volatility": scen_fc.horizon_volatility - base_fc.horizon_volatility,
                "annualized_volatility": scen_fc.annualized_volatility - base_fc.annualized_volatility,
            }
        )
        result["scenario"] = block

    return result
