import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { easeCubicInOut, forceCollide, forceSimulation, forceX, forceY, packEnclose } from 'd3';
import { buildRiskNetwork, CUT_CORRELATION, CUT_DISTANCE } from '../network.js';
import { formatPct, formatPp } from '../weights.js';
import { enclosingCircles, headBox, nodeBoxes, routeLine, textWidth, TWO_LINE_R } from '../networkGeometry.js';

// Risk-group map: the original D3 force network (drag to move a holding,
// select one to re-size every circle to its correlation with it), now fed by
// the analyze response.
//   node area   = |risk contribution| (filled adds risk, hollow offsets it);
//                 with a holding selected, |correlation| with that holding
//                 (filled moves with it, hollow moves against it)
//   enclosure   = a group from average-linkage clustering on correlation
//   bars        = the group's share of capital vs share of risk
//   lines       = signed correlation at or above a display threshold, trimmed to the
//                 circles' edges and drawn above them (labels stay on top); a line never
//                 crosses a label, a group heading or a bar: it bends round them or is not drawn
// Positions are arranged for readability only; distance is not a measure.

const MIN_R = 3; // so a near-zero contributor stays visible and selectable
const TWEEN_MS = 550;

// Animate only where the browser can, and never against a reduced-motion
// preference (with it, circles move straight to their new place and size).
function canAnimate() {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    typeof window.requestAnimationFrame === 'function' &&
    !window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}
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

// With a holding selected, every other holding shows its correlation value:
// inside the circle under the name when the circle is large enough, else on
// a line below the circle (under the name, if that is outside too).
const showsValue = (id, focus) => Boolean(focus && id !== focus.id);
// Height of text drawn under a circle of radius r, in px (0 = none).
function textBelow(id, r, inside, focus) {
  const value = showsValue(id, focus);
  if (inside) return value && r < TWO_LINE_R ? 14 : 0;
  return value ? 28 : 16;
}

const HEAD_H = 48; // group name + capital/risk bars above each group
const GAP = 22;
const BAR_MAX = 90;
const HEAD_MIN_W = BAR_MAX + 100;
const HALO = 4; // the selected holding's focus ring sits this far outside its circle

// Each group is laid out on its own with a short, deterministic force run;
// holdings not in a group sit in spaced rows so they do not read as a
// cluster. Cells are then placed in rows, largest share of risk first.
// Circle radius uses one scale for the whole chart, so area is comparable
// across groups. A holding's footprint includes its label.
//
// `focus` ({ id, rho }) switches the sizing from risk contribution to
// correlation with holding `id`: area is proportional to |rho|, so the
// selected holding (rho = 1 with itself) is drawn at full size as the
// reference. A pair with no correlation is drawn at the minimum size.
//
// Every group ring must lie inside the chart. When a ring would be wider than the chart at the
// natural sizes (a big group on a phone, or with a selection), every circle is shrunk by one common
// factor, so area still encodes the same quantity everywhere, and the layout is redone: at most
// SCALES.length tries, in a fixed order, and the first that fits is used.
const SCALES = [1, 0.92, 0.85, 0.78, 0.7, 0.62, 0.55, 0.48];
export function layout(net, width, focus = null) {
  let result = null;
  for (const scale of SCALES) {
    result = layoutAt(net, width, focus, scale);
    if (result.cells.every((c) => !c.group || c.bodyH <= width - 2)) break;
  }
  return result;
}

