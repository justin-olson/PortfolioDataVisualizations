"""yfinance adapter: mocked upstream only (CI never touches the network)."""

from __future__ import annotations

import json
from datetime import date, datetime, timedelta, timezone

import numpy as np
import pandas as pd
import pytest
from fastapi.testclient import TestClient

from app import calendar as cal
from app import yahoo
from app.main import create_app
from app.providers import FixtureProvider, ProviderUnavailableError
from app.yahoo import RateLimited, RawHistory, SymbolNotFound, YFinanceProvider

ET = cal.EXCHANGE_TZ
LAST = date(2026, 12, 18)  # a Friday session
AS_OF = datetime(2026, 12, 19, 10, 0, tzinfo=ET)  # Saturday: last completed = LAST


def _series(symbol: str, end: date, n: int = 300, extra_today: date | None = None) -> pd.Series:
    sessions = cal.sessions_ending(end, n)
    if extra_today:
        sessions = sessions + [extra_today]
    rng = np.random.default_rng(abs(hash(symbol)) % 2**32)
    prices = 100 * np.cumprod(1 + 0.01 * rng.standard_normal(len(sessions)))
    # yfinance daily rows: midnight exchange-local, tz-aware
    idx = pd.DatetimeIndex([pd.Timestamp(d) for d in sessions]).tz_localize(ET)
    return pd.Series(prices, index=idx)


class FakeYahoo:
    """Programmable fetcher. ``meta`` overrides per symbol; ``fail`` per symbol is a list of
    exceptions raised on successive calls before succeeding."""

    def __init__(self, meta=None, fail=None, missing=(), short=(), extra_today=None):
        self.calls: list[tuple[str, date, date]] = []
        self.meta = meta or {}
        self.fail = {k: list(v) for k, v in (fail or {}).items()}
        self.missing = set(missing)
        self.short = set(short)
        self.extra_today = extra_today

    def __call__(self, symbol, start, end, timeout):
        self.calls.append((symbol, start, end))
        if self.fail.get(symbol):
            raise self.fail[symbol].pop(0)
        if symbol in self.missing:
            raise SymbolNotFound(symbol)
        n = 40 if symbol in self.short else 300
        s = _series(symbol, end, n, self.extra_today)
        s = s[s.index.date >= start]
        m = {"currency": "USD", "instrument_type": "ETF", "exchange": "PCX", "name": f"{symbol} Fund"}
        m.update(self.meta.get(symbol, {}))
        return RawHistory(s, m["currency"], m["instrument_type"], m["exchange"], m["name"])


def make(tmp_path, fake, now=None, **kw):
    now = now or datetime(2026, 12, 19, 15, 0, tzinfo=timezone.utc)
    p = YFinanceProvider(cache_dir=tmp_path, fetcher=fake, backoff_seconds=0, ttl_hours=12,
                         now=lambda: now, **kw)
    return p


def client_for(provider):
    return TestClient(create_app(provider))


def body(*syms, as_of=AS_OF):
    w = 1 / len(syms)
    return {"holdings": [{"ticker": s, "weight": w} for s in syms], "as_of": as_of.isoformat()}


def test_analyze_with_market_provider_is_labeled_live(tmp_path):
    fake = FakeYahoo()
    c = client_for(make(tmp_path, fake))
    r = c.post("/api/portfolio/analyze", json=body("SPY", "QQQ", "AGG", "GLD"))
    assert r.status_code == 200, r.text
    d = r.json()["data"]
    assert d["provider"] == "yfinance" and d["demo"] is False
    assert "auto_adjust=True" in d["adjustment"]
    assert d["last_completed_session"] == LAST.isoformat()
    assert d["observations"] == 252
    assert d["retrieved_at"] is not None and d["cache_hits"] == 0
    # The request range ends at the last completed session.
    assert {call[2] for call in fake.calls} == {LAST}


def test_incomplete_current_session_row_is_ignored(tmp_path):
    # Wednesday 2026-12-16, 2 PM ET: the 16th is in progress; Yahoo returns a live row for it.
    as_of = datetime(2026, 12, 16, 14, 0, tzinfo=ET)
    fake = FakeYahoo(extra_today=date(2026, 12, 16))
    # Fetcher series ends at requested end (15th) + the live row for the 16th.
    c = client_for(make(tmp_path, fake))
    r = c.post("/api/portfolio/analyze", json=body("SPY", "QQQ", as_of=as_of))
    assert r.status_code == 200, r.text
    assert r.json()["data"]["last_return_date"] == "2026-12-15"


