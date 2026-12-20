# Portfolio Risk Explorer — focused product and launch specification

**Version:** Draft v0.3.1 · 2026-12-19 (v0.3 plus milestone-1 clarifications: weight-sum tolerance, session cutoff, error shape)  
**Repository:** [justin-olson/PortfolioDataVisualizations](https://github.com/justin-olson/PortfolioDataVisualizations)  
**Status:** Proposed, not yet implemented or validated.

## 1. Product thesis: answer decisions, not display statistics

Portfolio Risk Explorer helps a sophisticated investor understand whether a portfolio's risk is concentrated in unexpected places, and evaluate the risk impact of a proposed allocation change.

**Primary user:** An investor who already has a portfolio or a candidate set of securities, can provide ticker symbols and weights, and wants to understand and compare risk rather than receive trading recommendations. Advanced retail investors are the first audience; smaller portfolio managers are a secondary audience. Institutional deployment, market data entitlements, compliance and enterprise workflows are not part of the initial release.

| Rank | Investor question | Required answer | Product surface |
| ---: | --- | --- | --- |
| 1 | How much risk am I taking? | Portfolio annualized volatility, with historical context | Portfolio summary |
| 2 | Where is the risk coming from? | Signed contribution by holding, versus capital weight | Ranked risk table and contribution bars |
| 3 | What changes if I resize a holding? | Delta in total risk and concentration under the same covariance estimate | Baseline versus modified weights |
| 4 | Am I actually diversified? | Shared return behavior contextualized by weights/volatility | Attribution plus correlation heatmap |
| 5 | Can I trust these numbers? | Window, as-of date, coverage, model status, limitations | Plain labeling in v0.1; research results later |

The first three are the central product priorities. Diversification is addressed by risk attribution and heatmap before adding a network; methodology labeling is mandatory but does not require an elaborate feature.

Do not confuse the following:
- Correlation is a relationship between returns, not itself portfolio risk.
- Volatility measures variability, not probability of loss, expected return, maximum loss, liquidity risk, or a recommendation.
- Capital weight versus risk contribution is the most useful initial comparison. Historical correlations are still descriptive, even if their forward predictive value is uncertain.
- A risk-reducing position under the covariance model is not necessarily protective in a market crisis.
- Beta, ETF overlap, and factor exposures can explain *why* securities co-move; a correlation network alone identifies empirical groups, not verified common factors.

**Product decision test:** Every new feature must help answer at least one of these five questions more clearly than existing outputs, and have a testable user benefit. Otherwise, defer it. Do not add models merely because they are mathematically interesting.

## 2. Launch scope — one working vertical slice

### v0.1 — first usable local release (target: a small, reviewable implementation)

A single-page application. Enter 1–20 distinct USD US-listed stock/ETF tickers and long-only weights summing to 100%; fetch adjusted historical daily prices; display a genuine, computed risk analysis; modify a cloned set of weights and compare. No sign-in, database, broker import, or trading.

| Must ship in v0.1 | Why |
| --- | --- |
| Ticker entry with lookup/validation and editable weights; explicit equal-weight/normalize control | Fast path from a list of holdings to analysis |
| Reliable adjusted daily history, alignment, return computation and data error handling | Every analytical result depends on this |
| Historical sample-covariance portfolio volatility (annualized) and standalone volatility | Quantitatively valid baseline; establishes end-to-end flow |
| Sorted weight-vs-signed-risk-contribution table/bar chart | Directly answers risk concentration |
| Interactive correlation heatmap (existing visualization may be reused if reliable) | Identify overlapping return behavior without implying forecast precision |
| Compare original vs hypothetical weights for the same set of tickers | Direct decision utility; recompute with cached covariance |
| As-of date, return count, estimator, limitations and experimental/validated status | Make results interpretable and honest |
| Minimal tests, offline demo fixture, startup commands and CI build | Reproducible, reviewable project |

Baseline label: **Historical annualized volatility (trailing 252 US trading sessions)**. Adjacent visible note: **Historical estimate, not a forecast.** Use daily adjusted-close simple returns, sample covariance with denominator n−1 on aligned complete-case days, and multiply variance by 252 before taking the square root; report n and data date range. The 252 sessions is a fixed lookback, not a guarantee of 252 valid rows (see §5). This is a constant-weight hypothetical portfolio, not actual account performance. Do not show a separate forecast/estimated card or 21-day projection in v0.1. Use the same label for standalone volatility, risk attribution, heatmap and both what-if portfolios.

For v0.1, changing weights among already loaded holdings should feel immediate; adding a second portfolio universe is deferred until the shared-covariance comparison is supported. Direct symbol lookup/validation meets the first user need; company-name autocomplete is not required. Retain the user's React/D3 code where useful but do not let migration or redesign delay the first runnable slice.

### v0.2 — investor-ready MVP after the baseline works

1. Validate a forward covariance model and make it the default **only if supported by out-of-sample evidence**; show 21-trading-day estimate, annualized equivalent, and one-year trailing context.
2. Make the original interactive D3 network an optional investment in visualization, not a promised feature: its added value must be prioritizing groups by portfolio risk contribution and exposing shared risk at a glance for complex portfolios. Size = absolute signed component volatility, sign indicated explicitly, edges = signed correlation with strength threshold, clusters = empirical relationships, with aggregate risk contribution. Heatmap remains precision view. Build only if post-milestone-2 investor tests confirm a need the heatmap and table cannot meet (e.g., quickly locating the material correlated group in a 15–20-holding portfolio). Otherwise defer indefinitely.
3. Support scenario add/remove tickers on a shared joint covariance matrix; show impact on risk and largest contributors.
4. After the workflow is stable, simple CSV import/export and locally saved portfolios; increase to 50 holdings and verify usability/performance.

The quantitative benchmarking work may begin in parallel once the baseline engine exists. **It must not block a correctly labeled descriptive v0.1.** Do not market either baseline or experimental covariance forecasts as validated until evidence exists. If no candidate wins, keep the historical baseline and clearly report the research finding rather than indefinitely postpone the application.

### Deferred (not a launch requirement)

A user-selected benchmark volatility/beta comparison (valuable context once core analysis works); rolling/changed risk; downside diagnostics and historical stress comparisons; long/short or leverage and cash; direct international tickers/currency conversion; ETF holdings/factor look-through; brokerage integrations; share count and dollar holdings entry; return forecasting; optimization; commercial deployment; authentication; cloud DB; large-scale ML. No scope creep: move a deferred item forward only if actual user feedback establishes its necessity.

**Proposed constraints to confirm:** USD base, US-listed stocks/ETFs, 20-holding pilot then 50-holding v0.2, no cash or shorts, 21-day risk horizon when forecast is validated, local first, weights rather than quantities. These are deliberate initial trade-offs, not claims about all investors or approved permanent restrictions.

## 3. Single-screen workflow and user-facing design

1. **Portfolio builder.** Populate example portfolio or enter ticker/weight rows. Explicitly validate finite nonnegative weights and sum, uniqueness and instrument coverage. Weights are fractions and must sum to 1 within an absolute tolerance of 0.0001 (0.01 percentage point); outside that the request is rejected with the actual total, never silently renormalized. Zero weights are allowed and the holding is kept. Missing ticker or unsuitable history appears with a reason; never silently exclude or renormalize. A sample portfolio is a demonstration, not an investment suggestion.
2. **Portfolio summary.** Annualized volatility, methodology/as-of date, observation count, largest positive risk contributor. Once forecasting is validated, show 21-day nonannualized estimated volatility and annualized-equivalent value separately from trailing volatility with distinct labels. No "risk score" or unexplained composite.
3. **Risk attribution table.** Rank by positive risk contribution. Show each ticker, capital weight, standalone volatility, signed percentage-point contribution and signed percent of total; compare weight against risk in a compact bar visualization. Negative contributions may occur; positive percentage contributions can sum to more than 100% when hedges offset risk. Aggregate cluster contribution is sum of member contributions, not an independently calculated portfolio.
4. **Correlation explorer.** Heatmap with exact coefficient, fixed diverging -1 to 1 scale, no omitted perfect correlations between distinct tickers. Select one holding to show pairwise relationship and risk contribution. Correlation threshold filters visualization only, not calculations. Retain D3 graph as a distinctive secondary view once backend and heatmap are correct; no force-directed position should be interpreted as calibrated correlation distance.
5. **What-if.** Copy existing weights; edit and compare volatility change (percentage points), and compare signed risk contribution. Baseline stays unchanged. Both use identical model, universe, covariance matrix and as-of date. When v0.2 adds holdings, fetch common joint data and recompute original and scenario, disclosing any changes in baseline due to revised data/universe.
6. **Methodology disclosure.** Accessible small explanation and input warnings; show whether result is historical, experimental or validated, what it predicts, data horizon and what it excludes. No automatic buy/sell or allocation guidance.

### How we will know it is useful (product acceptance, distinct from research accuracy)

Run the following scripted tasks immediately after milestone 2, before investing in the network or other polish. Seek feedback from 3–5 willing retail/portfolio-manager users if feasible. Record time to insight, confusion or failure, and whether they can answer each of the three primary questions. These are proposed validation goals, not completed research.

| Task | Desired outcome |
| --- | --- |
| Input a portfolio with overlapping broad-market and technology holdings | User can identify which holdings or group account for shared risk |
| Input a portfolio containing a small volatile holding | User can explain why its contribution may differ from its capital weight |
| Compare two allocations over the same set of securities | User can tell which has more estimated volatility and why, without false claims about future performance |
| Examine a negative contributor | User understands that a negative contribution is model-specific and not guaranteed downside protection |
| Attempt to include invalid ticker or newly listed fund without enough history | User sees what is wrong and how to resolve it, not a misleading partial risk estimate |

Success: first accurate analysis can be completed without documentation in roughly 2 minutes (target, test rather than assume); users can answer the task questions from the first screen; the scenario conveys absolute risk delta and changed contributors; reviewers report that the outputs add information beyond a basic correlation matrix. Record confusing elements and remove low-value metrics. These are usability goals, not a survey claim.

## 4. Engineering plan: get to a running product quickly

Do not begin with a large repo rewrite. Inspect the current master, run existing build/test steps, and document any failures. The prior audit found `corr-app/src/App.js` loading static CSV files, Python correlation on price levels rather than returns, a close-price calculation mislabeled VWAP, removal of all correlations equal to 1, and a boilerplate React test. Treat PR #18 as potentially reusable material, not a validated analytics solution.

| Milestone/PR | Thin deliverable | Done when |
| --- | --- | --- |
| 1 — risk core and fixture | Pure Python returns/covariance/attribution, known-answer tests and a minimal FastAPI analysis endpoint running on curated synthetic/fixture data | Hand-computed portfolios match; one command runs tests; API returns consistent response with demo label |
| 2 — real data + integrated screen | yfinance adapter with cache and validation; ticker/weight entry; volatility and risk contribution table; historical heatmap; weight-only comparison | User inputs real supported securities without editing source/CSV, sees actual data provenance and consistent risk output; invalid data fails clearly |
| 2a — investor test | Test first usable application with 3–5 investors where feasible; capture task completion/time/confusion and explicitly test need for risk-cluster view | Prioritize or remove features based on the results before investing in visualization; research can proceed in parallel |
| 3 — benchmark + research report | Small walk-forward M0/M1/M2 comparison, frozen numerical promotion bar and holdout, QLIKE/calibration summary | Reproducible results; forecast claim either supported and labeled or explicitly not validated; v0.1 can already ship |
| 4 — evidence-led polish | Implement only the additional capabilities justified by milestone 2a (including the D3 network if it improves finding material correlated risk groups) | v0.2 acceptance tasks and CI pass; clean documentation |

**First concrete action:** Commit this spec on a review branch, then implement milestone 1. Do not merge unrelated modernization or rewrite into milestone 1. If the existing React toolchain cannot reliably build, make a separate minimal Vite migration; prefer TypeScript eventually but do not require a full migration before first analysis. Local developer workflow can use FastAPI + React with pinned dependencies; Docker is optional, not a release blocker. No database, account management, or hosting work.

Architecture:
- `corr-app/`: existing React client, D3 for visuals. React owns state; properly clean D3 simulations/handlers.
- `backend/app/`: FastAPI, provider adapter, adjusted-return alignment, pure NumPy/pandas covariance and attribution. Use scipy/sklearn only where needed.
- `backend/tests/`: pytest numerical, provider mock and API tests; deterministic frontend smoke test and build.
- `research/`: benchmark code importing the same production risk functions; configs and permitted summary outputs.
- `docs/`: spec, methods and results. Work on reviewable branches, never direct master edits by default. Do not delete legacy code until parity is verified.

Minimal API: `GET /api/health`; optional `GET /api/securities/search?q=...` (symbol lookup in first slice); `POST /api/portfolio/analyze` accepting validated {ticker,weight} fractions, model/as-of, optional scenario. Response includes ordered symbols, covariance/correlation, portfolio metrics, standalone and signed risk contributions, coverage and warnings, model ID/version/status, as-of/data bounds, observations, volatility units, annualization and horizon assumptions. Bounds: size/weight/ticker/parameters/concurrency. Finite values or explicitly null with reasons; structured errors of the form `{error: {code, message, issues: [{symbol, code, reason, remediation}]}}`, reporting every failing holding at once and naming its symbol, so the UI can offer to remove that holding and rerun. Local-only development, configured CORS, no unrestricted provider fetch or user portfolio data sent beyond requested tickers.

## 5. Fixed data policy — implement and test in milestone 1

- Initial provider yfinance is a personal-use adapter; keep the interface swappable. Review applicable data terms before redistribution or commercial/public hosting. Do not publish raw data/user holdings.
- Historical metric: trailing fixed 252 completed US market sessions ending at the last completed session as of request. A session counts as completed once 4:30 PM America/New_York has passed on that session date (a 30-minute margin after the regular close, also covering 1 PM early closes); before that, the previous session is the last completed one. The request time must be timezone-aware. Query at least 253 session closes including the preceding anchor; fetch an earlier buffer for history/diagnostics, but never extend the estimation window to fill gaps. Normalize exchange-local dates to an explicit US trading-session calendar; holidays/weekends are not missing observations. Never use incomplete current-session prices.
- Explicitly retrieve split/dividend-adjusted closes (e.g., configure auto-adjust behavior, not defaults); record convention. Daily return is adjusted_close[t]/adjusted_close[t−1]−1 on consecutive scheduled trading sessions. Reject nonpositive/nonfinite prices, duplicate ambiguous dates, unsupported non-USD instruments and inconsistent timestamps. Correlate returns, not prices.
- Missing close on any date invalidates that day's return and the following scheduled session's return. No forward-fill, zero-return imputation, or multi-session return treated as daily. Align complete-case returns across all requested tickers on the original session grid; missing returns are omitted jointly for covariance only, not interpolated; display actual retained n and dropped-date count. Never omit a holding or silently normalize weights. No pairwise-deletion covariance.
- Require at least 240 of the 252 scheduled return dates (at least 95% complete common coverage), a valid preceding anchor adjusted close for every ticker, and a valid latest completed common return. Reject shorter histories or materially missing data, giving symbol, reason, and remediation; no fallback to a shorter horizon. Distinguish an unavailable anchor due to upstream data gaps from confirmed recent listing if possible; do not guess. Where an individual issue is ambiguous, say insufficient available history. The same joint data and estimator must drive baseline and scenario metrics.
- No presenting stale cached data as current. Show as-of, first/last included return dates, n/252, missing counts, model/annualization, and visible historical-not-forecast note. Use bounded retry/backoff/timeouts and local cache. Distinguish invalid ticker, unsupported instrument/currency, insufficient history, stale data, rate limits and upstream failure; no fabricated results. Fixture mode explicitly labeled demo data.
- Keep local provenance/config/model versions and provider adjustment settings; do not commit raw market data/user portfolios/secrets. Research must comply with the provider's data terms.

## 6. Quantitative research: minimum useful experiment, then iterate

**Research question:** Does an accessible daily-data covariance estimator improve next-month fixed-weight portfolio volatility forecasts beyond a historical covariance estimate, and does it produce interpretable risk attribution?

**Initial models (3 only):**

| ID | Estimator | Purpose |
| --- | --- | --- |
| M0 | Sample covariance of aligned returns in fixed trailing 252-session window, held constant for next 21 sessions | Historical baseline |
| M1 | EWMA covariance, fixed lambda = 0.94; initialize with first 20 valid aligned returns in same window using sample covariance; update with remaining valid session returns; no update on missing sessions | Responsive risk estimates |
| M2 | Linear Ledoit-Wolf shrinkage toward scaled identity on same aligned returns/window | Reduce estimation noise |

If needed after initial comparison, test M3 = EWMA or GARCH forecast per-asset volatilities combined with shrinkage-based correlations from standardized returns. Motivating question: can dynamic volatility with more stable correlations improve risk forecasts? Distinguish changes in volatility from changes in correlation; M1 vs M2/M3 alone is not a clean causal ablation. DCC-GARCH, OHLC proxies, HAR based on genuine intraday realized measures, or ML are research extensions only when a specific deficiency justifies them.

### Fixed benchmark protocol and adoption gate (pre-register before any results)

- Predeclare a small panel of liquid long-history USD US-listed equities and ETFs: diversified equity, concentrated equity, stock/bond, multi-asset. Freeze exact symbols, portfolio weights, data availability rules, date splits and portfolio-group labels before computing forecasts. Compare the same portfolios, dates and horizon across all models; do not change the panel after seeing losses. Record survivorship and inception limitations.
- All models use trailing rolling 252 scheduled trading sessions and §5 coverage rules. M0 uses n−1 centered sample covariance, M2 documented standard centered Ledoit-Wolf implementation, M1 zero-mean EWMA after initialization; regard near-zero conditional means as modeling assumption and document estimator differences. Use the next 21 trading sessions as fixed primary forecast horizon. No tuning of lambda, lookback or horizon in primary test.
- Walk-forward evaluation with non-overlapping 21-session origins anchored to a predeclared calendar; exclude origins whose targets cross development/holdout split or lack full forward data. Freeze development and final holdout dates before evaluating. Reserve most recent three complete calendar years of available data for untouched holdout (minimum 30 matched non-overlapping origins for primary panel; otherwise label inconclusive). Earlier history is development/calibration only. No future outcomes in any estimation step or asset selection.
- Variance target: y=(1/21) sum of squared next-21 daily fixed-weight portfolio returns; forecast f=wᵀ C_H w, both in daily variance units. For fixed H, annualization cancels in the loss difference. Primary loss QLIKE L(f,y)=log(f)+y/f with f>0,y>=0. Compare paired loss differences Δ=L(candidate)−L(M0), averaged equally across predefined portfolios per origin and then across origins. Negative means improvement. Never use percentage changes in unnormalized QLIKE. Daily data produces a noisy variance proxy, not true latent variance.
- **Frozen practical success bar (proposed engineering/research threshold, not a published universal standard):** on development data select the lower-QLIKE candidate from M1/M2 only if mean Δ ≤ −0.02 and aggregate forecast/realized variance ratio lies within 0.80–1.25. If neither passes, retain M0. Freeze that one candidate. On untouched holdout, promote it only if ALL conditions hold: (1) ≥30 matched non-overlapping origins; (2) mean paired Δ ≤ −0.02; (3) upper endpoint of a one-sided 95% block-bootstrap interval for Δ is below zero (resample contiguous blocks of 3 origins, retaining whole cross-section; 10,000 bootstrap replicates and fixed seed 2026); (4) aggregate variance calibration ratio (sum predicted f/sum realized y) is within 0.80–1.25; (5) no predeclared portfolio group has mean Δ > +0.05 on matched origins. If candidate fails, baseline remains default, no second candidate or tuning on the same holdout, publish inconclusive/failed criteria and require fresh holdout or prospective observations for a new candidate. Small panel/holdout may have limited power; don't make stronger generalization than evidence supports.
- Secondary diagnostics: forecast MSE, calibration by portfolio group, observed vs predicted volatility, portfolio-level out-of-sample R², and individual volatility/correlation error only as useful. Report sample counts, excluded origins, errors and runtime. 5/63-day horizons, alternative kernels, dynamic volatility with stable correlation (M3), or DCC only after primary benchmark, with separate pre-registered protocols. No return forecasts.
- Publish concise reproducible methods/results and limitations; no guarantee across regimes. Descriptive v0.1 ships independently of benchmark. Until promotion, historical baseline is not a validated forward forecast.

## 7. Release checklist (baseline first)

- [ ] Ticker entry, valid weights, explicit totals and one default example work. 1–20 holdings; one holding suppresses pairwise analytics.
- [ ] Genuine adjusted returns and date alignment; insufficient history, invalid symbols, provider errors receive actionable errors. Fixture data clearly distinguished from live.
- [ ] Invariant tests: positive/negative/perfect pair correlation retained; symmetric PSD covariance; nonnegative portfolio variance within numeric tolerance; reorder invariance; signed component risk sums to total; weights and scale correctly handled; near-zero denominator handled explicitly.
- [ ] First view has clear historical volatility, data as-of/coverage, sorted position risk contribution and heatmap. Labels and thresholds do not alter calculations.
- [ ] Scenario comparison uses the same covariance matrix, returns exact zero delta for unchanged weights and does not mutate original.
- [ ] Clean checkout documented startup/test/build; deterministic CI mocks vendor data, dependency versions pinned; optional separate live smoke test. No raw provider data or user info committed.
- [ ] Key user questions answered using example tasks in §3. No validated forecast claim until §6 passes. Evaluate usability before any additional analytics.

v0.2 adds validated/explicitly experimental model display and only those additional capabilities justified by investor feedback after milestone 2 (which may include graph and cluster attribution, new-ticker scenarios, CSV/local save or 50-holding tests). Target cached 20-holding compute under 2 seconds on documented development hardware; do not equate this to cold network time.

## Appendix A — Quantitative definitions and safeguards

With fixed fractional weights w and daily aligned simple returns, r_i,t=P_i,t/P_i,t-1−1. Let H=21, C_H = average forecast daily conditional covariance over the next H trading days. The proposed simple estimators carry the covariance/expected EWMA forecast constant over H; mean-reverting models require explicit multistep aggregation. Negligible conditional means, cross-day return autocovariances, and additive/simple-return approximation are modeling assumptions.

- Annualized-equivalent covariance S_H=252 C_H. 21-day standard deviation sqrt(H wᵀ C_H w). Annualized-equivalent sigma_p=sqrt(wᵀ S_H w).
- Standalone annualized equivalent volatility sqrt(S_H,ii).
- Model-implied correlation R_ij=S_H,ij/sqrt(S_H,ii S_H,jj), only where denominator positive. Historical correlation uses trailing return covariance. Do not conflate correlations with covariances.
- Component contribution RC_i = w_i (S_H w)_i / sigma_p. Fraction contribution = RC_i / sigma_p. Thus sum_i RC_i=sigma_p and fractions sum to one up to numerical tolerance. Report signed values; percentage contribution unavailable for zero/negligible portfolio volatility. Cluster aggregate is sum of member contributions, with cross-cluster interaction embedded.
- M1: EWMA recursion C_t=lambda C_(t−1)+(1−lambda)r_t r_tᵀ, prespecified initialization and warm-up. M2: record exact implementation/target and library version. Use matching return data/target and documented mean convention. Require finite symmetric PSD matrices and record numerical tolerances. Do not round internally.
- Historical M0: compute sample covariance of at least 240 valid common returns in the fixed trailing 252-session window and scale by 252; equivalently constant-weight trailing daily portfolio sample standard deviation scaled by sqrt(252). No distinct 21-day projection in v0.1; later forecasting estimates must be separately labeled.
- Network v0.2: deterministic correlation distance sqrt(2(1−rho)) with average linkage if clustering is used; register a transparent cut rule on development data; name clusters descriptively, not by unobserved risk factor. Node area encodes absolute signed contribution, sign distinct via outline/legend, edges threshold on |rho| with sign visibly encoded. Exact pair values in heatmap; filtering does not change denominator. A one-security portfolio has no pairwise statistic.

The risk engine should expose one covariance estimate from which all reported risk outputs derive, not independent ad hoc calculations. Research references below provide motivation, not validation of our own implementation.

## Appendix B — Primary literature (research references, not implementation requirements)

- Andersen, T. G. & Bollerslev, T. (1998). [Answering the Skeptics: Yes, Standard Volatility Models Do Provide Accurate Forecasts](https://faculty.washington.edu/ezivot/econ589/AndersenBollerslevIER1998.pdf). *International Economic Review*, 39(4), 885–905. Volatility persistence and sensitivity of evaluation to noisy realization proxies.
- J.P. Morgan/Reuters (1996), [RiskMetrics Technical Document, 4th ed., ch. 5](https://zhiqiang.org/static/docs/riskmanage/RiskMetrics_-_Technical_Document.PDF). Simple EWMA variance/covariance benchmark; not evidence it is universally optimal.
- Engle, R. F. (2002). [Dynamic Conditional Correlation](https://doi.org/10.1198/073500102288618487). *Journal of Business & Economic Statistics*, 20(3), 339–350. Motivation for separating volatility and time-varying correlation.
- Ledoit, O. & Wolf, M. (2003). [Improved estimation of the covariance matrix of stock returns with an application to portfolio selection](https://doi.org/10.1016/S0927-5398(03)00007-0). *Journal of Empirical Finance*, 10(5), 603–621; and (2004), [Honey, I Shrunk the Sample Covariance Matrix](https://ledoit.net/honey.pdf). Regularization can improve empirical covariance-based outcomes; shrinkage targets differ by paper and implementation.
- Hansen, P. R. & Lunde, A. (2005). [A forecast comparison of volatility models: does anything beat a GARCH(1,1)?](https://doi.org/10.1002/jae.800). *Journal of Applied Econometrics*, 20, 873–889. Simplicity is a credible baseline; asymmetry mattered for their equity sample.
- Engle, R. & Colacito, R. (2006). [Testing and Valuing Dynamic Correlations for Asset Allocation](https://doi.org/10.1198/073500106000000017). *Journal of Business & Economic Statistics*, 24(2). Economic value of changing correlation estimates in their samples.
- DeMiguel, V., Garlappi, L. & Uppal, R. (2009). [Optimal Versus Naive Diversification](https://doi.org/10.1093/rfs/hhm075). *Review of Financial Studies*, 22(5), 1915–1953. Estimation error caution; optimization scope is excluded.
- Patton, A. J. (2011). [Volatility forecast comparison using imperfect volatility proxies](https://doi.org/10.1016/j.jeconom.2010.03.034). *Journal of Econometrics*, 160(1), 246–256. Motivation for QLIKE and MSE using noisy proxy outcomes.
- Bollerslev, T., Hood, B., Huss, J. & Pedersen, L. H. (2018). [Risk Everywhere: Modeling and Managing Volatility](https://doi.org/10.1093/rfs/hhy041). *Review of Financial Studies*, 31(7), 2729–2773. Cross-asset volatility dynamics, with richer intraday data than our initial source.
- Engle, R. F., Ledoit, O. & Wolf, M. (2019). [Large Dynamic Covariance Matrices](https://www.ledoit.net/Engle_GARCH_2019.pdf). *Journal of Business & Economic Statistics*, 37(2), 363–375. Dynamic covariance plus nonlinear regularization; possible later extension.
- De Nard, G., Engle, R. F., Ledoit, O. & Wolf, M. (2022). [Large dynamic covariance matrices: Enhancements based on intraday data](https://doi.org/10.1016/j.jbankfin.2022.106426). *Journal of Banking & Finance*, 138. Potential OHLC extension after baseline validation.
- Bollerslev, T., Li, S. Z. & Tang, Y. (2026). [Forecasting and Managing Correlation Risks](https://doi.org/10.1287/mnsc.2024.08294). *Management Science*, articles in advance. Predictive correlations were demonstrated using richer intraday/fundamental data; not direct evidence our daily-data model will achieve the same accuracy.

Data-provider references: [yfinance documentation and usage disclaimer](https://ranaroussi.github.io/yfinance/); [React's Create React App migration guidance](https://react.dev/blog/2025/02/14/sunsetting-create-react-app).

This is a research-informed design, not a completed systematic review or replication. Model choices and numerical acceptance thresholds are proposed pre-registered design decisions, not measured results; review and freeze before looking at model performance. A relatively accurate volatility forecast does not predict losses precisely or eliminate risk from liquidity, jumps, tail dependence, changing fundamentals or future correlation regime shifts.

