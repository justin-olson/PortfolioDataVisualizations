import { useEffect, useMemo, useRef, useState } from 'react';
import { forceCollide, forceSimulation, forceX, forceY, packEnclose } from 'd3';
import { buildRiskNetwork, CUT_CORRELATION, CUT_DISTANCE } from '../network.js';
import { formatPct, formatPp } from '../weights.js';

// Risk-group map: the original D3 force network (drag to move a holding,
// select one to see its links), now fed by the analyze response.
//   node area   = |risk contribution| (filled adds risk, hollow offsets it)
//   enclosure   = a group from average-linkage clustering on correlation
//   links       = signed correlation at or above a display threshold
// Positions are arranged for readability only; distance is not a measure.

const MIN_R = 3; // so a near-zero contributor stays visible and selectable
const fmtR = (r) => r.toFixed(2).replace('-', '\u2212');

function useWidth(ref) {
  const [w, setW] = useState(640);
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const measure = () => setW(Math.max(280, Math.floor(el.clientWidth)));
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return w;
}

const LABEL_H = 22; // room above each group for its label
const GAP = 18;
const labelWidth = (text, px = 6.6) => text.length * px;

export function groupTitle(g) {
  return `${g.label} · ${formatPct(g.share ?? null, 0)} of risk · ${formatPct(g.weight, 0)} of capital`;
}

// Each group (and the set of ungrouped holdings) is laid out on its own with
// a short, deterministic force run, then the groups are placed in rows,
// largest share of risk first. Circle radius uses one scale for the whole
// chart, so area is comparable across groups. A holding's footprint includes
// its label, so labels of small circles do not collide.
export function layout(net, width) {
  const byId = Object.fromEntries(net.nodes.map((n) => [n.id, n]));
  const sumShare = (ids) =>
    ids.some((id) => byId[id].share === null) ? null : ids.reduce((a, id) => a + byId[id].share, 0);
  const maxAbs = Math.max(...net.nodes.map((n) => Math.abs(n.contribution)), 1e-12);
  const rMax = Math.max(22, Math.min(46, width / 11));
  const radius = (id) => Math.max(MIN_R, rMax * Math.sqrt(Math.abs(byId[id].contribution) / maxAbs));

  const cells = [
    ...net.groups.map((g) => ({ id: g.id, group: g, title: groupTitle(g), members: g.members })),
    ...(net.ungrouped.length ? [{ id: 'none', group: null, title: `Not in a group · ${formatPct(sumShare(net.ungrouped), 0)} of risk`, members: net.ungrouped }] : []),
  ].map((cell) => {
    const nodes = cell.members.map((id) => {
      const r = radius(id);
      const inside = r >= 17 && labelWidth(id, 6.6) < r * 2 - 4;
      const foot = inside ? r + 2 : Math.max(r + 15, labelWidth(id, 6.2) / 2 + 3);
      return { id, r, inside, foot };
    });
    const sim = forceSimulation(nodes)
      .force('x', forceX(0).strength(0.08))
      .force('y', forceY(0).strength(0.08))
      .force('collide', forceCollide((d) => d.foot).strength(1).iterations(3))
      .stop();
    sim.tick(300);
    const enc = packEnclose(nodes.map((d) => ({ x: d.x, y: d.y, r: d.foot })));
    const R = enc.r + 6;
    for (const d of nodes) {
      d.dx = d.x - enc.x;
      d.dy = d.y - enc.y;
    }
    const w = Math.min(width, Math.max(2 * R, labelWidth(cell.title, 6.8) + 8));
    return { ...cell, nodes, R, w, h: LABEL_H + 2 * R };
  });

  // Flow the cells into centered rows.
  const rows = [];
  let row = [];
  let used = 0;
  for (const c of cells) {
    if (row.length && used + GAP + c.w > width) {
      rows.push(row);
      row = [];
      used = 0;
    }
    used += (row.length ? GAP : 0) + c.w;
    row.push(c);
  }
  if (row.length) rows.push(row);

  const nodes = [];
  let y = 0;
  for (const rw of rows) {
    const total = rw.reduce((a, c) => a + c.w, 0) + GAP * (rw.length - 1);
    let x = Math.max(0, (width - total) / 2);
    const rh = Math.max(...rw.map((c) => c.h));
    for (const c of rw) {
      c.cx = x + c.w / 2;
      c.cy = y + LABEL_H + c.R;
      for (const d of c.nodes) {
        const hx = c.cx + d.dx;
        const hy = c.cy + d.dy;
        nodes.push({ id: d.id, r: d.r, inside: d.inside, foot: d.foot, x: hx, y: hy, homeX: hx, homeY: hy });
      }
      x += c.w + GAP;
    }
    y += rh + GAP;
  }
  return { nodes, cells, height: Math.max(120, y - GAP + 4) };
}

