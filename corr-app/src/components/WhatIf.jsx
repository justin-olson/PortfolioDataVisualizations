import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { lookupSymbol } from '../api.js';
import { MAX_HOLDINGS } from '../examples.js';
import { formatPct, formatPp, normalizeWeights, parsePct, totalIsValid, totalPct } from '../weights.js';

// A contribution change at least this large (0.25 pp of volatility) is
// highlighted as a changed contributor. Display only.
const CHANGE_HIGHLIGHT = 0.0025;

// The add form refused a ticker that was never added, so the backend's remediation
// ("Remove or replace this holding and run the analysis again") does not apply:
// say it was not added, why, and what to do about the ticker instead.
export function addRefusalMessage(sym, issue) {
  const reason = issue?.reason || `${sym} is not available.`;
  const advice = issue?.code === 'unknown_symbol' ? 'Check the spelling or choose another ticker.' : 'Choose another ticker.';
  return `${sym} was not added. ${reason} ${advice}`;
}

// Current has no response for the added tickers yet: placeholder is an ellipsis while a
// request is on its way, an en dash when none is (invalid weights, or the request failed).
const noBaseline = (placeholder) => ({ noBaseline: true, placeholder });

// One forecast cell: undefined = scenario not computed yet (a dash); null =
// computed, but no forecast for these weights (the reason is shown below).
function ForecastCell({ value, format }) {
  if (value?.noBaseline) {
    return (
      <td className="compare-value">
        {value.placeholder}
        <span className="compare-sub">{'\u00a0'}</span>
      </td>
    );
  }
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

const TICKER_PATTERN = /^[A-Z][A-Z0-9.-]{0,14}$/;

const sameSet = (a, b) => a.length === b.length && a.every((x) => b.includes(x));

// With tickers added, both columns use the window on which every ticker has
// prices. Label every figure and compare Current with the summary at the
// precision shown there (one decimal); the cause of a difference is not asserted.
function disclosureNote(cur, main, shownBaseline, hasForecast) {
  const d = cur.data;
  const md = main?.data ?? d;
  const sameWindow =
    d.observations === md.observations &&
    d.first_return_date === md.first_return_date &&
    d.last_return_date === md.last_return_date &&
    JSON.stringify(d.dropped_dates) === JSON.stringify(md.dropped_dates);
  const parts = [
    `Both columns use the ${d.observations} trading days (${d.first_return_date} to ${d.last_return_date}) ` +
      `on which all ${cur.symbols.length} tickers have prices.`,
  ];
  if (!sameWindow) parts.push(`The analysis above used ${md.observations} days.`);
  const pct = (v) => (v === null || v === undefined ? 'not available' : formatPct(v));
  const hereH = pct(cur.baseline.volatility);
  const aboveH = pct(shownBaseline.volatility);
  const hereF = pct(cur.baseline.forecast?.horizon_volatility);
  const aboveF = pct(shownBaseline.forecast?.horizon_volatility);
  if (hereH === aboveH && (!hasForecast || hereF === aboveF)) {
    parts.push(`Current matches the figures above${sameWindow ? '' : ' to the precision shown'}.`);
  } else {
    const fcText = hasForecast ? `; forecast ${hereF} (above ${aboveF})` : '';
    parts.push(`Current here: historical ${hereH} (above ${aboveH})${fcText}.`);
  }
  return parts.join(' ');
}

// Scenario comparison: both columns come from one response, so they share one
// covariance estimate and price window. Tickers added to the scenario join
// that window. The main analysis is never modified; the scenario is a separate
// copy of the weights.
export default function WhatIf({
  baseline: shownBaseline,
  forecastModel,
  symbols: baseSymbols,
  added = [],
  source,
  weights,
  onChange,
  onAdd,
  onRemoveAdded,
  onReset,
  main,
  result,
  lastResult = null,
  pending,
  error,
  disabled,
}) {
  const [lastEdited, setLastEdited] = useState(null);
  const [target, setTarget] = useState('');
  const [draft, setDraft] = useState('');
  const [addStatus, setAddStatus] = useState(null); // {state: 'checking'|'error', message}
  const addSeq = useRef(0);
  const disabledRef = useRef(disabled);
  disabledRef.current = disabled;
  const btnRefs = useRef({});
  const addInput = useRef(null);
  const focusNext = useRef(null);
  // After a row's button unmounts or becomes disabled, put keyboard focus on a
  // sensible neighbour (set by removeRow) once the new rows are on screen.
  useLayoutEffect(() => {
    const t = focusNext.current;
    if (!t) return;
    focusNext.current = null;
    (t === 'input' ? addInput.current : btnRefs.current[t])?.focus();
  });
  // A lookup still pending when this panel goes away (unmount, or a new
  // analysis remounts it via its key) must not add a ticker to what follows.
  useEffect(() => {
    const seq = addSeq;
    return () => {
      seq.current += 1;
    };
  }, []);
  const symbols = [...baseSymbols, ...added];
  const values = symbols.map((s) => parsePct(weights[s]));
  const valid = totalIsValid(values);
  const total = totalPct(values.map((v) => (Number.isFinite(v) ? v : 0)));
  const hasBadValue = values.some((v) => !Number.isFinite(v) || v < 0);
  const scen = result?.scenario;
  // Current and scenario columns always come from the same response, so they
  // share one covariance snapshot. The baseline depends only on the universe
  // and the data, not on the scenario weights: while a request for new weights
  // is pending, the last response for the same added tickers stays on screen.
  // With tickers added and no such response yet, Current is pending rather than
  // the main analysis figure (whose window may differ).
  const cur =
    result ?? (lastResult && sameSet(lastResult.scenario?.added_symbols ?? [], added) ? lastResult : null);
  const baseline = added.length === 0 ? (result?.baseline ?? shownBaseline) : (cur?.baseline ?? null);
  const base = baseline ? Object.fromEntries(baseline.holdings.map((h) => [h.ticker, h])) : null;
  const placeholder = pending && valid ? '…' : '–';
  const weightOf = Object.fromEntries(shownBaseline.holdings.map((h) => [h.ticker, h.weight]));
  const scenBy = scen ? Object.fromEntries(scen.holdings.map((h) => [h.ticker, h])) : {};
  const delta = scen?.volatility_change;
  const show = Boolean(scen) && valid;
  // Forecast row: current always; scenario and change only with a valid scenario.
  const fc = forecastModel
    ? {
        base: baseline ? baseline.forecast : noBaseline(placeholder),
        scen: show ? scen.forecast : undefined,
        change: show ? scen.forecast_change : undefined,
      }
    : null;
  const unavailable = fc
    ? [
        baseline && !fc.base && `Current: ${baseline.forecast_unavailable_reason}`,
        show && !fc.scen && `Scenario: ${scen.forecast_unavailable_reason}`,
      ].filter(Boolean)
    : [];
  const scenScope = fc && show && fc.scen ? (scen.forecast_scope_notes ?? []) : [];
  // Added tickers but no response for them: say why Current is empty, unless the error below explains.
  const needsValid = !baseline && !valid && !error;
  const disclosure = cur && added.length > 0 ? disclosureNote(cur, main, shownBaseline, Boolean(forecastModel)) : null;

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

  async function addTicker(e) {
    e?.preventDefault();
    const sym = draft.trim().toUpperCase();
    const refuse = (message) => setAddStatus({ state: 'error', message });
    if (!sym) return refuse('Enter a ticker to add.');
    if (!TICKER_PATTERN.test(sym)) {
      return refuse(`'${sym}' is not a valid ticker. Use a US ticker such as SPY or BRK-B.`);
    }
    if (symbols.includes(sym)) return refuse(`${sym} is already in the scenario.`);
    if (symbols.length >= MAX_HOLDINGS) {
      return refuse(`The scenario can have at most ${MAX_HOLDINGS} tickers in total.`);
    }
    const seq = ++addSeq.current;
    setAddStatus({ state: 'checking', message: `Checking ${sym}…` });
    try {
      const res = await lookupSymbol(sym, source, undefined, main?.data?.as_of);
      if (addSeq.current !== seq) return;
      if (disabledRef.current) {
        // The portfolio above was edited while this was checking; the scenario no longer applies.
        return refuse(`${sym} was not added: the analysis above is out of date. Run the analysis again.`);
      }
      if (!res.valid) {
        return refuse(addRefusalMessage(sym, res.issues?.[0]));
      }
      onAdd(sym);
      setDraft('');
      setAddStatus({ state: 'ok', message: `${sym} added at 0%.` });
    } catch (err) {
      if (addSeq.current !== seq) return;
      refuse(err.message || `Could not check ${sym}.`);
    }
  }

  function reset() {
    addSeq.current += 1; // drop any pending lookup
    setDraft('');
    setAddStatus(null);
    onReset();
  }

  function removeRow(sym) {
    // Say what happened (the button the user pressed goes away or is disabled);
    // a lookup still checking keeps its status (and the Add button stays disabled).
    const wasAdded = added.includes(sym);
    setAddStatus((st) =>
      st?.state === 'checking'
        ? st
        : { state: 'ok', message: wasAdded ? `${sym} removed from the scenario.` : `${sym} set to 0% in the scenario.` },
    );
    // Focus the next row's button that stays enabled, else the previous one, else the add box.
    const enabledAfter = (t) => t !== sym && !disabled && (added.includes(t) || parsePct(weights[t]) !== 0);
    const k = symbols.indexOf(sym);
    const next = [...symbols.slice(k + 1), ...symbols.slice(0, k).reverse()].find(enabledAfter);
    focusNext.current = next ?? 'input';
    if (wasAdded) onRemoveAdded(sym);
    else edit(sym, '0');
  }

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
        <h2 id="whatif-h">What if I resize, add or remove holdings?</h2>
        <button type="button" className="link" onClick={reset} disabled={disabled}>
          Reset to current weights
        </button>
      </div>
      <p className="hint">
        Edit the scenario weights, add a ticker you do not hold, or remove holdings. Both columns use the same
        price window and covariance estimates, so the difference comes only from the weights and tickers.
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
              <td className="compare-value">{baseline ? formatPct(baseline.volatility) : placeholder}</td>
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
        {(unavailable.length > 0 || scenScope.length > 0 || disclosure || needsValid) && (
          <div className="compare-notes">
            {needsValid && <p className="hint">Current needs a valid scenario.</p>}
            {disclosure && <p className="hint">{disclosure}</p>}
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
        <div className="banner error" role="alert">
          <p>{error.message}</p>
          {error.issues?.length > 0 && (
            <ul>
              {error.issues.map((i, k) => (
                <li key={`${i.symbol}-${i.code}-${k}`}>
                  {i.symbol ? `${i.symbol}: ` : ''}
                  {i.reason}
                  {i.remediation ? ` ${i.remediation}` : ''}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div className="scroll-x">
        <table className="risk-table stack-table stack-whatif">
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
              <th scope="col">
                <span className="sr-only">Remove</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {symbols.map((s, i) => {
              const isAdded = added.includes(s);
              const b = isAdded || !base ? undefined : base[s];
              const bPending = !base; // Current is waiting for the response with the added tickers
              const c = scenBy[s];
              const change = show ? scen.risk_contribution_change[s] : null;
              const changed = change !== null && Math.abs(change) >= CHANGE_HIGHLIGHT;
              return (
                <tr key={s} className={changed ? 'changed' : ''}>
                  <th scope="row">
                    {s}
                    {isAdded && <span className="lookup muted"> added</span>}
                  </th>
                  <td className="num c-cur" data-label="Current weight">
                    {isAdded ? '–' : formatPct(weightOf[s], 2)}
                  </td>
                  <td className="num c-scen" data-label="Scenario weight (%)">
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
                  <td className="num c-share" data-label="Share of risk, current → scenario">
                    {bPending ? placeholder : b ? formatPct(b.risk_contribution_fraction) : '–'} →{' '}
                    {c && show ? formatPct(c.risk_contribution_fraction) : '–'}
                  </td>
                  <td className="num c-contrib" data-label="Contribution (pp), current → scenario">
                    {bPending ? placeholder : b ? formatPp(b.risk_contribution, 2, false) : '–'} →{' '}
                    {c && show ? formatPp(c.risk_contribution, 2, false) : '–'}
                  </td>
                  <td className="num c-change" data-label="Change (pp)">
                    {show ? formatPp(change) : '–'}
                  </td>
                  <td className="c-remove">
                    <button
                      type="button"
                      className="icon"
                      ref={(el) => {
                        if (el) btnRefs.current[s] = el;
                        else delete btnRefs.current[s];
                      }}
                      aria-label={isAdded ? `Remove ${s} from the scenario` : `Set ${s} to 0% in the scenario`}
                      disabled={disabled || (!isAdded && parsePct(weights[s]) === 0)}
                      onClick={() => removeRow(s)}
                    >
                      ×
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr>
              <th scope="row">Total</th>
              <td className="num c-cur" data-label="Current weight">
                100%
              </td>
              <td className={`num total c-scen ${valid ? 'ok' : 'bad'}`} data-label="Scenario weight (%)">
                {total.toFixed(2)}%
              </td>
              <td className="c-share" />
              <td className="num c-contrib" data-label="Volatility (pp), current → scenario">
                {baseline ? formatPp(baseline.volatility, 2, false) : placeholder} → {show ? formatPp(scen.volatility, 2, false) : '–'}
              </td>
              <td className="num c-change" data-label="Change (pp)">
                {show ? formatPp(delta) : '–'}
              </td>
              <td className="c-remove" />
            </tr>
          </tfoot>
        </table>
      </div>
      <form className="whatif-add" onSubmit={addTicker}>
        <input
          ref={addInput}
          aria-label="Ticker to add to the scenario"
          value={draft}
          placeholder="e.g. TLT"
          maxLength={20}
          spellCheck={false}
          autoCapitalize="characters"
          disabled={disabled}
          onChange={(e) => setDraft(e.target.value)}
        />
        <button type="submit" disabled={disabled || addStatus?.state === 'checking'}>
          Add a ticker
        </button>
        <span
          role="status"
          aria-live="polite"
          className={`lookup ${addStatus?.state === 'error' ? 'bad' : addStatus?.state === 'ok' ? 'ok' : 'muted'}`}
        >
          {addStatus?.state === 'error' ? `⚠ ${addStatus.message}` : (addStatus?.message ?? '')}
        </span>
      </form>
      <p className="hint">
        Bold rows changed their contribution by at least 0.25 pp. Contributions use the historical estimate. Lower
        volatility, historical or forecast, does not mean lower losses, and a holding that offsets risk here may not
        protect in a crisis.
      </p>
    </section>
  );
}