export function layoutAt(net, width, focus, scale) {
  const byId = Object.fromEntries(net.nodes.map((n) => [n.id, n]));
  const sum = (ids, f) => ids.reduce((a, id) => a + f(byId[id]), 0);
  const maxAbs = Math.max(...net.nodes.map((n) => Math.abs(n.contribution)), 1e-12);
  const rMax = Math.max(22, Math.min(46, width / 11)) * scale;
  const radius = focus
    ? (id) => {
        if (id === focus.id) return rMax;
        const rho = focus.rho[id];
        if (rho === null || rho === undefined || !Number.isFinite(rho)) return MIN_R;
        return Math.max(MIN_R, rMax * Math.sqrt(Math.min(1, Math.abs(rho))));
      }
    : (id) => Math.max(MIN_R, rMax * Math.sqrt(Math.abs(byId[id].contribution) / maxAbs));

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
      const inside = r >= 17 && textWidth(id, 'value') < r * 2 - 4;
      // Text drawn under the circle: the name when it does not fit inside,
      // and, sized by correlation, the value too unless it fits inside.
      const below = textBelow(id, r, inside, focus);
      // The selected holding also keeps room for its focus ring (r + 4) and a gap, so the ring
      // never touches a neighbour.
      const halo = focus && id === focus.id ? r + 2 + HALO : 0;
      const foot = Math.max(below === 0 ? r + 2 : Math.max(r + below - 1, textWidth(id, 'name') / 2 + 3), halo);
      return { id, r, inside, foot, below };
    });
    const headW = Math.min(width, Math.max(textWidth(cell.title, 'head'), HEAD_MIN_W));
    let w;
    let h;
    if (cell.group) {
      const sim = forceSimulation(nodes)
        .force('x', forceX(0).strength(0.08))
        .force('y', forceY(0).strength(0.08))
        .force('collide', forceCollide((d) => d.foot).strength(1).iterations(3))
        .stop();
      sim.tick(300);
      // The ring encloses each circle and the corners of its label boxes, with a little padding.
      const enc = packEnclose(nodes.flatMap((d) => enclosingCircles(d, focus)));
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
        rowH = Math.max(rowH, d.below === 0 ? 2 * d.foot : 2 * d.r + d.below);
      }
      const used = Math.max(...placed.map((p) => p.x + p.d.foot));
      w = Math.max(headW, used);
      h = y + rowH + 6;
      for (const p of placed) {
        p.d.dx = p.x - used / 2;
        p.d.dy = p.y + (p.d.below === 0 ? p.d.foot : p.d.r + 2);
      }
    }
    return { ...cell, nodes, w, headW, h: HEAD_H + h, bodyH: h };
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
          below: d.below,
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
  return { nodes, cells, scale, height: Math.max(120, y - GAP + 4) };
}

// Put dragged holdings back at their remembered spot in a fresh layout. A pin
// is the holding's cell and its position (u, v) inside its own drag bounds.
// The other holdings of that cell settle around it with the same forces and
// clamp as the live simulation, so the result is the end state the animation
// moves to. layout() itself stays pure; this runs on its fresh result.
const SETTLE_TICKS = 150;
const NO_PINS = new Map();
function settle(nodes, pins) {
  const cellsWithPin = new Set();
  for (const n of nodes) {
    n.plainX = n.homeX; // where Reset layout returns to
    n.plainY = n.homeY;
    const p = pins.get(n.id);
    if (!p || p.cell !== n.cell) continue;
    n.fx = n.bx0 + p.u * (n.bx1 - n.bx0);
    n.fy = n.by0 + p.v * (n.by1 - n.by0);
    n.x = n.fx;
    n.y = n.fy;
    cellsWithPin.add(n.cell);
  }
  if (!cellsWithPin.size) return;
  // Pinned holdings are fixed, so collide cannot part two of them: push
  // overlapping pinned pairs of a cell apart (half the overlap each, along the
  // line between their centres) before the others settle.
  const pinned = nodes.filter((n) => n.fx != null);
  for (let pass = 0; pass < 20; pass += 1) {
    let moved = false;
    for (let i = 0; i < pinned.length; i += 1) {
      for (let j = i + 1; j < pinned.length; j += 1) {
        const a = pinned[i];
        const b = pinned[j];
        if (a.cell !== b.cell) continue;
        let dx = b.fx - a.fx;
        let dy = b.fy - a.fy;
        let dist = Math.hypot(dx, dy);
        const gap = a.foot + b.foot - dist;
        if (gap <= 0.01) continue;
        if (dist < 1e-6) {
          dx = 1;
          dy = 0;
          dist = 1;
        }
        const ux = dx / dist;
        const uy = dy / dist;
        a.fx = Math.max(a.bx0, Math.min(a.bx1, a.fx - (ux * gap) / 2));
        a.fy = Math.max(a.by0, Math.min(a.by1, a.fy - (uy * gap) / 2));
        b.fx = Math.max(b.bx0, Math.min(b.bx1, b.fx + (ux * gap) / 2));
        b.fy = Math.max(b.by0, Math.min(b.by1, b.fy + (uy * gap) / 2));
        moved = true;
      }
    }
    if (!moved) break;
  }
  for (const n of pinned) {
    n.x = n.fx;
    n.y = n.fy;
  }
  const group = nodes.filter((n) => cellsWithPin.has(n.cell));
  const sim = forceSimulation(group)
    .force('x', forceX((d) => d.plainX).strength(0.12))
    .force('y', forceY((d) => d.plainY).strength(0.12))
    .force('collide', forceCollide((d) => d.foot).strength(1).iterations(3))
    .stop();
  for (let i = 0; i < SETTLE_TICKS; i += 1) {
    sim.tick();
    for (const d of group) {
      d.x = Math.max(d.bx0, Math.min(d.bx1, d.x));
      d.y = Math.max(d.by0, Math.min(d.by1, d.y));
    }
  }
  for (const d of group) {
    d.homeX = d.x;
    d.homeY = d.y;
    d.vx = 0;
    d.vy = 0;
  }
}