def test_every_failing_holding_is_reported_once(tmp_path):
    fake = FakeYahoo(
        missing={"NOPE"},
        short={"NEWCO"},
        meta={
            "VFIAX": {"instrument_type": "MUTUALFUND"},
            "SHOP.TO": {"currency": "CAD"},
            "GRAYX": {"exchange": "PNK", "instrument_type": "EQUITY"},
            "ODD": {"currency": None},
        },
    )
    c = client_for(make(tmp_path, fake))
    syms = ["SPY", "NOPE", "NEWCO", "VFIAX", "SHOP.TO", "GRAYX", "ODD"]
    req = body(*syms)
    req["holdings"] = [{"ticker": s, "weight": w} for s, w in zip(syms, [0.4] + [0.1] * 6)]
    r = c.post("/api/portfolio/analyze", json=req)
    assert r.status_code == 422
    err = r.json()["error"]
    assert err["code"] == "data_unavailable"
    codes = {i["symbol"]: i["code"] for i in err["issues"]}
    assert codes == {
        "NOPE": "unknown_symbol",
        "NEWCO": "insufficient_history",
        "VFIAX": "unsupported_instrument",
        "SHOP.TO": "unsupported_currency",
        "GRAYX": "unsupported_instrument",
        "ODD": "unsupported_currency",
    }
    assert len(err["issues"]) == 6
    assert all(i["remediation"] for i in err["issues"])


def test_rate_limit_retries_then_reports_429(tmp_path):
    fake = FakeYahoo(fail={"QQQ": [RateLimited("429")] * 5})
    c = client_for(make(tmp_path, fake, attempts=3))
    r = c.post("/api/portfolio/analyze", json=body("SPY", "QQQ"))
    assert r.status_code == 429
    err = r.json()["error"]
    assert err["code"] == "rate_limited" and err["issues"][0]["symbol"] == "QQQ"
    assert sum(1 for call in fake.calls if call[0] == "QQQ") == 3


def test_transient_network_error_is_retried(tmp_path):
    fake = FakeYahoo(fail={"SPY": [TimeoutError("slow")]})
    c = client_for(make(tmp_path, fake, attempts=3))
    r = c.post("/api/portfolio/analyze", json=body("SPY", "QQQ"))
    assert r.status_code == 200, r.text


def test_persistent_upstream_failure_is_503_not_fabricated(tmp_path):
    fake = FakeYahoo(fail={"SPY": [ConnectionError("down")] * 3})
    c = client_for(make(tmp_path, fake, attempts=3))
    r = c.post("/api/portfolio/analyze", json=body("SPY", "QQQ"))
    assert r.status_code == 503
    assert r.json()["error"]["code"] == "upstream_error"


def test_cache_hit_avoids_second_fetch_and_is_reported(tmp_path):
    fake = FakeYahoo()
    c = client_for(make(tmp_path, fake))
    assert c.post("/api/portfolio/analyze", json=body("SPY", "QQQ")).status_code == 200
    n = len(fake.calls)
    r = c.post("/api/portfolio/analyze", json=body("SPY", "QQQ"))
    assert len(fake.calls) == n
    d = r.json()["data"]
    assert d["cache_hits"] == 2
    # Same numbers either way.
    first = c.post("/api/portfolio/analyze", json=body("SPY", "QQQ")).json()
    assert first["covariance_annualized"] == r.json()["covariance_annualized"]


def test_new_session_never_reads_previous_sessions_cache(tmp_path):
    fake = FakeYahoo()
    p = make(tmp_path, fake, now=datetime(2026, 12, 22, 23, 0, tzinfo=timezone.utc))
    c = client_for(p)
    c.post("/api/portfolio/analyze", json=body("SPY", "QQQ"))
    n = len(fake.calls)
    later = datetime(2026, 12, 22, 18, 0, tzinfo=ET)  # Monday evening: new last session
    r = c.post("/api/portfolio/analyze", json=body("SPY", "QQQ", as_of=later))
    assert r.status_code == 200
    assert r.json()["data"]["last_completed_session"] == "2026-12-22"
    assert len(fake.calls) == n + 2


def test_close_fetched_before_settle_time_is_not_cached(tmp_path):
    # 4:45 PM ET on the session day: completed per policy, but too early to cache.
    as_of = datetime(2026, 12, 18, 16, 45, tzinfo=ET)
    fake = FakeYahoo()
    p = make(tmp_path, fake, now=as_of.astimezone(timezone.utc))
    c = client_for(p)
    assert c.post("/api/portfolio/analyze", json=body("SPY", "QQQ", as_of=as_of)).status_code == 200
    assert list(tmp_path.glob("*.json")) == []


def test_series_without_last_close_is_not_cached_and_is_stale(tmp_path):
    def stale(symbol, start, end, timeout):
        s = _series(symbol, cal.previous_session(end))
        return RawHistory(s, "USD", "ETF", "PCX", symbol)

    c = client_for(make(tmp_path, stale))
    r = c.post("/api/portfolio/analyze", json=body("SPY", "QQQ"))
    assert r.status_code == 422
    assert {i["code"] for i in r.json()["error"]["issues"]} == {"stale_data"}
    assert list(tmp_path.glob("*.json")) == []


