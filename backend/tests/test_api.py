import math

import numpy as np
import pytest
from fastapi.testclient import TestClient

from app.main import create_app
from app.portfolio import PortfolioInputError, validate_portfolio
from app.providers import FixtureProvider

client = TestClient(create_app(FixtureProvider()))

BASE = [
    {"ticker": "DEMO-BROAD", "weight": 0.40},
    {"ticker": "DEMO-TECHA", "weight": 0.20},
    {"ticker": "DEMO-TECHB", "weight": 0.20},
    {"ticker": "DEMO-BOND", "weight": 0.15},
    {"ticker": "DEMO-SMALL", "weight": 0.05},
]


def post(body):
    return client.post("/api/portfolio/analyze", json=body)


def test_health_reports_demo():
    j = client.get("/api/health").json()
    assert j["status"] == "ok" and j["demo"] is True


def test_analyze_fixture_response_is_labeled_and_consistent():
    r = post({"holdings": BASE})
    assert r.status_code == 200
    j = r.json()
    assert j["data"]["demo"] is True and "Demo data" in j["data"]["label"]
    assert j["model"]["status"] == "historical"
    assert j["model"]["note"] == "Historical estimate, not a forecast."
    assert j["data"]["observations"] == 252 and j["data"]["scheduled_returns"] == 252
    assert j["data"]["last_completed_session"] == "2026-12-18"
    assert j["symbols"] == [h["ticker"] for h in BASE]

    S = np.array(j["covariance_annualized"])
    w = np.array([h["weight"] for h in BASE])
    b = j["baseline"]
    assert b["volatility"] == pytest.approx(math.sqrt(w @ S @ w), rel=1e-12)
    rc = [h["risk_contribution"] for h in b["holdings"]]
    assert sum(rc) == pytest.approx(b["volatility"], rel=1e-12)
    assert sum(h["risk_contribution_fraction"] for h in b["holdings"]) == pytest.approx(1.0, rel=1e-12)
    for i, h in enumerate(b["holdings"]):
        assert h["standalone_volatility"] == pytest.approx(math.sqrt(S[i, i]), rel=1e-12)
    ranked = b["ranking_by_risk_contribution"]
    by = {h["ticker"]: h["risk_contribution"] for h in b["holdings"]}
    assert [by[t] for t in ranked] == sorted(by.values(), reverse=True)
    assert b["largest_positive_contributor"] == ranked[0]
    corr = np.array(j["correlation"], dtype=float)
    assert np.allclose(np.diag(corr), 1.0) and np.allclose(corr, corr.T)


def test_order_of_holdings_does_not_change_results():
    a = post({"holdings": BASE}).json()
    b = post({"holdings": BASE[::-1]}).json()
    assert a["baseline"]["volatility"] == pytest.approx(b["baseline"]["volatility"], rel=1e-12)
    ra = {h["ticker"]: h["risk_contribution"] for h in a["baseline"]["holdings"]}
    rb = {h["ticker"]: h["risk_contribution"] for h in b["baseline"]["holdings"]}
    for t in ra:
        assert ra[t] == pytest.approx(rb[t], rel=1e-10)


def test_unchanged_scenario_has_exact_zero_delta():
    j = post({"holdings": BASE, "scenario": {"holdings": BASE[::-1]}}).json()
    assert j["scenario"]["volatility_change"] == 0.0
    assert all(v == 0.0 for v in j["scenario"]["risk_contribution_change"].values())


def test_scenario_uses_same_matrix_and_leaves_baseline_unchanged():
    alone = post({"holdings": BASE}).json()
    scen = [dict(h) for h in BASE]
    scen[1]["weight"], scen[3]["weight"] = 0.05, 0.30
    j = post({"holdings": BASE, "scenario": {"holdings": scen}}).json()
    assert j["baseline"] == alone["baseline"]
    S = np.array(j["covariance_annualized"])
    ws = np.array([h["weight"] for h in scen])
    assert j["scenario"]["volatility"] == pytest.approx(math.sqrt(ws @ S @ ws), rel=1e-12)
    assert j["scenario"]["volatility_change"] == pytest.approx(
        j["scenario"]["volatility"] - j["baseline"]["volatility"], abs=1e-15
    )
    assert j["scenario"]["volatility_change"] < 0


def with_scenario(scen):
    return post({"holdings": BASE, "scenario": {"holdings": scen}})


GOLD = {"ticker": "DEMO-GOLD", "weight": 0.10}


