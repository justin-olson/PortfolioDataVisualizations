"""Analysis service: data policy -> one covariance estimate -> all risk outputs."""

from __future__ import annotations

import hashlib
import json
from datetime import datetime, timedelta, timezone

import numpy as np

from . import calendar as cal
from .data_policy import (
    REMOVE_OR_REPLACE,
    DataIssue,
    DataPolicyError,
    MIN_COMMON_RETURNS,
    WINDOW_RETURNS,
    ReturnWindow,
    build_return_window,
)
from .portfolio import MAX_HOLDINGS, WEIGHT_SUM_TOLERANCE, Portfolio, InputIssue, PortfolioInputError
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
    forecast_volatility_from_returns,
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

# The milestone 3 benchmark portfolios (research/preregistration/m3-benchmark.json),
# used only to say when a portfolio is outside what was tested. The benchmark
# tested these fixed holdings and weights, not other combinations of the same
# securities. A research test checks this copy against the frozen
# pre-registration.
BENCHMARK_PORTFOLIOS = {
    "DE1": {"SPY": 0.6, "EFA": 0.25, "IWM": 0.15},
    "DE2": {"XLK": 0.2, "XLF": 0.2, "XLE": 0.2, "XLV": 0.2, "XLP": 0.2},
    "CE1": {"AAPL": 0.35, "MSFT": 0.35, "QQQ": 0.3},
    "CE2": {"AAPL": 0.2, "MSFT": 0.2, "JPM": 0.2, "XOM": 0.2, "JNJ": 0.2},
    "SB1": {"SPY": 0.6, "AGG": 0.4},
    "SB2": {"QQQ": 0.5, "TLT": 0.5},
    "MA1": {"SPY": 0.3, "EFA": 0.15, "TLT": 0.2, "IEF": 0.15, "GLD": 0.2},
    "MA2": {"SPY": 0.25, "EFA": 0.1, "IWM": 0.05, "AGG": 0.3, "GLD": 0.15, "XLE": 0.15},
}
BENCHMARK_SYMBOLS = frozenset(s for p in BENCHMARK_PORTFOLIOS.values() for s in p)
BENCHMARK_MIN_HOLDINGS = min(len(p) for p in BENCHMARK_PORTFOLIOS.values())
BENCHMARK_MAX_HOLDINGS = max(len(p) for p in BENCHMARK_PORTFOLIOS.values())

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
    "For these weights the forecast volatility is zero or too small to tell apart from rounding "
    "error (the holdings offset each other), so no forecast is shown."
)


def _add_forecast(block: dict, fc: VolatilityForecast | None, scope_notes: list[str]) -> None:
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
    block["forecast_scope_notes"] = scope_notes


def _is_benchmark_portfolio(held: dict[str, float]) -> bool:
    return any(
        held.keys() == p.keys() and all(abs(held[s] - w) <= WEIGHT_SUM_TOLERANCE for s, w in p.items())
        for p in BENCHMARK_PORTFOLIOS.values()
    )


def _forecast_scope_notes(symbols: list[str], weights) -> list[str]:
    """Plain statements of how these weights differ from what the benchmark tested.

    Holdings at 0% do not affect the forecast and are not counted. Empty only
    for one of the benchmark's own portfolios (weights within 0.01 pp).
    """
    held = {s: float(w) for s, w in zip(symbols, weights) if w != 0}
    if _is_benchmark_portfolio(held):
        return []
    notes = [
        f"The benchmark tested {len(BENCHMARK_PORTFOLIOS)} fixed portfolios; this combination of "
        "holdings and weights is not one of them."
    ]
    n = len(held)
    noun = "holding" if n == 1 else "holdings"
    if n != len(symbols):
        noun += " above 0%"
    if not BENCHMARK_MIN_HOLDINGS <= n <= BENCHMARK_MAX_HOLDINGS:
        notes.append(
            f"The benchmark tested portfolios of {BENCHMARK_MIN_HOLDINGS} to "
            f"{BENCHMARK_MAX_HOLDINGS} holdings; this one has {n} {noun}."
        )
    outside = [s for s in held if s not in BENCHMARK_SYMBOLS]
    securities = f"the benchmark's {len(BENCHMARK_SYMBOLS)} securities"
    if n == 1 and outside:
        notes.append(f"Its only {noun} is not among {securities}.")
    elif outside and len(outside) == n:
        notes.append(f"None of its {n} {noun} are among {securities}.")
    elif outside:
        verb = "is" if len(outside) == 1 else "are"
        notes.append(f"{len(outside)} of its {n} {noun} {verb} not among {securities}.")
    return notes


