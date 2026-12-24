"""Spec §5 data policy: build the fixed 252-session return window or refuse.

Input is per-ticker adjusted closes as provider-shaped series (date-indexed,
possibly with gaps, NaN, duplicates or stray dates). Output is a complete-case
return matrix on the scheduled session grid, plus coverage provenance, or a
``DataPolicyError`` listing every problem with the symbol it concerns.

Rules implemented:
* Window = the 252 scheduled sessions ending at the last completed session as
  of the request, plus the preceding anchor session (253 closes).
* Prices dated after the last completed session are ignored (never use an
  incomplete current session). Earlier history outside the window is ignored.
* A NaN close is a missing observation. A non-finite (inf) or non-positive
  close is invalid data and rejects the ticker. Duplicate dates and dates that
  are not scheduled sessions reject the ticker.
* A missing close invalidates that session's return and the next session's.
  No forward fill, no zero-return imputation, no multi-session returns.
* Missing returns are dropped jointly across all tickers (complete case).
* Require a valid anchor close for every ticker, a valid latest common
  return, and at least 240 of 252 common returns.
* Never drop a holding or touch weights; failures are errors, not fallbacks.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import date, datetime
from typing import Mapping

import numpy as np
import pandas as pd

from . import calendar as cal
from .risk import simple_returns

WINDOW_RETURNS = 252
MIN_COMMON_RETURNS = 240


@dataclass(frozen=True)
class DataIssue:
    symbol: str
    code: str
    reason: str
    remediation: str

    def as_dict(self) -> dict:
        return {
            "symbol": self.symbol,
            "code": self.code,
            "reason": self.reason,
            "remediation": self.remediation,
        }


class DataPolicyError(Exception):
    common_returns: int | None = None  # complete return dates, when coverage was the failure

    def __init__(self, issues: list[DataIssue]):
        self.issues = issues
        super().__init__("; ".join(f"{i.symbol}: {i.reason}" for i in issues))


@dataclass(frozen=True)
class ReturnWindow:
    symbols: list[str]
    returns: np.ndarray  # (n, N) complete-case simple returns
    return_dates: list[date]  # retained dates, length n
    last_session: date
    anchor_session: date
    scheduled_returns: int
    dropped_dates: list[date]
    missing_returns_by_symbol: dict[str, int] = field(default_factory=dict)

    @property
    def observations(self) -> int:
        return len(self.return_dates)


REMOVE_OR_REPLACE = "Remove or replace this holding and run the analysis again."


def _exchange_local_index(series: pd.Series) -> pd.DatetimeIndex:
    """Naive exchange-local timestamps of a series index."""
    idx = pd.DatetimeIndex(pd.to_datetime(series.index))
    if idx.tz is not None:
        # Exchange-local session date, not the UTC date of a tz-aware stamp.
        idx = idx.tz_convert(cal.EXCHANGE_TZ).tz_localize(None)
    return idx


def build_return_window(
    prices: Mapping[str, pd.Series],
    symbols: list[str],
    as_of: datetime,
) -> ReturnWindow:
    last = cal.last_completed_session(as_of)
    grid = cal.sessions_ending(last, WINDOW_RETURNS + 1)  # anchor + 252
    anchor = grid[0]
    grid_set = set(grid)

    issues: list[DataIssue] = []
    columns: dict[str, np.ndarray] = {}

    for sym in symbols:
        if sym not in prices:
            issues.append(
                DataIssue(sym, "unknown_symbol", f"No price history was found for {sym}.",
                          "Check the ticker symbol. " + REMOVE_OR_REPLACE)
            )
            continue
        raw = prices[sym]
        local = _exchange_local_index(raw)
        # Ignore anything after the last completed session (incomplete or
        # future rows, including an intraday bar for the current session) and
        # anything before the anchor (outside the window). Filter by
        # exchange-local date first, then check what remains.
        in_window = np.array([anchor <= ts.date() <= last for ts in local], dtype=bool)
        local = local[in_window]
        if (local != local.normalize()).any():
            issues.append(
                DataIssue(sym, "inconsistent_timestamps",
                          f"{sym} prices carry intraday timestamps, not session dates.",
                          REMOVE_OR_REPLACE)
            )
            continue
        s = pd.Series(
            np.asarray(raw.to_numpy(), dtype=float)[in_window],
            index=pd.Index([ts.date() for ts in local], dtype=object),
        )
        if s.index.has_duplicates:
            dups = sorted({d.isoformat() for d in s.index[s.index.duplicated()]})
            issues.append(
                DataIssue(sym, "duplicate_dates",
                          f"{sym} has duplicate price dates: {', '.join(dups[:5])}.",
                          REMOVE_OR_REPLACE)
            )
            continue
        off_grid = sorted(d for d in s.index if d not in grid_set)
        if off_grid:
            issues.append(
                DataIssue(sym, "inconsistent_timestamps",
                          f"{sym} has prices on non-trading dates: "
                          f"{', '.join(d.isoformat() for d in off_grid[:5])}.",
                          REMOVE_OR_REPLACE)
            )
            continue
        vals = s.to_numpy()
        bad = np.isinf(vals) | (np.isfinite(vals) & (vals <= 0))
        if bad.any():
            issues.append(
                DataIssue(sym, "invalid_price",
                          f"{sym} has non-positive or non-finite adjusted closes.",
                          REMOVE_OR_REPLACE)
            )
            continue

        aligned = s.reindex(grid).to_numpy()  # NaN where missing
        valid = np.isfinite(aligned)
        if not valid.any():
            issues.append(
                DataIssue(sym, "insufficient_history",
                          f"{sym} has no prices in the 252-session window ending {last}.",
                          "Use a security with at least one year of trading history. "
                          + REMOVE_OR_REPLACE)
            )
            continue
        first_valid = grid[int(np.argmax(valid))]
        last_valid = grid[len(grid) - 1 - int(np.argmax(valid[::-1]))]
        if last_valid < last:
            issues.append(
                DataIssue(sym, "stale_data",
                          f"{sym} has no close for the last completed session {last}; "
                          f"latest available is {last_valid}.",
                          "Try again later, or remove this holding and run the analysis again.")
            )
            continue
        if not valid[0]:
            # First close at grid position k leaves at most 252 - k returns.
            if first_valid > grid[WINDOW_RETURNS - MIN_COMMON_RETURNS]:
                # Too late a start to meet coverage even with no other gaps.
                # We cannot tell a recent listing from an upstream gap.
                issues.append(
                    DataIssue(sym, "insufficient_history",
                              f"{sym} has insufficient available history: first close in "
                              f"the window is {first_valid}, but the analysis needs closes "
                              f"from {anchor}.",
                              "Use a security with at least one year of trading history. "
                              + REMOVE_OR_REPLACE)
                )
            else:
                issues.append(
                    DataIssue(sym, "missing_anchor",
                              f"{sym} has no adjusted close for the window anchor session "
                              f"{anchor}.",
                              "Try again later, or remove this holding and run the "
                              "analysis again.")
                )
            continue
        if not valid[-2]:
            # Latest close present but the session before it missing.
            issues.append(
                DataIssue(sym, "missing_latest_return",
                          f"{sym} has no valid return for the last completed session {last}.",
                          "Try again later, or remove this holding and run the analysis again.")
            )
            continue
        columns[sym] = aligned

    # Joint coverage over the usable series. Removing the failing holdings
    # cannot raise coverage, so this is reported together with other issues.
    usable = [s for s in symbols if s in columns]
    if not usable:
        raise DataPolicyError(issues)
    price_matrix = np.column_stack([columns[s] for s in usable])
    rets = simple_returns(price_matrix)  # (252, N), NaN wherever either close missing
    return_dates = grid[1:]
    row_ok = np.all(np.isfinite(rets), axis=1)
    missing_by_symbol = {s: int((~np.isfinite(rets[:, k])).sum()) for k, s in enumerate(usable)}
    n_ok = int(row_ok.sum())

    if n_ok < MIN_COMMON_RETURNS:
        issues.extend(
            DataIssue(s, "insufficient_common_coverage",
                      f"Only {n_ok} of {WINDOW_RETURNS} return dates are complete across "
                      f"holdings with usable data (minimum {MIN_COMMON_RETURNS}); {s} is missing "
                      f"{missing_by_symbol[s]} returns.",
                      REMOVE_OR_REPLACE)
            for s in usable
            if missing_by_symbol[s] > 0
        )
    if issues:
        err = DataPolicyError(issues)
        # Lets a caller tell which complete-return count caused a coverage failure.
        err.common_returns = n_ok if n_ok < MIN_COMMON_RETURNS else None
        raise err

    return ReturnWindow(
        symbols=list(symbols),
        returns=rets[row_ok],
        return_dates=[d for d, ok in zip(return_dates, row_ok) if ok],
        last_session=last,
        anchor_session=anchor,
        scheduled_returns=WINDOW_RETURNS,
        dropped_dates=[d for d, ok in zip(return_dates, row_ok) if not ok],
        missing_returns_by_symbol=missing_by_symbol,
    )
