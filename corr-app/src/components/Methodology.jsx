export default function Methodology({ result }) {
  const { model, data } = result;
  return (
    <section className="panel methodology" aria-labelledby="method-h">
      <details>
        <summary>
          <h2 id="method-h">How these numbers are calculated</h2>
          <span className={`status-tag ${model.status}`}>{model.status}</span>
        </summary>
        <dl>
          <dt>What it measures</dt>
          <dd>
            {model.label}. {model.note} It describes how much a constant-weight version of this portfolio would
            have fluctuated, not account performance.
          </dd>
          <dt>Estimator</dt>
          <dd>
            {model.estimator}; variance annualized ×{model.annualization_factor}. Risk contributions are signed
            and add up to the portfolio volatility.
          </dd>
          <dt>Data</dt>
          <dd>
            {data.label} Prices: {data.adjustment}. Window {data.first_return_date} to {data.last_return_date},{' '}
            {data.observations}/{data.scheduled_returns} returns, as of {new Date(data.as_of).toLocaleString()}.
            {data.retrieved_at && ` Prices retrieved ${new Date(data.retrieved_at).toLocaleString()}.`} Calendar{' '}
            {data.calendar}; model {model.id} v{model.version}.
          </dd>
          <dt>Limitations</dt>
          <dd>
            <ul>
              {model.limitations.map((l) => (
                <li key={l}>{l}</li>
              ))}
            </ul>
          </dd>
        </dl>
        <p className="hint">This tool does not give buy, sell or allocation advice.</p>
      </details>
    </section>
  );
}