def _resolve_as_of(provider: PriceProvider, as_of: datetime | None) -> datetime:
    if as_of is None:
        as_of = provider.default_as_of() or datetime.now(timezone.utc)
    return as_of


def _fetch_batch(provider: PriceProvider, symbols: list[str], as_of: datetime) -> PriceBatch:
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
    return provider.fetch(symbols, start, last)


def _window_from_batch(batch: PriceBatch, symbols: list[str], as_of: datetime) -> ReturnWindow:
    """Apply the §5 policy to fetched prices; every per-symbol problem at once."""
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
        err.common_returns = e.common_returns
        err.batch = batch
        raise err from None
    if scope_issues:
        err = DataPolicyError(scope_issues)
        err.batch = batch
        raise err
    return window


def load_window(
    provider: PriceProvider, symbols: list[str], as_of: datetime
) -> tuple[PriceBatch, ReturnWindow]:
    """Fetch prices and apply the §5 policy; every per-symbol problem at once.

    Raises DataPolicyError (or the provider's ProviderUnavailableError).
    """
    batch = _fetch_batch(provider, symbols, as_of)
    return batch, _window_from_batch(batch, symbols, as_of)


def _baseline_snapshot(provider: PriceProvider, symbols: list[str], window: ReturnWindow) -> str:
    """Digest of the baseline's own estimate: its tickers, window and covariance.

    It depends on the baseline alone (not on weights or on added tickers), so it
    is the same for a plain analysis and for a scenario request on unchanged data,
    and changes when the baseline's prices are revised.
    """
    cov = annualize_covariance(sample_covariance(window.returns))
    payload = {
        "symbols": list(symbols),
        "provider": provider.provider_id,
        "anchor_session": window.anchor_session.isoformat(),
        "last_completed_session": window.last_session.isoformat(),
        "first_return_date": window.return_dates[0].isoformat(),
        "last_return_date": window.return_dates[-1].isoformat(),
        "observations": window.observations,
        "dropped_dates": [d.isoformat() for d in window.dropped_dates],
        "covariance_annualized": cov.tolist(),
    }
    return hashlib.sha256(json.dumps(payload, sort_keys=True).encode()).hexdigest()


