"""Known-answer and invariant tests for the pure risk engine (spec §7, App. A)."""

import math

import numpy as np
import pytest

from app.risk import (
    RiskInputError,
    annualize_covariance,
    check_covariance,
    correlation_from_covariance,
    portfolio_risk,
    sample_covariance,
    simple_returns,
)

# Hand-computed two-asset example.
# A = [.01, -.01, .02, .00], B = [.02, .00, .01, -.01]; both means = .005
# deviations A = [.005, -.015, .015, -.005], B = [.015, -.005, .005, -.015]
# var A = var B = 500e-6 / 3, cov = 300e-6 / 3 = 100e-6, corr = 0.6
RA = [0.01, -0.01, 0.02, 0.00]
RB = [0.02, 0.00, 0.01, -0.01]
HAND = np.column_stack([RA, RB])


def test_simple_returns_known_answer():
    p = np.array([[100.0, 50.0], [110.0, 45.0], [99.0, 45.0]])
    r = simple_returns(p)
    np.testing.assert_allclose(r, [[0.10, -0.10], [-0.10, 0.0]], rtol=0, atol=1e-15)


def test_missing_close_invalidates_both_adjacent_returns():
    p = np.array([[100.0], [np.nan], [102.0], [103.0]])
    r = simple_returns(p)
    assert np.isnan(r[0, 0]) and np.isnan(r[1, 0]) and np.isfinite(r[2, 0])


def test_sample_covariance_known_answer_uses_n_minus_1():
    c = sample_covariance(HAND)
    np.testing.assert_allclose(c, [[500e-6 / 3, 100e-6], [100e-6, 500e-6 / 3]], rtol=1e-12)
    np.testing.assert_allclose(c, np.cov(HAND, rowvar=False, ddof=1), rtol=1e-12)


def test_correlation_known_answer():
    corr = correlation_from_covariance(annualize_covariance(sample_covariance(HAND)))
    assert corr[0][0] == 1.0 and corr[1][1] == 1.0
    assert corr[0][1] == pytest.approx(0.6, abs=1e-12)
    assert corr[0][1] == corr[1][0]


def test_equal_weight_portfolio_known_answer():
    S = annualize_covariance(sample_covariance(HAND))
    r = portfolio_risk(np.array([0.5, 0.5]), S)
    # daily var = .25*(500/3)e-6*2 + 2*.25*100e-6 = (400/3)e-6; * 252 = 0.0336
    assert r.volatility == pytest.approx(math.sqrt(0.0336), rel=1e-12)
    np.testing.assert_allclose(r.risk_contribution, [r.volatility / 2] * 2, rtol=1e-12)
    np.testing.assert_allclose(r.risk_contribution_fraction, [0.5, 0.5], rtol=1e-12)
    np.testing.assert_allclose(r.standalone_volatility, [math.sqrt(252 * 500e-6 / 3)] * 2, rtol=1e-12)


def test_weight_differs_from_risk_known_answer():
    # Uncorrelated, unequal vols: 60/40 capital weights give 50/50 risk.
    S = np.diag([0.04, 0.09])
    r = portfolio_risk(np.array([0.6, 0.4]), S)
    assert r.volatility == pytest.approx(math.sqrt(0.0288), rel=1e-14)
    np.testing.assert_allclose(r.risk_contribution_fraction, [0.5, 0.5], rtol=1e-12)
    np.testing.assert_allclose(r.standalone_volatility, [0.2, 0.3], rtol=1e-14)


def test_negative_contribution_and_positive_shares_above_100pct():
    S = np.array([[0.04, -0.03], [-0.03, 0.09]])
    r = portfolio_risk(np.array([0.9, 0.1]), S)
    # S w = (0.033, -0.018); var = 0.0297 - 0.0018 = 0.0279
    assert r.volatility == pytest.approx(math.sqrt(0.0279), rel=1e-12)
    np.testing.assert_allclose(r.risk_contribution_fraction, [0.0297 / 0.0279, -0.0018 / 0.0279], rtol=1e-12)
    assert r.risk_contribution[1] < 0
    assert r.risk_contribution_fraction[0] > 1.0


def _random_returns(seed=7, t=252, n=6):
    rng = np.random.default_rng(seed)
    a = rng.standard_normal((n, n))
    return rng.standard_normal((t, n)) @ a * 0.01


