"""Spec §5 data policy on small hand-built price fixtures."""

from datetime import date, datetime

import numpy as np
import pandas as pd
import pytest

from app import calendar as cal
from app.data_policy import DataPolicyError, build_return_window

AS_OF = datetime(2026, 12, 18, 18, 0, tzinfo=cal.EXCHANGE_TZ)
LAST = date(2026, 12, 18)
GRID = cal.sessions_ending(LAST, 253)  # anchor + 252
ANCHOR = GRID[0]


def series(n_sessions=300, seed=0, end=LAST):
    days = cal.sessions_ending(end, n_sessions)
    rng = np.random.default_rng(seed)
    p = 100 * np.cumprod(1 + 0.01 * rng.standard_normal(n_sessions))
    return pd.Series(p, index=pd.to_datetime(days))


def drop(s, *days):
    return s.drop(pd.to_datetime(list(days)))


def codes(exc):
    return {(i.symbol, i.code) for i in exc.value.issues}


def test_clean_window():
    w = build_return_window({"A": series(seed=1), "B": series(seed=2)}, ["A", "B"], AS_OF)
    assert w.observations == 252 and w.dropped_dates == []
    assert w.last_session == LAST and w.anchor_session == ANCHOR
    assert w.return_dates[0] == GRID[1] and w.return_dates[-1] == LAST
    a = series(seed=1)
    expected = a.loc[pd.Timestamp(GRID[1])] / a.loc[pd.Timestamp(ANCHOR)] - 1
    assert w.returns[0, 0] == pytest.approx(expected, rel=1e-15)


def test_history_outside_window_and_after_last_session_ignored():
    s = series(seed=1)
    extra = pd.Series([1e9], index=pd.to_datetime([date(2026, 12, 21)]))  # future/incomplete
    w = build_return_window({"A": pd.concat([s, extra])}, ["A"], AS_OF)
    assert w.observations == 252 and w.return_dates[-1] == LAST
    assert np.all(np.abs(w.returns) < 1)


def test_one_missing_close_drops_two_returns_jointly():
    gap = GRID[100]
    w = build_return_window({"A": drop(series(seed=1), gap), "B": series(seed=2)}, ["A", "B"], AS_OF)
    assert w.dropped_dates == [GRID[100], GRID[101]]
    assert w.observations == 250
    assert w.missing_returns_by_symbol == {"A": 2, "B": 0}
    assert gap not in w.return_dates and GRID[101] not in w.return_dates


def test_nan_close_is_missing_not_filled():
    a = series(seed=1)
    a.loc[pd.Timestamp(GRID[50])] = np.nan
    w = build_return_window({"A": a}, ["A"], AS_OF)
    assert w.dropped_dates == [GRID[50], GRID[51]]


def test_coverage_boundary_240_passes_239_fails():
    # 6 isolated gaps -> 12 missing returns -> 240 complete: passes.
    gaps = [GRID[i] for i in (20, 50, 80, 110, 140, 170)]
    w = build_return_window({"A": drop(series(seed=1), *gaps)}, ["A"], AS_OF)
    assert w.observations == 240
    # Gaps split across tickers still combine jointly: 7 gaps -> 238.
    with pytest.raises(DataPolicyError) as e:
        build_return_window(
            {"A": drop(series(seed=1), *gaps), "B": drop(series(seed=2), GRID[200])},
            ["A", "B"],
            AS_OF,
        )
    assert codes(e) == {("A", "insufficient_common_coverage"), ("B", "insufficient_common_coverage")}


def test_two_adjacent_missing_closes_drop_three_returns():
    w = build_return_window({"A": drop(series(seed=1), GRID[30], GRID[31])}, ["A"], AS_OF)
    assert w.dropped_dates == [GRID[30], GRID[31], GRID[32]]


def test_missing_anchor_rejected():
    with pytest.raises(DataPolicyError) as e:
        build_return_window({"A": drop(series(seed=1), ANCHOR), "B": series(seed=2)}, ["A", "B"], AS_OF)
    assert codes(e) == {("A", "missing_anchor")}


def test_recent_listing_is_insufficient_history():
    with pytest.raises(DataPolicyError) as e:
        build_return_window({"NEW": series(n_sessions=100)}, ["NEW"], AS_OF)
    assert codes(e) == {("NEW", "insufficient_history")}
    assert "NEW" in e.value.issues[0].reason


def test_stale_series_rejected():
    stale = series(end=date(2026, 12, 16))
    with pytest.raises(DataPolicyError) as e:
        build_return_window({"S": stale}, ["S"], AS_OF)
    assert codes(e) == {("S", "stale_data")}


