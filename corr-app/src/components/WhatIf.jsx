import { formatPct, formatPp, normalizeWeights, parsePct, totalIsValid, totalPct } from '../weights.js';

// Weight-only comparison: same tickers, same covariance, same window. The
// baseline is never modified; the scenario is a separate copy of the weights.
export default function WhatIf({ baseline, symbols, weights, onChange, onReset, result, pending, error }) {
  const values = symbols.map((s) => parsePct(weights[s]));
  const valid = totalIsValid(values);
  const total = totalPct(values.map((v) => (Number.isFinite(v) ? v : 0)));
  const scen = result?.scenario;
  const base = Object.fromEntries(baseline.holdings.map((h) => [h.ticker, h]));
  const scenBy = scen ? Object.fromEntries(scen.holdings.map((h) => [h.ticker, h])) : {};
  const delta = scen?.volatility_change;

  function normalize() {
    const n = normalizeWeights(values);
    if (n) onChange(Object.fromEntries(symbols.map((s, i) => [s, String(n[i])])));
  }

  return (
    <section className="panel" aria-labelledby="whatif-h">
      <div className="panel-head">
        <h2 id="whatif-h">What if I resize holdings?</h2>
        <button type="button" className="link" onClick={onReset}>
          Reset to current weights
        </button>
      </div>
      <p className="hint">
        Edit the scenario weights. Both portfolios use the same securities, price window and covariance estimate,
        so the difference comes only from the weights. Set a weight to 0 to drop a holding from the scenario.
      </p>

      <div className="compare" aria-live="polite">
        <div>
          <div className="hero-label">Current</div>
          <div className="compare-value">{formatPct(baseline.volatility)}</div>
        </div>
        <div>
          <div className="hero-label">Scenario</div>
          <div className="compare-value">{scen && valid ? formatPct(scen.volatility) : '–'}</div>
        </div>
        <div>
          <div className="hero-label">Change</div>
          <div className="compare-value">
            {scen && valid ? formatPp(delta) : '–'}
          </div>
        </div>
        {pending && <span className="hint">Updating…</span>}
      </div>
      {error && (
        <p className="banner error" role="alert">
          {error}
        </p>
      )}

      <table className="risk-table">
        <thead>
          <tr>
            <th scope="col">Ticker</th>
            <th scope="col" className="num">
              Current weight
            </th>
            <th scope="col" className="num">
              Scenario weight (%)
            </th>
            <th scope="col" className="num">
              Current share of risk
            </th>
            <th scope="col" className="num">
              Scenario share of risk
            </th>
            <th scope="col" className="num">
              Contribution change
            </th>
          </tr>
        </thead>
        <tbody>
          {symbols.map((s, i) => {
            const b = base[s];
            const c = scenBy[s];
            return (
              <tr key={s}>
                <th scope="row">{s}</th>
                <td className="num">{formatPct(b.weight, 2)}</td>
                <td className="num">
                  <input
                    className="num"
                    aria-label={`Scenario weight for ${s} (%)`}
                    inputMode="decimal"
                    value={weights[s]}
                    onChange={(e) => onChange({ ...weights, [s]: e.target.value })}
                  />
                  {!Number.isFinite(values[i]) || values[i] < 0 ? <span className="lookup bad">⚠</span> : null}
                </td>
                <td className="num">{formatPct(b.risk_contribution_fraction)}</td>
                <td className="num">{c && valid ? formatPct(c.risk_contribution_fraction) : '–'}</td>
                <td className="num">
                  {scen && valid ? formatPp(scen.risk_contribution_change[s]) : '–'}
                </td>
              </tr>
            );
          })}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row">Total</th>
            <td className="num">100%</td>
            <td className={`num total ${valid ? 'ok' : 'bad'}`}>
              {total.toFixed(2)}%
              {!valid && (
                <>
                  {' '}
                  <button type="button" className="link" onClick={normalize}>
                    Scale to 100%
                  </button>
                </>
              )}
            </td>
            <td colSpan={3} />
          </tr>
        </tfoot>
      </table>
      <p className="hint">
        Lower historical volatility is not a forecast of lower losses, and a holding that offsets risk here may not
        protect in a crisis.
      </p>
    </section>
  );
}