def test_covariance_symmetric_psd_and_variance_nonnegative():
    S = annualize_covariance(sample_covariance(_random_returns()))
    assert np.array_equal(S, S.T)
    check_covariance(S)
    rng = np.random.default_rng(1)
    for _ in range(200):
        w = rng.dirichlet(np.ones(S.shape[0]))
        r = portfolio_risk(w, S)
        assert r.volatility >= 0
        assert math.isclose(r.volatility**2, float(w @ S @ w), rel_tol=1e-12)


def test_contributions_sum_to_total():
    S = annualize_covariance(sample_covariance(_random_returns()))
    w = np.array([0.3, 0.25, 0.2, 0.1, 0.1, 0.05])
    r = portfolio_risk(w, S)
    assert math.isclose(r.risk_contribution.sum(), r.volatility, rel_tol=1e-12)
    assert math.isclose(r.risk_contribution_fraction.sum(), 1.0, rel_tol=1e-12)


def test_reorder_invariance():
    R = _random_returns()
    w = np.array([0.3, 0.25, 0.2, 0.1, 0.1, 0.05])
    perm = np.array([3, 0, 5, 1, 4, 2])
    a = portfolio_risk(w, annualize_covariance(sample_covariance(R)))
    b = portfolio_risk(w[perm], annualize_covariance(sample_covariance(R[:, perm])))
    assert math.isclose(a.volatility, b.volatility, rel_tol=1e-12)
    np.testing.assert_allclose(a.risk_contribution[perm], b.risk_contribution, rtol=1e-10)
    ca = np.array(correlation_from_covariance(annualize_covariance(sample_covariance(R))))
    cb = np.array(correlation_from_covariance(annualize_covariance(sample_covariance(R[:, perm]))))
    np.testing.assert_allclose(ca[np.ix_(perm, perm)], cb, rtol=1e-10)


def test_scale_invariance_of_shares_and_linearity_of_vol():
    S = annualize_covariance(sample_covariance(_random_returns()))
    w = np.array([0.3, 0.25, 0.2, 0.1, 0.1, 0.05])
    a, b = portfolio_risk(w, S), portfolio_risk(2 * w, S)
    assert math.isclose(b.volatility, 2 * a.volatility, rel_tol=1e-12)
    np.testing.assert_allclose(a.risk_contribution_fraction, b.risk_contribution_fraction, rtol=1e-12)
    # Annualization: vol scales with sqrt(252) of daily.
    C = sample_covariance(_random_returns())
    assert math.isclose(
        portfolio_risk(w, annualize_covariance(C)).volatility,
        math.sqrt(252) * math.sqrt(float(w @ C @ w)),
        rel_tol=1e-12,
    )


def test_perfect_positive_and_negative_correlations_retained():
    x = _random_returns(n=1)[:, 0]
    R = np.column_stack([x, 2 * x, -x])
    corr = correlation_from_covariance(annualize_covariance(sample_covariance(R)))
    assert corr[0][1] == pytest.approx(1.0, abs=1e-12)
    assert corr[0][2] == pytest.approx(-1.0, abs=1e-12)
    assert corr[1][2] == pytest.approx(-1.0, abs=1e-12)
    assert all(-1.0 <= v <= 1.0 for row in corr for v in row)


def test_zero_volatility_portfolio_has_null_shares():
    R = np.zeros((10, 2))
    r = portfolio_risk(np.array([0.5, 0.5]), annualize_covariance(sample_covariance(R)))
    assert r.volatility == 0.0
    assert r.risk_contribution_fraction is None
    assert np.all(r.risk_contribution == 0)


def test_perfect_hedge_gives_zero_vol_and_null_shares():
    x = _random_returns(n=1)[:, 0]
    S = annualize_covariance(sample_covariance(np.column_stack([x, -x])))
    r = portfolio_risk(np.array([0.5, 0.5]), S)
    assert r.volatility < 1e-9
    # Either exactly null shares, or (if rounding leaves a tiny vol) finite ones.
    assert r.risk_contribution_fraction is None or np.all(np.isfinite(r.risk_contribution_fraction))


def test_zero_variance_asset_has_null_correlation():
    x = _random_returns(n=1)[:, 0]
    S = annualize_covariance(sample_covariance(np.column_stack([x, np.zeros_like(x)])))
    corr = correlation_from_covariance(S)
    assert corr[0][0] == 1.0
    assert corr[0][1] is None and corr[1][0] is None and corr[1][1] is None