def test_missing_latest_return_rejected():
    # Present on the last session but missing the session before it.
    with pytest.raises(DataPolicyError) as e:
        build_return_window({"A": drop(series(seed=1), GRID[-2])}, ["A"], AS_OF)
    assert ("A", "missing_latest_return") in codes(e)


@pytest.mark.parametrize("bad", [0.0, -5.0, np.inf])
def test_nonpositive_or_infinite_price_rejected(bad):
    a = series(seed=1)
    a.loc[pd.Timestamp(GRID[10])] = bad
    with pytest.raises(DataPolicyError) as e:
        build_return_window({"A": a, "B": series(seed=2)}, ["A", "B"], AS_OF)
    assert codes(e) == {("A", "invalid_price")}


def test_duplicate_dates_rejected():
    a = series(seed=1)
    a = pd.concat([a, a.iloc[[-5]]])
    with pytest.raises(DataPolicyError) as e:
        build_return_window({"A": a}, ["A"], AS_OF)
    assert codes(e) == {("A", "duplicate_dates")}


def test_non_session_date_rejected():
    a = series(seed=1)
    a = pd.concat([a, pd.Series([100.0], index=pd.to_datetime([date(2026, 7, 3)]))])  # holiday
    with pytest.raises(DataPolicyError) as e:
        build_return_window({"A": a}, ["A"], AS_OF)
    assert codes(e) == {("A", "inconsistent_timestamps")}


def test_intraday_timestamps_rejected():
    a = series(seed=1)
    a.index = a.index + pd.Timedelta(hours=15)
    with pytest.raises(DataPolicyError) as e:
        build_return_window({"A": a}, ["A"], AS_OF)
    assert codes(e) == {("A", "inconsistent_timestamps")}


def test_tz_aware_exchange_local_midnight_accepted():
    a = series(seed=1)
    a.index = a.index.tz_localize(cal.EXCHANGE_TZ)
    assert build_return_window({"A": a}, ["A"], AS_OF).observations == 252


def test_unknown_symbol_named_and_all_issues_reported():
    with pytest.raises(DataPolicyError) as e:
        build_return_window({"A": drop(series(seed=1), ANCHOR)}, ["A", "NOPE"], AS_OF)
    assert codes(e) == {("A", "missing_anchor"), ("NOPE", "unknown_symbol")}


def test_window_never_extended_to_fill_gaps():
    # Plenty of older history does not rescue a window with too many gaps.
    a = drop(series(n_sessions=600, seed=1), *[GRID[i] for i in range(10, 30, 2)])
    with pytest.raises(DataPolicyError):
        build_return_window({"A": a}, ["A"], AS_OF)


def test_latest_return_failure_reported_with_other_symbol_errors():
    # Review finding: B's missing_latest_return must not wait for A to be removed.
    with pytest.raises(DataPolicyError) as e:
        build_return_window({"B": drop(series(seed=2), GRID[-2])}, ["A", "B"], AS_OF)
    assert codes(e) == {("A", "unknown_symbol"), ("B", "missing_latest_return")}


def test_coverage_failure_reported_with_other_symbol_errors():
    gaps = [GRID[i] for i in (20, 50, 80, 110, 140, 170, 200)]
    with pytest.raises(DataPolicyError) as e:
        build_return_window({"A": drop(series(seed=1), *gaps)}, ["A", "NOPE"], AS_OF)
    assert codes(e) == {("A", "insufficient_common_coverage"), ("NOPE", "unknown_symbol")}


def test_intraday_bar_for_incomplete_session_is_ignored():
    # Review finding: a 3 p.m. bar for the current (incomplete) session is
    # outside the window and must not reject an otherwise valid daily history.
    as_of = datetime(2026, 12, 18, 15, 30, tzinfo=cal.EXCHANGE_TZ)  # last completed = Dec 17
    daily = series(end=date(2026, 12, 17))
    bar = pd.Series([123.0], index=pd.to_datetime(["2026-12-18 15:00"]))
    w = build_return_window({"A": pd.concat([daily, bar])}, ["A"], as_of)
    assert w.last_session == date(2026, 12, 17) and w.observations == 252


def test_tz_aware_intraday_bar_for_incomplete_session_is_ignored():
    as_of = datetime(2026, 12, 18, 15, 30, tzinfo=cal.EXCHANGE_TZ)
    daily = series(end=date(2026, 12, 17))
    daily.index = daily.index.tz_localize(cal.EXCHANGE_TZ)
    bar = pd.Series([123.0], index=pd.DatetimeIndex(["2026-12-18 15:00"]).tz_localize(cal.EXCHANGE_TZ))
    assert build_return_window({"A": pd.concat([daily, bar])}, ["A"], as_of).observations == 252
