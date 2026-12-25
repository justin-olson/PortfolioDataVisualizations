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

## Visual audit

`npm run audit:visual` drives the built app in a real Chrome and checks it against the launch
standards. The same script runs in CI (`.github/workflows/visual-audit.yml`) on every pull request
that touches `corr-app/` or `backend/`; the screenshots and `summary.md` are uploaded as the
`visual-audit-output` artifact and the summary is shown on the job page.

Run it locally (three terminals, from the repository root; use your own venv's Python):

```bash
# 1. backend on synthetic data, no market data and no outside network
cd backend && PRE_PROVIDER=fixture python -m uvicorn app.main:app --port 8000
# 2. build and serve the app; `vite preview` proxies /api to the backend
cd corr-app && npm ci && npm run build && PRE_API_URL=http://127.0.0.1:8000 npx vite preview --port 4173
# 3. run the audit
cd corr-app && npm run audit:visual
```

Environment variables: `BASE_URL` (default `http://127.0.0.1:4173`, where the preview listens),
`CHROME_PATH` (use this Chrome binary; by default the installed Chrome channel is used, nothing is
downloaded), `AUDIT_OUT` (output directory). Use other ports if 8000 or 4173 are busy.

What it does: widths 360, 768 and 1440 px, light and dark, portfolios of 1, 7 and 20 holdings
(the 20 usable `DEMO-` symbols of the fixture) in the analyzed state (18 snapshots); plus a holding
selected in the network at 360 px light and 1440 px dark (7 and 20 holdings) and, because it is the
most crowded width, at 768 px light with 20 holdings (5 snapshots); plus, at 360 px light and
1440 px dark, the empty landing, loading (the request is held open), server unreachable, ticker
errors, out of date, what-if (add a ticker and move weight) and reload (14 snapshots): 37 in all.
Motion is reduced. A full run takes about 1.5 minutes; `-- --quick` runs 360 px light only
(about 15 seconds).

Failing checks (exit code 1): console or page errors, a document wider than the viewport or a
visible element off-screen sideways, text less than 90% visible (clipped by an `overflow:hidden`
ancestor or an SVG viewport; scrolling regions such as the heatmap are exempt) or overlapping, SVG
text below 4.5:1 (3:1 for large text) against what is drawn behind it (axe skips SVG text),
axe violations of impact serious or critical (wcag2a, wcag2aa, wcag21aa, wcag22aa), "Share of risk"
cells missing or not visible at 360 px, and network legibility: a drawn link line (straight or
bent, sampled along its length) crossing any text in the chart or a group heading's bars, the
selected holding's focus ring touching another circle, a label reaching its group ring, a group ring
or circle cut off by the edge of the chart, or two circles overlapping. Each state the audit photographs (selected, out of date, loading, errors,
what-if, reload) must really be reached, or the run fails; a snapshot that should show link lines (wide with 7 or 20 holdings, or
with a holding selected) and drew none also fails, so the network checks cannot pass without looking
at a line; `summary.md` shows how many straight and bent lines were examined. That failure begins with the standard
row it affects, for example "[4.1]", and the row shows it in `summary.md`. Text over a shape with
no fill is checked against the shape's stroke colour. Console errors fail everywhere except the browser's own failure
reports for `/api` requests in the server-unreachable state and HTTP 4xx reports for `/api` in the
ticker-errors state; an application `console.error` still fails there.

Report-only checks (never fail, shown as "report: not met" in `summary.md` when the standard is
violated): text sizes (2.2), small tap targets and main actions under 44 px on phones (5.3),
whether a reload keeps the portfolio (1.5), axe moderate and minor. Text that is not rendered (closed
`<details>`, visually hidden) is ignored; overlap needs most of the smaller text box covered, and
rotated SVG labels are compared by their real tilted boxes. There is no allowlist; if one is ever
added it is printed in `summary.md`.

`-- --selftest` injects known defects (wide element, overlapping text, clipped text, nested clipped
text, clipped SVG text, low-contrast SVG text, text over a stroke-only shape, overlapping circles, a
link line through a heading's bars, a selection halo touching a circle, a label reaching its group
ring, a group ring pushed past the chart edge, every link removed from a wide snapshot, a bent link
whose curve (but not its straight chord) crosses a heading's bar, an application console error in the server-unreachable state, an unnamed button) and a step
that cannot reach its state, and exits 1 unless each is caught; `-- --inject=<name>` runs one of
them as a normal run, which must exit 1 (`wide`, `overlap`, `clipped`, `nestedclip`, `svgclip`,
`lowcontrast`, `strokebackdrop`, `circles`, `linetext`, `halo`, `labelring`, `ringclip`, `nolines`, `linepath`, `consoleerror`,
`noname`, `unreached`).

Output goes to `corr-app/visual-audit-output/` (git-ignored): one PNG per snapshot,
`report.json`, and `summary.md` keyed by standard number.

Self-test: `npm run audit:visual -- --selftest` exits 0 only if the audit catches every injected
defect listed above.
