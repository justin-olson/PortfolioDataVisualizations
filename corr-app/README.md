# Portfolio Risk Explorer: web app

React + Vite single-page app for the risk analysis served by `../backend`.
All numbers come from the backend; the app does no risk math of its own, so
the baseline, the what-if scenario and the heatmap always share one covariance
estimate.

## Run

Start the API first (see `../backend/README.md`), then:

```bash
cd corr-app
npm ci
npm run dev        # http://localhost:5173, proxies /api to http://127.0.0.1:8000
npm test           # deterministic smoke tests, API mocked with fixture responses
npm run build      # production bundle in dist/
```

Set `PRE_API_URL` to proxy to a different backend address.
Start the backend with `PRE_PROVIDER=fixture` to work fully offline on the
labeled synthetic demo data.

## Screens

1. **Portfolio**: ticker and weight rows (1–20, percent), lookup on blur,
   explicit *Equal weight* and *Scale to 100%* actions. Analysis is blocked
   until weights total 100% (±0.01 pp); nothing is normalized implicitly.
2. **Summary**: historical annualized volatility with its label and
   "Historical estimate, not a forecast.", data window, return count, source.
3. **Where the risk comes from**: ranked table of weight, standalone
   volatility, signed contribution (pp) and share of risk, with weight vs.
   risk-share bars.
4. **Correlation**: heatmap on a fixed −1…+1 diverging scale with exact
   values, hover detail, a display-only fade threshold, a table view, and a
   per-holding pair list.
5. **What if**: edit a copy of the weights; the server recomputes both
   portfolios on the same window (`as_of` pinned to the baseline run).
6. **Methodology**: estimator, data provenance and limitations.

Errors list every failing holding with its reason and a *Remove* action.

The original D3 network view (static CSVs) is kept unchanged in
`src/legacy/` until the new screens reach parity; open it with
`?view=legacy-network`.