def test_cache_expires_after_ttl(tmp_path):
    fake = FakeYahoo()
    t0 = datetime(2026, 12, 19, 15, 0, tzinfo=timezone.utc)
    clock = {"now": t0}
    p = YFinanceProvider(cache_dir=tmp_path, fetcher=fake, backoff_seconds=0, ttl_hours=12,
                         now=lambda: clock["now"])
    c = client_for(p)
    c.post("/api/portfolio/analyze", json=body("SPY"))
    clock["now"] = t0 + timedelta(hours=13)
    c.post("/api/portfolio/analyze", json=body("SPY"))
    assert len(fake.calls) == 2


def test_corrupt_cache_entry_is_ignored(tmp_path):
    fake = FakeYahoo()
    c = client_for(make(tmp_path, fake))
    c.post("/api/portfolio/analyze", json=body("SPY"))
    (f,) = tmp_path.glob("*.json")
    f.write_text("{not json")
    assert c.post("/api/portfolio/analyze", json=body("SPY")).status_code == 200
    assert len(fake.calls) == 2
    json.loads(f.read_text())  # rewritten cleanly


def test_lookup_validates_symbol_with_same_rules(tmp_path):
    fake = FakeYahoo(short={"NEWCO"}, missing={"NOPE"})
    c = client_for(make(tmp_path, fake))
    ok = c.get("/api/securities/lookup", params={"symbol": "spy"}).json()
    assert ok["valid"] is True and ok["symbol"] == "SPY" and ok["name"] == "SPY Fund"
    assert ok["currency"] == "USD" and ok["observations"] == 252
    short = c.get("/api/securities/lookup", params={"symbol": "NEWCO"}).json()
    assert short["valid"] is False and short["issues"][0]["code"] == "insufficient_history"
    assert short["name"] == "NEWCO Fund"
    nope = c.get("/api/securities/lookup", params={"symbol": "NOPE"}).json()
    assert nope["valid"] is False and nope["issues"][0]["code"] == "unknown_symbol"
    bad = c.get("/api/securities/lookup", params={"symbol": "$$$"})
    assert bad.status_code == 422 and bad.json()["error"]["code"] == "invalid_symbol"
    assert bad.json()["error"]["issues"][0]["remediation"]


def test_demo_source_available_alongside_market(tmp_path):
    fake = FakeYahoo()
    c = TestClient(create_app(make(tmp_path, fake), FixtureProvider()))
    h = c.get("/api/health").json()
    assert h["default_source"] == "market" and h["sources"]["demo"]["demo"] is True
    r = c.post("/api/portfolio/analyze", json={
        "holdings": [{"ticker": "DEMO-BROAD", "weight": 0.5}, {"ticker": "DEMO-BOND", "weight": 0.5}],
        "source": "demo"})
    assert r.status_code == 200 and r.json()["data"]["demo"] is True
    assert fake.calls == []


def test_yfinance_fetch_requests_adjusted_closes_with_exclusive_end(monkeypatch):
    seen = {}

    class T:
        def __init__(self, sym):
            seen["sym"] = sym

        def history(self, **kw):
            seen.update(kw)
            idx = pd.DatetimeIndex([pd.Timestamp("2026-12-18")]).tz_localize(ET)
            return pd.DataFrame({"Close": [10.0]}, index=idx)

        def get_history_metadata(self):
            return {"currency": "USD", "instrumentType": "EQUITY", "exchangeName": "NMS",
                    "longName": "Example Inc."}

    import yfinance as yf

    monkeypatch.setattr(yf, "Ticker", T)
    yf.config.debug.hide_exceptions = True
    raw = yahoo.yfinance_fetch("EXM", date(2025, 11, 1), LAST, 7.0)
    assert seen["auto_adjust"] is True and seen["repair"] is False and seen["keepna"] is True
    assert seen["actions"] is False and seen["interval"] == "1d" and seen["timeout"] == 7.0
    assert seen["start"] == "2025-11-01" and seen["end"] == "2026-12-19"
    assert yf.config.debug.hide_exceptions is False
    yf.config.debug.hide_exceptions = True  # restore the library default
    assert raw.currency == "USD" and raw.name == "Example Inc." and raw.exchange == "NMS"


