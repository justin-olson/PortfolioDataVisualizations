import { useState } from 'react';
import { formatPct, formatPp, normalizeWeights, parsePct, totalIsValid, totalPct } from '../weights.js';

// A contribution change at least this large (0.25 pp of volatility) is
// highlighted as a changed contributor. Display only.
const CHANGE_HIGHLIGHT = 0.0025;

// One forecast cell: undefined = scenario not computed yet (a dash); null =
// computed, but no forecast for these weights (the reason is shown below).
function ForecastCell({ value, format }) {
  if (value === undefined) {
    return (
      <td className="compare-value">
        –<span className="compare-sub">{'\u00a0'}</span>
      </td>
    );
  }
  if (value === null) return <td className="compare-value unavailable">Not available</td>;
  return (
    <td className="compare-value">
      {format(value.horizon_volatility)}
      <span className="compare-sub">{format(value.annualized_volatility)}</span>
    </td>
  );
}

// Weight-only comparison: same tickers, same covariance, same window. The
// baseline is never modified; the scenario is a separate copy of the weights.
export default function WhatIf({
  baseline: shownBaseline,
  forecastModel,
  symbols,
  weights,
  onChange,
  onReset,
  result,
  pending,
  error,
  disabled,
}) {
  const [lastEdited, setLastEdited] = useState(null);
  const [target, setTarget] = useState('');
  const values = symbols.map((s) => parsePct(weights[s]));
  const valid = totalIsValid(values);
  const total = totalPct(values.map((v) => (Number.isFinite(v) ? v : 0)));
  const hasBadValue = values.some((v) => !Number.isFinite(v) || v < 0);
  const scen = result?.scenario;
  // Current and scenario columns always come from the same response, so they
  // share one covariance snapshot.
  const baseline = result?.baseline ?? shownBaseline;
  const base = Object.fromEntries(baseline.holdings.map((h) => [h.ticker, h]));
  const scenBy = scen ? Object.fromEntries(scen.holdings.map((h) => [h.ticker, h])) : {};
  const delta = scen?.volatility_change;
  const show = Boolean(scen) && valid;
  // Forecast row: current always; scenario and change only with a valid scenario.
  const fc = forecastModel
    ? {
        base: baseline.forecast,
        scen: show ? scen.forecast : undefined,
        change: show ? scen.forecast_change : undefined,
      }
    : null;
  const unavailable = fc
    ? [
        !fc.base && `Current: ${baseline.forecast_unavailable_reason}`,
        show && !fc.scen && `Scenario: ${scen.forecast_unavailable_reason}`,
      ].filter(Boolean)
    : [];
  const scenScope = fc && show && fc.scen ? (scen.forecast_scope_notes ?? []) : [];

  // Default target for the remainder: the largest other holding.
  const others = symbols.filter((s) => s !== lastEdited);
  const fallback = others.reduce(
    (best, s) => (best === null || (parsePct(weights[s]) || 0) > (parsePct(weights[best]) || 0) ? s : best),
    null,
  );
  const into = target && others.includes(target) ? target : fallback;
  const remainder = 100 - total;
  const intoValue = into ? (parsePct(weights[into]) || 0) + remainder : NaN;
  const canPutRemainder = !hasBadValue && Boolean(into) && intoValue >= 0;

  function edit(sym, value) {
    setLastEdited(sym);
    onChange({ ...weights, [sym]: value });
  }

  function normalize() {
    const n = normalizeWeights(values);
    if (n) onChange(Object.fromEntries(symbols.map((s, i) => [s, String(n[i])])));
  }

  function putRemainder() {
    if (!canPutRemainder) return;
    onChange({ ...weights, [into]: String(Math.round(intoValue * 100) / 100) });
  }

  return (
    <section className="panel" aria-labelledby="whatif-h">
      <div className="panel-head">
        <h2 id="whatif-h">What if I resize holdings?</h2>
        <button type="button" className="link" onClick={onReset} disabled={disabled}>
          Reset to current weights
        </button>
      </div>
      <p className="hint">
        Edit the scenario weights. Both portfolios use the same securities, price window and covariance estimates,
        so the difference comes only from the weights. Set a weight to 0 to drop a holding from the scenario.
      </p>

      <div className="compare" aria-live="polite">
        <table className="compare-table">
          <thead>
            <tr>
              <td />
              <th scope="col">Current</th>
              <th scope="col">Scenario</th>
              <th scope="col">Change</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row">
                Historical volatility
                <span className="compare-sub">annualized, past 252 sessions</span>
              </th>
              <td className="compare-value">{formatPct(baseline.volatility)}</td>
              <td className="compare-value">{show ? formatPct(scen.volatility) : '–'}</td>
              <td className="compare-value">{show ? formatPp(delta) : '–'}</td>
            </tr>
            {fc && (
              <tr>
                <th scope="row">
                  {forecastModel.label}
                  <span className="compare-sub">with annualized equivalent</span>
                </th>
                <ForecastCell value={fc.base} format={formatPct} />
                <ForecastCell value={fc.scen} format={formatPct} />
                <ForecastCell value={fc.change} format={formatPp} />
              </tr>
            )}
          </tbody>
        </table>
        {pending && valid && <span className="hint">Updating…</span>}
        {(unavailable.length > 0 || scenScope.length > 0) && (
          <div className="compare-notes">
            {unavailable.map((u) => (
              <p key={u} className="hint">
                {u}
              </p>
            ))}
            {scenScope.length > 0 && (
              <div className="scope-notes">
                <span>Scenario forecast, outside what the benchmark tested:</span>
                <ul>
                  {scenScope.map((n) => (
                    <li key={n}>{n}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}
      </div>
      {!valid && (
        <div className="whatif-tools" role="status">
          <span className="total bad">
            {hasBadValue
              ? 'Fix the weights marked below.'
              : `Scenario weights total ${total.toFixed(2)}%; they must total 100%.`}
          </span>
          {!hasBadValue && (
            <>
              <label>
                Put the {remainder > 0 ? 'remaining' : 'excess'} {Math.abs(remainder).toFixed(2)} pp{' '}
                {remainder > 0 ? 'into' : 'out of'}{' '}
                <select value={into ?? ''} onChange={(e) => setTarget(e.target.value)} disabled={disabled}>
                  {others.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </label>
              <button type="button" onClick={putRemainder} disabled={!canPutRemainder || disabled}>
                Apply
              </button>
              <span className="hint">or</span>
              <button type="button" onClick={normalize} disabled={disabled}>
                Scale all to 100%
              </button>
            </>
          )}
        </div>
      )}
      {error && (
        <p className="banner error" role="alert">
          {error}
        </p>
      )}

      <div className="scroll-x">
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
                Share of risk: current → scenario
              </th>
              <th scope="col" className="num">
                Contribution to volatility (pp): current → scenario
              </th>
              <th scope="col" className="num">
                Change (pp)
              </th>
            </tr>
          </thead>
          <tbody>
            {symbols.map((s, i) => {
              const b = base[s];
              const c = scenBy[s];
              const change = show ? scen.risk_contribution_change[s] : null;
              const changed = change !== null && Math.abs(change) >= CHANGE_HIGHLIGHT;
              return (
                <tr key={s} className={changed ? 'changed' : ''}>
                  <th scope="row">{s}</th>
                  <td className="num">{formatPct(b.weight, 2)}</td>
                  <td className="num">
                    <input
                      className="num"
                      aria-label={`Scenario weight for ${s} (%)`}
                      inputMode="decimal"
                      value={weights[s]}
                      disabled={disabled}
                      onChange={(e) => edit(s, e.target.value)}
                    />
                    {!Number.isFinite(values[i]) || values[i] < 0 ? (
                      <span className="lookup bad">⚠ Enter a number of 0 or more</span>
                    ) : null}
                  </td>
                  <td className="num">
                    {formatPct(b.risk_contribution_fraction)} → {c && show ? formatPct(c.risk_contribution_fraction) : '–'}
                  </td>
                  <td className="num">
                    {formatPp(b.risk_contribution, 2, false)} →{' '}
                    {c && show ? formatPp(c.risk_contribution, 2, false) : '–'}
                  </td>
                  <td className="num">{show ? formatPp(change) : '–'}</td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row">Total</th>
              <td className="num">100%</td>
              <td className={`num total ${valid ? 'ok' : 'bad'}`}>{total.toFixed(2)}%</td>
              <td />
              <td className="num">
                {formatPp(baseline.volatility, 2, false)} → {show ? formatPp(scen.volatility, 2, false) : '–'}
              </td>
              <td className="num">{show ? formatPp(delta) : '–'}</td>
            </tr>
          </tfoot>
        </table>
      </div>
      <p className="hint">
        Bold rows changed their contribution by at least 0.25 pp. Contributions use the historical estimate. Lower
        volatility, historical or forecast, does not mean lower losses, and a holding that offsets risk here may not
        protect in a crisis.
      </p>
    </section>
  );
}