def test_scenario_can_add_a_ticker():
    alone = post({"holdings": BASE}).json()
    scen = [dict(h) for h in BASE]
    scen[0]["weight"] = 0.30
    scen.append(GOLD)
    r = with_scenario(scen)
    assert r.status_code == 200
    j = r.json()
    assert j["symbols"] == [h["ticker"] for h in BASE] + ["DEMO-GOLD"]
    assert j["scenario"]["added_symbols"] == ["DEMO-GOLD"]
    gold_base = j["baseline"]["holdings"][-1]
    assert gold_base["ticker"] == "DEMO-GOLD"
    assert gold_base["weight"] == 0 and gold_base["risk_contribution"] == pytest.approx(0, abs=1e-15)
    S = np.array(j["covariance_annualized"])
    ws = np.array([h["weight"] for h in scen])
    assert j["scenario"]["volatility"] == pytest.approx(math.sqrt(ws @ S @ ws), rel=1e-12)
    assert j["baseline"]["volatility"] == pytest.approx(alone["baseline"]["volatility"], rel=1e-12)
    assert j["data"]["observations"] == alone["data"]["observations"]
    assert j["scenario"]["holdings"][-1]["weight"] == pytest.approx(0.10)


def test_no_added_symbols_means_empty_list():
    j = with_scenario(BASE[::-1]).json()
    assert j["scenario"]["added_symbols"] == []
    assert j["symbols"] == [h["ticker"] for h in BASE]


def test_omitted_baseline_ticker_counts_as_zero():
    omitted = [dict(h) for h in BASE[:-1]]
    omitted[0]["weight"] = 0.45  # sums to 1 without DEMO-SMALL
    explicit = omitted + [{"ticker": "DEMO-SMALL", "weight": 0.0}]
    a = with_scenario(omitted)
    b = with_scenario(explicit)
    assert a.status_code == 200
    assert a.json() == b.json()
    assert a.json()["scenario"]["holdings"][-1]["weight"] == 0


def test_universe_above_limit_is_rejected():
    r = with_scenario([{"ticker": f"DEMO-X{i}", "weight": 1 / 16} for i in range(16)])
    assert r.status_code == 422
    issue = r.json()["error"]["issues"][0]
    assert issue["code"] == "scenario_universe"
    assert "21" in issue["reason"] and "20" in issue["reason"]
    assert issue["remediation"]


@pytest.mark.parametrize(
    "ticker,code",
    [("DEMO-NEWFUND", "insufficient_history"), ("DEMO-EURO", "unsupported_currency")],
)
def test_added_ticker_data_problem_names_the_symbol(ticker, code):
    r = with_scenario([dict(h) for h in BASE] + [{"ticker": ticker, "weight": 0.0}])
    assert r.status_code == 422
    err = r.json()["error"]
    assert err["code"] == "data_unavailable"
    assert {(i["symbol"], i["code"]) for i in err["issues"]} == {(ticker, code)}
    assert all(i["remediation"] for i in err["issues"])


class GappyProvider(FixtureProvider):
    """DEMO-GOLD misses a few closes: enough to pass the coverage rule, not to be complete."""

    GAPS = 4

    def fetch(self, symbols, start, end):
        batch = super().fetch(symbols, start, end)
        if "DEMO-GOLD" in batch.adjusted_closes:
            s = batch.adjusted_closes["DEMO-GOLD"]
            batch.adjusted_closes["DEMO-GOLD"] = s.drop(s.index[-40:-40 + self.GAPS])
        return batch


def test_joint_window_can_change_the_baseline():
    gc = TestClient(create_app(GappyProvider()))
    scen = [dict(h) for h in BASE] + [GOLD]
    scen[0]["weight"] = 0.30
    body = {"holdings": BASE, "scenario": {"holdings": scen}}
    joint = gc.post("/api/portfolio/analyze", json=body)
    assert joint.status_code == 200
    j = joint.json()
    plain = gc.post("/api/portfolio/analyze", json={"holdings": BASE}).json()
    at_zero = gc.post(
        "/api/portfolio/analyze", json={"holdings": BASE + [{"ticker": "DEMO-GOLD", "weight": 0.0}]}
    ).json()
    assert j["data"]["observations"] < plain["data"]["observations"]
    assert j["data"]["observations"] == at_zero["data"]["observations"]
    # Everything but the scope notes (which describe the baseline's own holdings) matches
    # a plain analysis of the same joint universe.
    strip = lambda b: {k: v for k, v in b.items() if k != "forecast_scope_notes"}  # noqa: E731
    assert strip(j["baseline"]) == strip(at_zero["baseline"])
    assert j["baseline"]["forecast_scope_notes"] == plain["baseline"]["forecast_scope_notes"]
    assert j["baseline"]["volatility"] != plain["baseline"]["volatility"]