@pytest.mark.parametrize(
    "bad",
    [np.array([[0.01, np.nan], [0.02, 0.01]]), np.array([[0.01, 0.02]]), np.array([0.01, 0.02])],
)
def test_sample_covariance_rejects_incomplete_or_short(bad):
    with pytest.raises(RiskInputError):
        sample_covariance(bad)


def test_rejects_non_psd_and_asymmetric():
    with pytest.raises(RiskInputError):
        check_covariance(np.array([[1.0, 2.0], [2.0, 1.0]]))
    with pytest.raises(RiskInputError):
        check_covariance(np.array([[1.0, 0.1], [0.2, 1.0]]))
    with pytest.raises(RiskInputError):
        portfolio_risk(np.array([0.5, np.nan]), np.eye(2))


def test_tiny_positive_volatility_keeps_signed_contributions():
    # Review finding: vol ~5.7e-14 is below the percentage cutoff, but the
    # signed offsetting contributions (~+0.25 / -0.25) must still be reported.
    S = np.array([[0.25, -0.25], [-0.25, 0.25]])
    eps = 2.0**-44
    r = portfolio_risk(np.array([0.5 + eps, 0.5 - eps]), S)
    assert 0 < r.volatility < 1e-12
    assert r.risk_contribution_fraction is None
    assert r.risk_contribution[0] == pytest.approx(0.25, rel=1e-6)
    assert r.risk_contribution[1] == pytest.approx(-0.25, rel=1e-6)
    assert math.isclose(r.risk_contribution.sum(), r.volatility, rel_tol=1e-6, abs_tol=1e-15)


def test_non_binary_hedge_is_not_rounding_noise():
    # Review finding: 0.7/1.7 of x hedged by 1/1.7 of -0.7x has zero true
    # volatility. The quadratic form on a precomputed matrix leaves ~6e-10 of
    # cancellation noise; the returns-based path and scale-aware cutoff must
    # not turn that noise into percentage shares.
    from app.risk import portfolio_risk_from_returns

    x = np.random.default_rng(23).normal(0, 0.01, 252)
    R = np.column_stack([x, -0.7 * x])
    w = np.array([0.7 / 1.7, 1 / 1.7])
    r = portfolio_risk_from_returns(w, R)
    assert r.volatility < 1e-12
    assert r.risk_contribution_fraction is None
    # Matrix route: the noise is now below the scale-aware cutoff too.
    assert portfolio_risk(w, annualize_covariance(sample_covariance(R))).risk_contribution_fraction is None


def test_returns_path_matches_matrix_path():
    from app.risk import portfolio_risk_from_returns

    R = _random_returns()
    w = np.array([0.3, 0.25, 0.2, 0.1, 0.1, 0.05])
    a = portfolio_risk(w, annualize_covariance(sample_covariance(R)))
    b = portfolio_risk_from_returns(w, R)
    assert math.isclose(a.volatility, b.volatility, rel_tol=1e-12)
    np.testing.assert_allclose(a.risk_contribution, b.risk_contribution, rtol=1e-10)
    np.testing.assert_allclose(a.standalone_volatility, b.standalone_volatility, rtol=0)
    # Known-answer through the returns path.
    h = portfolio_risk_from_returns(np.array([0.5, 0.5]), HAND)
    assert h.volatility == pytest.approx(math.sqrt(0.0336), rel=1e-12)


# --- Forward forecast (promoted M1 EWMA; docs/research/m3-results.md) -------


def test_ewma_recursion_by_hand():
    from app.risk import ewma_covariance

    # Seed on the first 4 rows (the HAND sample covariance), then two
    # zero-mean updates with lambda 0.9.
    extra = np.array([[0.03, -0.02], [-0.01, 0.01]])
    r = np.vstack([HAND, extra])
    c = np.array([[500e-6 / 3, 100e-6], [100e-6, 500e-6 / 3]])
    for row in extra:
        c = 0.9 * c + 0.1 * np.outer(row, row)
    np.testing.assert_allclose(ewma_covariance(r, lam=0.9, init=4), c, rtol=0, atol=1e-18)