// While a change of sizing animates, circles are drawn at an in-between
// radius (rd) and keep their old label placement until halfway (insideD).
const drawnR = (n) => n.rd ?? n.r;
const drawnInside = (n) => n.insideD ?? n.inside;

// `view` maps a holding id to {x, y, r, inside} as drawn (or as it will be drawn once settled).
function enclosure(members, view, focus) {
  // Tight ring around the circles and the boxes of any text drawn below them.
  const c = packEnclose(members.flatMap((m) => enclosingCircles({ id: m, ...view[m] }, focus)));
  return { x: c.x, y: c.y, r: c.r + 3 };
}

// A straight line, or a path when the line bends round a label.
function LinkShape({ s, className, strokeWidth }) {
  return s.curved ? (
    <path className={className} d={s.d} fill="none" strokeWidth={strokeWidth} />
  ) : (
    <line className={className} x1={s.x1} y1={s.y1} x2={s.x2} y2={s.y2} strokeWidth={strokeWidth} />
  );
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
  // With a holding selected, circles are sized by correlation with it.
  const sizeById = selected && correlation && symbols.includes(selected) ? selected : null;
  const focus = useMemo(() => {
    if (!sizeById) return null;
    const i = symbols.indexOf(sizeById);
    return { id: sizeById, rho: Object.fromEntries(symbols.map((s, j) => [s, correlation[i][j]])) };
  }, [sizeById, symbols, correlation]);
  // Layout depends on groups and sizes only, never on the line threshold.
  const layoutKey = JSON.stringify([
    net.groups.map((g) => [g.members, g.share, g.weight]),
    net.ungrouped,
    net.nodes.map((n) => n.contribution),
    focus ? [focus.id, symbols.map((s) => focus.rho[s])] : null,
    width,
  ]);
  // Dragged holdings are remembered per holding (cell and relative spot) and
  // outlive each layout. A new analysis (new symbols or correlation) clears
  // them: group ids are not stable across analyses. The record carries the
  // analysis it belongs to; render only reads it (a record of another
  // analysis counts as empty) and event handlers are the only writers.
  const pinsRef = useRef({ symbols, correlation, map: new Map() });
  const { nodes, cells, height } = useMemo(() => {
    const rec = pinsRef.current;
    const same = rec.symbols === symbols && rec.correlation === correlation;
    const result = layout(net, width, focus);
    settle(result.nodes, same ? rec.map : NO_PINS);
    return result;
  }, // eslint-disable-line react-hooks/exhaustive-deps
  [layoutKey, symbols, correlation]);

  // When the layout changes (a holding is selected or cleared, the data or
  // the width changes), move every circle from where it is drawn now to its
  // new place and size, instead of jumping. Group headings slide with them.
  const prevRef = useRef(null);
  const tweenRef = useRef(null);
  const [drawnHeight, setDrawnHeight] = useState(null);
  // Lines fade in once the circles have arrived: a new key re-mounts the links group and replays it.
  const [fadeKey, setFadeKey] = useState(0);
  const routeRef = useRef(null);
  useLayoutEffect(() => {
    const prev = prevRef.current;
    if (prev && prev.nodes === nodes) {
      // The same layout again (a StrictMode re-run): never leave a cancelled
      // animation frozen halfway, jump to the end instead.
      tweenRef.current?.();
      return undefined;
    }
    for (const n of nodes) {
      n.rd = n.r;
      n.insideD = n.inside;
    }
    for (const c of cells) {
      c.ox = 0;
      c.oy = 0;
    }
    const state = { nodes, cells, height, drawnH: height };
    prevRef.current = state;
    tweenRef.current = null;
    const fromNode = new Map(prev ? prev.nodes.map((n) => [n.id, n]) : []);
    const fromCell = new Map(prev ? prev.cells.map((c) => [c.id, c]) : []);
    const starts = nodes.map((n) => {
      const p = fromNode.get(n.id);
      return p ? { x: p.x, y: p.y, r: drawnR(p), inside: drawnInside(p) } : null;
    });
    if (!prev || !canAnimate() || !starts.some(Boolean)) {
      setDrawnHeight(null);
      return undefined;
    }
    const cellStarts = cells.map((c) => {
      const p = fromCell.get(c.id);
      return p ? { dx: p.x0 + (p.ox ?? 0) - c.x0, dy: p.y0 + (p.oy ?? 0) - c.y0 } : null;
    });
    const h0 = prev.drawnH;
    let raf = 0;
    let t0 = null;
    const apply = (e) => {
      nodes.forEach((n, k) => {
        const s = starts[k];
        if (!s) return;
        n.x = s.x + (n.homeX - s.x) * e;
        n.y = s.y + (n.homeY - s.y) * e;
        n.rd = s.r + (n.r - s.r) * e;
        n.insideD = e < 0.5 ? s.inside : n.inside;
      });
      cells.forEach((c, k) => {
        const s = cellStarts[k];
        if (!s) return;
        c.ox = s.dx * (1 - e);
        c.oy = s.dy * (1 - e);
      });
      // Never clip a circle on its way out: keep the taller height until done.
      state.drawnH = e < 1 ? Math.max(h0, height) : height;
      setDrawnHeight(e < 1 ? state.drawnH : null);
      setTick((t) => t + 1);
    };
    const finish = () => {
      cancelAnimationFrame(raf);
      if (tweenRef.current === finish) tweenRef.current = null;
      apply(1);
      setFadeKey((k) => k + 1);
    };
    const step = (now) => {
      if (t0 === null) t0 = now;
      const t = Math.min(1, (now - t0) / TWEEN_MS);
      if (t < 1) {
        apply(easeCubicInOut(t));
        raf = requestAnimationFrame(step);
      } else {
        finish();
      }
    };
    apply(0); // first paint shows the old picture, then it moves
    raf = requestAnimationFrame(step);
    tweenRef.current = finish;
    return () => cancelAnimationFrame(raf);
  }, [nodes, cells, height]);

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
  const H = drawnHeight ?? height;

  const rTo = {};
  if (sel) {
    const i = symbols.indexOf(sel);
    symbols.forEach((s2, j) => {
      if (j !== i) rTo[s2] = correlation[i][j];
    });
  }
  // Circle style. Sized by risk: filled adds risk, hollow offsets it. Sized
  // by correlation: filled moves with the selection, hollow moves against it.
  const markClass = (id) => {
    if (!focus) return info[id].negative ? 'neg' : '';
    if (id === focus.id) return 'cpos';
    const rho = focus.rho[id];
    if (rho === null || rho === undefined || !Number.isFinite(rho)) return 'cna';
    return rho < 0 ? 'cneg' : 'cpos';
  };
  const selLinks = sel ? net.links.filter((l) => l.shown && (l.source === sel || l.target === sel)) : [];
  // Dimming follows every shown line, drawn or not.
  const linked = new Set(selLinks.flatMap((l) => [l.source, l.target]));

  // While the circles move (the tween after a selection, a clear or a resize) no line is drawn, and
  // the lines and the counts in the status line come from where the circles will settle, so the
  // status text does not change under a screen reader mid-move. Dragging is not a tween: lines
  // follow the dragged holding live.
  const tweening = drawnHeight !== null;
  const liveView = Object.fromEntries(
    nodes.map((n) => [n.id, { x: n.x, y: n.y, r: drawnR(n), inside: drawnInside(n), cell: n.cell }]),
  );
  const rings = net.groups.map((g) => ({ g, ...enclosure(g.members, liveView, focus) }));
  // Summary lines need groups side by side; when the groups stack in one
  // column (narrow screens) they would only cross each other.
  const sideBySide = new Set(cells.map((c) => c.y0)).size < cells.length;
  const showUnitLines = !sel && net.groups.length > 0 && sideBySide;
  // Stacked cells: a line to another cell would run through the cells between.
  const sameCellLinks = sideBySide ? selLinks : selLinks.filter((l) => pos[l.source].cell === pos[l.target].cell);
  const hiddenLines = selLinks.length - sameCellLinks.length;
  const unitLinks = showUnitLines ? net.unitLinks.filter((l) => l.shown) : [];
  const valueText = (id) => (sel && id !== sel && rTo[id] !== undefined ? fmtR(rTo[id]) : null);
  const riskText = (c) => `${c.share === null ? formatPp(c.contribution) : pct(c.share)}${(c.share ?? 0) < 0 ? ' (offsets)' : ''}`;
  const lineWidth = (l) => 0.75 + 3 * Math.abs(l.r) ** 2;
  // A line runs from edge to edge of the two circles (a group's ring for a group-level line), bends
  // round any label, heading or bar, and is drawn only when a path is clear of every other circle
  // and all text; the rest are counted and disclosed.
  const route = () => {
    const view = tweening
      ? Object.fromEntries(nodes.map((n) => [n.id, { x: n.homeX, y: n.homeY, r: n.r, inside: n.inside, cell: n.cell }]))
      : liveView;
    const rrings = tweening ? net.groups.map((g) => ({ g, ...enclosure(g.members, view, focus) })) : rings;
    const ringOf = Object.fromEntries(rrings.map((r) => [r.g.id, r]));
    const unitCenter = (u) => (u.kind === 'group' ? ringOf[u.id] : view[u.id]);
    const unitRadius = (u) => (u.kind === 'group' ? ringOf[u.id].r : view[u.id].r);
    const unitKey = (u) => `${u.kind}:${u.id}`;
    // Text and bars a line must not cross: every holding's name and value, every group heading.
    const textBoxes = [
      ...nodes.flatMap((n) => nodeBoxes({ id: n.id, ...view[n.id], value: valueText(n.id) })),
      ...cells.map((c) => headBox(tweening ? { ...c, ox: 0, oy: 0 } : c, pct(c.weight), riskText(c))),
    ];
    const holdingObstacles = nodes.map((n) => ({ id: `holding:${n.id}`, x: view[n.id].x, y: view[n.id].y, r: view[n.id].r }));
    const unitObstacles = [
      ...rrings.map((g) => ({ id: `group:${g.g.id}`, x: g.x, y: g.y, r: g.r })),
      ...holdingObstacles.filter((o) => !groupOf[o.id.slice(8)]),
    ];
    const bounds = { x1: width, y1: tweening ? height : H };
    const withSegment = (links, seg) => links.map((l) => ({ l, s: seg(l) }));
    const holdingSegs = withSegment(sameCellLinks, (l) =>
      routeLine(view[l.source], view[l.target], view[l.source].r, view[l.target].r, {
        circles: holdingObstacles,
        ignore: [`holding:${l.source}`, `holding:${l.target}`],
        boxes: textBoxes,
        owners: [l.source, l.target],
        bounds,
        width: lineWidth(l),
      }),
    );
    const unitSegs = withSegment(unitLinks, (l) =>
      routeLine(unitCenter(l.source), unitCenter(l.target), unitRadius(l.source), unitRadius(l.target), {
        circles: unitObstacles,
        ignore: [unitKey(l.source), unitKey(l.target)],
        boxes: textBoxes,
        owners: [l.source, l.target].filter((u) => u.kind !== 'group').map((u) => u.id),
        bounds,
        width: lineWidth(l),
      }),
    );
    return { holdingSegs, unitSegs };
  };
  // During a tween the settled layout does not change, so its routing is computed once.
  const routeKey = [nodes, cells, net, sel, width, height, focus];
  let routed;
  if (tweening && routeRef.current && routeRef.current.key.every((v, i) => v === routeKey[i])) routed = routeRef.current.routed;
  else {
    routed = route();
    routeRef.current = tweening ? { key: routeKey, routed } : null;
  }
  const drawnHolding = routed.holdingSegs.filter((x) => x.s);
  const drawnUnits = routed.unitSegs.filter((x) => x.s);
  const blockedLines = routed.holdingSegs.length - drawnHolding.length;
  const blockedUnitLines = routed.unitSegs.length - drawnUnits.length;
  const nodeView = (n) => {
    const inside = drawnInside(n);
    const r = drawnR(n);
    return {
      inside,
      r,
      twoLine: Boolean(sel && sel !== n.id && inside && r >= TWO_LINE_R),
      dim: sel && sel !== n.id && !linked.has(n.id),
    };
  };

  function svgPoint(e) {
    const rect = svgRef.current.getBoundingClientRect();
    return [((e.clientX - rect.left) * width) / rect.width, ((e.clientY - rect.top) * H) / rect.height];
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
    if (!d.moved) tweenRef.current?.(); // a drag starts from the final layout
    d.moved = true;
    const n = pos[d.id];
    n.fx = Math.max(n.bx0, Math.min(n.bx1, x));
    n.fy = Math.max(n.by0, Math.min(n.by1, y));
    recordPin(n);
    simRef.current?.alpha(0.3).restart();
  }

  // Writes the pin of a node into the record of the current analysis. A record
  // of another analysis is replaced, and pins whose holding is gone or now sits
  // in another cell are dropped, so a stale pin never lingers unseen.
  function recordPin(n) {
    const rec = pinsRef.current;
    const map = new Map();
    if (rec.symbols === symbols && rec.correlation === correlation) {
      for (const [id, p] of rec.map) if (pos[id] && pos[id].cell === p.cell) map.set(id, p);
    }
    map.set(n.id, {
      cell: n.cell,
      u: n.bx1 > n.bx0 ? (n.fx - n.bx0) / (n.bx1 - n.bx0) : 0.5,
      v: n.by1 > n.by0 ? (n.fy - n.by0) / (n.by1 - n.by0) : 0.5,
    });
    pinsRef.current = { symbols, correlation, map };
  }

  // A holding dropped onto another pinned one of its cell would overlap it for
  // good (fixed circles are not pushed apart). Move the dropped one to the
  // nearest clear spot; the other stays where the user put it.
  function clearOfPinned(n) {
    const others = nodes.filter((o) => o !== n && o.cell === n.cell && o.fx != null);
    const drop = [n.fx, n.fy];
    const clamp = (x, y) => [Math.max(n.bx0, Math.min(n.bx1, x)), Math.max(n.by0, Math.min(n.by1, y))];
    const clearAt = (x, y) => others.every((o) => Math.hypot(x - o.fx, y - o.fy) >= n.foot + o.foot - 0.01);
    for (let pass = 0; pass < 10; pass += 1) {
      let moved = false;
      for (const o of others) {
        let dx = n.fx - o.fx;
        let dy = n.fy - o.fy;
        let dist = Math.hypot(dx, dy);
        const need = n.foot + o.foot;
        if (dist >= need - 0.01) continue;
        if (dist < 1e-6) {
          dx = 1;
          dy = 0;
          dist = 1;
        }
        n.fx = Math.max(n.bx0, Math.min(n.bx1, o.fx + (dx / dist) * need));
        n.fy = Math.max(n.by0, Math.min(n.by1, o.fy + (dy / dist) * need));
        moved = true;
      }
      if (!moved) break;
    }
    if (!clearAt(n.fx, n.fy)) {
      // A cell wall can push the spot back into an obstacle. Try spots all around each
      // obstacle (fixed angular steps, clamped) and take the one nearest the drop that is
      // clear of every pinned holding. If none exists the cell is too cramped: keep the
      // best effort and leave the rest to settle().
      let best = null;
      for (const o of others) {
        for (let k = 0; k < 24; k += 1) {
          const a = (k * Math.PI) / 12;
          const need = n.foot + o.foot;
          const [x, y] = clamp(o.fx + Math.cos(a) * need, o.fy + Math.sin(a) * need);
          if (!clearAt(x, y)) continue;
          const d = Math.hypot(x - drop[0], y - drop[1]);
          if (!best || d < best.d - 1e-9) best = { x, y, d };
        }
      }
      if (best) [n.fx, n.fy] = [best.x, best.y];
    }
    n.x = n.fx;
    n.y = n.fy;
  }

  // End of a drag, by release or by cancel: a moved holding is pinned where it was
  // dropped (clear of other pinned ones). Only a release without movement selects.
  function finishDrag(id, select) {
    const d = dragRef.current;
    dragRef.current = null;
    if (!d) return;
    if (!d.moved) {
      if (select) toggle(id);
      return;
    }
    const n = pos[d.id];
    clearOfPinned(n);
    recordPin(n);
    simRef.current?.alpha(0.3).restart();
  }

  const cancelDrag = () => finishDrag(null, false);

  function onPointerUp(id) {
    finishDrag(id, true);
  }

  function resetLayout() {
    tweenRef.current?.();
    pinsRef.current = { symbols, correlation, map: new Map() };
    for (const n of nodes) {
      n.fx = null;
      n.fy = null;
      n.homeX = n.plainX;
      n.homeY = n.plainY;
    }
    // d3 reads an accessor's targets once; setting it again re-reads the homes.
    simRef.current?.force('x')?.x((d) => d.homeX);
    simRef.current?.force('y')?.y((d) => d.homeY);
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
          capital with its share of risk. Circle area is each holding's contribution to volatility; select a holding
          and the circles re-size to show their correlation with it instead.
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
              Circle area now shows each holding's correlation with <strong>{sel}</strong>, with the value under
              each name; {sel} is drawn at full size (a correlation of 1) for reference.
              {hiddenLines > 0
                ? ` On a narrow screen, lines are drawn only to holdings under the same heading; ${hiddenLines} ${
                    hiddenLines === 1 ? 'line to another heading is' : 'lines to other headings are'
                  } hidden.`
                : ''}
              {blockedLines > 0
                ? ` ${blockedLines} ${blockedLines === 1 ? 'pair' : 'pairs'} at or above ${threshold.toFixed(2)} ${
                    blockedLines === 1 ? 'has' : 'have'
                  } no line because the circles touch or another holding or a label is in the way; each value is printed under its name.`
                : ''}
            </span>
            <button type="button" className="link" onClick={() => onSelect(null)}>
              Clear selection
            </button>
          </>
        ) : (
          <span className="hint">
            {showUnitLines ? 'Lines show the average correlation between groups. ' : ''}
            {blockedUnitLines > 0
              ? `${blockedUnitLines} ${blockedUnitLines === 1 ? 'line is' : 'lines are'} not drawn because the groups touch or another group or a label is in the way. `
              : ''}
            Select a holding to re-size
            every circle by its correlation with that holding; drag to move it.
          </span>
        )}
      </div>

      <div className="network-wrap" ref={wrapRef}>
        <svg
          ref={svgRef}
          className="network"
          width={width}
          height={H}
          viewBox={`0 0 ${width} ${H}`}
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
          {nodes.map((n) => {
            const d = info[n.id];
            const { r, dim } = nodeView(n);
            const g = groupOf[n.id];
            return (
              <g
                key={n.id}
                ref={(el) => {
                  nodeRefs.current[n.id] = el;
                }}
                className={`net-node ${markClass(n.id)} ${sel === n.id ? 'selected' : ''} ${dim ? 'dim' : ''}`}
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
                <circle className="hit" r={Math.max(r, 16)} />
                <circle className="focus-ring" r={Math.max(r, 10) + 4} />
                <circle className="mark" r={r} />
              </g>
            );
          })}
          <g className="links fade" key={fadeKey} aria-hidden="true">
            {(tweening ? [] : drawnUnits).map(({ l, s }) => (
              <LinkShape
                key={`${l.source.kind}:${l.source.id}|${l.target.kind}:${l.target.id}`}
                className={`link-line ${l.r < 0 ? 'neg' : 'pos'}`}
                s={s}
                strokeWidth={lineWidth(l)}
              />
            ))}
            {(tweening ? [] : drawnHolding).map(({ l, s }) => (
              <LinkShape
                key={`${l.source}|${l.target}`}
                className={`link-line hot ${l.r < 0 ? 'neg' : 'pos'}`}
                s={s}
                strokeWidth={lineWidth(l)}
              />
            ))}
          </g>
          {/* Labels are drawn last, above the lines, so a line never hides a name or value. */}
          <g className="net-labels" aria-hidden="true">
            {nodes.map((n) => {
              const { inside, r, twoLine, dim } = nodeView(n);
              return (
                <g
                  key={n.id}
                  className={`net-label ${markClass(n.id)} ${sel === n.id ? 'selected' : ''} ${dim ? 'dim' : ''}`}
                  transform={`translate(${n.x},${n.y})`}
                >
                  <text
                    className={`node-label ${inside ? 'inside' : ''}`}
                    y={twoLine ? -7 : inside ? 0 : r + 11}
                    textAnchor="middle"
                    dominantBaseline={inside ? 'central' : 'auto'}
                  >
                    {n.id}
                  </text>
                  {sel && sel !== n.id && rTo[n.id] !== undefined && (
                    <text
                      className={`link-value ${twoLine ? 'inside' : ''}`}
                      y={twoLine ? 8 : inside ? r + 11 : r + 23}
                      textAnchor="middle"
                      dominantBaseline={twoLine ? 'central' : 'auto'}
                    >
                      {fmtR(rTo[n.id])}
                    </text>
                  )}
                </g>
              );
            })}
          </g>
          {cells.map((c) => {
            const x = c.cx - Math.min(c.w, c.headW) / 2;
            const bx = x + 52;
            const wBar = c.weight * c.barScale;
            const sBar = Math.abs(c.share ?? 0) * c.barScale;
            const offsets = (c.share ?? 0) < 0;
            return (
              <g
                key={`head-${c.id}`}
                className={`group-head ${c.group ? '' : 'none'}`}
                transform={c.ox || c.oy ? `translate(${c.ox},${c.oy})` : undefined}
                aria-hidden="true"
              >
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
            {sel && detailId !== sel ? ` · correlation with ${sel} ${fmtR(rTo[detailId])}` : ''}
          </>
        ) : (
          <span className="hint">Hover over or focus a holding for its figures.</span>
        )}
      </p>

      <div className="net-legend" aria-hidden="true">
        <span className="legend-set">
        {sel ? (
          <>
            <span>
              <svg width="14" height="14" className="network">
                <g className="net-node cpos">
                  <circle className="mark" cx="7" cy="7" r="6" />
                </g>
              </svg>{' '}
              Moves with {sel} (area = correlation)
            </span>
            <span>
              <svg width="14" height="14" className="network">
                <g className="net-node cneg">
                  <circle className="mark" cx="7" cy="7" r="5.5" />
                </g>
              </svg>{' '}
              Moves against {sel} (negative correlation)
            </span>
          </>
        ) : (
          <>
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
          </>
        )}
        </span>
        <span className="legend-set">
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
        </span>
      </div>
      <p className="hint">
        Positions are arranged for readability; distance is not a measure of correlation. Exact pair values are in the
        heatmap below.
      </p>

      <div className="scroll-x">
        <table className="risk-table group-table stack-table stack-groups">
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
                <td className="c-holdings" data-label="Holdings">
                  {c.members.map((m, i) => (
                    <span key={m}>
                      <span className="ticker-item">
                        <button type="button" className="link" aria-pressed={sel === m} onClick={() => toggle(m)}>
                          {m}
                        </button>
                        {i < c.members.length - 1 && ','}
                      </span>
                      {i < c.members.length - 1 && ' '}
                    </span>
                  ))}
                </td>
                <td className="num c-cap" data-label="Capital">
                  {pct(c.weight)}
                </td>
                <td className={`num c-share ${c.contribution < 0 ? 'neg-text' : ''}`} data-label="Share of risk">
                  {c.share === null ? formatPp(c.contribution) : pct(c.share)}
                </td>
                <td className="num c-avg" data-label="Avg. correlation within">
                  {c.group ? fmtR(c.group.meanCorrelation) : '–'}
                </td>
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
