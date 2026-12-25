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
    instrument_type: str | None = None
    exchange: str | None = None
    # Must be affirmatively True to be analyzed. Providers set it from what
    # they can verify (yfinance: a known US exchange code); the fixture sets
    # it explicitly. None means "could not verify" and is rejected.
    us_listed: bool | None = None


@dataclass(frozen=True)
class PriceBatch:
    adjusted_closes: Mapping[str, pd.Series]
    info: Mapping[str, SecurityInfo]
    adjustment: str  # recorded adjustment convention
    retrieved_at: str | None = None  # ISO time the oldest price set was fetched
    cache_hits: int = 0


SUPPORTED_INSTRUMENT_TYPES = frozenset({"EQUITY", "ETF"})
_TYPE_NAMES = {"MUTUALFUND": "mutual fund", "CRYPTOCURRENCY": "cryptocurrency", "INDEX": "market index",
               "CURRENCY": "currency pair", "FUTURE": "futures contract", "OPTION": "option"}


def instrument_issue(info: SecurityInfo) -> tuple[str, str] | None:
    """(code, reason) unless the instrument is affirmatively in scope:
    USD, a stock or ETF, and listed on a US exchange."""
    if info.currency is None:
        return ("unsupported_currency",
                f"The provider did not report a trading currency for {info.symbol}, so it "
                "cannot be confirmed as USD.")
    if info.currency != "USD":
        return ("unsupported_currency",
                f"{info.symbol} is priced in {info.currency}; only USD instruments are supported.")
    if info.instrument_type is None:
        return ("unsupported_instrument",
                f"The provider did not report what kind of security {info.symbol} is, so it "
                "cannot be confirmed as a stock or ETF.")
    if info.instrument_type not in SUPPORTED_INSTRUMENT_TYPES:
        return ("unsupported_instrument",
                f"{info.symbol} is a {_TYPE_NAMES.get(info.instrument_type, info.instrument_type.lower())}; "
                "only US-listed stocks and ETFs are supported.")
    if info.us_listed is not True:
        where = f" (exchange code {info.exchange})" if info.exchange else ""
        return ("unsupported_instrument",
                f"{info.symbol} could not be confirmed as listed on a US stock exchange{where}; "
                "only exchange-listed US stocks and ETFs are supported.")
    return None


@dataclass(frozen=True)
class ProviderFailure:
    """Why one symbol could not be fetched: ``rate_limited`` or ``upstream_error``."""

    symbol: str
    code: str
    reason: str
    remediation: str

    def as_dict(self) -> dict:
        return {"symbol": self.symbol, "code": self.code, "reason": self.reason,
                "remediation": self.remediation}


class ProviderUnavailableError(Exception):
    """The provider could not answer (rate limit, network, upstream outage).

    Distinct from a data-policy failure: the data may be fine, we just could
    not get it. Each symbol keeps its own cause in ``failures``; ``code`` is
    ``rate_limited`` only when every failure was a rate limit.
    """

    def __init__(self, failures: list[ProviderFailure]):
        self.failures = failures
        self.symbols = [f.symbol for f in failures]
        self.code = "rate_limited" if all(f.code == "rate_limited" for f in failures) else "upstream_error"
        self.message = (
            "The market data provider is rate limiting requests. Wait a few minutes and try again."
            if self.code == "rate_limited"
            else "Prices for some holdings could not be retrieved from the market data provider."
        )
        super().__init__(self.message)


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

# More usable synthetic names, so demo portfolios of 7 and 20 holdings exist. Loadings are on
# (market, tech, rates, energy, defensive); the first three reuse the shared factors above, the
# last two come from the separate generator below. Clusters: tech, rate-sensitive, defensive,
# energy and commodity, and two near-independent names (DEMO-MACRO is a mild hedge against equities).
_EXTRA_SPECS: dict[str, tuple[str, float, tuple[float, float, float, float, float]]] = {
    "DEMO-CLOUD": ("Synthetic cloud software stock", 0.28, (0.60, 0.70, 0.0, 0.0, 0.0)),
    "DEMO-CHIPS": ("Synthetic semiconductor stock", 0.38, (0.55, 0.75, 0.0, 0.0, 0.0)),
    "DEMO-APPS": ("Synthetic consumer apps stock", 0.32, (0.60, 0.65, 0.0, 0.0, 0.1)),
    "DEMO-UTIL": ("Synthetic utilities fund", 0.14, (0.30, 0.0, 0.55, 0.0, 0.30)),
    "DEMO-REIT": ("Synthetic real estate fund", 0.20, (0.45, 0.0, 0.60, 0.0, 0.0)),
    "DEMO-LONGBOND": ("Synthetic long-term bond fund", 0.12, (-0.20, 0.0, 0.95, 0.0, 0.0)),
    "DEMO-STAPLE": ("Synthetic consumer staples fund", 0.12, (0.35, 0.0, 0.10, 0.0, 0.60)),
    "DEMO-HEALTH": ("Synthetic health care fund", 0.15, (0.40, 0.05, 0.0, 0.0, 0.60)),
    "DEMO-TELCO": ("Synthetic telecom stock", 0.13, (0.30, 0.0, 0.20, 0.0, 0.50)),
    "DEMO-OIL": ("Synthetic oil producer stock", 0.35, (0.40, 0.0, 0.0, 0.80, 0.0)),
    "DEMO-MINER": ("Synthetic metals miner stock", 0.33, (0.45, 0.0, 0.10, 0.70, 0.0)),
    "DEMO-GRAIN": ("Synthetic grain commodity fund", 0.22, (0.0, 0.0, 0.0, 0.50, 0.0)),
    "DEMO-CAT": ("Synthetic catastrophe bond fund", 0.10, (0.05, 0.0, 0.0, 0.0, 0.0)),
    "DEMO-MACRO": ("Synthetic macro hedge fund", 0.09, (-0.40, 0.0, 0.20, 0.0, 0.0)),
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
    # Added later: they use their own generator, so every series above is unchanged. They share the
    # market/tech/rates factors drawn above and add two factors of their own.
    rng2 = np.random.default_rng([FIXTURE_SEED, 1])
    factors5 = np.hstack([factors, rng2.standard_normal((t, 2))])
    for sym, (_, vol, load) in _EXTRA_SPECS.items():
        load_arr = np.array(load)
        idio = np.sqrt(max(1.0 - float(load_arr @ load_arr), 0.05))
        z = factors5 @ load_arr + idio * rng2.standard_normal(t)
        daily = vol / np.sqrt(252) * z / np.sqrt(float(load_arr @ load_arr) + idio**2)
        prices = 100.0 * np.concatenate([[1.0], np.cumprod(1.0 + daily)])
        out[sym] = pd.Series(prices, index=pd.to_datetime(sessions))
    return out


_FIXTURE_INFO = {
    # Synthetic instruments are in scope by construction: declared explicitly.
    **{
        s: SecurityInfo(s, spec[0], "USD", "ETF", "DEMO", us_listed=True)
        for s, spec in {**_FIXTURE_SPECS, **_EXTRA_SPECS}.items()
    },
    "DEMO-NEWFUND": SecurityInfo("DEMO-NEWFUND", "Synthetic recently listed fund", "USD", "ETF", "DEMO",
                                 us_listed=True),
    "DEMO-EURO": SecurityInfo("DEMO-EURO", "Synthetic euro-denominated fund", "EUR", "ETF", "DEMO",
                              us_listed=True),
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
