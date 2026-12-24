import { formatPct } from '../weights.js';

// The validated forward estimate (milestone 3), kept visually and verbally
// separate from the historical figure: its own label, units and status.
function Forecast({ model, block }) {
  const fc = block.forecast;
  const scopeNotes = block.forecast_scope_notes ?? [];
  return (
    <div className="forecast" role="group" aria-labelledby="forecast-label">
      <div className="hero-label" id="forecast-label">
        {model.label} <span className={`status-tag ${model.status}`}>{model.status}</span>
      </div>
      {fc ? (
        <>
          <div className="forecast-value">{formatPct(fc.horizon_volatility)}</div>
          <div className="forecast-sub">
            {model.annualized_label}: {formatPct(fc.annualized_volatility)}
          </div>
          <div className="hero-note">{model.note}</div>
        </>
      ) : (
        <p className="hint">{block.forecast_unavailable_reason}</p>
      )}
      {scopeNotes.length > 0 && (
        <div className="scope-notes">
          <span>Outside what the benchmark tested:</span>
          <ul>
            {scopeNotes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

export default function Summary({ result, stale, headingRef }) {
  const { model, data, baseline, warnings } = result;
  const top = baseline.holdings.find((h) => h.ticker === baseline.largest_positive_contributor);
  return (
    <section className="panel summary" aria-labelledby="summary-h">
      {data.demo && (
        <p className="banner demo" role="note">
          Demo data: synthetic prices, not market data.
        </p>
      )}
      {stale && (
        <p className="banner stale" role="status">
          The portfolio has changed since this analysis. Run it again to update these results.
        </p>
      )}
      <h2 id="summary-h" className="sr-only results-anchor" ref={headingRef} tabIndex={-1}>
        Portfolio summary
      </h2>
      <div className="hero">
        <div className="hero-figures">
          <div>
            <div className="hero-label">{model.label}</div>
            <div className="hero-value">{formatPct(baseline.volatility)}</div>
            <div className="hero-note">{model.note}</div>
          </div>
          {result.forecast_model && (
            <Forecast model={result.forecast_model} block={baseline} />
          )}
        </div>
        <dl className="facts">
          <div>
            <dt>Largest risk contributor</dt>
            <dd>
              {top ? (
                <>
                  <strong>{top.ticker}</strong>: {formatPct(top.risk_contribution_fraction)} of risk on{' '}
                  {formatPct(top.weight)} of capital
                </>
              ) : (
                '–'
              )}
            </dd>
          </div>
          <div>
            <dt>Data through</dt>
            <dd>{data.last_completed_session}</dd>
          </div>
          <div>
            <dt>Returns used</dt>
            <dd>
              {data.observations} of {data.scheduled_returns} sessions ({data.first_return_date} to{' '}
              {data.last_return_date})
              {data.dropped_dates.length > 0 &&
                `; ${data.dropped_dates.length} dropped for missing prices`}
            </dd>
          </div>
          {!data.demo && (
            <div>
              <dt>Source</dt>
              <dd>{data.label}</dd>
            </div>
          )}
        </dl>
      </div>
      {warnings.length > 0 && (
        <ul className="warnings">
          {warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      )}
    </section>
  );
}
