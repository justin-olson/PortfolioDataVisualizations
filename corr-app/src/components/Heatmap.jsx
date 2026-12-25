import { useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { color as d3color, interpolateLab, piecewise } from 'd3';
import { formatPct } from '../weights.js';
import { useOverflowCue } from '../useOverflowCue.js';

// Fixed diverging scale from -1 to +1: blue for negative, neutral gray at 0,
// red for positive. The scale never rescales to the data.
export const STOPS = {
  light: ['#1757ac', '#efefef', '#b8292a'],
  dark: ['#519ced', '#383838', '#eb6263'],
};
const INK = { light: '#191919', dark: '#efefef' };

const darkQuery = '(prefers-color-scheme: dark)';
function subscribe(cb) {
  const mq = window.matchMedia?.(darkQuery);
  mq?.addEventListener?.('change', cb);
  return () => mq?.removeEventListener?.('change', cb);
}
function useScheme() {
  return useSyncExternalStore(
    subscribe,
    () => (window.matchMedia?.(darkQuery)?.matches ? 'dark' : 'light'),
    () => 'light',
  );
}

function luminance(hex) {
  const c = d3color(hex).rgb();
  const ch = [c.r, c.g, c.b].map((v) => {
    const x = v / 255;
    return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
}
const contrast = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);

// Pick white or the theme's ink, whichever contrasts more with the fill. In the mid-tones neither
// reaches 4.5:1 (the audit measured 4.46:1 on one cell), so fall back to pure black or white.
export function inkFor(fill, scheme) {
  const l = luminance(fill);
  const cWhite = contrast(l, 1);
  const cInk = contrast(l, luminance(INK[scheme]));
  const best = cWhite >= cInk ? ['#ffffff', cWhite] : [INK[scheme], cInk];
  if (best[1] >= 4.5) return best[0];
  return cWhite >= contrast(l, 0) ? '#ffffff' : '#000000';
}

const fmtR = (r) => (r === null ? 'n/a' : r.toFixed(2).replace('-', '\u2212'));

export default function Heatmap({ symbols, correlation, reason, block, selected, onSelect }) {
  const [threshold, setThreshold] = useState(0);
  const [tip, setTip] = useState(null);
  const [focusCell, setFocusCell] = useState([0, 0]);
  const [asTable, setAsTable] = useState(false);
  const cellRefs = useRef({});
  const scrollCue = useOverflowCue();
  const scheme = useScheme();
  const color = useMemo(() => piecewise(interpolateLab, STOPS[scheme]), [scheme]);

  // Same order as the risk table (largest contributor first), so related
  // rows line up between the two views.
  const order = useMemo(() => {
    const idx = Object.fromEntries(symbols.map((s, i) => [s, i]));
    return block.ranking_by_risk_contribution.map((s) => idx[s]);
  }, [symbols, block]);

  if (!correlation) {
    return (
      <section className="panel" aria-labelledby="heat-h">
        <h2 id="heat-h">Correlation</h2>
        <p className="hint">{reason}</p>
      </section>
    );
  }

  const syms = order.map((i) => symbols[i]);
  const corr = order.map((i) => order.map((j) => correlation[i][j]));
  const n = syms.length;
  const cell = n <= 8 ? 52 : n <= 14 ? 38 : 30;
  const longest = Math.max(...syms.map((t) => t.length));
  const label = Math.max(48, Math.round(longest * 7.2) + 12);
  const size = label + n * cell;
  const width = size + Math.round(label * 0.72); // room for the last rotated column label
  const rc = Object.fromEntries(block.holdings.map((h) => [h.ticker, h]));
  const sel = selected ? syms.indexOf(selected) : -1;

  const pairs = [];
  if (sel >= 0) {
    syms.forEach((s, j) => {
      if (j !== sel) pairs.push({ s, r: corr[sel][j] });
    });
    pairs.sort((a, b) => (b.r ?? -2) - (a.r ?? -2));
  }

  const toggle = (s) => onSelect(selected === s ? null : s);

  function moveFocus(i, j) {
    const ni = Math.max(0, Math.min(n - 1, i));
    const nj = Math.max(0, Math.min(n - 1, j));
    setFocusCell([ni, nj]);
    cellRefs.current[`${ni}-${nj}`]?.focus();
  }

  function onCellKey(e, i, j) {
    const moves = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
    if (moves[e.key]) {
      e.preventDefault();
      moveFocus(i + moves[e.key][0], j + moves[e.key][1]);
    } else if (e.key === 'Home') {
      e.preventDefault();
      moveFocus(i, 0);
    } else if (e.key === 'End') {
      e.preventDefault();
      moveFocus(i, n - 1);
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      toggle(syms[i]);
    }
  }

  return (
    <section
      className="panel"
      aria-labelledby="heat-h"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && selected) onSelect(null);
      }}
    >
      <div className="panel-head">
        <h2 id="heat-h">Correlation of daily returns</h2>
        <button type="button" className="link" onClick={() => setAsTable((v) => !v)}>
          {asTable ? 'Show heatmap' : 'Show as table'}
        </button>
      </div>
      <p className="hint">
        Same 252-session window as the risk figures, ordered by risk contribution. Correlation describes how returns
        moved together in the past; it is not itself a measure of risk. Select a ticker to see its pairs; arrow keys
        move between cells.
      </p>

      {asTable ? (
        <div className="scroll-x">
          <table className="corr-table">
            <thead>
              <tr>
                <th scope="col">
                  <span className="sr-only">Ticker</span>
                </th>
                {syms.map((s) => (
                  <th scope="col" key={s} className="num">
                    {s}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {syms.map((a, i) => (
                <tr key={a}>
                  <th scope="row">{a}</th>
                  {syms.map((b, j) => (
                    <td key={b} className="num">
                      {fmtR(corr[i][j])}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <>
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
          <div className={`scroll-cue ${scrollCue.overflow && !scrollCue.atEnd ? 'more' : ''}`}>
          <div className="heatmap-wrap" ref={scrollCue.ref}>
            <svg
              width={width}
              height={size}
              viewBox={`0 0 ${width} ${size}`}
              role="grid"
              aria-label="Correlation heatmap"
              onMouseLeave={() => setTip(null)}
            >
              <g role="row">
                {syms.map((s, i) => (
                  <g key={`l-${s}`} role="columnheader" aria-label={s}>
                    <text
                      transform={`translate(${label + i * cell + cell / 2}, ${label - 6}) rotate(-45)`}
                      className={`axis-label ${sel === i ? 'strong' : ''}`}
                      onClick={() => toggle(s)}
                    >
                      {s}
                    </text>
                  </g>
                ))}
              </g>
              {corr.map((row, i) => (
                <g key={`row-${i}`} role="row">
                  <g role="rowheader">
                    <g
                      className="axis-button"
                      role="button"
                      tabIndex={0}
                      aria-pressed={sel === i}
                      aria-label={`Select ${syms[i]}`}
                      onClick={() => toggle(syms[i])}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          toggle(syms[i]);
                        }
                      }}
                    >
                      <text
                        x={label - 6}
                        y={label + i * cell + cell / 2}
                        textAnchor="end"
                        dominantBaseline="middle"
                        className={`axis-label ${sel === i ? 'strong' : ''}`}
                      >
                        {syms[i]}
                      </text>
                    </g>
                  </g>
                  {row.map((r, j) => {
                    const diag = i === j;
                    const faded = r !== null && !diag && Math.abs(r) < threshold;
                    const dim = sel >= 0 && i !== sel && j !== sel;
                    const x = label + j * cell;
                    const y = label + i * cell;
                    const fill = diag || r === null ? null : color((r + 1) / 2);
                    const ink = fill ? inkFor(fill, scheme) : 'var(--text-secondary)';
                    const isFocus = focusCell[0] === i && focusCell[1] === j;
                    const pinned = tip && tip.i === i && tip.j === j;
                    const show = () => setTip({ i, j, r, x, y });
                    return (
                      <g
                        key={`${i}-${j}`}
                        ref={(el) => {
                          cellRefs.current[`${i}-${j}`] = el;
                        }}
                        role="gridcell"
                        tabIndex={isFocus ? 0 : -1}
                        aria-label={`${syms[i]} and ${syms[j]}: correlation ${fmtR(r)}`}
                        aria-selected={sel === i}
                        className={`cell ${pinned ? 'pinned' : ''}`}
                        onMouseEnter={show}
                        onFocus={() => {
                          setFocusCell([i, j]);
                          show();
                        }}
                        onClick={() => {
                          setFocusCell([i, j]);
                          show();
                          if (selected !== syms[i]) onSelect(syms[i]);
                        }}
                        onKeyDown={(e) => onCellKey(e, i, j)}
                      >
                        <rect
                          x={x + 1}
                          y={y + 1}
                          width={cell - 2}
                          height={cell - 2}
                          rx={3}
                          fill={fill || 'var(--surface-2)'}
                          opacity={faded ? 0.15 : dim ? 0.35 : 1}
                        />
                        {cell >= 38 && r !== null && (
                          <text
                            x={x + cell / 2}
                            y={y + cell / 2}
                            textAnchor="middle"
                            dominantBaseline="central"
                            className="cell-value"
                            fill={faded || dim ? 'var(--text-secondary)' : ink}
                            opacity={faded ? 0.6 : 1}
                          >
                            {fmtR(r)}
                          </text>
                        )}
                      </g>
                    );
                  })}
                </g>
              ))}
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
              <span className="scale-zero">gray midpoint = 0</span>
            </div>
            {tip && (
              <div className="tooltip" style={{ left: Math.min(tip.x + cell, size - 40), top: tip.y + cell }}>
                <strong>
                  {syms[tip.i]} · {syms[tip.j]}
                </strong>
                <div>
                  Correlation {tip.r === null ? 'unavailable (zero variance)' : tip.r.toFixed(3).replace('-', '\u2212')}
                </div>
              </div>
            )}
          </div>
          </div>
          {scrollCue.overflow && (
            <p
              className={`hint scroll-note ${scrollCue.atEnd ? 'done' : ''}`}
              aria-hidden={scrollCue.atEnd ? 'true' : undefined}
            >
              Scroll sideways to see all {n} holdings.
            </p>
          )}
        </>
      )}

      <div aria-live="polite">
        {sel >= 0 && (
          <div className="pair-detail">
            <div className="pair-head">
              <h3>{selected}</h3>
              <button type="button" className="link" onClick={() => onSelect(null)}>
                Clear selection
              </button>
            </div>
            <p>
              Weight {formatPct(rc[selected].weight, 2)} · standalone volatility{' '}
              {formatPct(rc[selected].standalone_volatility)} · share of portfolio risk{' '}
              {formatPct(rc[selected].risk_contribution_fraction)}
            </p>
            <ul>
              {pairs.map((p) => (
                <li key={p.s}>
                  <span
                    className="swatch"
                    style={{ background: p.r === null ? 'transparent' : color((p.r + 1) / 2) }}
                  />
                  {p.s}: {fmtR(p.r)}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </section>
  );
}
