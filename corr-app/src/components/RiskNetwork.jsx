import { useEffect, useMemo, useRef, useState } from 'react';
import { forceCollide, forceSimulation, forceX, forceY, packEnclose } from 'd3';
import { buildRiskNetwork, CUT_CORRELATION, CUT_DISTANCE } from '../network.js';
import { formatPct, formatPp } from '../weights.js';

// Risk-group map: the original D3 force network (drag to move a holding,
// select one to see its correlations), now fed by the analyze response.
//   node area   = |risk contribution| (filled adds risk, hollow offsets it)
//   enclosure   = a group from average-linkage clustering on correlation
//   bars        = the group's share of capital vs share of risk
//   lines       = signed correlation at or above a display threshold
// Positions are arranged for readability only; distance is not a measure.

const MIN_R = 3; // so a near-zero contributor stays visible and selectable
const DEFAULT_LINES = 0.3;
const fmtR = (r) => (r === null || r === undefined ? 'n/a' : r.toFixed(2).replace('-', '\u2212'));
const pct = (v) => formatPct(v, 1);

// A callback ref, so measuring starts whenever the chart's wrapper mounts
// (it is absent while a one-holding result is shown).
function useWidth() {
  const [el, setEl] = useState(null);
  const [w, setW] = useState(640);
  useEffect(() => {
    if (!el) return undefined;
    const measure = () => setW(Math.max(280, Math.floor(el.clientWidth)));
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);
  return [setEl, w];
}

const HEAD_H = 48; // group name + capital/risk bars above each group
const GAP = 22;
const BAR_MAX = 90;
const HEAD_MIN_W = BAR_MAX + 100;
const labelWidth = (text, px = 6.6) => text.length * px;

// Each group is laid out on its own with a short, deterministic force run;
// holdings not in a group sit in spaced rows so they do not read as a
// cluster. Cells are then placed in rows, largest share of risk first.
// Circle radius uses one scale for the whole chart, so area is comparable
// across groups. A holding's footprint includes its label.
export function layout(net, width) {
  const byId = Object.fromEntries(net.nodes.map((n) => [n.id, n]));
  const sum = (ids, f) => ids.reduce((a, id) => a + f(byId[id]), 0);
  const maxAbs = Math.max(...net.nodes.map((n) => Math.abs(n.contribution)), 1e-12);
  const rMax = Math.max(22, Math.min(46, width / 11));
  const radius = (id) => Math.max(MIN_R, rMax * Math.sqrt(Math.abs(byId[id].contribution) / maxAbs));

  const raw = [
    ...net.groups.map((g) => ({
      id: g.id,
      group: g,
      title: g.label,
      members: g.members,
      weight: g.weight,
      share: g.share,
      contribution: g.contribution,
    })),
    ...(net.ungrouped.length
      ? [
          {
            id: 'none',
            group: null,
            title: 'Not grouped',
            members: net.ungrouped,
            weight: sum(net.ungrouped, (n) => n.weight),
            share: net.ungrouped.some((id) => byId[id].share === null) ? null : sum(net.ungrouped, (n) => n.share),
            contribution: sum(net.ungrouped, (n) => n.contribution),
          },
        ]
      : []),
  ];
  // One scale for capital and |risk share|, so shares above 100% or below 0
  // keep their true length.
  const barMax = Math.max(...raw.map((c) => Math.max(c.weight, Math.abs(c.share ?? 0))), 1e-9);

  const cells = raw.map((cell) => {
    const nodes = cell.members.map((id) => {
      const r = radius(id);
      const inside = r >= 17 && labelWidth(id, 6.6) < r * 2 - 4;
      const foot = inside ? r + 2 : Math.max(r + 15, labelWidth(id, 6.2) / 2 + 3);
      return { id, r, inside, foot };
    });
    const headW = Math.min(width, Math.max(labelWidth(cell.title, 7.2), HEAD_MIN_W));
    let w;
    let h;
    if (cell.group) {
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
        d.dy = R + d.y - enc.y;
      }
      w = Math.min(width, Math.max(2 * R, headW));
      h = 2 * R;
    } else {
      // Spaced rows, wrapping at the available width.
      const maxW = Math.min(width, Math.max(headW, 420));
      let x = 0;
      let y = 0;
      let rowH = 0;
      const placed = [];
      for (const d of nodes) {
        const span = 2 * d.foot;
        if (x > 0 && x + span > maxW) {
          y += rowH + 10;
          x = 0;
          rowH = 0;
        }
        placed.push({ d, x: x + d.foot, y });
        x += span + 14;
        rowH = Math.max(rowH, d.inside ? 2 * d.foot : 2 * d.r + 16);
      }
      const used = Math.max(...placed.map((p) => p.x + p.d.foot));
      w = Math.max(headW, used);
      h = y + rowH + 6;
      for (const p of placed) {
        p.d.dx = p.x - used / 2;
        p.d.dy = p.y + (p.d.inside ? p.d.foot : p.d.r + 2);
      }
    }
    return { ...cell, nodes, w, h: HEAD_H + h, bodyH: h };
  });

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
      c.x0 = x;
      c.y0 = y;
      c.cx = x + c.w / 2;
      c.bodyTop = y + HEAD_H;
      c.barScale = BAR_MAX / barMax;
      for (const d of c.nodes) {
        const hx = c.cx + d.dx;
        const hy = c.bodyTop + d.dy;
        nodes.push({
          id: d.id,
          cell: c.id,
          r: d.r,
          inside: d.inside,
          foot: d.foot,
          x: hx,
          y: hy,
          homeX: hx,
          homeY: hy,
          // A dragged holding stays inside its own group's area.
          bx0: c.x0 + d.r,
          bx1: c.x0 + c.w - d.r,
          by0: c.bodyTop + d.r,
          by1: c.bodyTop + c.bodyH - d.r,
        });
      }
      x += c.w + GAP;
    }
    y += rh + GAP;
  }
  return { nodes, cells, height: Math.max(120, y - GAP + 4) };
}

