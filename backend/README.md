# Portfolio Risk Explorer: backend (milestone 1)

Pure Python risk engine plus a minimal FastAPI API, running on a **labeled synthetic fixture** (no market data yet; the yfinance adapter is milestone 2). See `docs/portfolio-risk-explorer-spec.md` §4, §5 and Appendix A.

## Run

```bash
cd backend
python3 -m venv .venv && . .venv/bin/activate
pip install -r requirements-dev.txt
python -m pytest -q                      # one command runs all tests
uvicorn app.main:app --reload            # http://127.0.0.1:8000/docs
```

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

CORS origins come from `PRE_CORS_ORIGINS` (comma-separated, default `http://localhost:3000`).

## Layout

| Module | Role |
| --- | --- |
| `app/risk.py` | Returns, n−1 sample covariance, annualization (×252), correlation, portfolio vol, signed Euler risk contributions. No I/O, no rounding. |
| `app/calendar.py` | NYSE full-day closure rules + known special closures; "last completed session" = 4:30 PM ET cutoff. |
| `app/data_policy.py` | §5: 252-return window + anchor, missing-close handling, complete-case alignment, ≥240 coverage, per-symbol structured issues. |
| `app/portfolio.py` | Input validation: 1–20 distinct tickers, finite non-negative weights, sum within 0.0001 of 1. Never normalizes. |
| `app/providers.py` | Provider interface + deterministic synthetic fixture (`DEMO-*` symbols). |
| `app/analysis.py` | Wires it together: one annualized covariance drives baseline, scenario, attribution and correlation. |
| `app/main.py` | `GET /api/health`, `POST /api/portfolio/analyze`. |

## Fixture symbols

`DEMO-BROAD`, `DEMO-TECHA`, `DEMO-TECHB`, `DEMO-BOND`, `DEMO-GOLD`, `DEMO-SMALL` have full history. `DEMO-NEWFUND` (about 60 sessions) and `DEMO-EURO` (EUR-priced) exist to exercise the insufficient-history and unsupported-currency errors. The fixture is pinned to an as-of of 2026-12-18 18:00 ET.

## Policy choices made in milestone 1 (please review)

- A NaN close is treated as a missing observation (invalidating two returns); `inf` or a non-positive close rejects the ticker as invalid data.
- When a ticker's first close is too late for 240 returns, the error is `insufficient_history` ("insufficient available history"; listing vs. upstream gap is not guessed). A ticker that has data shortly after a missing anchor gets `missing_anchor`.
- A series that ends before the last completed session is `stale_data`.
- Portfolio volatility is computed from the centered portfolio return series (same result as w'Sw, without cancellation for nearly hedged portfolios). Percentage contributions are `null` with a reason when volatility is ≤ max(1e-12, 1e-10 × Σ|wᵢ|σᵢ), but signed contributions are still reported whenever volatility is positive; zero-variance assets have `null` correlations.
- Rows dated after the last completed session (including an intraday bar for today's session) are dropped before timestamps are checked. Every failing holding is reported in one response, including latest-return and joint-coverage failures.
- An `as_of` whose 253-session window would start before 2000 returns `unsupported_as_of`. Every error issue carries `symbol`, `code`, `reason` and `remediation`. Weights must be JSON numbers (booleans and strings are rejected, not coerced), and a weight above 100% is rejected before summing.
- Scenario must use exactly the baseline's tickers (weight 0 is allowed); adding tickers is v0.2.
- Unscheduled future market closures cannot be known in advance; the calendar is versioned (`us-equity-sessions-2026.1`) in every response.
