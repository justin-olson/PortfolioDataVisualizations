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
}) {
  const values = rows.map((r) => parsePct(r.weight));
  const problems = weightProblems(values);
  const total = totalPct(values.map((v) => (Number.isFinite(v) ? v : 0)));
  const tickers = rows.map((r) => r.ticker.trim().toUpperCase());
  const duplicates = new Set(tickers.filter((t, i) => t && tickers.indexOf(t) !== i));
  const emptyTicker = tickers.some((t) => !t);
  const validTotal = totalIsValid(values);
  const canAnalyze = rows.length > 0 && !emptyTicker && duplicates.size === 0 && validTotal && !busy;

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
                    placeholder="0"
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
            <td className={`num total ${validTotal ? 'ok' : 'bad'}`} aria-live="polite">
              {total.toFixed(2)}%{!validTotal && rows.length > 0 && ' (must be 100%)'}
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
      <button type="button" className="primary" onClick={onAnalyze} disabled={!canAnalyze}>
        {busy ? 'Analyzing…' : 'Analyze risk'}
      </button>
    </section>
  );
}
