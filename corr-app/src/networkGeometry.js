// Geometry of the risk-group map that does not depend on React: text boxes, the room a group ring
// needs around its labels, and where a correlation line may run. Everything is in SVG user units
// (the chart's viewBox is its pixel size).
import { LINE_CLEARANCE, MIN_LINE_PX, distanceToSegment, trimSegmentToCircles } from './network.js';

// ---- text size -------------------------------------------------------------------------------

// [font size in px, weight] of each kind of text in the chart (App.css, .network rules).
const FONTS = { name: [11, 400], value: [11, 600], head: [12.5, 600], bar: [11, 400] };
const widths = new Map();
let canvas;
let family;

function measuringContext() {
  if (canvas !== undefined) return canvas;
  canvas = null;
  const real = typeof document !== 'undefined' && typeof navigator !== 'undefined' && !/jsdom/i.test(navigator.userAgent);
  if (real) {
    try {
      canvas = document.createElement('canvas').getContext('2d');
      family = getComputedStyle(document.body).fontFamily;
    } catch {
      canvas = null;
    }
  }
  return canvas;
}

// Width of a piece of chart text in px: measured with the page's own font when a browser is there,
// else a deliberately generous estimate (tests, server rendering). One extra px for rounding.
export function textWidth(text, kind = 'name') {
  const [size, weight] = FONTS[kind];
  const key = `${kind}|${text}`;
  let w = widths.get(key);
  if (w === undefined) {
    const ctx = measuringContext();
    if (ctx) {
      ctx.font = `${weight} ${size}px ${family}`;
      w = ctx.measureText(text).width + 1;
    } else {
      w = text.length * size * 0.68 + 1;
    }
    widths.set(key, w);
  }
  return w;
}

// ---- text boxes ------------------------------------------------------------------------------

// The box a one-line text occupies, as the browser reports it: 12 px above the baseline and 3 below
// (at 11 to 12.5 px type), centred on cx. `owner` names the holding it belongs to.
const textBox = (cx, base, w, owner) => ({ x0: cx - w / 2, x1: cx + w / 2, y0: base - 12, y1: base + 3, owner });

export const TWO_LINE_R = 24;

// The text drawn outside a circle: the name when it does not fit inside, and, with a holding
// selected, the correlation value (under the name, or under the circle when it is inside).
export function nodeBoxes({ id, x, y, r, inside, value }) {
  const out = [];
  if (!inside) out.push(textBox(x, y + r + 11, textWidth(id, 'name'), id));
  const twoLine = value != null && inside && r >= TWO_LINE_R;
  if (value != null && !twoLine) out.push(textBox(x, y + (inside ? r + 11 : r + 23), textWidth(value, 'value'), id));
  return out;
}

// The circle and corner points a group ring has to enclose for one holding: its mark, plus a little
// padding (LABEL_PAD) around each label box, so no label reaches the ring.
export const LABEL_PAD = 4;
export function enclosingCircles(node, focus) {
  const { x, y, r } = node;
  const out = [{ x, y, r: r + 5 }];
  const value = focus && node.id !== focus.id ? '\u22120.00' : null;
  for (const b of nodeBoxes({ ...node, value })) {
    for (const px of [b.x0 - LABEL_PAD, b.x1 + LABEL_PAD]) {
      for (const py of [b.y0 - LABEL_PAD, b.y1 + LABEL_PAD]) out.push({ x: px, y: py, r: 0 });
    }
  }
  return out;
}

// The block above each group: its name, the capital bar and the risk bar, each with its value.
export function headBox(c, capText, riskText) {
  const x = c.cx - Math.min(c.w, c.headW) / 2;
  const bx = x + 52;
  const wBar = c.weight * c.barScale;
  const sBar = Math.abs(c.share ?? 0) * c.barScale;
  const right = Math.max(
    x + textWidth(c.title, 'head'),
    bx + wBar + 4 + textWidth(capText, 'bar'),
    bx + sBar + 4 + textWidth(riskText, 'bar'),
  );
  const dx = c.ox || 0;
  const dy = c.oy || 0;
  return { x0: x + dx, x1: right + dx, y0: c.y0 - 1 + dy, y1: c.y0 + 43 + dy, owner: `head:${c.id}` };
}

// ---- lines -----------------------------------------------------------------------------------

// A line may run within this many px of a circle edge or a text box, plus half its own width.
export const CLEARANCE = LINE_CLEARANCE;
const CURVE_CLEARANCE = CLEARANCE + 4; // a bent line keeps a little more room from other circles
const OWN_TEXT_CLEARANCE = 0.5; // the text of the line's own two holdings sits right at their circles
const BENDS = [0.2, -0.2, 0.35, -0.35, 0.5, -0.5, 0.7, -0.7]; // control-point offset / centre distance
const SWINGS = [1, 1.5, 2]; // end-approach control points sit this many ring radii out (plus 24 px)
const COMPASS = Array.from({ length: 8 }, (_, i) => [Math.cos((i * Math.PI) / 4), Math.sin((i * Math.PI) / 4)]);

// Control points to try, in a fixed order: gentle bends of the whole line first, then paths that
// leave one end (or reach the other) from a chosen side, for a circle whose label or heading
// blocks the direct approach.
function controlPoints(a, b, ra, rb, d) {
  const nx = -(b.y - a.y) / d;
  const ny = (b.x - a.x) / d;
  const out = BENDS.map((k) => [(a.x + b.x) / 2 + nx * k * d, (a.y + b.y) / 2 + ny * k * d]);
  for (const s of SWINGS) {
    for (const [ux, uy] of COMPASS) {
      out.push([b.x + ux * (s * rb + 24), b.y + uy * (s * rb + 24)]);
      out.push([a.x + ux * (s * ra + 24), a.y + uy * (s * ra + 24)]);
    }
  }
  return out;
}
const SAMPLES = 24;

