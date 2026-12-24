import { formatPct, formatPp } from '../weights.js';

// Weight vs share of risk on one shared percent axis. The zero line sits at
// `zero` (a fraction of the track); space left of it exists only when some
// holding has a negative risk share. Numbers are in the table, so the bars
// are a visual summary, never the only encoding.
function Bars({ weight, share, pos, zero }) {
  const w = Math.max(0, weight) * pos;
  const s = share === null ? 0 : share * pos;
  const z = `${zero * 100}%`;
  return (
    <div className="bars" aria-hidden="true">
      <div className="bar-track" style={{ '--zero': z }}>
        <div className="bar weight" style={{ left: z, width: `${w}%` }} />
      </div>
      <div className="bar-track" style={{ '--zero': z }}>
        {share !== null && s >= 0 && <div className="bar risk" style={{ left: z, width: `${s}%` }} />}
        {share !== null && s < 0 && (
          <div
            className="bar risk neg"
            style={{ right: `${(1 - zero) * 100}%`, width: `min(max(${-s}%, 3px), ${zero * 100}%)` }}
          />
        )}
      </div>
    </div>
  );
}

export default function RiskTable({ block, selected, onSelect }) {
  const byTicker = Object.fromEntries(block.holdings.map((h) => [h.ticker, h]));
  const ordered = block.ranking_by_risk_contribution.map((t) => byTicker[t]);
  const posMax = Math.max(
    ...block.holdings.map((h) => Math.max(h.weight, h.risk_contribution_fraction ?? 0)),
    1e-9,
  );
  const negMax = Math.max(0, ...block.holdings.map((h) => -(h.risk_contribution_fraction ?? 0)));
  const zero = negMax > 0 ? Math.min(0.4, Math.max(0.08, negMax / (negMax + posMax))) : 0;
  const pos = ((1 - zero) * 100) / posMax; // percent of track per unit of positive value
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
      <div className="scroll-x">
      <table className="risk-table stack-table stack-risk">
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
              Contribution to volatility (pp)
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
              <td className="num c-weight" data-label="Weight">
                {formatPct(h.weight, 2)}
              </td>
              <td className="num c-vol" data-label="Standalone volatility">
                {formatPct(h.standalone_volatility)}
              </td>
              <td className="num c-contrib" data-label="Contribution to volatility (pp)">
                {formatPp(h.risk_contribution)}
              </td>
              <td
                className={`num c-share ${h.risk_contribution_fraction < 0 ? 'neg-text' : ''}`}
                data-label="Share of risk"
              >
                {formatPct(h.risk_contribution_fraction)}
              </td>
              <td className="bars-col c-bars">
                <Bars weight={h.weight} share={h.risk_contribution_fraction} pos={pos} zero={zero} />
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row">Total</th>
            <td className="num c-weight" data-label="Weight">
              100%
            </td>
            <td className="c-vol" />
            <td className="num c-contrib" data-label="Contribution to volatility (pp)">
              = {formatPct(block.volatility, 2)} volatility
            </td>
            <td className="num c-share" data-label="Share of risk">
              {block.contribution_fraction_unavailable_reason ? '–' : '100%'}
            </td>
            <td className="c-bars" />
          </tr>
        </tfoot>
      </table>
      </div>
      {block.contribution_fraction_unavailable_reason && (
        <p className="hint">{block.contribution_fraction_unavailable_reason}</p>
      )}
    </section>
  );
}
