# Portfolio Risk Explorer: backend

Pure Python risk engine plus a FastAPI API. Market data comes from Yahoo Finance through `yfinance` (milestone 2); a **labeled synthetic fixture** is available for offline demos and tests. See `docs/portfolio-risk-explorer-spec.md` §4, §5 and Appendix A.

## Run

Requires **Python 3.12 or newer** (the pinned numpy 2.5 needs it); CI and development use 3.13, recorded in `.python-version`.

macOS / Linux:

```bash
cd backend
python3.13 -m venv .venv && . .venv/bin/activate
pip install -r requirements-dev.txt
python -m pytest -q                      # one command runs all tests
uvicorn app.main:app --reload            # http://127.0.0.1:8000/docs
PRE_PROVIDER=fixture uvicorn app.main:app  # offline: demo fixture is the default source
```

Windows (PowerShell) with [uv](https://docs.astral.sh/uv/), which downloads the right Python itself:

```powershell
cd backend
uv venv --python 3.13 .venv
uv pip install --python .venv -r requirements-dev.txt
.\.venv\Scripts\python.exe -m pytest -q
.\.venv\Scripts\python.exe -m uvicorn app.main:app --reload
$env:PRE_PROVIDER = "fixture"; .\.venv\Scripts\python.exe -m uvicorn app.main:app   # offline demo
```

`requirements-dev.txt` includes the runtime requirements (FastAPI, uvicorn, yfinance), so nothing else needs installing. If `uv pip install` reports that numpy needs Python >= 3.12, the venv was created with an older Python: delete `.venv` and recreate it with `--python 3.13`.

If Windows reports "An Application Control policy has blocked this file" for `.venv\Scripts\python.exe`, Smart App Control (or a managed App Control policy) is rejecting uv's unsigned Python build. Install the signed python.org build (`winget install Python.Python.3.13`) and create the venv from it, either with `py -3.13 -m venv .venv` or with `uv venv --python-preference only-system --python 3.13 .venv`.

Tests never touch the network: the yfinance adapter is exercised through a mocked fetcher.

Example request:

```bash
curl -s localhost:8000/api/portfolio/analyze -H 'Content-Type: application/json' -d '{
  "holdings": [{"ticker":"DEMO-BROAD","weight":0.4},{"ticker":"DEMO-TECHA","weight":0.2},
               {"ticker":"DEMO-TECHB","weight":0.2},{"ticker":"DEMO-BOND","weight":0.15},
               {"ticker":"DEMO-SMALL","weight":0.05}],
  "scenario": {"holdings": [{"ticker":"DEMO-BROAD","weight":0.4},{"ticker":"DEMO-TECHA","weight":0.05},
               {"ticker":"DEMO-TECHB","weight":0.2},{"ticker":"DEMO-BOND","weight":0.3},
               {"ticker":"DEMO-SMALL","weight":0.05}]}
}'
```

Any request can set `"source": "demo"` to use the fixture regardless of the default.

Every number in `model`, `covariance_annualized`, `correlation` and the per-holding contributions comes from the historical sample covariance. The response also carries a separately labeled **forward forecast**, the EWMA model (λ = 0.94) that passed the milestone 3 holdout ([results](../docs/research/m3-results.md)), computed on the same return window:

- `forecast_model`: id, `status: "validated"`, horizon (21 trading days), estimator, evidence and limitations.
- `baseline.forecast` (and `scenario.forecast`): `daily_variance` f = wᵀCw, `horizon_volatility` √(21f) (not annualized) and `annualized_volatility` √(252f). f is computed as the EWMA variance of the portfolio return series Rw, the same quantity, so that offsetting holdings cancel in the returns rather than leaving rounding residue in the quadratic form. The forecast is `null`, with `forecast_unavailable_reason` set, when f is not positive or its annualized equivalent is below the same rounding-noise cutoff the historical risk shares use. `scenario.forecast_change` holds the differences.
- `baseline.forecast_scope_notes` (and `scenario.forecast_scope_notes`): plain statements of how those weights differ from what the benchmark tested. Empty only for one of the benchmark's 8 fixed portfolios (same holdings, weights within 0.01 pp); otherwise the first note says it is not one of them, followed by any holding count outside 2–6 and any holdings outside the 18 benchmark securities ("N of its M holdings are not among …"; "Its only holding is not among …"; "None of its M holdings are among …" when every holding is outside). Holdings at 0% are not counted.

The forecast covers portfolio volatility only: no per-holding forecast attribution or forecast correlations are reported, because the benchmark did not test them.

Symbol lookup applies the same rules as the analysis to a single ticker:

```bash
curl -s 'localhost:8000/api/securities/lookup?symbol=SPY'
```

The optional `as_of` parameter (a timezone-aware time, as in the analyze request) checks the ticker against that analysis date instead of the provider's default; the what-if add form passes the analysis's date.

Environment:

| Variable | Default | Meaning |
| --- | --- | --- |
| `PRE_PROVIDER` | `yfinance` | `fixture` makes the demo fixture the default source |
| `PRE_CACHE_DIR` | `backend/.cache/prices` | Local price cache (git-ignored; never commit it) |
| `PRE_CACHE_TTL_HOURS` | `12` | Cache lifetime, to pick up adjustment revisions |
| `PRE_CORS_ORIGINS` | `http://localhost:5173,http://127.0.0.1:5173` | Only needed if the UI is not served through the Vite proxy |

## Market data (yfinance)

Personal-use adapter; review Yahoo's terms before any redistribution or hosting. Raw prices and portfolios are never committed.

- Adjusted closes are requested explicitly (`auto_adjust=True`, `repair=False`, `keepna=True`) and the convention is echoed in every response as `data.adjustment`.
- Instruments must affirmatively report USD, type `EQUITY` or `ETF`, and a US exchange code (Nasdaq `NMS`/`NGM`/`NCM`/`NAS`, NYSE `NYQ`/`NYS`, NYSE American `ASE`/`AMEX`, NYSE Arca `PCX`, Cboe BZX `BTS`/`BATS`). Missing metadata, OTC and foreign listings are rejected as `unsupported_currency` / `unsupported_instrument`; the synthetic fixture declares its instruments in scope explicitly.
- Unknown symbols are `unknown_symbol`. Each request is retried up to 3 times with backoff and a 10 s timeout; persistent rate limiting returns HTTP 429 `rate_limited`, other upstream failures HTTP 503 `upstream_error` (each issue keeps its own symbol's cause when they are mixed). No partial result is fabricated.
- At most 4 upstream requests run at once, across all API requests.
- Cache: keyed by symbol and the exact window ending at the last completed session, so a new session always refetches. A series is only cached once it has a close for that session and was fetched at or after 6 PM ET that day (so a preliminary close is not kept), and it expires after `PRE_CACHE_TTL_HOURS`. Failures, duplicate dates and invalid prices are never cached, and a malformed cache entry is treated as a miss, so a cache hit is validated exactly like a fresh fetch. Responses report `data.retrieved_at` (oldest fetch time) and `data.cache_hits`.

## Layout

| Module | Role |
| --- | --- |
| `app/risk.py` | Returns, n−1 sample covariance, annualization (×252), correlation, portfolio vol, signed Euler risk contributions. No I/O, no rounding. |
| `app/calendar.py` | NYSE full-day closure rules + known special closures; "last completed session" = 4:30 PM ET cutoff. |
| `app/data_policy.py` | §5: 252-return window + anchor, missing-close handling, complete-case alignment, ≥240 coverage, per-symbol structured issues. |
| `app/portfolio.py` | Input validation: 1–20 distinct tickers, finite non-negative weights, sum within 0.0001 of 1. Never normalizes. |
| `app/providers.py` | Provider interface, instrument scope check, deterministic synthetic fixture (`DEMO-*` symbols). |
| `app/yahoo.py` | yfinance adapter: retries, timeouts, bounded concurrency, local cache. |
| `app/analysis.py` | Wires it together: one annualized covariance drives baseline, scenario, attribution and correlation. |
| `app/main.py` | `GET /api/health`, `GET /api/securities/lookup`, `POST /api/portfolio/analyze`. |

## Fixture symbols

`DEMO-BROAD`, `DEMO-TECHA`, `DEMO-TECHB`, `DEMO-BOND`, `DEMO-GOLD`, `DEMO-SMALL` have full history, and so do 14 more (`DEMO-CLOUD`, `DEMO-CHIPS`, `DEMO-APPS`, `DEMO-UTIL`, `DEMO-REIT`, `DEMO-LONGBOND`, `DEMO-STAPLE`, `DEMO-HEALTH`, `DEMO-TELCO`, `DEMO-OIL`, `DEMO-MINER`, `DEMO-GRAIN`, `DEMO-CAT`, `DEMO-MACRO`: tech, rate-sensitive, defensive, energy and near-independent names, drawn from a separate generator so the original six never change). That makes 20 usable symbols. `DEMO-NEWFUND` (about 60 sessions) and `DEMO-EURO` (EUR-priced) exist to exercise the insufficient-history and unsupported-currency errors. The fixture is pinned to an as-of of 2026-12-18 18:00 ET.

## Policy choices made in milestone 1 (please review)

- A NaN close is treated as a missing observation (invalidating two returns); `inf` or a non-positive close rejects the ticker as invalid data.
- When a ticker's first close is too late for 240 returns, the error is `insufficient_history` ("insufficient available history"; listing vs. upstream gap is not guessed). A ticker that has data shortly after a missing anchor gets `missing_anchor`.
- A series that ends before the last completed session is `stale_data`.
- Portfolio volatility is computed from the centered portfolio return series (same result as w'Sw, without cancellation for nearly hedged portfolios). Percentage contributions are `null` with a reason when volatility is ≤ max(1e-12, 1e-10 × Σ|wᵢ|σᵢ), but signed contributions are still reported whenever volatility is positive; zero-variance assets have `null` correlations.
- Rows dated after the last completed session (including an intraday bar for today's session) are dropped before timestamps are checked. Every failing holding is reported in one response, including latest-return and joint-coverage failures.
- An `as_of` whose 253-session window would start before 2000 returns `unsupported_as_of`. Every error issue carries `symbol`, `code`, `reason` and `remediation`. Weights must be JSON numbers (booleans and strings are rejected, not coerced), and a weight above 100% is rejected before summing.
- The scenario may add tickers that are not in the baseline and may omit baseline tickers. The analysis universe is the baseline tickers in order, then the added tickers in scenario order; `symbols`, `covariance_annualized` and `correlation` cover that universe, and `scenario.added_symbols` lists the added tickers (empty when none). Added tickers have baseline weight 0; a baseline ticker missing from the scenario counts as 0%. One joint window (the sessions on which every ticker in the universe has a price) drives baseline and scenario, so adding a ticker with gaps in its prices can change the baseline's own numbers and `data.observations` (an added ticker with no close at the window's anchor session is rejected, not given a shorter window); a request without added tickers gives the same numbers as before (apart from the new empty `added_symbols`). The universe may not exceed 20 tickers (`scenario_universe`). A data problem with an added ticker is reported by symbol like any other holding. If the baseline passes the coverage rule alone but the joint window does not, the 422 names the added ticker that lacks prices on days the baseline has, with code `scenario_coverage` ("Adding X leaves N of 252 return dates with prices for every ticker (minimum 240)", remediation "Remove X from the scenario, or choose another ticker."). If no added ticker fails alone and only their gaps together do, it names only the added tickers that have missing returns, with the combined count ("With X and Y added together, N of 252 return dates have prices for every ticker (minimum 240)", remediation "Remove one of X or Y from the scenario, or choose other tickers."; with three or more names, "Remove one or more of X, Y or Z…"). Added tickers that fail for another reason (such as an unsupported currency) are left out when judging this, and are reported on their own; if the rest pass, only those issues are returned. Gap-free added tickers and the baseline's own holdings are not blamed. `baseline.forecast_scope_notes` describe the baseline's own holdings exactly as a plain analysis does (added tickers at 0% are not counted); the response-level `warnings` describe this response: the one-holding warning follows the response's own universe (it appears only when `correlation` is not returned), and the negative-contribution warning is computed on the joint window the baseline block shows. Every response carries `baseline_snapshot`, a SHA-256 digest of the baseline's own estimate (its tickers, provider, anchor and last session, first and last return dates, observations, dropped dates and covariance values, computed on the baseline's own window even when tickers are added); it is identical for a plain analysis and a scenario request on unchanged data and changes when the baseline's prices are revised.
- Unscheduled future market closures cannot be known in advance; the calendar is versioned (`us-equity-sessions-2026.1`) in every response.
