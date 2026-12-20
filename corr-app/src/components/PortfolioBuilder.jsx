import { MAX_HOLDINGS } from '../examples.js';
import { parsePct, totalIsValid, totalPct, weightProblems } from '../weights.js';

function LookupStatus({ status }) {
  if (!status) return null;
  if (status.state === 'checking') return <span className="lookup muted">Checking…</span>;
  if (status.state === 'ok') return <span className="lookup ok">✓ {status.name}</span>;
  if (status.state === 'error') {
    return (
      <span className="lookup bad" role="status">
        ⚠ {status.reason}
      </span>
    );
  }
  return null;
}

export default function PortfolioBuilder({
  rows,
  lookups,
  onChangeRow,
  onBlurTicker,
  onRemoveRow,
  onAddRow,
  onEqualWeight,
  onNormalize,
  onLoadExample,
  onAnalyze,
  busy,
  source,
  hasResult,
  stale,
}) {
  const values = rows.map((r) => parsePct(r.weight));
  const problems = weightProblems(values);
  const total = totalPct(values.map((v) => (Number.isFinite(v) ? v : 0)));
  const tickers = rows.map((r) => r.ticker.trim().toUpperCase());
  const duplicates = new Set(tickers.filter((t, i) => t && tickers.indexOf(t) !== i));
  const emptyTicker = tickers.some((t) => !t);
  const validTotal = totalIsValid(values);
  const touched = rows.some((r) => String(r.weight).trim() !== '');
  const blockers = [];
  if (rows.length === 0) blockers.push('Add at least one holding.');
  rows.forEach((r, i) => {
    if (!tickers[i]) blockers.push(`Row ${i + 1} needs a ticker.`);
  });
  if (duplicates.size) blockers.push(`${[...duplicates].join(', ')} is listed more than once.`);
  if (problems.length) blockers.push('Fix the weights marked above.');
  else if (rows.length && !validTotal) blockers.push(`Weights total ${total.toFixed(2)}%; they must total 100%.`);
  const canAnalyze = blockers.length === 0 && !busy;
  const label = busy ? 'Analyzing…' : hasResult && stale ? 'Re-analyze' : 'Analyze risk';

  return (
    <section className="panel builder" aria-labelledby="builder-h">
      <div className="panel-head">
        <h2 id="builder-h">Portfolio</h2>
        <button type="button" className="link" onClick={onLoadExample}>
          Load example
        </button>
      </div>
      <p className="hint">
        Enter 1–{MAX_HOLDINGS} US-listed stocks or ETFs and long-only weights that add up to 100%.
        {source === 'demo' && ' Demo mode uses synthetic DEMO-… symbols only.'}
      </p>
      <table className="builder-table">
        <thead>
          <tr>
            <th scope="col">Ticker</th>
            <th scope="col">Weight (%)</th>
            <th scope="col">
              <span className="sr-only">Remove</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => {
            const t = tickers[i];
            const wProblem = problems.find((p) => p.index === i);
            return (
              <tr key={r.id}>
                <td>
                  <input
                    aria-label={`Ticker ${i + 1}`}
                    value={r.ticker}
                    placeholder="e.g. VTI"
                    maxLength={20}
                    spellCheck={false}
                    autoCapitalize="characters"
                    onChange={(e) => onChangeRow(r.id, { ticker: e.target.value })}
                    onBlur={() => onBlurTicker(r.id)}
                  />
                  {duplicates.has(t) && <span className="lookup bad">⚠ Listed twice</span>}
                  {!duplicates.has(t) && <LookupStatus status={lookups[t]} />}
                </td>
                <td>
                  <input
                    aria-label={`Weight for ${t || `row ${i + 1}`} (%)`}
                    className="num"
                    inputMode="decimal"
                    value={r.weight}
                    onChange={(e) => onChangeRow(r.id, { weight: e.target.value })}
                  />
                  {wProblem && r.weight !== '' && <span className="lookup bad">⚠ {wProblem.reason}</span>}
                </td>
                <td>
                  <button
                    type="button"
                    className="icon"
                    aria-label={`Delete row ${t || i + 1}`}
                    onClick={() => onRemoveRow(r.id)}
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
            <td className={`num total ${validTotal ? 'ok' : touched ? 'bad' : ''}`} aria-live="polite">
              {total.toFixed(2)}%{!validTotal && touched && ' (must be 100%)'}
            </td>
            <td />
          </tr>
        </tfoot>
      </table>
      <div className="row-actions">
        <button type="button" onClick={onAddRow} disabled={rows.length >= MAX_HOLDINGS}>
          + Add holding
        </button>
        <button type="button" onClick={onEqualWeight} disabled={rows.length === 0}>
          Equal weight
        </button>
        <button type="button" onClick={onNormalize} disabled={rows.length === 0}>
          Scale to 100%
        </button>
      </div>
      <button
        type="button"
        className="primary"
        onClick={onAnalyze}
        disabled={!canAnalyze}
        aria-describedby={blockers.length ? 'analyze-blockers' : undefined}
      >
        {label}
      </button>
      {blockers.length > 0 && touched && (
        <ul id="analyze-blockers" className="blockers">
          {blockers.map((b) => (
            <li key={b}>{b}</li>
          ))}
        </ul>
      )}
      {blockers.length > 0 && !touched && (
        <p id="analyze-blockers" className="hint">
          Enter tickers and weights, or load the example.
        </p>
      )}
    </section>
  );
}
