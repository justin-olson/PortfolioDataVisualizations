"""Run every model on every pre-registered origin and portfolio.

For each origin and portfolio: the production data policy builds the trailing
252-return window from closes up to the origin, each model forecasts daily
variance f = w'Cw, and the realized target is y = mean of squared fixed-weight
daily portfolio returns over the next 21 sessions.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, time, timedelta
from typing import Mapping

import numpy as np
import pandas as pd

from app import calendar as cal
from app.data_policy import WINDOW_RETURNS, DataPolicyError, build_return_window

from .config import Portfolio
from .grid import Origin
from .models import MODELS, forecast_variance

ORIGIN_AS_OF = time(18, 0)


@dataclass
class OriginResult:
    origin: Origin
    matched: bool
    reasons: list[str] = field(default_factory=list)
    # model -> portfolio id -> forecast; portfolio id -> realized
    f: dict[str, dict[str, float]] = field(default_factory=dict)
    y: dict[str, float] = field(default_factory=dict)


def _slice(series: pd.Series, start, end) -> pd.Series:
    d = series.index.date
    return series[(d >= start) & (d <= end)]


def target_variance(
    prices: Mapping[str, pd.Series], pf: Portfolio, origin: Origin
) -> tuple[float | None, str | None]:
    """y over the target block, or (None, reason) if any target return is unusable."""
    grid = [origin.origin, *origin.targets]
    cols = []
    for s in pf.symbols:
        seg = _slice(prices[s], grid[0], grid[-1]) if s in prices else pd.Series(dtype=float)
        dates = list(seg.index.date)
        if len(set(dates)) != len(dates) or any(d not in set(grid) for d in dates):
            return None, f"{s}: duplicate or off-calendar dates in target period"
        aligned = pd.Series(seg.to_numpy(dtype=float), index=dates).reindex(grid).to_numpy()
        if not np.all(np.isfinite(aligned)) or np.any(aligned <= 0):
            return None, f"{s}: missing or invalid close in target period"
        cols.append(aligned)
    p = np.column_stack(cols)
    r = p[1:] / p[:-1] - 1.0
    port = r @ np.asarray(pf.weights)
    return float(np.mean(port**2)), None


def evaluate_origin(
    prices: Mapping[str, pd.Series], portfolios: list[Portfolio], origin: Origin
) -> OriginResult:
    res = OriginResult(origin, matched=True, f={m: {} for m in MODELS})
    as_of = datetime.combine(origin.origin, ORIGIN_AS_OF, tzinfo=cal.EXCHANGE_TZ)
    # Only closes up to the origin are visible to estimation (no look-ahead).
    window_start = cal.sessions_ending(origin.origin, WINDOW_RETURNS + 1)[0] - timedelta(days=7)
    for pf in portfolios:
        visible = {s: _slice(prices[s], window_start, origin.origin) for s in pf.symbols if s in prices}
        try:
            window = build_return_window(visible, list(pf.symbols), as_of)
        except DataPolicyError as exc:
            res.matched = False
            res.reasons += [f"{pf.id} window: {i.symbol} {i.code}" for i in exc.issues]
            continue
        y, why = target_variance(prices, pf, origin)
        if y is None:
            res.matched = False
            res.reasons.append(f"{pf.id} target: {why}")
            continue
        res.y[pf.id] = y
        w = np.asarray(pf.weights)
        for name, model in MODELS.items():
            res.f[name][pf.id] = forecast_variance(model(window.returns), w)
    return res


def run(prices: Mapping[str, pd.Series], portfolios: list[Portfolio], origins: list[Origin]) -> list[OriginResult]:
    return [evaluate_origin(prices, portfolios, o) for o in origins]