def test_single_holding_suppresses_pairwise():
    j = post({"holdings": [{"ticker": "DEMO-BROAD", "weight": 1.0}]}).json()
    assert j["correlation"] is None and j["correlation_unavailable_reason"]
    h = j["baseline"]["holdings"][0]
    assert h["risk_contribution_fraction"] == pytest.approx(1.0)
    assert j["baseline"]["volatility"] == pytest.approx(h["standalone_volatility"], rel=1e-12)


def test_bad_tickers_named_for_remove_and_rerun():
    r = post({"holdings": BASE[:3] + [
        {"ticker": "DEMO-NEWFUND", "weight": 0.05},
        {"ticker": "DEMO-EURO", "weight": 0.05},
        {"ticker": "nosuch", "weight": 0.1},
    ]})
    assert r.status_code == 422
    err = r.json()["error"]
    assert err["code"] == "data_unavailable"
    got = {(i["symbol"], i["code"]) for i in err["issues"]}
    assert got == {
        ("DEMO-NEWFUND", "insufficient_history"),
        ("DEMO-EURO", "unsupported_currency"),
        ("NOSUCH", "unknown_symbol"),
    }
    assert all(i["remediation"] for i in err["issues"])


@pytest.mark.parametrize(
    "holdings,code",
    [
        ([{"ticker": "DEMO-BROAD", "weight": 0.5}, {"ticker": "DEMO-BOND", "weight": 0.4}], "weight_sum"),
        ([{"ticker": "DEMO-BROAD", "weight": 1.2}, {"ticker": "DEMO-BOND", "weight": -0.2}], "negative_weight"),
        ([{"ticker": "DEMO-BROAD", "weight": 0.5}, {"ticker": "demo-broad", "weight": 0.5}], "duplicate_symbol"),
        ([{"ticker": "BAD TICKER", "weight": 1.0}], "invalid_symbol"),
    ],
)
def test_portfolio_input_errors(holdings, code):
    r = post({"holdings": holdings})
    assert r.status_code == 422
    assert code in {i["code"] for i in r.json()["error"]["issues"]}


def test_too_many_holdings_rejected():
    r = post({"holdings": [{"ticker": f"T{i}", "weight": 1 / 21} for i in range(21)]})
    assert r.status_code == 422


def test_weight_sum_tolerance():
    validate_portfolio([("A", 0.3333), ("B", 0.3333), ("C", 0.3334)])
    validate_portfolio([("A", 0.5), ("B", 0.50009)])
    with pytest.raises(PortfolioInputError):
        validate_portfolio([("A", 0.5), ("B", 0.5002)])
    with pytest.raises(PortfolioInputError):
        validate_portfolio([("A", float("nan")), ("B", 1.0)])


def test_zero_weight_holding_kept_not_dropped():
    h = [dict(x) for x in BASE]
    h[0]["weight"], h[1]["weight"] = 0.0, 0.6
    j = post({"holdings": h}).json()
    assert len(j["baseline"]["holdings"]) == 5
    assert j["baseline"]["holdings"][0]["risk_contribution"] == 0.0


def test_naive_as_of_and_unknown_model_rejected():
    assert post({"holdings": BASE, "as_of": "2026-12-18T18:00:00"}).status_code == 422
    assert post({"holdings": BASE, "model": "garch"}).status_code == 422


def test_explicit_as_of_before_cutoff_uses_previous_session():
    j = post({"holdings": BASE, "as_of": "2026-12-18T16:00:00-05:00"}).json()
    assert j["data"]["last_completed_session"] == "2026-12-17"


def test_as_of_before_calendar_range_is_structured_422():
    r = post({"holdings": BASE, "as_of": "2000-07-01T18:00:00-04:00"})
    assert r.status_code == 422
    issue = r.json()["error"]["issues"][0]
    assert issue["code"] == "unsupported_as_of" and issue["remediation"]


@pytest.mark.parametrize(
    "body",
    [
        {"holdings": [{"ticker": "DEMO-BROAD", "weight": 1.2}, {"ticker": "DEMO-BOND", "weight": -0.2}]},
        {"holdings": [{"ticker": "DEMO-BROAD", "weight": 0.5}, {"ticker": "DEMO-BOND", "weight": 0.4}]},
        {"holdings": [{"ticker": "DEMO-BROAD"}]},
        {"holdings": BASE, "model": "garch"},
        {"holdings": BASE, "as_of": "2026-12-18T18:00:00"},
        {"holdings": BASE, "scenario": {"holdings": BASE[:-1]}},
    ],
)
def test_every_issue_has_remediation(body):
    r = post(body)
    assert r.status_code == 422
    for issue in r.json()["error"]["issues"]:
        assert set(issue) == {"symbol", "code", "reason", "remediation"}
        assert issue["remediation"]


