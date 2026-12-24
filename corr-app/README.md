# Portfolio Risk Explorer: web app

React + Vite single-page app for the risk analysis served by `../backend`.
All numbers come from the backend; the app does no risk math of its own, so
the summary, table and heatmap come from one covariance estimate on the
portfolio's own price window. The what-if's Current and Scenario columns share
one estimate with each other; when you add a ticker the estimate is on the days
on which every ticker has prices, which can differ from the one above (the
panel says so, and says if Current then differs from the summary).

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
5. **What if**: edit a copy of the weights, add a ticker you do not hold (it
   starts at 0% and is checked against the analysis date), or remove a holding
   (a current holding is set to 0%, an added one is dropped); the server
   recomputes both portfolios on the same window (`as_of` pinned to the baseline
   run). If the data provider revises the baseline's prices, a banner says so.
6. **Methodology**: estimator, data provenance and limitations.

Errors list every failing holding with its reason and a *Remove* action. A ticker
the what-if add form refuses was never added, so that message says so, gives the
reason and suggests another ticker (or checking the spelling), not removal.

On phones (up to 700 px) the risk, what-if and group tables reflow into one
block per row, each value labeled, so nothing needs sideways scrolling. The
heatmap keeps its matrix shape and shows a right-edge fade and a note when it
overflows.

The original D3 network view (static CSVs) is kept unchanged in
`src/legacy/` until the new screens reach parity; open it with
`?view=legacy-network`.
