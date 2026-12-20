"""yfinance price adapter with a local cache (spec §5, milestone 2).

Personal-use adapter: Yahoo Finance data terms apply. Nothing fetched here is
committed; the cache lives under ``PRE_CACHE_DIR`` (default
``backend/.cache/prices``, git-ignored).

Conventions, recorded in every response:
* Split- and dividend-adjusted daily closes, requested explicitly with
  ``auto_adjust=True`` (Yahoo's adjusted close), ``repair=False`` and
  ``keepna=True`` so Yahoo's own gaps stay visible as NaN for the data policy.
* Rows are returned as Yahoo sends them; the data policy decides what is
  usable (it ignores the in-progress session and rejects stray dates).

Cache rules (no stale data presented as current):
* An entry is keyed by symbol and the exact requested [start, end] range,
  where ``end`` is the last completed session. A new session therefore always
  means a new fetch.
* An entry is only written once its series has a close for ``end`` and it was
  fetched at or after ``CACHE_SETTLE_TIME`` ET on ``end``, so a preliminary
  close is never kept. It expires after ``PRE_CACHE_TTL_HOURS`` (default 12)
  to pick up adjustment revisions.
* Failures and unknown symbols are never cached.
"""

from __future__ import annotations

import json
import logging
import math
import os
import re
import threading
import time as _time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta, timezone
from pathlib import Path
from typing import Callable

import pandas as pd

from . import calendar as cal
from .providers import PriceBatch, ProviderUnavailableError, SecurityInfo

log = logging.getLogger(__name__)

ADJUSTMENT = "yfinance auto_adjust=True (split- and dividend-adjusted close), repair=False"
CACHE_FORMAT = 1
CACHE_SETTLE_TIME = time(18, 0)
_SAFE_NAME = re.compile(r"[^A-Z0-9.\-]")


@dataclass
class RawHistory:
    """What one upstream call returns for one symbol."""

    closes: pd.Series  # tz-aware or naive date index -> adjusted close
    currency: str | None
    instrument_type: str | None
    exchange: str | None
    name: str | None


class SymbolNotFound(Exception):
    """Upstream says the symbol has no data (unknown or delisted)."""


class RateLimited(Exception):
    pass


Fetcher = Callable[[str, date, date, float], RawHistory]


def yfinance_fetch(symbol: str, start: date, end: date, timeout: float) -> RawHistory:
    """One Yahoo request for daily adjusted closes in [start, end] inclusive."""
    import yfinance as yf
    from yfinance.exceptions import YFRateLimitError, YFTickerMissingError

    # Raise errors instead of logging them, so failures are not mistaken for
    # "no data". Process-wide, but this adapter is the only yfinance user.
    yf.config.debug.hide_exceptions = False
    t = yf.Ticker(symbol)
    try:
        df = t.history(
            start=start.isoformat(),
            end=(end + timedelta(days=1)).isoformat(),  # yfinance end is exclusive
            interval="1d",
            auto_adjust=True,
            actions=False,
            repair=False,
            keepna=True,
            timeout=timeout,
        )
    except YFRateLimitError as e:
        raise RateLimited(str(e)) from e
    except YFTickerMissingError as e:
        raise SymbolNotFound(str(e)) from e
    if df is None or df.empty or "Close" not in df:
        raise SymbolNotFound(f"{symbol}: no price data returned")
    meta = {}
    try:
        m = t.get_history_metadata()
        meta = {k: m.get(k) for k in ("currency", "instrumentType", "exchangeName", "longName", "shortName")}
    except Exception:  # metadata is best effort; missing currency is rejected later
        log.warning("history metadata unavailable for %s", symbol)
    return RawHistory(
        closes=df["Close"],
        currency=meta.get("currency"),
        instrument_type=meta.get("instrumentType"),
        exchange=meta.get("exchangeName"),
        name=meta.get("longName") or meta.get("shortName"),
    )


