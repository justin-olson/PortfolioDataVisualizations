# Milestone 3 results: walk-forward covariance benchmark

**Outcome: M1 (EWMA, λ = 0.94) passes all five pre-registered holdout criteria and is promoted** as the forward 21-session covariance forecast, under the limits below. M2 (Ledoit–Wolf) does not improve on the historical baseline.

The protocol is [m3-preregistration.md](m3-preregistration.md), committed in `a8e9618` before any forecast was computed. The benchmark code was committed next (`e10e740`). The development run and the candidate it froze were committed (`8b9a9a8`) before the holdout was evaluated once. Raw numbers are in [`research/results/`](../../research/results/). Data: a yfinance 1.9.0 adjusted-close snapshot from 2003-01-02 to 2025-12-31, downloaded 2026-12-20, SHA-256 `1c3f6fd5…914e`. It matched the production session calendar exactly, with no off-calendar rows and no missing sessions.

## Development (2005-12-23 to 2022-12-30, 204 of 204 origins matched)

| Model | Mean QLIKE | Mean Δ vs M0 | Calibration Σf/Σy | Eligible |
| --- | ---: | ---: | ---: | --- |
| M0 sample | −8.240 | | 0.962 | baseline |
| M1 EWMA | −8.492 | **−0.252** | 0.980 | yes |
| M2 Ledoit–Wolf | −8.232 | +0.007 | 0.938 | no (Δ > −0.02) |

The pre-registered rule froze **M1** as the only candidate.

## Holdout (2023-01-03 to 2025-12-05, 35 of 35 origins matched, evaluated once)

| Criterion (all required) | Bar | M1 | Pass |
| --- | --- | ---: | --- |
| 1. Matched origins | ≥ 30 | 35 | ✓ |
| 2. Mean paired Δ | ≤ −0.02 | −0.169 | ✓ |
| 3. Upper end of one-sided 95% block bootstrap | < 0 | −0.026 | ✓ |
| 4. Calibration Σf/Σy | 0.80–1.25 | 1.038 | ✓ |
| 5. Worst group mean Δ | ≤ +0.05 | −0.120 (multi-asset) | ✓ |

| Group | M1 mean Δ | M1 calibration | M0 calibration |
| --- | ---: | ---: | ---: |
| Diversified equity | −0.181 | 1.030 | 1.259 |
| Concentrated equity | −0.204 | 1.048 | 1.306 |
| Stock/bond | −0.171 | 1.032 | 1.286 |
| Multi-asset | −0.120 | 1.035 | 1.282 |

Secondary results:
- Over the holdout, M0 over-predicted variance by 29% (calibration 1.287). Its trailing windows still held the 2022 drawdown while realized volatility fell. M1 adapted.
- The mean predicted annualized volatility was 14.3% for M0 and 12.5% for M1, against 12.0% realized.
- Forecast MSE (daily variance²) was 1.21e-8 for M0, 6.49e-9 for M1 and 1.18e-8 for M2.
- M2's holdout mean Δ was −0.002 with a bootstrap upper end of +0.020. That is a diagnostic only, since M2 was not a candidate.
- Runtime was 15 s for development and 2.5 s for the holdout.

## How robust the result is (not part of the gate)

QLIKE differences are heavy-tailed, and the mean is partly driven by a few shock periods.
- **Holdout:** M1 beat M0 at 22 of 35 origins, with a median Δ of −0.061. The largest single gain was the origin on 2025-04-07, just after the April 2025 tariff selloff, at −3.24. Without that origin the mean Δ is −0.078, and without the best three it is −0.041. Both are still under the −0.02 bar, but the bootstrap margin (−0.026) is thin.
- **Development:** M1 won at 128 of 204 origins, with a median Δ of −0.051. The best origins were 2020-03-03 (−27.2), 2008-09-25 (−7.1) and 2018-01-30 (−3.4).

The evidence is that EWMA's advantage comes mostly from reacting to volatility regime shifts, in both directions. The typical month shows a smaller but consistent gain.

## Limits on the claim

- Eight hand-picked, overlapping portfolios built from 18 long-lived, liquid US-listed securities. Survivorship and hindsight affect the choice of symbols, especially AAPL, MSFT, JPM, XOM and JNJ. The result is not shown for small caps, single volatile names, recent listings or portfolios with more than 6 holdings.
- One holdout of three years and 35 origins. Daily squared returns are a noisy proxy for realized variance. Yahoo adjusted closes are a revisable snapshot.
- Promotion supports a **21-session portfolio variance forecast** only. It says nothing about returns, tail loss, or the accuracy of individual correlations.

## What this changes

Spec §2 v0.2 item 1 is now unblocked. The product may show M1 as a separately labeled 21-trading-day estimate with its annualized equivalent, next to the unchanged historical baseline, citing this benchmark and its limits. No product code changes in this PR. Any new candidate (M3, other λ, other horizons) needs its own pre-registration and a fresh holdout, starting from 2026 sessions, which were not downloaded or used here.
