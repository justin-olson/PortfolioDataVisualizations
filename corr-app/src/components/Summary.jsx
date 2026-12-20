import { formatPct } from '../weights.js';

export default function Summary({ result, stale }) {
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
      <h2 id="summary-h" className="sr-only">
        Portfolio summary
      </h2>
      <div className="hero">
        <div>
          <div className="hero-label">{model.label}</div>
          <div className="hero-value">{formatPct(baseline.volatility)}</div>
          <div className="hero-note">{model.note}</div>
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