def _scenario_coverage_error(
    batch: PriceBatch, base_symbols: list[str], added: list[str], as_of: datetime, e: DataPolicyError
) -> DataPolicyError:
    """Blame the added tickers when the baseline passes alone but the joint window fails.

    Otherwise (the baseline itself fails, or the failure is not about joint coverage)
    the original error is returned unchanged.
    """
    if not any(i.code == "insufficient_common_coverage" for i in e.issues):
        return e
    try:
        _window_from_batch(batch, base_symbols, as_of)
    except DataPolicyError:
        return e
    others = [i for i in e.issues if i.code != "insufficient_common_coverage"]
    flagged = {i.symbol for i in others}
    culprits: dict[str, int | None] = {}
    for a in added:
        if a in flagged:
            continue
        try:
            _window_from_batch(batch, base_symbols + [a], as_of)
        except DataPolicyError as e2:
            if any(i.code == "insufficient_common_coverage" for i in e2.issues):
                culprits[a] = e2.common_returns
    if culprits:
        new = [
            DataIssue(
                a,
                "scenario_coverage",
                f"Adding {a} leaves {n} of {WINDOW_RETURNS} return dates with prices for every ticker "
                f"(minimum {MIN_COMMON_RETURNS}).",
                f"Remove {a} from the scenario, or choose another ticker.",
            )
            for a, n in culprits.items()
        ]
    else:
        # No single added ticker fails alone: their gaps only add up. Leave out the added tickers
        # that fail for another reason (they are reported on their own) and look again.
        usable = [a for a in added if a not in flagged]
        try:
            _window_from_batch(batch, base_symbols + usable, as_of)
        except DataPolicyError as e3:
            gappy = {i.symbol for i in e3.issues if i.code == "insufficient_common_coverage"}
            named = [a for a in usable if a in gappy]  # gap-free added tickers are not at fault
            if not named:
                return e
            n = e3.common_returns
        else:
            # Only the tickers with other problems break the joint coverage: report just those.
            err = DataPolicyError(others)
            err.batch = getattr(e, "batch", None)
            return err
        if len(named) == 1:
            a = named[0]
            new = [
                DataIssue(
                    a,
                    "scenario_coverage",
                    f"Adding {a} leaves {n} of {WINDOW_RETURNS} return dates with prices for every "
                    f"ticker (minimum {MIN_COMMON_RETURNS}).",
                    f"Remove {a} from the scenario, or choose another ticker.",
                )
            ]
        else:
            last = f"{', '.join(named[:-1])} and {named[-1]}" if len(named) > 2 else " and ".join(named)
            last_or = f"{', '.join(named[:-1])} or {named[-1]}" if len(named) > 2 else " or ".join(named)
            remedy = (
                f"Remove one of {last_or} from the scenario, or choose other tickers."
                if len(named) == 2
                else f"Remove one or more of {last_or} from the scenario, or choose other tickers."
            )
            new = [
                DataIssue(
                    a,
                    "scenario_coverage",
                    f"With {last} added together, {n} of {WINDOW_RETURNS} return dates have prices "
                    f"for every ticker (minimum {MIN_COMMON_RETURNS}).",
                    remedy,
                )
                for a in named
            ]
    err = DataPolicyError(others + new)
    err.batch = getattr(e, "batch", None)
    return err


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
    as_of = _resolve_as_of(provider, as_of)
    # Universe: the baseline tickers in order, then scenario-only tickers in scenario order.
    added = [s for s in scenario.symbols if s not in baseline.symbols] if scenario is not None else []
    symbols = list(baseline.symbols) + added
    if len(symbols) > MAX_HOLDINGS:
        raise PortfolioInputError(
            [
                InputIssue(
                    "scenario_universe",
                    f"The baseline and scenario together use {len(symbols)} tickers; "
                    f"the limit is {MAX_HOLDINGS}.",
                )
            ]
        )
    base_by_sym = dict(zip(baseline.symbols, baseline.weights))
    base_w = np.array([base_by_sym.get(s, 0.0) for s in symbols])
    batch = _fetch_batch(provider, symbols, as_of)
    try:
        window = _window_from_batch(batch, symbols, as_of)
    except DataPolicyError as e:
        if added:
            raise _scenario_coverage_error(batch, list(baseline.symbols), added, as_of, e) from None
        raise
    # The baseline's own window: the one a plain analysis of the baseline would use.
    base_window = _window_from_batch(batch, list(baseline.symbols), as_of) if added else window

    S = annualize_covariance(sample_covariance(window.returns))
    base_risk = portfolio_risk_from_returns(base_w, window.returns)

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
        "baseline_snapshot": _baseline_snapshot(provider, list(baseline.symbols), base_window),
        "warnings": warnings,
    }
    # Forward forecast: the same EWMA estimate on the same window for every portfolio.
    base_fc = forecast_volatility_from_returns(base_w, window.returns)
    # Notes describe the baseline's own holdings; added tickers at 0% are not part of it.
    base_own_w = np.array([base_by_sym[s] for s in baseline.symbols])
    _add_forecast(result["baseline"], base_fc, _forecast_scope_notes(list(baseline.symbols), base_own_w))

    if scenario is not None:
        # Same universe, covariance estimate and window as the baseline. A baseline
        # ticker missing from the scenario counts as 0%.
        by_sym = dict(zip(scenario.symbols, scenario.weights))
        w_s = np.array([by_sym.get(s, 0.0) for s in symbols])
        scen_risk = portfolio_risk_from_returns(w_s, window.returns)
        block = _portfolio_block(symbols, scen_risk)
        block["volatility_change"] = scen_risk.volatility - base_risk.volatility
        block["risk_contribution_change"] = {
            s: float(scen_risk.risk_contribution[i] - base_risk.risk_contribution[i])
            for i, s in enumerate(symbols)
        }
        scen_fc = forecast_volatility_from_returns(w_s, window.returns)
        _add_forecast(block, scen_fc, _forecast_scope_notes(symbols, w_s))
        block["forecast_change"] = (
            None
            if base_fc is None or scen_fc is None
            else {
                "horizon_volatility": scen_fc.horizon_volatility - base_fc.horizon_volatility,
                "annualized_volatility": scen_fc.annualized_volatility - base_fc.annualized_volatility,
            }
        )
        block["added_symbols"] = added
        result["scenario"] = block

    return result
