"""Portfolio input validation. Weights are never normalized or dropped."""

from __future__ import annotations

import math
import re
from dataclasses import dataclass

MAX_HOLDINGS = 20
# Weights are fractions. |sum - 1| must be within this tolerance (0.01
# percentage point), which accepts UI percentages entered to 2 decimals that
# add to 100.00 but rejects anything a user would see as not summing to 100%.
WEIGHT_SUM_TOLERANCE = 1e-4
TICKER_PATTERN = re.compile(r"^[A-Z][A-Z0-9.\-]{0,14}$")


@dataclass(frozen=True)
class InputIssue:
    code: str
    reason: str
    symbol: str | None = None
    remediation: str | None = None

    def as_dict(self) -> dict:
        return {
            "symbol": self.symbol,
            "code": self.code,
            "reason": self.reason,
            "remediation": self.remediation or REMEDIATION.get(self.code, "Correct the input and try again."),
        }


REMEDIATION = {
    "holding_count": f"Enter between 1 and {MAX_HOLDINGS} holdings.",
    "invalid_symbol": "Enter a US ticker symbol such as SPY or BRK-B, or remove this row.",
    "duplicate_symbol": "Combine the duplicate rows into one holding.",
    "invalid_weight": "Enter a number for this weight.",
    "negative_weight": "Enter a weight of 0 or more.",
    "weight_sum": "Adjust the weights so they add up to 100%, or use normalize.",
    "scenario_universe": f"Remove tickers so the portfolio and scenario together use at most {MAX_HOLDINGS}.",
    "unsupported_as_of": "Choose a later analysis date (early 2001 or after), or leave it empty.",
}


class PortfolioInputError(ValueError):
    def __init__(self, issues: list[InputIssue]):
        self.issues = issues
        super().__init__("; ".join(i.reason for i in issues))


@dataclass(frozen=True)
class Portfolio:
    symbols: list[str]
    weights: list[float]


def normalize_ticker(raw: str) -> str:
    return raw.strip().upper()


def _as_float(w: object) -> float:
    """Float value of a weight, or NaN if it is not a usable real number."""
    if isinstance(w, bool) or not isinstance(w, (int, float)):
        return math.nan
    try:
        return float(w)
    except OverflowError:  # integer too large for a float
        return math.nan


def validate_portfolio(holdings: list[tuple[str, float]]) -> Portfolio:
    issues: list[InputIssue] = []
    if not 1 <= len(holdings) <= MAX_HOLDINGS:
        issues.append(
            InputIssue("holding_count", f"Enter between 1 and {MAX_HOLDINGS} holdings; got {len(holdings)}.")
        )
    symbols: list[str] = []
    weights: list[float] = []
    seen: set[str] = set()
    for raw_sym, w in holdings:
        sym = normalize_ticker(raw_sym)
        if not TICKER_PATTERN.match(sym):
            issues.append(InputIssue("invalid_symbol", f"'{raw_sym}' is not a valid ticker symbol.", raw_sym))
        elif sym in seen:
            issues.append(InputIssue("duplicate_symbol", f"{sym} appears more than once.", sym))
        seen.add(sym)
        wf = _as_float(w)
        if not math.isfinite(wf):
            issues.append(InputIssue("invalid_weight", f"The weight for {sym} is not a finite number.", sym))
        elif wf < 0:
            issues.append(InputIssue("negative_weight", f"The weight for {sym} is negative; short positions are not supported.", sym))
        symbols.append(sym)
        weights.append(wf)
    if not issues:
        over = [s for s, w in zip(symbols, weights) if w > 1.0 + WEIGHT_SUM_TOLERANCE]
        if over:
            # Checked before summing: huge finite weights would overflow fsum.
            raise PortfolioInputError(
                [InputIssue("weight_sum", f"The weight for {s} is above 100%.", s) for s in over]
            )
        total = math.fsum(weights)
        if abs(total - 1.0) > WEIGHT_SUM_TOLERANCE:
            issues.append(
                InputIssue(
                    "weight_sum",
                    f"Weights add up to {total * 100:.4g}%, not 100%. Adjust them or use normalize.",
                )
            )
    if issues:
        raise PortfolioInputError(issues)
    return Portfolio(symbols, weights)