export default function RiskNetwork({ symbols, correlation, reason, block, selected, onSelect }) {
  const [threshold, setThreshold] = useState(CUT_CORRELATION);
  const [hover, setHover] = useState(null);
  const [, setTick] = useState(0);
  const wrapRef = useRef(null);
  const svgRef = useRef(null);
  const simRef = useRef(null);
  const dragRef = useRef(null);
  const width = useWidth(wrapRef);

  const net = useMemo(
    () => buildRiskNetwork({ symbols, correlation, block, threshold }),
    [symbols, correlation, block, threshold],
  );
  // Layout depends on groups and sizes only, never on the link threshold.
  const layoutKey = JSON.stringify([
    net.groups.map((g) => g.members),
    net.ungrouped,
    net.nodes.map((n) => n.contribution),
    width,
  ]);
  const { nodes, cells, height } = useMemo(() => layout(net, width), // eslint-disable-line react-hooks/exhaustive-deps
    [layoutKey]);

  useEffect(() => {
    const sim = forceSimulation(nodes)
      .force('x', forceX((d) => d.homeX).strength(0.12))
      .force('y', forceY((d) => d.homeY).strength(0.12))
      .force('collide', forceCollide((d) => d.foot))
      .alpha(0)
      .stop()
      .on('tick', () => {
        for (const d of nodes) {
          d.x = Math.max(d.r, Math.min(width - d.r, d.x));
          d.y = Math.max(d.r, Math.min(height - d.r, d.y));
        }
        setTick((t) => t + 1);
      });
    simRef.current = sim;
    return () => sim.stop();
  }, [nodes, width, height]);

  if (!correlation || symbols.length < 2) {
    return (
      <section className="panel" aria-labelledby="net-h">
        <h2 id="net-h">Correlated groups</h2>
        <p className="hint">
          {symbols.length < 2 ? 'A one-holding portfolio has no pairs, so there are no groups to show.' : reason}
        </p>
      </section>
    );
  }

  const pos = Object.fromEntries(nodes.map((n) => [n.id, n]));
  const info = Object.fromEntries(net.nodes.map((n) => [n.id, n]));
  const groupOf = Object.fromEntries(net.groups.flatMap((g) => g.members.map((m) => [m, g])));
  const toggle = (s) => onSelect(selected === s ? null : s);
  const sel = selected && pos[selected] ? selected : null;
  const shownLinks = net.links.filter((l) => l.shown);
  const linksToSel = sel ? net.links.filter((l) => l.source === sel || l.target === sel) : [];
  const rTo = {};
  if (sel) {
    const i = symbols.indexOf(sel);
    symbols.forEach((s2, j) => {
      if (j !== i) rTo[s2] = correlation[i][j];
    });
  }
  const pinned = nodes.some((n) => n.fx != null);

  const enclosures = cells.map((cell) => {
    const c = packEnclose(cell.members.map((m) => ({ x: pos[m].x, y: pos[m].y, r: pos[m].foot })));
    return { cell, g: cell.group, x: c.x, y: c.y, r: c.r + 6 };
  });

  function svgPoint(e) {
    const rect = svgRef.current.getBoundingClientRect();
    return [((e.clientX - rect.left) * width) / rect.width, ((e.clientY - rect.top) * height) / rect.height];
  }

  function onPointerDown(e, id) {
    if (e.button !== 0) return;
    const [x, y] = svgPoint(e);
    dragRef.current = { id, moved: false, x0: x, y0: y };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  }

  function onPointerMove(e) {
    const d = dragRef.current;
    if (!d) return;
    const [x, y] = svgPoint(e);
    if (!d.moved && Math.hypot(x - d.x0, y - d.y0) < 4) return;
    d.moved = true;
    const n = pos[d.id];
    n.fx = Math.max(n.r, Math.min(width - n.r, x));
    n.fy = Math.max(n.r, Math.min(height - n.r, y));
    simRef.current?.alpha(0.3).restart();
  }

  function onPointerUp(id) {
    const d = dragRef.current;
    dragRef.current = null;
    if (d && !d.moved) toggle(id); // a click selects; a drag pins the holding where dropped
  }

  function resetLayout() {
    for (const n of nodes) {
      n.fx = null;
      n.fy = null;
    }
    simRef.current?.alpha(0.6).restart();
  }

  const tipId = hover || null;
  const tip = tipId ? info[tipId] : null;

  return (
    <section
      className="panel"
      aria-labelledby="net-h"
      onKeyDown={(e) => {
        if (e.key === 'Escape' && selected) onSelect(null);
      }}
    >
      <div className="panel-head">
        <h2 id="net-h">Correlated groups and their risk</h2>
        {pinned && (
          <button type="button" className="link" onClick={resetLayout}>
            Reset layout
          </button>
        )}
      </div>
      <p className="hint">
        Holdings whose returns moved together are enclosed in a group, labeled with the group's combined share of
        risk and of capital. Circle area is each holding's contribution to volatility. Select a holding to see its
        correlation with every other holding; drag to move it.
      </p>

      <div className="controls">
        <label>
          Show links with |correlation| at least <strong>{threshold.toFixed(2)}</strong>
          <input
            type="range"
            min="0"
            max="1"
            step="0.05"
            value={threshold}
            onChange={(e) => setThreshold(Number(e.target.value))}
          />
        </label>
        <span className="hint">Display only; groups and totals are unchanged.</span>
      </div>

      <div className="network-wrap" ref={wrapRef}>
        <svg
          ref={svgRef}
          className="network"
          width={width}
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          role="group"
          aria-label="Network of holdings grouped by correlation"
          onPointerMove={onPointerMove}
          onPointerLeave={() => setHover(null)}
        >
          {enclosures.filter(({ g }) => g).map(({ g, x, y, r }) => (
            <circle
              key={g.id}
              className={`group-ring ${sel && groupOf[sel]?.id === g.id ? 'active' : ''}`}
              cx={x}
              cy={y}
              r={r}
            />
          ))}
          <g className="links">
            {shownLinks.map((l) => {
              const a = pos[l.source];
              const b = pos[l.target];
              const touches = sel && (l.source === sel || l.target === sel);
              const dim = sel && !touches;
              return (
                <line
                  key={`${l.source}|${l.target}`}
                  className={`link-line ${l.r < 0 ? 'neg' : 'pos'} ${touches ? 'hot' : ''} ${dim ? 'dim' : ''}`}
                  x1={a.x}
                  y1={a.y}
                  x2={b.x}
                  y2={b.y}
                  strokeWidth={0.75 + 3 * Math.abs(l.r) ** 2}
                />
              );
            })}
          </g>
          {nodes.map((n) => {
            const d = info[n.id];
            const { inside } = n;
            const twoLine = Boolean(sel && sel !== n.id && inside && n.r >= 24);
            const dim = sel && sel !== n.id && !linksToSel.some((l) => l.shown && (l.source === n.id || l.target === n.id));
            const g = groupOf[n.id];
            return (
              <g
                key={n.id}
                className={`net-node ${d.negative ? 'neg' : ''} ${sel === n.id ? 'selected' : ''} ${dim ? 'dim' : ''}`}
                transform={`translate(${n.x},${n.y})`}
                role="button"
                tabIndex={0}
                aria-pressed={sel === n.id}
                aria-label={`${n.id}${g ? `, ${g.label}` : ', not in a group'}: ${formatPct(d.share)} of risk, ${formatPct(d.weight)} of capital${d.negative ? ', offsets risk' : ''}`}
                onPointerDown={(e) => onPointerDown(e, n.id)}
                onPointerUp={() => onPointerUp(n.id)}
                onPointerEnter={() => setHover(n.id)}
                onPointerLeave={() => setHover((h) => (h === n.id ? null : h))}
                onFocus={() => setHover(n.id)}
                onBlur={() => setHover((h) => (h === n.id ? null : h))}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    toggle(n.id);
                  }
                }}
              >
                <circle className="hit" r={Math.max(n.r, 12)} />
                <circle className="mark" r={n.r} />
                <text
                  className={`node-label ${inside ? 'inside' : ''}`}
                  y={twoLine ? -7 : inside ? 0 : n.r + 11}
                  textAnchor="middle"
                  dominantBaseline={inside ? 'central' : 'auto'}
                >
                  {n.id}
                </text>
                {sel && sel !== n.id && rTo[n.id] !== undefined && (
                  <text
                    className={`link-value ${twoLine ? 'inside' : ''}`}
                    y={twoLine ? 8 : inside ? n.r + 11 : n.r + 23}
                    textAnchor="middle"
                    dominantBaseline={twoLine ? 'central' : 'auto'}
                  >
                    {rTo[n.id] === null ? 'n/a' : fmtR(rTo[n.id])}
                  </text>
                )}
              </g>
            );
          })}
          {enclosures.map(({ cell, g, x, y, r }) => {
            const half = labelWidth(cell.title, 6.8) / 2;
            return (
              <text
                key={`label-${cell.id}`}
                className={`group-label ${g ? '' : 'none'}`}
                x={Math.max(half, Math.min(width - half, x))}
                y={Math.max(14, y - r - 6)}
                textAnchor="middle"
              >
                {cell.title}
              </text>
            );
          })}
        </svg>
        {tip && pos[tipId] && (
          <div
            className="tooltip"
            style={{
              left: Math.min(pos[tipId].x + pos[tipId].r + 8, width - 200),
              top: Math.max(0, pos[tipId].y - 20),
            }}
          >
            <strong>{tipId}</strong>
            {groupOf[tipId] ? ` · ${groupOf[tipId].label}` : ' · not in a group'}
            <div>
              {formatPct(tip.share)} of risk ({formatPp(tip.contribution)}) · {formatPct(tip.weight, 2)} of capital
            </div>
            <div>Standalone volatility {formatPct(tip.standalone)}</div>
          </div>
        )}
      </div>

      <div className="legend net-legend" aria-hidden="true">
        <span>
          <svg width="14" height="14" className="network">
            <g className="net-node">
              <circle className="mark" cx="7" cy="7" r="6" />
            </g>
          </svg>{' '}
          Adds risk (area = contribution)
        </span>
        <span>
          <svg width="14" height="14" className="network">
            <g className="net-node neg">
              <circle className="mark" cx="7" cy="7" r="5.5" />
            </g>
          </svg>{' '}
          Offsets risk (negative contribution)
        </span>
        <span>
          <svg width="22" height="10" className="network">
            <line className="link-line pos" x1="1" y1="5" x2="21" y2="5" strokeWidth="2" />
          </svg>{' '}
          Positive correlation
        </span>
        <span>
          <svg width="22" height="10" className="network">
            <line className="link-line neg" x1="1" y1="5" x2="21" y2="5" strokeWidth="2" />
          </svg>{' '}
          Negative correlation
        </span>
      </div>
      <p className="hint">
        Positions are arranged for readability; distance between circles is not a measure of correlation. Exact pair
        values are in the correlation heatmap below.
      </p>

      <div className="scroll-x">
        <table className="risk-table group-table">
          <caption className="sr-only">Groups of correlated holdings and their combined risk</caption>
          <thead>
            <tr>
              <th scope="col">Group</th>
              <th scope="col">Holdings</th>
              <th scope="col" className="num">
                Capital
              </th>
              <th scope="col" className="num">
                Share of risk
              </th>
              <th scope="col" className="num">
                Avg. correlation within
              </th>
            </tr>
          </thead>
          <tbody>
            {net.groups.map((g) => (
              <tr key={g.id} className={sel && groupOf[sel]?.id === g.id ? 'selected' : ''}>
                <th scope="row">{g.label}</th>
                <td>
                  {g.members.map((m, i) => (
                    <span key={m}>
                      {i > 0 && ', '}
                      <button type="button" className="link" aria-pressed={sel === m} onClick={() => toggle(m)}>
                        {m}
                      </button>
                    </span>
                  ))}
                </td>
                <td className="num">{formatPct(g.weight, 1)}</td>
                <td className={`num ${g.contribution < 0 ? 'neg-text' : ''}`}>
                  {g.share === null ? formatPp(g.contribution) : formatPct(g.share)}
                </td>
                <td className="num">{fmtR(g.meanCorrelation)}</td>
              </tr>
            ))}
            {net.ungrouped.length > 0 && (
              <tr>
                <th scope="row">Not in a group</th>
                <td>
                  {net.ungrouped.map((m, i) => (
                    <span key={m}>
                      {i > 0 && ', '}
                      <button type="button" className="link" aria-pressed={sel === m} onClick={() => toggle(m)}>
                        {m}
                      </button>
                    </span>
                  ))}
                </td>
                <td className="num">{formatPct(net.ungrouped.reduce((a, m) => a + info[m].weight, 0), 1)}</td>
                <td className="num">
                  {net.ungrouped.some((m) => info[m].share === null)
                    ? formatPp(net.ungrouped.reduce((a, m) => a + info[m].contribution, 0))
                    : formatPct(net.ungrouped.reduce((a, m) => a + info[m].share, 0))}
                </td>
                <td className="num">–</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <p className="hint">
        Group share of risk is the sum of its members' contributions from the risk table, so the interaction with
        other holdings stays inside each member's figure. Groups come from average-linkage clustering on correlation
        distance √(2(1 − ρ)); holdings join while their average distance is at most {CUT_DISTANCE.toFixed(1)}, about a
        correlation of {CUT_CORRELATION}. Groups describe past co-movement, not a confirmed common cause.
      </p>
    </section>
  );
}
