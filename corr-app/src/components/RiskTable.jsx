import { formatPct, formatPp } from '../weights.js';

// Weight vs share of risk, side by side on one shared percent axis. Negative
// risk shares extend left of zero. Numbers are in the table, so the bars are
// a visual summary, never the only encoding.
function Bars({ weight, share, scale }) {
  const w = Math.max(0, weight) * scale;
  const s = share === null ? 0 : share * scale;
  return (
    <div className="bars" aria-hidden="true">
      <div className="bar-track">
        <div className="bar weight" style={{ left: '50%', width: `${w / 2}%` }} />
      </div>
      <div className="bar-track">
        {share !== null && (
          <div
            className={`bar risk ${s < 0 ? 'neg' : ''}`}
            style={s >= 0 ? { left: '50%', width: `${s / 2}%` } : { right: '50%', width: `${-s / 2}%` }}
          />
        )}
      </div>
    </div>
  );
}

export default function RiskTable({ block, selected, onSelect }) {
  const byTicker = Object.fromEntries(block.holdings.map((h) => [h.ticker, h]));
  const ordered = block.ranking_by_risk_contribution.map((t) => byTicker[t]);
  const maxVal = Math.max(
    ...block.holdings.map((h) => Math.max(h.weight, Math.abs(h.risk_contribution_fraction ?? 0))),
    1e-9,
  );
  const scale = 100 / maxVal;
  return (
    <section className="panel" aria-labelledby="risk-h">
      <h2 id="risk-h">Where the risk comes from</h2>
      <p className="hint">
        Ranked by contribution to portfolio volatility. A holding's share of risk can be larger or smaller
        than its share of capital; a negative contribution offsets risk under this historical estimate.
      </p>
      <div className="legend" aria-hidden="true">
        <span>
          <i className="swatch weight" /> Capital weight
        </span>
        <span>
          <i className="swatch risk" /> Share of risk
        </span>
      </div>
      <table className="risk-table">
        <thead>
          <tr>
            <th scope="col">Ticker</th>
            <th scope="col" className="num">
              Weight
            </th>
            <th scope="col" className="num">
              Standalone volatility
            </th>
            <th scope="col" className="num">
              Contribution to volatility
            </th>
            <th scope="col" className="num">
              Share of risk
            </th>
            <th scope="col" className="bars-col">
              <span className="sr-only">Weight versus share of risk</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {ordered.map((h) => (
            <tr
              key={h.ticker}
              className={selected === h.ticker ? 'selected' : ''}
              onClick={() => onSelect(selected === h.ticker ? null : h.ticker)}
            >
              <th scope="row">
                <button type="button" className="link" aria-pressed={selected === h.ticker}>
                  {h.ticker}
                </button>
              </th>
              <td className="num">{formatPct(h.weight, 2)}</td>
              <td className="num">{formatPct(h.standalone_volatility)}</td>
              <td className="num">{formatPp(h.risk_contribution)}</td>
              <td className={`num ${h.risk_contribution_fraction < 0 ? 'neg-text' : ''}`}>
                {formatPct(h.risk_contribution_fraction)}
              </td>
              <td className="bars-col">
                <Bars weight={h.weight} share={h.risk_contribution_fraction} scale={scale} />
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row">Total</th>
            <td className="num">100%</td>
            <td />
            <td className="num">{formatPp(block.volatility, 2, false)}</td>
            <td className="num">{block.contribution_fraction_unavailable_reason ? '–' : '100%'}</td>
            <td />
          </tr>
        </tfoot>
      </table>
      {block.contribution_fraction_unavailable_reason && (
        <p className="hint">{block.contribution_fraction_unavailable_reason}</p>
      )}
    </section>
  );
}