function enclosure(members, pos) {
  // Tight ring around the circles and any labels drawn below them.
  const circles = [];
  for (const m of members) {
    const p = pos[m];
    circles.push({ x: p.x, y: p.y, r: p.r + 5 });
    if (!p.inside) circles.push({ x: p.x, y: p.y + p.r + 8, r: labelWidth(m, 6.2) / 2 + 2 });
  }
  const c = packEnclose(circles);
  return { x: c.x, y: c.y, r: c.r + 3 };
}

export default function RiskNetwork({ symbols, correlation, reason, block, selected, onSelect }) {
  const [threshold, setThreshold] = useState(DEFAULT_LINES);
  const [hover, setHover] = useState(null);
  const [focusId, setFocusId] = useState(null);
  const [, setTick] = useState(0);
  const svgRef = useRef(null);
  const simRef = useRef(null);
  const dragRef = useRef(null);
  const nodeRefs = useRef({});
  const [wrapRef, width] = useWidth();

  const net = useMemo(
    () => buildRiskNetwork({ symbols, correlation, block, threshold }),
    [symbols, correlation, block, threshold],
  );
  // Layout depends on groups and sizes only, never on the line threshold.
  const layoutKey = JSON.stringify([
    net.groups.map((g) => [g.members, g.share, g.weight]),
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
          d.x = Math.max(d.bx0, Math.min(d.bx1, d.x));
          d.y = Math.max(d.by0, Math.min(d.by1, d.y));
        }
        setTick((t) => t + 1);
      });
    simRef.current = sim;
    return () => sim.stop();
  }, [nodes]);

  if (!correlation || symbols.length < 2) {
    return (
      <section className="panel" aria-labelledby="net-h">
        <h2 id="net-h">Correlated groups and their risk</h2>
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
  const order = nodes.map((n) => n.id);
  const tabId = focusId && pos[focusId] ? focusId : sel || order[0];
  const pinned = nodes.some((n) => n.fx != null);

  const rTo = {};
  if (sel) {
    const i = symbols.indexOf(sel);
    symbols.forEach((s2, j) => {
      if (j !== i) rTo[s2] = correlation[i][j];
    });
  }
  const selLinks = sel ? net.links.filter((l) => l.shown && (l.source === sel || l.target === sel)) : [];
  const linked = new Set(selLinks.flatMap((l) => [l.source, l.target]));

  const rings = net.groups.map((g) => ({ g, ...enclosure(g.members, pos) }));
  const ringOf = Object.fromEntries(rings.map((r) => [r.g.id, r]));
  const unitCenter = (u) => (u.kind === 'group' ? ringOf[u.id] : pos[u.id]);
  // Summary lines need groups side by side; when the groups stack in one
  // column (narrow screens) they would only cross each other.
  const sideBySide = new Set(cells.map((c) => c.y0)).size < cells.length;
  const showUnitLines = !sel && net.groups.length > 0 && sideBySide;
  const unitLines = showUnitLines ? net.unitLinks.filter((l) => l.shown) : [];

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
    n.fx = Math.max(n.bx0, Math.min(n.bx1, x));
    n.fy = Math.max(n.by0, Math.min(n.by1, y));
    simRef.current?.alpha(0.3).restart();
  }

  function cancelDrag() {
    dragRef.current = null;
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

  function moveFocus(id) {
    setFocusId(id);
    nodeRefs.current[id]?.focus();
  }

  function onNodeKey(e, id) {
    const k = order.indexOf(id);
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      toggle(id);
    } else if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      e.preventDefault();
      moveFocus(order[Math.min(order.length - 1, k + 1)]);
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      e.preventDefault();
      moveFocus(order[Math.max(0, k - 1)]);
    } else if (e.key === 'Home') {
      e.preventDefault();
      moveFocus(order[0]);
    } else if (e.key === 'End') {
      e.preventDefault();
      moveFocus(order[order.length - 1]);
    }
  }

  const detailId = hover || sel;
  const detail = detailId ? info[detailId] : null;
  const onlyPair = symbols.length === 2 ? correlation[0][1] : undefined;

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
        <button type="button" className="link" onClick={resetLayout} disabled={!pinned}>
          Reset layout
        </button>
      </div>
      {net.groups.length > 0 ? (
        <p className="hint">
          Holdings whose returns moved together are enclosed in a group. The bars compare each group's share of
          capital with its share of risk. Circle area is each holding's contribution to volatility.
        </p>
      ) : (
        <p className="hint">
          No holdings moved together closely enough to form a group (an average correlation of about{' '}
          {CUT_CORRELATION} or more).
          {onlyPair !== undefined && ` Correlation between ${symbols[0]} and ${symbols[1]}: ${fmtR(onlyPair)}.`}
        </p>
      )}

      <div className="controls">
        <label>
          Show lines where |correlation| is at least <strong>{threshold.toFixed(2)}</strong>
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

      <div className="net-status" aria-live="polite">
        {sel ? (
          <>
            <span>
              Numbers show each holding's correlation with <strong>{sel}</strong>.
            </span>
            <button type="button" className="link" onClick={() => onSelect(null)}>
              Clear selection
            </button>
          </>
        ) : (
          <span className="hint">
            {showUnitLines ? 'Lines show the average correlation between groups. ' : ''}Select a holding to see its
            correlation with every other holding; drag to move it.
          </span>
        )}
      </div>

      <div className="network-wrap" ref={wrapRef}>
        <svg
          ref={svgRef}
          className="network"
          width={width}
          height={height}
          viewBox={`0 0 ${width} ${height}`}
          role="group"
          aria-label="Holdings grouped by correlation. Use arrow keys to move between holdings and Enter to select."
          onPointerMove={onPointerMove}
          onPointerLeave={() => setHover(null)}
        >
          {rings.map(({ g, x, y, r }) => (
            <circle
              key={g.id}
              className={`group-ring ${sel && groupOf[sel]?.id === g.id ? 'active' : ''}`}
              cx={x}
              cy={y}
              r={r}
            />
          ))}
          <g className="links">
            {unitLines.map((l) => {
              const a = unitCenter(l.source);
              const b = unitCenter(l.target);
              return (
                <line
                  key={`${l.source.kind}:${l.source.id}|${l.target.kind}:${l.target.id}`}
                  className={`link-line ${l.r < 0 ? 'neg' : 'pos'}`}
                  x1={a.x}
                  y1={a.y}
                  x2={b.x}
                  y2={b.y}
                  strokeWidth={0.75 + 3 * Math.abs(l.r) ** 2}
                />
              );
            })}
            {selLinks.map((l) => {
              const a = pos[l.source];
              const b = pos[l.target];
              return (
                <line
                  key={`${l.source}|${l.target}`}
                  className={`link-line hot ${l.r < 0 ? 'neg' : 'pos'}`}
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
            const dim = sel && sel !== n.id && !linked.has(n.id);
            const g = groupOf[n.id];
            return (
              <g
                key={n.id}
                ref={(el) => {
                  nodeRefs.current[n.id] = el;
                }}
                className={`net-node ${d.negative ? 'neg' : ''} ${sel === n.id ? 'selected' : ''} ${dim ? 'dim' : ''}`}
                transform={`translate(${n.x},${n.y})`}
                role="button"
                tabIndex={tabId === n.id ? 0 : -1}
                aria-pressed={sel === n.id}
                aria-label={`${n.id}${g ? `, group ${g.label}` : ', not grouped'}: ${pct(d.share)} of risk, ${pct(d.weight)} of capital${d.negative ? ', offsets risk' : ''}${sel && sel !== n.id ? `, correlation with ${sel} ${fmtR(rTo[n.id])}` : ''}`}
                onPointerDown={(e) => onPointerDown(e, n.id)}
                onPointerUp={() => onPointerUp(n.id)}
                onPointerCancel={cancelDrag}
                onLostPointerCapture={cancelDrag}
                onPointerEnter={(e) => e.pointerType === 'mouse' && setHover(n.id)}
                onPointerLeave={() => setHover((h) => (h === n.id ? null : h))}
                onFocus={() => {
                  setFocusId(n.id);
                  setHover(n.id);
                }}
                onBlur={() => setHover((h) => (h === n.id ? null : h))}
                onKeyDown={(e) => onNodeKey(e, n.id)}
              >
                <circle className="hit" r={Math.max(n.r, 16)} />
                <circle className="focus-ring" r={Math.max(n.r, 10) + 4} />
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
                    {fmtR(rTo[n.id])}
                  </text>
                )}
              </g>
            );
          })}
          {cells.map((c) => {
            const x = c.cx - Math.min(c.w, Math.max(labelWidth(c.title, 7.2), HEAD_MIN_W)) / 2;
            const bx = x + 52;
            const wBar = c.weight * c.barScale;
            const sBar = Math.abs(c.share ?? 0) * c.barScale;
            const offsets = (c.share ?? 0) < 0;
            return (
              <g key={`head-${c.id}`} className={`group-head ${c.group ? '' : 'none'}`} aria-hidden="true">
                <text className="group-label" x={x} y={c.y0 + 12}>
                  {c.title}
                </text>
                <text className="bar-label" x={x} y={c.y0 + 27}>
                  Capital
                </text>
                <rect className="bar-weight" x={bx} y={c.y0 + 20} width={Math.max(1, wBar)} height={7} rx={2} />
                <text className="bar-value" x={bx + wBar + 4} y={c.y0 + 27}>
                  {pct(c.weight)}
                </text>
                <text className="bar-label" x={x} y={c.y0 + 40}>
                  Risk
                </text>
                {c.share !== null && (
                  <rect
                    className={`bar-risk ${offsets ? 'offsets' : ''}`}
                    x={bx}
                    y={c.y0 + 33}
                    width={Math.max(1, sBar)}
                    height={7}
                    rx={2}
                  />
                )}
                <text className="bar-value" x={bx + sBar + 4} y={c.y0 + 40}>
                  {c.share === null ? formatPp(c.contribution) : pct(c.share)}
                  {offsets ? ' (offsets)' : ''}
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      <p className="net-detail" aria-live="polite">
        {detail ? (
          <>
            <strong>{detailId}</strong>
            {groupOf[detailId] ? ` · group ${groupOf[detailId].label}` : ' · not grouped'} · {pct(detail.share)} of
            risk ({formatPp(detail.contribution)}) · {pct(detail.weight)} of capital · standalone volatility{' '}
            {pct(detail.standalone)}
          </>
        ) : (
          <span className="hint">Hover over or focus a holding for its figures.</span>
        )}
      </p>

      <div className="net-legend" aria-hidden="true">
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
        Positions are arranged for readability; distance is not a measure of correlation. Exact pair values are in the
        heatmap below.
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
            {cells.map((c) => (
              <tr key={c.id} className={sel && (groupOf[sel]?.id ?? 'none') === c.id ? 'selected' : ''}>
                <th scope="row">{c.title}</th>
                <td>
                  {c.members.map((m, i) => (
                    <span key={m} className="ticker-item">
                      <button type="button" className="link" aria-pressed={sel === m} onClick={() => toggle(m)}>
                        {m}
                      </button>
                      {i < c.members.length - 1 && ', '}
                    </span>
                  ))}
                </td>
                <td className="num">{pct(c.weight)}</td>
                <td className={`num ${c.contribution < 0 ? 'neg-text' : ''}`}>
                  {c.share === null ? formatPp(c.contribution) : pct(c.share)}
                </td>
                <td className="num">{c.group ? fmtR(c.group.meanCorrelation) : '–'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <details className="net-method">
        <summary>How groups are formed</summary>
        <p className="hint">
          Groups come from average-linkage clustering on correlation distance √(2(1 − ρ)) over the same window as the
          risk table. Holdings join while their average distance is at most {CUT_DISTANCE.toFixed(1)}, about a
          correlation of {CUT_CORRELATION}; holdings that never reach that are shown as not grouped. A group's share
          of risk is the sum of its members' contributions, so the interaction with other holdings stays inside each
          member's figure. Groups are named after their largest contributors and describe past co-movement, not a
          confirmed common cause.
        </p>
      </details>
    </section>
  );
}
