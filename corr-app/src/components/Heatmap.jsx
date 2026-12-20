import { useMemo, useState } from 'react';
import { interpolateLab, piecewise } from 'd3';
import { formatPct } from '../weights.js';

// Fixed diverging scale from -1 to +1: blue for negative, neutral gray at 0,
// red for positive. The scale never rescales to the data.
const STOPS = {
  light: ['#1757ac', '#efefef', '#b8292a'],
  dark: ['#519ced', '#383838', '#eb6263'],
};

function useScheme() {
  const mq = typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)');
  return mq && mq.matches ? 'dark' : 'light';
}

function textColor(r) {
  return Math.abs(r) >= 0.55 ? '#ffffff' : 'var(--text-primary)';
}

export default function Heatmap({ symbols, correlation, reason, block, selected, onSelect }) {
  const [threshold, setThreshold] = useState(0);
  const [hover, setHover] = useState(null);
  const [asTable, setAsTable] = useState(false);
  const scheme = useScheme();
  const color = useMemo(() => piecewise(interpolateLab, STOPS[scheme]), [scheme]);

  if (!correlation) {
    return (
      <section className="panel" aria-labelledby="heat-h">
        <h2 id="heat-h">Correlation</h2>
        <p className="hint">{reason}</p>
      </section>
    );
  }

  const n = symbols.length;
  const cell = n <= 8 ? 52 : n <= 14 ? 38 : 30;
  const longest = Math.max(...symbols.map((t) => t.length));
  const label = Math.max(48, Math.round(longest * 7.2) + 12);
  const size = label + n * cell;
  const width = size + Math.round(label * 0.72); // room for the last rotated column label
  const rc = Object.fromEntries(block.holdings.map((h) => [h.ticker, h]));
  const sel = selected ? symbols.indexOf(selected) : -1;

  const pairs = [];
  if (sel >= 0) {
    symbols.forEach((s, j) => {
      if (j !== sel) pairs.push({ s, r: correlation[sel][j] });
    });
    pairs.sort((a, b) => (b.r ?? -2) - (a.r ?? -2));
  }

  return (
    <section className="panel" aria-labelledby="heat-h">
      <div className="panel-head">
        <h2 id="heat-h">Correlation of daily returns</h2>
        <button type="button" className="link" onClick={() => setAsTable((v) => !v)}>
          {asTable ? 'Show heatmap' : 'Show as table'}
        </button>
      </div>
      <p className="hint">
        Same 252-session window as the risk figures. Correlation describes how returns moved together in the
        past; it is not itself a measure of risk. Select a ticker to see its pairs.
      </p>
      <div className="controls">
        <label>
          Fade pairs with |correlation| below <strong>{threshold.toFixed(2)}</strong>
          <input
            type="range"
            min="0"
            max="1"
            step="0.05"
            value={threshold}
            onChange={(e) => setThreshold(Number(e.target.value))}
          />
        </label>
        <span className="hint">Display only; calculations are unchanged.</span>
      </div>

      {asTable ? (
        <div className="scroll-x">
          <table className="corr-table">
            <thead>
              <tr>
                <th scope="col">
                  <span className="sr-only">Ticker</span>
                </th>
                {symbols.map((s) => (
                  <th scope="col" key={s} className="num">
                    {s}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {symbols.map((a, i) => (
                <tr key={a}>
                  <th scope="row">{a}</th>
                  {symbols.map((b, j) => (
                    <td key={b} className="num">
                      {correlation[i][j] === null ? 'n/a' : correlation[i][j].toFixed(2)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="heatmap-wrap">
          <svg
            width={width}
            height={size}
            viewBox={`0 0 ${width} ${size}`}
            role="img"
            aria-label="Correlation heatmap; use Show as table for exact values"
            onMouseLeave={() => setHover(null)}
          >
            {symbols.map((s, i) => (
              <g key={`l-${s}`}>
                <text
                  x={label - 6}
                  y={label + i * cell + cell / 2}
                  textAnchor="end"
                  dominantBaseline="middle"
                  className={`axis-label ${sel === i ? 'strong' : ''}`}
                  onClick={() => onSelect(sel === i ? null : s)}
                >
                  {s}
                </text>
                <text
                  transform={`translate(${label + i * cell + cell / 2}, ${label - 6}) rotate(-45)`}
                  className={`axis-label ${sel === i ? 'strong' : ''}`}
                  onClick={() => onSelect(sel === i ? null : s)}
                >
                  {s}
                </text>
              </g>
            ))}
            {correlation.map((row, i) =>
              row.map((r, j) => {
                const faded = r !== null && i !== j && Math.abs(r) < threshold;
                const dim = sel >= 0 && i !== sel && j !== sel;
                const x = label + j * cell;
                const y = label + i * cell;
                return (
                  <g
                    key={`${i}-${j}`}
                    onMouseEnter={() => setHover({ i, j, r, x, y })}
                    onClick={() => onSelect(sel === i ? null : symbols[i])}
                    className="cell"
                  >
                    <rect
                      x={x + 1}
                      y={y + 1}
                      width={cell - 2}
                      height={cell - 2}
                      rx={3}
                      fill={r === null ? 'var(--surface-2)' : color((r + 1) / 2)}
                      opacity={faded ? 0.15 : dim ? 0.35 : 1}
                    />
                    {cell >= 38 && r !== null && !faded && (
                      <text
                        x={x + cell / 2}
                        y={y + cell / 2}
                        textAnchor="middle"
                        dominantBaseline="central"
                        className="cell-value"
                        fill={dim ? 'var(--text-secondary)' : textColor(r)}
                      >
                        {r.toFixed(2)}
                      </text>
                    )}
                  </g>
                );
              }),
            )}
          </svg>
          <div className="scale" aria-hidden="true">
            <span>−1</span>
            <span
              className="scale-bar"
              style={{
                background: `linear-gradient(to right, ${STOPS[scheme][0]}, ${STOPS[scheme][1]}, ${STOPS[scheme][2]})`,
              }}
            />
            <span>+1</span>
          </div>
          {hover && (
            <div
              className="tooltip"
              role="status"
              style={{ left: Math.min(hover.x + cell, size - 40), top: hover.y + cell }}
            >
              <strong>
                {symbols[hover.i]} · {symbols[hover.j]}
              </strong>
              <div>
                Correlation{' '}
                {hover.r === null ? 'unavailable (zero variance)' : hover.r.toFixed(3)}
              </div>
            </div>
          )}
        </div>
      )}

      {sel >= 0 && (
        <div className="pair-detail" aria-live="polite">
          <h3>{selected}</h3>
          <p>
            Weight {formatPct(rc[selected].weight, 2)} · standalone volatility{' '}
            {formatPct(rc[selected].standalone_volatility)} · share of portfolio risk{' '}
            {formatPct(rc[selected].risk_contribution_fraction)}
          </p>
          <ul>
            {pairs.map((p) => (
              <li key={p.s}>
                <span className="swatch" style={{ background: p.r === null ? 'transparent' : color((p.r + 1) / 2) }} />
                {p.s}: {p.r === null ? 'n/a' : p.r.toFixed(2)}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