@pytest.mark.parametrize(
    "holdings",
    [
        [{"ticker": "DEMO-BROAD", "weight": 1e308}, {"ticker": "DEMO-BOND", "weight": 1e308}],
        [{"ticker": "DEMO-BROAD", "weight": 10**400}],
        [{"ticker": "DEMO-BROAD", "weight": 1.5}],
    ],
)
def test_huge_weights_are_structured_422(holdings):
    r = post({"holdings": holdings})
    assert r.status_code == 422
    assert r.json()["error"]["issues"]


@pytest.mark.parametrize("bad", [True, False, "1.0", None])
def test_non_numeric_weight_rejected_not_coerced(bad):
    r = post({"holdings": [{"ticker": "DEMO-BROAD", "weight": bad}]})
    assert r.status_code == 422
    assert r.json()["error"]["code"] == "invalid_request"


def test_integer_weight_still_accepted():
    assert post({"holdings": [{"ticker": "DEMO-BROAD", "weight": 1}]}).status_code == 200


@pytest.mark.parametrize("as_of", ["0001-01-01T00:00:00Z", "9999-12-31T23:59:59-05:00"])
def test_extreme_as_of_is_structured_422(as_of):
    r = post({"holdings": BASE, "as_of": as_of})
    assert r.status_code == 422
    assert r.json()["error"]["issues"][0]["code"] == "unsupported_as_of"


# --- Forward forecast ---------------------------------------------------------


def _fixture_window(symbols):
    from app.analysis import load_window

    p = FixtureProvider()
    return load_window(p, symbols, p.default_as_of())[1]


def test_forecast_is_labeled_separately_and_uses_the_same_window():
    from app.risk import ewma_covariance

    j = post({"holdings": BASE}).json()
    fm = j["forecast_model"]
    assert fm["status"] == "validated" and fm["horizon_sessions"] == 21 and fm["lambda"] == 0.94
    assert fm["label"] != j["model"]["label"]
    assert fm["evidence"]["document"] == "docs/research/m3-results.md" and fm["limitations"]
    # The historical model and its outputs are untouched by the forecast.
    assert j["model"]["id"] == "historical-sample-252" and j["model"]["note"] == "Historical estimate, not a forecast."

    window = _fixture_window([h["ticker"] for h in BASE])
    C = ewma_covariance(window.returns)
    w = np.array([h["weight"] for h in BASE])
    fc = j["baseline"]["forecast"]
    assert j["baseline"]["forecast_unavailable_reason"] is None
    assert fc["daily_variance"] == pytest.approx(w @ C @ w, rel=1e-12)
    assert fc["horizon_volatility"] == pytest.approx(math.sqrt(21 * fc["daily_variance"]), rel=1e-12)
    assert fc["annualized_volatility"] == pytest.approx(math.sqrt(252 * fc["daily_variance"]), rel=1e-12)


def test_forecast_does_not_depend_on_holding_order():
    a = post({"holdings": BASE}).json()["baseline"]["forecast"]
    b = post({"holdings": BASE[::-1]}).json()["baseline"]["forecast"]
    assert a["annualized_volatility"] == pytest.approx(b["annualized_volatility"], rel=1e-12)


def test_scenario_forecast_uses_same_estimate_and_unchanged_weights_give_zero_change():
    same = post({"holdings": BASE, "scenario": {"holdings": BASE[::-1]}}).json()["scenario"]
    assert same["forecast_change"] == {"horizon_volatility": 0.0, "annualized_volatility": 0.0}

    from app.risk import ewma_covariance

    scen = [dict(h) for h in BASE]
    scen[1]["weight"], scen[3]["weight"] = 0.05, 0.30
    j = post({"holdings": BASE, "scenario": {"holdings": scen}}).json()
    assert j["baseline"] == post({"holdings": BASE}).json()["baseline"]
    C = ewma_covariance(_fixture_window([h["ticker"] for h in BASE]).returns)
    ws = np.array([h["weight"] for h in scen])
    s = j["scenario"]
    assert s["forecast"]["daily_variance"] == pytest.approx(ws @ C @ ws, rel=1e-12)
    assert s["forecast_change"]["annualized_volatility"] == pytest.approx(
        s["forecast"]["annualized_volatility"] - j["baseline"]["forecast"]["annualized_volatility"], abs=1e-15
    )


