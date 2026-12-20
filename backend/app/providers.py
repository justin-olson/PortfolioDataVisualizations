"""Price provider interface and the labeled synthetic fixture provider.

The fixture is generated deterministically in code (no market data is
committed). Its symbols all start with ``DEMO-`` so they cannot be mistaken
for real securities, and every response built on it is labeled demo data.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date, datetime, time
from typing import Mapping, Protocol

import numpy as np
import pandas as pd

from . import calendar as cal


@dataclass(frozen=True)
class SecurityInfo:
    symbol: str
    name: str
    currency: str | None
    instrument_type: str | None = "EQUITY"
    exchange: str | None = None


@dataclass(frozen=True)
class PriceBatch:
    adjusted_closes: Mapping[str, pd.Series]
    info: Mapping[str, SecurityInfo]
    adjustment: str  # recorded adjustment convention
    retrieved_at: str | None = None  # ISO time the oldest price set was fetched
    cache_hits: int = 0


SUPPORTED_INSTRUMENT_TYPES = frozenset({"EQUITY", "ETF"})
# Yahoo exchange codes for over-the-counter venues: not "US-listed".
_TYPE_NAMES = {"MUTUALFUND": "mutual fund", "CRYPTOCURRENCY": "cryptocurrency", "INDEX": "market index",
               "CURRENCY": "currency pair", "FUTURE": "futures contract", "OPTION": "option"}
OTC_EXCHANGES = frozenset({"PNK", "OTC", "OQB", "OQX", "OEM", "OBB", "OGM"})


def instrument_issue(info: SecurityInfo) -> tuple[str, str] | None:
    """(code, reason) if the instrument is out of scope, else None."""
    if info.currency is None:
        return ("unsupported_currency",
                f"The provider did not report a trading currency for {info.symbol}, so it "
                "cannot be confirmed as USD.")
    if info.currency != "USD":
        return ("unsupported_currency",
                f"{info.symbol} is priced in {info.currency}; only USD instruments are supported.")
    if info.instrument_type is not None and info.instrument_type not in SUPPORTED_INSTRUMENT_TYPES:
        return ("unsupported_instrument",
                f"{info.symbol} is a {_TYPE_NAMES.get(info.instrument_type, info.instrument_type.lower())}; "
                "only US-listed stocks and ETFs are supported.")
    if info.exchange is not None and info.exchange in OTC_EXCHANGES:
        return ("unsupported_instrument",
                f"{info.symbol} trades over the counter ({info.exchange}); only exchange-listed "
                "US stocks and ETFs are supported.")
    return None


class ProviderUnavailableError(Exception):
    """The provider could not answer (rate limit, network, upstream outage).

    Distinct from a data-policy failure: the data may be fine, we just could
    not get it. ``code`` is ``rate_limited`` or ``upstream_error``.
    """

    def __init__(self, code: str, message: str, symbols: list[str]):
        self.code = code
        self.message = message
        self.symbols = symbols
        super().__init__(message)


class PriceProvider(Protocol):
    provider_id: str
    is_demo: bool
    data_label: str

    def default_as_of(self) -> datetime | None: ...

    def fetch(self, symbols: list[str], start: date, end: date) -> PriceBatch: ...


FIXTURE_SEED = 20261218
FIXTURE_LAST_SESSION = date(2026, 12, 18)
FIXTURE_SESSIONS = 300

# name, annual vol, loadings on (market, tech, rates) factors
_FIXTURE_SPECS: dict[str, tuple[str, float, tuple[float, float, float]]] = {
    "DEMO-BROAD": ("Synthetic broad equity index", 0.16, (0.97, 0.15, 0.0)),
    "DEMO-TECHA": ("Synthetic large-cap tech A", 0.30, (0.70, 0.65, 0.0)),
    "DEMO-TECHB": ("Synthetic large-cap tech B", 0.34, (0.65, 0.70, 0.0)),
    "DEMO-BOND": ("Synthetic aggregate bond fund", 0.06, (-0.25, 0.0, 0.90)),
    "DEMO-GOLD": ("Synthetic gold fund", 0.15, (0.05, 0.0, 0.30)),
    "DEMO-SMALL": ("Synthetic small volatile stock", 0.60, (0.45, 0.10, 0.0)),
}


def _fixture_prices() -> dict[str, pd.Series]:
    rng = np.random.default_rng(FIXTURE_SEED)
    sessions = cal.sessions_ending(FIXTURE_LAST_SESSION, FIXTURE_SESSIONS)
    t = len(sessions) - 1
    factors = rng.standard_normal((t, 3))
    out: dict[str, pd.Series] = {}
    for sym, (_, vol, load) in _FIXTURE_SPECS.items():
        load_arr = np.array(load)
        idio = np.sqrt(max(1.0 - float(load_arr @ load_arr), 0.05))
        z = factors @ load_arr + idio * rng.standard_normal(t)
        daily = vol / np.sqrt(252) * z / np.sqrt(float(load_arr @ load_arr) + idio**2)
        prices = 100.0 * np.concatenate([[1.0], np.cumprod(1.0 + daily)])
        out[sym] = pd.Series(prices, index=pd.to_datetime(sessions))
    # A recently listed fund: only ~60 sessions of history.
    listed = cal.sessions_ending(FIXTURE_LAST_SESSION, 60)
    out["DEMO-NEWFUND"] = pd.Series(
        50.0 * np.cumprod(1.0 + 0.01 * rng.standard_normal(60)), index=pd.to_datetime(listed)
    )
    # A non-USD instrument with otherwise valid history.
    out["DEMO-EURO"] = out["DEMO-BROAD"] * 0.9
    return out


_FIXTURE_INFO = {
    **{s: SecurityInfo(s, spec[0], "USD") for s, spec in _FIXTURE_SPECS.items()},
    "DEMO-NEWFUND": SecurityInfo("DEMO-NEWFUND", "Synthetic recently listed fund", "USD"),
    "DEMO-EURO": SecurityInfo("DEMO-EURO", "Synthetic euro-denominated fund", "EUR"),
}


class FixtureProvider:
    provider_id = "fixture-synthetic-v1"
    is_demo = True
    data_label = "Demo data: synthetic fixture prices, not market data."

    def __init__(self) -> None:
        self._prices = _fixture_prices()

    def default_as_of(self) -> datetime:
        # Pin the fixture to the evening after its last session.
        return datetime.combine(FIXTURE_LAST_SESSION, time(18, 0), tzinfo=cal.EXCHANGE_TZ)

    def symbols(self) -> list[str]:
        return sorted(self._prices)

    def fetch(self, symbols: list[str], start: date, end: date) -> PriceBatch:
        closes: dict[str, pd.Series] = {}
        for s in symbols:
            if s in self._prices:
                p = self._prices[s]
                mask = (p.index.date >= start) & (p.index.date <= end)
                closes[s] = p[mask].copy()
        info = {s: _FIXTURE_INFO[s] for s in symbols if s in _FIXTURE_INFO}
        return PriceBatch(closes, info, adjustment="synthetic (no corporate actions)")