// Does the polyline run through a box grown by `pad` on every side?
export function pathHitsBox(pts, b, pad) {
  const left = b.x0 - pad;
  const right = b.x1 + pad;
  const top = b.y0 - pad;
  const bottom = b.y1 + pad;
  for (let i = 1; i < pts.length; i += 1) {
    const [x1, y1] = pts[i - 1];
    const dx = pts[i][0] - x1;
    const dy = pts[i][1] - y1;
    let t0 = 0;
    let t1 = 1;
    let miss = false;
    for (const [p, q] of [
      [-dx, x1 - left],
      [dx, right - x1],
      [-dy, y1 - top],
      [dy, bottom - y1],
    ]) {
      if (p === 0) {
        if (q < 0) miss = true;
      } else {
        const t = q / p;
        if (p < 0) {
          if (t > t1) miss = true;
          else if (t > t0) t0 = t;
        } else if (t < t0) miss = true;
        else if (t < t1) t1 = t;
      }
      if (miss) break;
    }
    if (!miss) return true;
  }
  return false;
}

const quad = (p0, c, p1, t) => [
  (1 - t) * (1 - t) * p0[0] + 2 * (1 - t) * t * c[0] + t * t * p1[0],
  (1 - t) * (1 - t) * p0[1] + 2 * (1 - t) * t * c[1] + t * t * p1[1],
];

// The points a route runs through (its two ends, or 24 steps along its bend).
export function routePoints(r) {
  if (!r.curved) return [[r.x1, r.y1], [r.x2, r.y2]];
  return Array.from({ length: SAMPLES + 1 }, (_, i) => quad([r.x1, r.y1], r.c, [r.x2, r.y2], i / SAMPLES));
}

// Where the line between two circles runs, or null when it must not be drawn.
//   a, b       centres {x, y};  ra, rb  radii (a group ring for a group-level line)
//   circles    every circle a line must keep clear of: {id, x, y, r}; `ignore` skips the two ends
//   boxes      text boxes and bars the line must not cross: {x0, x1, y0, y1, owner}; boxes whose
//              owner is in `owners` (the two holdings' own labels) get almost no clearance
//   bounds     {x1, y1}: the chart's size; a line stays inside it
//   width      the stroke width
// The straight edge-to-edge segment is used when it is clear of every other circle (2 px) and of
// every text box and bar (2 px plus half the stroke). Otherwise a single bend (a quadratic curve
// that still starts and ends on the circles' edges, leaving each radially) is tried: first gentle
// bends of the whole line to either side, then bends that swing out from one end, and the first
// path that clears everything is taken. Round other circles a bent line keeps 4 px (so it never
// hugs one). When no path is clear the line is not drawn (null) and the caller discloses it. The
// result is {x1, y1, x2, y2} plus {d, curved: true} for a bend.
export function routeLine(a, b, ra, rb, { circles = [], ignore = [], boxes = [], owners = [], bounds, width = 1 } = {}) {
  const s = trimSegmentToCircles(a, b, ra, rb);
  if (!s || Math.hypot(s.x2 - s.x1, s.y2 - s.y1) < MIN_LINE_PX) return null;
  const others = circles.filter((o) => !ignore.includes(o.id));
  const blocked = others.some((o) => distanceToSegment(o, s) < o.r + CLEARANCE);
  const half = width / 2;
  const hitsText = (pts) =>
    boxes.some((bx) => pathHitsBox(pts, bx, owners.includes(bx.owner) ? OWN_TEXT_CLEARANCE : CLEARANCE + half));
  if (!blocked && !hitsText([[s.x1, s.y1], [s.x2, s.y2]])) return { ...s, curved: false };

  const d = Math.hypot(b.x - a.x, b.y - a.y);
  const own = circles.filter((o) => ignore.includes(o.id));
  for (const c of controlPoints(a, b, ra, rb, d)) {
    const ua = Math.hypot(c[0] - a.x, c[1] - a.y);
    const ub = Math.hypot(c[0] - b.x, c[1] - b.y);
    const p0 = [a.x + ((c[0] - a.x) / ua) * ra, a.y + ((c[1] - a.y) / ua) * ra];
    const p1 = [b.x + ((c[0] - b.x) / ub) * rb, b.y + ((c[1] - b.y) / ub) * rb];
    const pts = [];
    for (let i = 0; i <= SAMPLES; i += 1) pts.push(quad(p0, c, p1, i / SAMPLES));
    if (Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) < MIN_LINE_PX) continue;
    if (bounds && pts.some(([x, y]) => x < CLEARANCE || y < CLEARANCE || x > bounds.x1 - CLEARANCE || y > bounds.y1 - CLEARANCE)) continue;
    let clear = true;
    for (let i = 1; i < pts.length && clear; i += 1) {
      const seg = { x1: pts[i - 1][0], y1: pts[i - 1][1], x2: pts[i][0], y2: pts[i][1] };
      if (others.some((o) => distanceToSegment(o, seg) < o.r + CURVE_CLEARANCE + half)) clear = false;
    }
    if (!clear) continue;
    // Leaving a circle radially, a bend never re-enters its own two circles.
    if (pts.slice(2, -2).some(([x, y]) => own.some((o) => Math.hypot(x - o.x, y - o.y) < o.r))) continue;
    if (hitsText(pts)) continue;
    const f = (v) => Math.round(v * 100) / 100;
    return {
      x1: p0[0],
      y1: p0[1],
      x2: p1[0],
      y2: p1[1],
      d: `M${f(p0[0])},${f(p0[1])} Q${f(c[0])},${f(c[1])} ${f(p1[0])},${f(p1[1])}`,
      c,
      curved: true,
    };
  }
  return null;
}