NOT_BENCHMARK = (
    "The benchmark tested 8 fixed portfolios; this combination of holdings and weights is not one of them."
)


def test_forecast_scope_notes_say_how_the_portfolio_differs_from_the_benchmark():
    j = post({"holdings": BASE}).json()
    assert "forecast_scope_notes" not in j  # per portfolio, since they depend on the weights
    assert j["baseline"]["forecast_scope_notes"] == [
        NOT_BENCHMARK,
        "None of its 5 holdings are among the benchmark's 18 securities.",
    ]
    one = post({"holdings": [{"ticker": "DEMO-BROAD", "weight": 1.0}]}).json()["baseline"]
    assert one["forecast_scope_notes"] == [
        NOT_BENCHMARK,
        "The benchmark tested portfolios of 2 to 6 holdings; this one has 1 holding.",
        "Its only holding is not among the benchmark's 18 securities.",
    ]
    assert one["forecast"]["annualized_volatility"] > 0


def test_scenario_has_its_own_forecast_scope_notes():
    # Review finding: a baseline inside the tested size can be resized to a
    # single holding; the scenario must say so itself.
    scen = [{"ticker": h["ticker"], "weight": 1.0 if h["ticker"] == "DEMO-BROAD" else 0.0} for h in BASE]
    j = post({"holdings": BASE, "scenario": {"holdings": scen}}).json()
    assert j["baseline"]["forecast_scope_notes"] == post({"holdings": BASE}).json()["baseline"]["forecast_scope_notes"]
    assert j["scenario"]["forecast_scope_notes"] == [
        NOT_BENCHMARK,
        "The benchmark tested portfolios of 2 to 6 holdings; this one has 1 holding above 0%.",
        "Its only holding above 0% is not among the benchmark's 18 securities.",
    ]


def test_forecast_scope_notes_by_weights():
    from app.analysis import _forecast_scope_notes

    # Only the benchmark's own portfolios have no notes.
    assert _forecast_scope_notes(["SPY", "AGG"], [0.6, 0.4]) == []
    assert _forecast_scope_notes(["AGG", "SPY", "TLT"], [0.4, 0.6, 0.0]) == []  # 0% rows ignored
    assert _forecast_scope_notes(["SPY", "AGG"], [0.60005, 0.39995]) == []  # within 0.01 pp
    # Benchmark securities in an untested pair or with other weights.
    assert _forecast_scope_notes(["SPY", "TLT"], [0.5, 0.5]) == [NOT_BENCHMARK]
    assert _forecast_scope_notes(["SPY", "AGG"], [0.5, 0.5]) == [NOT_BENCHMARK]
    assert _forecast_scope_notes(["SPY", "AGG"], [1.0, 0.0]) == [
        NOT_BENCHMARK,
        "The benchmark tested portfolios of 2 to 6 holdings; this one has 1 holding above 0%.",
    ]
    seven = ["SPY", "EFA", "IWM", "AGG", "GLD", "XLE", "TLT"]
    assert _forecast_scope_notes(seven, [1 / 7] * 7) == [
        NOT_BENCHMARK,
        "The benchmark tested portfolios of 2 to 6 holdings; this one has 7 holdings.",
    ]
    assert _forecast_scope_notes(["SPY", "VTI", "BND"], [0.5, 0.3, 0.2]) == [
        NOT_BENCHMARK,
        "2 of its 3 holdings are not among the benchmark's 18 securities.",
    ]
    assert _forecast_scope_notes(["SPY", "VTI", "AGG"], [0.5, 0.5, 0.0])[1] == (
        "1 of its 2 holdings above 0% is not among the benchmark's 18 securities."
    )
    # Every holding outside: not "2 of its 2 ... are not among".
    assert _forecast_scope_notes(["VTI", "BND"], [0.5, 0.5])[1] == (
        "None of its 2 holdings are among the benchmark's 18 securities."
    )
    assert _forecast_scope_notes(["VTI", "BND", "SPY"], [0.5, 0.5, 0.0])[1] == (
        "None of its 2 holdings above 0% are among the benchmark's 18 securities."
    )


# --- joint window: baseline snapshot, coverage blame, notes, universe cap, lookup as_of ---


class RevisedProvider(FixtureProvider):
    """Re-prices one ticker's last close, as a provider revision would."""

    def __init__(self, ticker):
        super().__init__()
        self.ticker = ticker

    def fetch(self, symbols, start, end):
        batch = super().fetch(symbols, start, end)
        if self.ticker in batch.adjusted_closes:
            s = batch.adjusted_closes[self.ticker].copy()
            s.iloc[-3] *= 1.01
            batch.adjusted_closes[self.ticker] = s
        return batch