def test_yfinance_errors_are_mapped(monkeypatch):
    import yfinance as yf
    from yfinance.exceptions import YFPricesMissingError, YFRateLimitError

    def make_ticker(exc):
        class T:
            def __init__(self, sym):
                pass

            def history(self, **kw):
                raise exc

        return T

    monkeypatch.setattr(yf, "Ticker", make_ticker(YFRateLimitError()))
    with pytest.raises(RateLimited):
        yahoo.yfinance_fetch("X", date(2026, 1, 1), LAST, 1)
    monkeypatch.setattr(yf, "Ticker", make_ticker(YFPricesMissingError("X", "")))
    with pytest.raises(SymbolNotFound):
        yahoo.yfinance_fetch("X", date(2026, 1, 1), LAST, 1)


def test_provider_error_lists_all_failed_symbols(tmp_path):
    fake = FakeYahoo(fail={"A": [ConnectionError()] * 2, "B": [ConnectionError()] * 2})
    p = make(tmp_path, fake, attempts=2)
    with pytest.raises(ProviderUnavailableError) as e:
        p.fetch(["A", "B", "C"], date(2025, 11, 1), LAST)
    assert sorted(e.value.symbols) == ["A", "B"]


def test_listing_and_type_must_be_affirmatively_us_stock_or_etf(tmp_path):
    fake = FakeYahoo(meta={
        "VUSA": {"exchange": "LSE"},                       # USD ETF on London
        "NOTYPE": {"instrument_type": None},
        "NOEXCH": {"exchange": None},
        "OK1": {"exchange": "NMS", "instrument_type": "EQUITY"},
        "OK2": {"exchange": "NYQ", "instrument_type": "EQUITY"},
    })
    c = client_for(make(tmp_path, fake))
    r = c.post("/api/portfolio/analyze", json=body("VUSA", "NOTYPE", "NOEXCH", "OK1"))
    codes = {i["symbol"]: i["code"] for i in r.json()["error"]["issues"]}
    assert codes == {"VUSA": "unsupported_instrument", "NOTYPE": "unsupported_instrument",
                     "NOEXCH": "unsupported_instrument"}
    assert c.post("/api/portfolio/analyze", json=body("OK1", "OK2")).status_code == 200


def test_mixed_upstream_failures_keep_each_symbols_cause(tmp_path):
    fake = FakeYahoo(fail={"A": [RateLimited("429")] * 2, "B": [ConnectionError()] * 2})
    c = client_for(make(tmp_path, fake, attempts=2))
    r = c.post("/api/portfolio/analyze", json=body("A", "B", "C"))
    assert r.status_code == 503
    err = r.json()["error"]
    assert err["code"] == "upstream_error"
    assert {i["symbol"]: i["code"] for i in err["issues"]} == {"A": "rate_limited", "B": "upstream_error"}
    assert all(set(i) == {"symbol", "code", "reason", "remediation"} for i in err["issues"])


@pytest.mark.parametrize(
    "mutate",
    [
        lambda e: e.pop("fetched_at"),
        lambda e: e.update(fetched_at="not a date"),
        lambda e: e.update(fetched_at="2026-12-19T15:00:00"),  # naive
        lambda e: e.update(closes=[1, 2, 3]),
        lambda e: e.update(closes={"2026-12-18": "abc"}),
        lambda e: e.update(closes={"2026-12-18": -1.0}),
        lambda e: e.update(closes={"not-a-date": 1.0}),
        lambda e: e.update(currency=5),
    ],
)
def test_structurally_invalid_cache_entry_is_a_miss(tmp_path, mutate):
    fake = FakeYahoo()
    c = client_for(make(tmp_path, fake))
    c.post("/api/portfolio/analyze", json=body("SPY"))
    (f,) = tmp_path.glob("*.json")
    entry = json.loads(f.read_text())
    mutate(entry)
    f.write_text(json.dumps(entry))
    r = c.post("/api/portfolio/analyze", json=body("SPY"))
    assert r.status_code == 200, r.text
    assert len(fake.calls) == 2  # refetched instead of crashing or trusting it


def _with_rows(dup=False, inf=False):
    def fetch(symbol, start, end, timeout):
        s = _series(symbol, end)
        if dup:
            s = pd.concat([s.iloc[:-5], s.iloc[-6:-5], s.iloc[-5:]])
        if inf:
            s = s.copy()
            s.iloc[-10] = np.inf
        return RawHistory(s, "USD", "ETF", "PCX", symbol)
    return fetch


@pytest.mark.parametrize("kind,code", [("dup", "duplicate_dates"), ("inf", "invalid_price")])
def test_data_rejected_fresh_is_never_cached_into_acceptable(tmp_path, kind, code):
    p = make(tmp_path, _with_rows(dup=kind == "dup", inf=kind == "inf"))
    c = client_for(p)
    for _ in range(2):  # second request must fail the same way, not hit a cleaned cache
        r = c.post("/api/portfolio/analyze", json=body("SPY"))
        assert r.status_code == 422
        assert r.json()["error"]["issues"][0]["code"] == code
    assert list(tmp_path.glob("*.json")) == []