class YFinanceProvider:
    provider_id = "yfinance"
    is_demo = False
    data_label = "Market data from Yahoo Finance via yfinance (personal use; check Yahoo's terms)."

    def __init__(
        self,
        cache_dir: str | os.PathLike | None = None,
        fetcher: Fetcher = yfinance_fetch,
        attempts: int = 3,
        backoff_seconds: float = 0.75,
        timeout_seconds: float = 10.0,
        max_workers: int = 4,
        ttl_hours: float | None = None,
        now: Callable[[], datetime] | None = None,
    ) -> None:
        default_dir = Path(__file__).resolve().parent.parent / ".cache" / "prices"
        self.cache_dir = Path(cache_dir or os.environ.get("PRE_CACHE_DIR") or default_dir)
        self.fetcher = fetcher
        self.attempts = max(1, attempts)
        self.backoff = backoff_seconds
        self.timeout = timeout_seconds
        self.max_workers = max_workers
        self.ttl = timedelta(hours=ttl_hours if ttl_hours is not None
                             else float(os.environ.get("PRE_CACHE_TTL_HOURS", "12")))
        self._now = now or (lambda: datetime.now(timezone.utc))
        # Bounds upstream concurrency across simultaneous API requests too.
        self._gate = threading.BoundedSemaphore(max_workers)

    def default_as_of(self) -> datetime | None:
        return None  # the analysis uses the wall clock

    # ---- cache -------------------------------------------------------------
    def _cache_path(self, symbol: str, start: date, end: date) -> Path:
        safe = _SAFE_NAME.sub("_", symbol)
        return self.cache_dir / f"{safe}_{start.isoformat()}_{end.isoformat()}.json"

    def _read_cache(self, symbol: str, start: date, end: date):
        path = self._cache_path(symbol, start, end)
        try:
            entry = json.loads(path.read_text())
        except (OSError, ValueError):
            return None
        if entry.get("format") != CACHE_FORMAT or entry.get("adjustment") != ADJUSTMENT:
            return None
        if entry.get("symbol") != symbol:
            return None
        fetched = datetime.fromisoformat(entry["fetched_at"])
        if self._now() - fetched > self.ttl:
            return None
        closes = pd.Series(
            [math.nan if v is None else float(v) for v in entry["closes"].values()],
            index=pd.to_datetime(list(entry["closes"].keys())),
            dtype=float,
        )
        info = SecurityInfo(symbol, entry.get("name") or symbol, entry.get("currency"),
                            entry.get("instrument_type"), entry.get("exchange"))
        return closes, info, entry["fetched_at"]

    def _write_cache(self, symbol: str, start: date, end: date, closes: pd.Series,
                     info: SecurityInfo, fetched_at: datetime) -> None:
        idx = pd.DatetimeIndex(closes.index)
        if idx.tz is not None:
            idx = idx.tz_convert(cal.EXCHANGE_TZ).tz_localize(None)
        if not (idx == idx.normalize()).all():
            return  # leave odd timestamps to the data policy, uncached
        dates = [ts.date() for ts in idx]
        if end not in dates or not math.isfinite(float(closes.iloc[dates.index(end)])):
            return  # incomplete: no close yet for the last completed session
        settle = datetime.combine(end, CACHE_SETTLE_TIME, tzinfo=cal.EXCHANGE_TZ)
        if fetched_at < settle:
            return  # close may still be preliminary
        entry = {
            "format": CACHE_FORMAT,
            "symbol": symbol,
            "adjustment": ADJUSTMENT,
            "fetched_at": fetched_at.isoformat(),
            "name": info.name,
            "currency": info.currency,
            "instrument_type": info.instrument_type,
            "exchange": info.exchange,
            "closes": {d.isoformat(): (float(v) if math.isfinite(float(v)) else None)
                       for d, v in zip(dates, closes.to_numpy(dtype=float))},
        }
        try:
            self.cache_dir.mkdir(parents=True, exist_ok=True)
            path = self._cache_path(symbol, start, end)
            tmp = path.with_suffix(f".{threading.get_ident()}.tmp")
            tmp.write_text(json.dumps(entry))
            tmp.replace(path)
        except OSError:
            log.warning("could not write price cache for %s", symbol)

    # ---- fetch -------------------------------------------------------------
    def _fetch_one(self, symbol: str, start: date, end: date):
        """-> (closes, info, fetched_at_iso, from_cache) or None if unknown symbol."""
        cached = self._read_cache(symbol, start, end)
        if cached is not None:
            return (*cached, True)
        last_error: Exception | None = None
        for attempt in range(self.attempts):
            if attempt:
                _time.sleep(self.backoff * (2 ** (attempt - 1)))
            try:
                with self._gate:
                    raw = self.fetcher(symbol, start, end, self.timeout)
            except SymbolNotFound:
                return None
            except RateLimited as e:
                last_error = e
                continue
            except Exception as e:  # network, timeout, malformed upstream reply
                last_error = e
                log.warning("fetch %s attempt %d failed: %s", symbol, attempt + 1, e)
                continue
            fetched_at = self._now()
            info = SecurityInfo(symbol, raw.name or symbol, raw.currency, raw.instrument_type,
                                raw.exchange)
            closes = pd.Series(raw.closes, dtype=float)
            self._write_cache(symbol, start, end, closes, info, fetched_at)
            return closes, info, fetched_at.isoformat(), False
        if isinstance(last_error, RateLimited):
            raise ProviderUnavailableError(
                "rate_limited",
                "Yahoo Finance is rate limiting requests. Wait a few minutes and try again.",
                [symbol],
            )
        raise ProviderUnavailableError(
            "upstream_error",
            f"Could not reach Yahoo Finance after {self.attempts} attempts. "
            "Check the connection and try again.",
            [symbol],
        )

    def fetch(self, symbols: list[str], start: date, end: date) -> PriceBatch:
        closes: dict[str, pd.Series] = {}
        info: dict[str, SecurityInfo] = {}
        fetched: list[str] = []
        hits = 0
        failures: list[ProviderUnavailableError] = []
        with ThreadPoolExecutor(max_workers=self.max_workers) as pool:
            futures = {s: pool.submit(self._fetch_one, s, start, end) for s in symbols}
            for s, fut in futures.items():
                try:
                    res = fut.result()
                except ProviderUnavailableError as e:
                    failures.append(e)
                    continue
                if res is None:
                    continue  # data policy reports unknown_symbol
                c, i, f_at, from_cache = res
                closes[s], info[s] = c, i
                fetched.append(f_at)
                hits += int(from_cache)
        if failures:
            code = "rate_limited" if any(f.code == "rate_limited" for f in failures) else "upstream_error"
            first = next(f for f in failures if f.code == code)
            raise ProviderUnavailableError(code, first.message,
                                           [s for f in failures for s in f.symbols])
        return PriceBatch(closes, info, adjustment=ADJUSTMENT,
                          retrieved_at=min(fetched) if fetched else None, cache_hits=hits)