def scen_with_gold():
    """BASE with DEMO-BROAD cut to 30% and 10% added in DEMO-GOLD (sums to 1)."""
    scen = [dict(h) for h in BASE] + [GOLD]
    scen[0]["weight"] = 0.30
    return scen


def test_baseline_snapshot_is_identical_for_plain_and_scenario_on_unchanged_data():
    plain = post({"holdings": BASE}).json()
    assert isinstance(plain["baseline_snapshot"], str) and len(plain["baseline_snapshot"]) == 64
    added = with_scenario(scen_with_gold()).json()
    assert added["scenario"]["added_symbols"] == ["DEMO-GOLD"]
    assert added["baseline_snapshot"] == plain["baseline_snapshot"]
    same_universe = with_scenario([dict(h) for h in BASE[::-1]]).json()
    assert same_universe["baseline_snapshot"] == plain["baseline_snapshot"]
    # The weights are not part of the baseline's estimate.
    reweighted = post({"holdings": [dict(h, weight=0.2) for h in BASE]}).json()
    assert reweighted["baseline_snapshot"] == plain["baseline_snapshot"]


def test_baseline_snapshot_changes_when_baseline_prices_change():
    rc = TestClient(create_app(RevisedProvider("DEMO-TECHA")))
    scen = scen_with_gold()
    a = client.post("/api/portfolio/analyze", json={"holdings": BASE, "scenario": {"holdings": scen}}).json()
    b = rc.post("/api/portfolio/analyze", json={"holdings": BASE, "scenario": {"holdings": scen}}).json()
    assert a["baseline_snapshot"] != b["baseline_snapshot"]
    # A revision of the added ticker alone does not change the baseline's digest.
    gc = TestClient(create_app(RevisedProvider("DEMO-GOLD")))
    c = gc.post("/api/portfolio/analyze", json={"holdings": BASE, "scenario": {"holdings": scen}}).json()
    assert c["baseline_snapshot"] == a["baseline_snapshot"]


class TwoGapProvider(FixtureProvider):
    """The baseline's DEMO-BROAD and the added DEMO-GOLD each miss closes, on different days."""

    def fetch(self, symbols, start, end):
        batch = super().fetch(symbols, start, end)
        for sym, lo in (("DEMO-BROAD", -100), ("DEMO-GOLD", -60)):
            if sym in batch.adjusted_closes:
                s = batch.adjusted_closes[sym]
                batch.adjusted_closes[sym] = s.drop(s.index[[lo + 2 * k for k in range(4)]])
        return batch


def test_added_ticker_that_breaks_joint_coverage_is_blamed_not_the_holding():
    tc = TestClient(create_app(TwoGapProvider()))
    assert tc.post("/api/portfolio/analyze", json={"holdings": BASE}).status_code == 200
    scen = scen_with_gold()
    r = tc.post("/api/portfolio/analyze", json={"holdings": BASE, "scenario": {"holdings": scen}})
    assert r.status_code == 422
    err = r.json()["error"]
    assert err["code"] == "data_unavailable"
    assert [(i["symbol"], i["code"]) for i in err["issues"]] == [("DEMO-GOLD", "scenario_coverage")]
    issue = err["issues"][0]
    assert "Adding DEMO-GOLD" in issue["reason"] and "of 252" in issue["reason"]
    assert issue["remediation"] == "Remove DEMO-GOLD from the scenario, or choose another ticker."


def test_baseline_that_fails_alone_still_names_its_own_holdings():
    class BroadGaps(FixtureProvider):
        def fetch(self, symbols, start, end):
            batch = super().fetch(symbols, start, end)
            s = batch.adjusted_closes["DEMO-BROAD"]
            batch.adjusted_closes["DEMO-BROAD"] = s.drop(s.index[-120:-90])
            return batch

    bc = TestClient(create_app(BroadGaps()))
    scen = scen_with_gold()
    r = bc.post("/api/portfolio/analyze", json={"holdings": BASE, "scenario": {"holdings": scen}})
    assert r.status_code == 422
    assert {i["code"] for i in r.json()["error"]["issues"]} == {"insufficient_common_coverage"}


