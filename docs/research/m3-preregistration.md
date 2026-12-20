# Milestone 3 pre-registration: walk-forward covariance benchmark (M0/M1/M2)

**Frozen:** 2026-12-20, committed before any forecast or loss was computed. The machine-readable record is [`research/preregistration/m3-benchmark.json`](../../research/preregistration/m3-benchmark.json); if the two disagree, the JSON governs. Any later change is a new protocol version with a fresh holdout, never an edit of this one.

Protocol follows spec §6 and Appendix A. This page states the choices the spec left open.

## Panel (18 symbols, 8 portfolios, 4 groups)

| ID | Group | Weights |
| --- | --- | --- |
| DE1 | diversified equity | SPY 60, EFA 25, IWM 15 |
| DE2 | diversified equity | XLK, XLF, XLE, XLV, XLP 20 each |
| CE1 | concentrated equity | AAPL 35, MSFT 35, QQQ 30 |
| CE2 | concentrated equity | AAPL, MSFT, JPM, XOM, JNJ 20 each |
| SB1 | stock/bond | SPY 60, AGG 40 |
| SB2 | stock/bond | QQQ 50, TLT 50 |
| MA1 | multi-asset | SPY 30, EFA 15, TLT 20, IEF 15, GLD 20 |
| MA2 | multi-asset | SPY 25, EFA 10, IWM 5, AGG 30, GLD 15, XLE 15 |

Every symbol listed before November 2004 (GLD, 2004-11-18, is the latest), so all portfolios can have a full window from late 2005.

## Data

yfinance 1.9.0, daily, `auto_adjust=True` (split- and dividend-adjusted close), `actions=False`, `repair=False`, 2003-01-01 to 2025-12-31. 2026 prices are not downloaded. Rows with a NaN close are dropped first; everything else goes through the production §5 policy (`backend/app/data_policy.build_return_window`) unchanged, per portfolio, as of 18:00 ET on the origin session. Raw prices stay in an ignored local cache and are never committed; results record a hash of the snapshot.

## Models

All use the same per-portfolio aligned 252-return window, and each forecast is held constant over the next 21 sessions.

- **M0:** production `risk.sample_covariance` (centered, n−1).
- **M1 (EWMA mean convention):** λ = 0.94. The seed is the production centered n−1 sample covariance of the first 20 retained returns. After that the recursion is **zero-mean**: C ← λC + (1−λ) r rᵀ on raw, not demeaned, returns, over the remaining retained returns in date order. Dropped sessions get no update. This is the spec's literal convention (sample-covariance initialization, zero-mean updates). With 232 updates the seed's weight is 0.94^232 ≈ 6e-7, so the mixed convention has no material effect. Over a 21-day horizon, ignoring the daily mean biases variance by roughly mean², which is about 1e-7 against typical daily variances of 1e-5 to 1e-4.
- **M2:** `sklearn.covariance.ledoit_wolf(X, assume_centered=False)`, scikit-learn 1.10.0. This is the centered maximum-likelihood covariance (denominator n) shrunk toward μI with μ = trace/p, using the Ledoit–Wolf 2004 intensity. The n versus n−1 difference from M0 is part of the estimator as published and is not adjusted.

## Walk-forward grid and split

- Target blocks are non-overlapping runs of 21 scheduled sessions. One block starts on 2023-01-03, and the blocks tile both forward and backward from there. The origin is the session before each block, and the forecast uses closes up to the origin only.
- **Holdout:** blocks lying entirely within 2023-01-03 to 2025-12-31. These are the three most recent complete calendar years. They contain 752 sessions, so 35 grid origins, and the remaining 17 sessions are unused. At least 30 matched origins are required, which leaves a margin of 5.
- **Development:** blocks whose origin is on or after 2005-12-01 and that end by 2022-12-30. No block crosses the split.
- **Matched origin:** every portfolio's window passes §5, and all 21 target returns are finite for every one of its symbols. Otherwise the origin is dropped for all portfolios and listed with its reason.

## Evaluation and gate

y = (1/21) Σ (wᵀr_t)² and f = wᵀCw, both in daily variance. QLIKE L = log f + y/f, and Δ = L(model) − L(M0) is averaged over the 8 portfolios per origin, then over origins. The calibration ratio is Σf / Σy.

**Development:** M1 or M2 is eligible if mean Δ ≤ −0.02 and its calibration ratio is in [0.80, 1.25]. If both are eligible, the one with lower mean QLIKE is chosen. If neither is, there is no candidate and M0 stays. The selection is committed before the holdout is evaluated.

**Holdout promotion requires all five:** (1) at least 30 matched origins; (2) mean Δ ≤ −0.02; (3) the upper end of a one-sided 95% moving-block bootstrap interval for mean Δ is below 0, using blocks of 3 contiguous origins, 10,000 replicates, `numpy.random.default_rng(2026)`, and the 95th percentile of replicate means; (4) the calibration ratio is in [0.80, 1.25]; (5) no group has mean Δ > +0.05.

If the candidate fails, M0 stays the default, with no second candidate and no retuning on this holdout. Holdout numbers for non-selected models are reported only as diagnostics.

## Known limitations

Survivorship and hindsight affect the choice of symbols, especially the single stocks. Back-adjusted prices are a revisable snapshot. Squared daily returns are a noisy variance proxy. Eight overlapping portfolios and about 35 origins give limited power.