def test_ewma_defaults_are_the_preregistered_values():
    from app.risk import EWMA_INIT_RETURNS, EWMA_LAMBDA, FORECAST_HORIZON_SESSIONS

    assert (EWMA_LAMBDA, EWMA_INIT_RETURNS, FORECAST_HORIZON_SESSIONS) == (0.94, 20, 21)


def test_ewma_updates_are_not_demeaned_and_need_more_than_seed():
    from app.risk import ewma_covariance

    x = np.random.default_rng(5).normal(0, 0.01, (60, 2))
    assert not np.allclose(ewma_covariance(x), ewma_covariance(x + 0.01))
    with pytest.raises(RiskInputError):
        ewma_covariance(x[:20])
    bad = x.copy()
    bad[30, 1] = np.nan
    with pytest.raises(RiskInputError):
        ewma_covariance(bad)


def test_forecast_equals_quadratic_form_on_the_ewma_matrix():
    from app.risk import ewma_covariance, forecast_volatility_from_returns

    R = _random_returns()
    w = np.array([0.3, 0.25, 0.2, 0.1, 0.1, 0.05])
    f = w @ ewma_covariance(R) @ w
    fc = forecast_volatility_from_returns(w, R)
    assert fc.daily_variance == pytest.approx(f, rel=1e-12) and fc.horizon_sessions == 21
    assert fc.horizon_volatility == pytest.approx(math.sqrt(21 * fc.daily_variance), rel=1e-15)
    assert fc.annualized_volatility == pytest.approx(math.sqrt(252 * fc.daily_variance), rel=1e-15)
    # The 21-day value is the annualized one scaled by sqrt(21/252).
    assert fc.horizon_volatility == pytest.approx(fc.annualized_volatility * math.sqrt(21 / 252), rel=1e-12)


def test_forecast_by_hand():
    from app.risk import forecast_volatility_from_returns

    # 20 seed returns, then two zero-mean updates of the portfolio return.
    x = np.random.default_rng(11).normal(0, 0.01, (22, 2))
    w = np.array([0.25, 0.75])
    p = x @ w
    f = np.var(p[:20], ddof=1)
    for r in p[20:]:
        f = 0.94 * f + 0.06 * r * r
    assert forecast_volatility_from_returns(w, x).daily_variance == pytest.approx(f, rel=1e-13)


def test_hedged_forecast_is_not_rounding_noise():
    # Review finding: k/(1+k) of x and 1/(1+k) of -kx offset exactly (long
    # only, weights sum to 1). The quadratic form on the EWMA matrix leaves
    # ~1e-8 relative noise in many of these cases, above the cutoff; the
    # returns route leaves ~1e-17, below it. Either way, no number is shown.
    from app.risk import forecast_volatility_from_returns

    for seed in range(20):
        for k in (0.3, 0.7, 1.3, 2.9):
            x = np.random.default_rng(seed).normal(0, 0.01, 252)
            R = np.column_stack([x, -k * x])
            assert forecast_volatility_from_returns(np.array([k / (1 + k), 1 / (1 + k)]), R) is None

    x = np.random.default_rng(23).normal(0, 0.01, 252)
    # A real, small residual risk is still a forecast.
    noise = np.random.default_rng(24).normal(0, 1e-6, 252)
    near = np.column_stack([x, -0.7 * x + noise])
    fc = forecast_volatility_from_returns(np.array([0.7 / 1.7, 1 / 1.7]), near)
    assert fc is not None and 0 < fc.annualized_volatility < 1e-4


def test_forecast_unavailable_for_zero_variance_and_rejects_bad_input():
    from app.risk import forecast_volatility_from_returns

    R = np.column_stack([np.zeros(40), np.random.default_rng(3).normal(0, 0.01, 40)])
    assert forecast_volatility_from_returns(np.array([1.0, 0.0]), R) is None
    assert forecast_volatility_from_returns(np.array([0.0, 1.0]), R) is not None
    with pytest.raises(RiskInputError):
        forecast_volatility_from_returns(np.array([0.5, 0.5, 0.0]), R)
    with pytest.raises(RiskInputError):
        forecast_volatility_from_returns(np.array([0.5, np.nan]), R)
    with pytest.raises(RiskInputError):
        forecast_volatility_from_returns(np.array([0.5, 0.5]), R[:20])  # only the seed
    bad = R.copy()
    bad[25, 1] = np.inf
    with pytest.raises(RiskInputError):
        forecast_volatility_from_returns(np.array([0.5, 0.5]), bad)