def test_baseline_block_notes_and_warnings_describe_the_baseline_alone():
    plain = post({"holdings": BASE}).json()
    added = with_scenario(scen_with_gold()).json()
    assert added["baseline"]["forecast_scope_notes"] == plain["baseline"]["forecast_scope_notes"]
    assert added["warnings"] == plain["warnings"]
    one = [{"ticker": "DEMO-BROAD", "weight": 1.0}]
    plain1 = post({"holdings": one}).json()
    added1 = post({"holdings": one, "scenario": {"holdings": [{"ticker": "DEMO-BROAD", "weight": 0.5}, dict(GOLD, weight=0.5)]}}).json()
    # Response-level warnings describe this response: with an added ticker the correlation is
    # returned, so there is no "One holding: ... not shown" warning beside it.
    assert plain1["warnings"] and plain1["correlation"] is None
    assert added1["correlation"] is not None
    assert not any(w.startswith("One holding") for w in added1["warnings"])
    assert added1["baseline"]["forecast_scope_notes"] == plain1["baseline"]["forecast_scope_notes"]


class ManyProvider(FixtureProvider):
    """DEMO-P0..DEMO-P24 are copies of DEMO-BROAD under other names (enough tickers for the cap)."""

    def fetch(self, symbols, start, end):
        from dataclasses import replace

        real = [s for s in symbols if not s.startswith("DEMO-P")]
        batch = super().fetch(real, start, end)
        for s in symbols:
            if s.startswith("DEMO-P"):
                src = super().fetch(["DEMO-BROAD"], start, end)
                batch.adjusted_closes[s] = src.adjusted_closes["DEMO-BROAD"] * (1 + int(s[6:]) / 100)
                batch.info[s] = replace(src.info["DEMO-BROAD"], symbol=s) if hasattr(src.info["DEMO-BROAD"], "symbol") else src.info["DEMO-BROAD"]
        return batch


def _many(n, extra=()):
    return [{"ticker": f"DEMO-P{i}", "weight": 1 / n} for i in range(n)] + list(extra)


def test_universe_of_exactly_twenty_is_accepted():
    mc = TestClient(create_app(ManyProvider()))
    base = _many(10)
    scen = _many(10) + [{"ticker": f"DEMO-P{i}", "weight": 0.0} for i in range(10, 20)]
    r = mc.post("/api/portfolio/analyze", json={"holdings": base, "scenario": {"holdings": scen}})
    assert r.status_code == 200, r.text
    assert len(r.json()["symbols"]) == 20


def test_unknown_ticker_with_a_21_ticker_universe_returns_the_cap_error():
    mc = TestClient(create_app(ManyProvider()))
    base = _many(20)
    scen = [{"ticker": "DEMO-P0", "weight": 1.0}, {"ticker": "NOSUCH", "weight": 0.0}]
    r = mc.post("/api/portfolio/analyze", json={"holdings": base, "scenario": {"holdings": scen}})
    assert r.status_code == 422
    assert r.json()["error"]["issues"][0]["code"] == "scenario_universe"


def test_lookup_uses_the_given_as_of():
    default = client.get("/api/securities/lookup", params={"symbol": "DEMO-BROAD"}).json()
    earlier = client.get(
        "/api/securities/lookup", params={"symbol": "DEMO-BROAD", "as_of": "2026-06-30T18:00:00-04:00"}
    ).json()
    assert earlier["last_completed_session"] == "2026-06-30"
    assert default["last_completed_session"] != earlier["last_completed_session"]
    naive = client.get("/api/securities/lookup", params={"symbol": "DEMO-BROAD", "as_of": "2026-06-30T18:00:00"})
    assert naive.status_code == 422


class CombinedGapProvider(FixtureProvider):
    """Each added ticker passes with the baseline alone (240 complete returns), together they do not."""

    DROPS = {
        "DEMO-BROAD": [-200, -190, -180, -170],  # baseline: 8 missing returns, 244 left
        "DEMO-GOLD": [-100, -90],  # +4 missing: 240, still enough
        "DEMO-TECHA": [-60, -50],  # +4 missing: 240, still enough
    }

    def fetch(self, symbols, start, end):
        batch = super().fetch(symbols, start, end)
        for sym, idx in self.DROPS.items():
            if sym in batch.adjusted_closes:
                s = batch.adjusted_closes[sym]
                batch.adjusted_closes[sym] = s.drop(s.index[idx])
        return batch


def test_combined_gaps_name_only_the_added_tickers_with_gaps():
    cc = TestClient(create_app(CombinedGapProvider()))
    base = [{"ticker": "DEMO-BROAD", "weight": 0.6}, {"ticker": "DEMO-BOND", "weight": 0.4}]
    assert cc.post("/api/portfolio/analyze", json={"holdings": base}).json()["data"]["observations"] == 244

    def scen(*extra):
        h = [{"ticker": "DEMO-BROAD", "weight": 0.5}, {"ticker": "DEMO-BOND", "weight": 0.4}]
        h += [{"ticker": t, "weight": 0.1 / len(extra)} for t in extra]
        return cc.post("/api/portfolio/analyze", json={"holdings": base, "scenario": {"holdings": h}})

    # Each added ticker alone is fine.
    assert scen("DEMO-GOLD").status_code == 200 and scen("DEMO-TECHA").status_code == 200
    r = scen("DEMO-GOLD", "DEMO-TECHA", "DEMO-SMALL")
    assert r.status_code == 422
    issues = r.json()["error"]["issues"]
    assert {i["symbol"] for i in issues} == {"DEMO-GOLD", "DEMO-TECHA"}  # gap-free DEMO-SMALL is not blamed
    assert {i["code"] for i in issues} == {"scenario_coverage"}
    reason = issues[0]["reason"]
    assert "DEMO-GOLD and DEMO-TECHA added together" in reason and "of 252" in reason
    assert "DEMO-SMALL" not in reason and "Adding" not in reason
    assert issues[0]["remediation"].startswith("Remove one of DEMO-GOLD or DEMO-TECHA")


def test_lookup_with_unsupported_as_of_is_a_structured_422():
    r = client.get("/api/securities/lookup", params={"symbol": "DEMO-BROAD", "as_of": "1990-01-05T18:00:00-05:00"})
    assert r.status_code == 422
    assert r.json()["error"]["issues"][0]["code"] == "unsupported_as_of"


def _gappy_client(drops):
    class P(CombinedGapProvider):
        DROPS = drops

    return TestClient(create_app(P()))


_BASE2 = [{"ticker": "DEMO-BROAD", "weight": 0.6}, {"ticker": "DEMO-BOND", "weight": 0.4}]


def _scenario(c, *extra):
    h = [{"ticker": "DEMO-BROAD", "weight": 0.5}, {"ticker": "DEMO-BOND", "weight": 0.4}]
    h += [{"ticker": t, "weight": 0.1 / len(extra)} for t in extra]
    return c.post("/api/portfolio/analyze", json={"holdings": _BASE2, "scenario": {"holdings": h}})


def test_three_combined_gappy_tickers_get_a_remedy_that_is_true():
    c = _gappy_client({
        "DEMO-BROAD": [-200, -190, -180, -170],  # baseline: 244 left
        "DEMO-GOLD": [-100, -90],
        "DEMO-TECHA": [-60, -50],
        "DEMO-TECHB": [-30, -20],
    })
    for t in ("DEMO-GOLD", "DEMO-TECHA", "DEMO-TECHB"):
        assert _scenario(c, t).status_code == 200
    r = _scenario(c, "DEMO-GOLD", "DEMO-TECHA", "DEMO-TECHB")
    assert r.status_code == 422
    issues = r.json()["error"]["issues"]
    assert {i["symbol"] for i in issues} == {"DEMO-GOLD", "DEMO-TECHA", "DEMO-TECHB"}
    assert "232 of 252" in issues[0]["reason"]
    assert issues[0]["remediation"] == (
        "Remove one or more of DEMO-GOLD, DEMO-TECHA or DEMO-TECHB from the scenario, or choose other tickers."
    )


def test_a_ticker_with_another_problem_is_not_blamed_on_its_gappy_neighbours():
    c = _gappy_client({
        "DEMO-BROAD": [-200, -190, -180, -170],
        "DEMO-GOLD": [-100, -90],  # passes with the baseline (240)
        "DEMO-EURO": [-60, -50, -40, -30],  # unsupported currency, and its gaps break joint coverage
    })
    assert _scenario(c, "DEMO-GOLD").status_code == 200
    r = _scenario(c, "DEMO-GOLD", "DEMO-EURO")
    assert r.status_code == 422
    issues = r.json()["error"]["issues"]
    assert [(i["symbol"], i["code"]) for i in issues] == [("DEMO-EURO", "unsupported_currency")]


def test_one_gappy_ticker_left_after_dropping_a_flagged_one_uses_the_single_wording():
    c = _gappy_client({
        "DEMO-BROAD": [-200, -190, -180, -170],
        "DEMO-GOLD": [-100, -90, -80],  # alone with the baseline: 238, fails by itself
        "DEMO-EURO": [-60, -50],
    })
    r = _scenario(c, "DEMO-GOLD", "DEMO-EURO")
    issues = {(i["symbol"], i["code"]) for i in r.json()["error"]["issues"]}
    assert ("DEMO-GOLD", "scenario_coverage") in issues and ("DEMO-EURO", "unsupported_currency") in issues
