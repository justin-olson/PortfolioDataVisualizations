// Visual audit of the Portfolio Risk Explorer in a real browser.
//
//   npm run audit:visual                  full matrix (about 1.5 minutes)
//   npm run audit:visual -- --quick       one width/theme, 7 holdings (about 15 seconds)
//   npm run audit:visual -- --selftest    inject known defects and prove each one is caught
//   npm run audit:visual -- --inject=wide a normal --quick run with one defect injected (exits 1)
//
// Environment: BASE_URL (default http://127.0.0.1:4173, i.e. `vite preview`, which proxies /api to
// the backend), CHROME_PATH (use this Chrome binary instead of the installed Chrome channel),
// AUDIT_OUT (output directory, default corr-app/visual-audit-output).
//
// FAILING checks (exit 1): console or page errors; the document wider than the viewport or a
// visible element off-screen to the side; text less than 90% visible (clipped by an overflow:hidden
// ancestor or an svg viewport; scroll containers are exempt) or overlapping; SVG text below 4.5:1
// (3:1 large) against what is drawn behind it (a stroke-only shape counts by its stroke), which axe
// does not check; network legibility (a drawn link line, straight or bent and sampled along its
// length, crossing text or a heading bar; the selection halo touching another circle; a label
// reaching its group ring; circles overlapping each other); axe violations of impact serious or
// critical (wcag2a, wcag2aa, wcag21aa, wcag22aa); at 360 px, "Share of risk" cells missing or not
// visible. A state the audit means to photograph (selected, out of date, loading, errors, what-if,
// reload) must be reached or the run fails; that failure is tagged with the standard row it
// affects, e.g. "[4.1]". Console errors fail everywhere except the browser's own /api failure
// reports in the states that provoke them. REPORT-ONLY checks never fail the run but say "report:
// not met": font sizes (2.2), tap targets (5.3), whether a reload keeps the portfolio (1.5), axe
// moderate and minor.
import { chromium } from 'playwright-core';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const here = path.dirname(fileURLToPath(import.meta.url));
const axePath = require.resolve('axe-core/axe.min.js');

const args = process.argv.slice(2);
const SELFTEST = args.includes('--selftest');
const QUICK = args.includes('--quick');
const INJECT = (args.find((a) => a.startsWith('--inject=')) || '').slice(9) || null;
const BASE_URL = (process.env.BASE_URL || 'http://127.0.0.1:4173').replace(/\/$/, '') + '/';
const OUT = path.resolve(process.env.AUDIT_OUT || path.join(here, '..', 'visual-audit-output'));

// Entries here are never added silently: each names a selector-free reason and is printed in
// summary.md. The list is empty on purpose; fix the heuristic or the UI instead.
const ALLOWLIST = [];
// A state that provokes console errors on purpose names exactly which ones to drop, never "any":
//   network : the browser's own failure report for an /api request (the server is unreachable)
//   http4xx : the browser's report of an HTTP 4xx answer from /api (the API refuses a bad portfolio)
// Anything else, an application console.error or a React warning included, still fails.
function expectedError(entry, exclude) {
  const onApi = /\/api\//.test(entry.url || '');
  if (exclude === 'network') return onApi && /Failed to load resource|net::ERR_/.test(entry.text);
  if (exclude === 'http4xx') return onApi && /Failed to load resource: the server responded with a status of 4\d\d/.test(entry.text);
  return false;
}

const WIDTHS = [360, 768, 1440];
const THEMES = ['light', 'dark'];
const USABLE = [
  'DEMO-BROAD', 'DEMO-TECHA', 'DEMO-TECHB', 'DEMO-BOND', 'DEMO-GOLD', 'DEMO-SMALL', 'DEMO-CLOUD',
  'DEMO-CHIPS', 'DEMO-APPS', 'DEMO-UTIL', 'DEMO-REIT', 'DEMO-LONGBOND', 'DEMO-STAPLE', 'DEMO-HEALTH',
  'DEMO-TELCO', 'DEMO-OIL', 'DEMO-MINER', 'DEMO-GRAIN', 'DEMO-CAT', 'DEMO-MACRO',
];
const PORTFOLIOS = {
  1: ['DEMO-BROAD'],
  7: ['DEMO-BROAD', 'DEMO-TECHA', 'DEMO-BOND', 'DEMO-GOLD', 'DEMO-STAPLE', 'DEMO-OIL', 'DEMO-MACRO'],
  20: USABLE,
};

fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

// ---------------------------------------------------------------- in-page checks
// Runs in the browser. Everything is measured on what is actually visible: text that is not
// rendered (display none, closed <details>, visually hidden) or that sits outside its clipping
// ancestor is ignored, and two text boxes count as overlapping only when most of the smaller one is
// covered (adjacent lines of tight line-height touch by a few pixels and are not overlap).
function inPageChecks() {
  const vw = window.innerWidth;
  const res = {
    docOverflow: null, offscreen: [], clipped: [], overlaps: [], shareVisible: null,
    fontSizes: [], minFont: null, smallTargets: [], shortMainActions: [],
    svgContrast: [], circleOverlaps: [],
    net: { lineText: [], haloTouch: [], wideLabelRing: [], ringClip: [] }, // network legibility
    lines: { straight: 0, bent: 0 }, // link lines examined
  };
  const label = (el) => {
    const c = typeof el.className === 'string' ? el.className : el.className?.baseVal || '';
    const t = (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 40);
    return `${el.tagName.toLowerCase()}${c ? '.' + c.trim().split(/\s+/).join('.') : ''} "${t}"`;
  };
  // Short place name for a message: the nearest section id plus the element's tag and class.
  const where = (el) => {
    const c = typeof el.className === 'string' ? el.className : el.className?.baseVal || '';
    const sec = el.closest('section')?.getAttribute('aria-labelledby') || '';
    return `${sec ? sec + ' ' : ''}${el.tagName.toLowerCase()}${c ? '.' + c.trim().split(/\s+/)[0] : ''}`;
  };
  const notRendered = (el) => {
    for (let e = el; e && e.nodeType === 1; e = e.parentElement) {
      const cs = getComputedStyle(e);
      if (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0') return true;
      if (e.classList.contains('sr-only')) return true;
      if (e.tagName === 'DETAILS' && !e.open && !el.closest('summary')) return true;
    }
    return false;
  };
  // The part of `r` not clipped away by an ancestor with overflow other than visible.
  const visibleRect = (el, r) => {
    let { left, right, top, bottom } = r;
    for (let a = el.parentElement; a && a !== document.body && a !== document.documentElement; a = a.parentElement) {
      const cs = getComputedStyle(a);
      const cx = cs.overflowX !== 'visible';
      const cy = cs.overflowY !== 'visible';
      if (!cx && !cy) continue;
      const ar = a.getBoundingClientRect();
      if (cx) { left = Math.max(left, ar.left); right = Math.min(right, ar.right); }
      if (cy) { top = Math.max(top, ar.top); bottom = Math.min(bottom, ar.bottom); }
    }
    return right - left > 0.5 && bottom - top > 0.5 ? { left, right, top, bottom } : null;
  };
  // Like visibleRect, but only ancestors that really cut content off (overflow hidden or clip, and
  // the viewport of an inner <svg>) count. An overflow:auto or scroll container is a scroll region:
  // text beyond its edge is reachable, so it is not "clipped".
  const strictRect = (el, r) => {
    let { left, right, top, bottom } = r;
    for (let a = el.parentElement; a && a !== document.body && a !== document.documentElement; a = a.parentElement) {
      const cs = getComputedStyle(a);
      const cx = ['hidden', 'clip'].includes(cs.overflowX);
      const cy = ['hidden', 'clip'].includes(cs.overflowY);
      if (!cx && !cy) continue;
      const ar = a.getBoundingClientRect();
      if (cx) { left = Math.max(left, ar.left); right = Math.min(right, ar.right); }
      if (cy) { top = Math.max(top, ar.top); bottom = Math.min(bottom, ar.bottom); }
    }
    return right > left && bottom > top ? { left, right, top, bottom } : null;
  };
  const de = document.documentElement;
  if (de.scrollWidth > vw + 1 || document.body.scrollWidth > vw + 1) {
    res.docOverflow = Math.max(de.scrollWidth, document.body.scrollWidth);
  }
  // Elements pushed past either side of the viewport.
  for (const el of document.body.querySelectorAll('*')) {
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2 || notRendered(el)) continue;
    const v = visibleRect(el, r);
    if (!v) continue;
    if (v.right > vw + 1 || v.left < -1) res.offscreen.push(`${label(el)} left=${Math.round(v.left)} right=${Math.round(v.right)}`);
    // Text cut off by the element's own overflow.
    if (el instanceof HTMLElement && [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim())) {
      const cs = getComputedStyle(el);
      const clipsX = ['hidden', 'clip'].includes(cs.overflowX) || cs.textOverflow === 'ellipsis';
      const clipsY = ['hidden', 'clip'].includes(cs.overflowY);
      if ((clipsX && el.scrollWidth > el.clientWidth + 1) || (clipsY && el.scrollHeight > el.clientHeight + 1)) {
        res.clipped.push(`${label(el)} ${el.scrollWidth}x${el.scrollHeight} in ${el.clientWidth}x${el.clientHeight}`);
      }
    }
  }
  // Visible text boxes: one per text-node line and per SVG <text>.
  const boxes = [];
  const sizes = new Set();
  const rectPoly = (r) => [[r.left, r.top], [r.right, r.top], [r.right, r.bottom], [r.left, r.bottom]];
  // Text boxes are polygons: rotated SVG labels (the heatmap's column names) have tilted boxes whose
  // axis-aligned bounds overlap even though the letters do not.
  const addBox = (el, r, text, svgScale = 1, poly = rectPoly(r)) => {
    if (r.width <= 1 || r.height <= 1) return;
    // Rendered text that an overflow:hidden ancestor (or an svg's own viewport) cuts off.
    const sv = strictRect(el, r);
    const frac = sv ? ((sv.right - sv.left) * (sv.bottom - sv.top)) / (r.width * r.height) : 0;
    if (frac < 0.9) res.clipped.push(`"${text.trim().slice(0, 30)}" (${where(el)}) only ${Math.round(frac * 100)}% visible`);
    const v = visibleRect(el, r);
    if (!v) return;
    boxes.push({ el, ...v, poly, t: text.trim().slice(0, 30) });
    const px = Math.round(parseFloat(getComputedStyle(el).fontSize) * svgScale * 10) / 10;
    sizes.add(px);
  };
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const p = n.parentElement;
    if (!n.textContent.trim() || !p || p.closest('script, style, option, title, svg') || notRendered(p)) continue;
    const rg = document.createRange();
    rg.selectNodeContents(n);
    for (const r of rg.getClientRects()) addBox(p, r, n.textContent);
  }
  for (const t of document.querySelectorAll('svg text')) {
    if (!t.textContent.trim() || notRendered(t)) continue;
    const svg = t.ownerSVGElement;
    const vb = svg.viewBox?.baseVal;
    const scale = vb && vb.width ? svg.getBoundingClientRect().width / vb.width : 1;
    const bb = t.getBBox();
    const m = t.getScreenCTM();
    const poly = [[bb.x, bb.y], [bb.x + bb.width, bb.y], [bb.x + bb.width, bb.y + bb.height], [bb.x, bb.y + bb.height]].map(([x, y]) => [
      m.a * x + m.c * y + m.e, m.b * x + m.d * y + m.f,
    ]);
    addBox(t, t.getBoundingClientRect(), t.textContent, scale, poly);
  }
  // Fraction of polygon p (sampled on a grid) that lies inside convex polygon q.
  const inside = (pt, q) => {
    let sign = 0;
    for (let i = 0; i < q.length; i++) {
      const [x1, y1] = q[i];
      const [x2, y2] = q[(i + 1) % q.length];
      const cr = (x2 - x1) * (pt[1] - y1) - (y2 - y1) * (pt[0] - x1);
      if (cr !== 0) { if (sign && Math.sign(cr) !== sign) return false; sign = Math.sign(cr); }
    }
    return true;
  };
  const covered = (p, q) => {
    let hit = 0;
    const N = 8;
    const M = 3;
    for (let i = 0; i < N; i++) for (let j = 0; j < M; j++) {
      const u = (i + 0.5) / N;
      const v = (j + 0.5) / M;
      const top = [p[0][0] + (p[1][0] - p[0][0]) * u, p[0][1] + (p[1][1] - p[0][1]) * u];
      const bot = [p[3][0] + (p[2][0] - p[3][0]) * u, p[3][1] + (p[2][1] - p[3][1]) * u];
      if (inside([top[0] + (bot[0] - top[0]) * v, top[1] + (bot[1] - top[1]) * v], q)) hit++;
    }
    return hit / (N * M);
  };
  res.fontSizes = [...sizes].sort((a, b) => a - b);
  res.minFont = res.fontSizes.length ? res.fontSizes[0] : null;
  boxes.sort((a, b) => a.left - b.left);
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length && boxes[j].left < boxes[i].right; j++) {
      const a = boxes[i];
      const b = boxes[j];
      if (a.el === b.el || a.el.contains(b.el) || b.el.contains(a.el)) continue;
      if (Math.min(a.right, b.right) - Math.max(a.left, b.left) <= 0 || Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) <= 0) continue;
      if (covered(a.poly, b.poly) > 0.4 || covered(b.poly, a.poly) > 0.4) res.overlaps.push(`"${a.t}" (${where(a.el)}) x "${b.t}" (${where(b.el)})`);
    }
  }
  res.overlaps = [...new Set(res.overlaps)];
  res.clipped = [...new Set(res.clipped)];

  // ---- SVG text contrast (axe does not look at SVG text). Effective text colour, with fill alpha and
  // every ancestor's opacity, against the colour composited from the shapes under it.
  const parse = (s) => {
    const m = /rgba?\(([^)]+)\)/.exec(s || '');
    if (!m) return null;
    const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number);
    return [p[0], p[1], p[2], p.length > 3 ? p[3] : 1];
  };
  const chain = (el) => {
    let o = 1;
    for (let e = el; e && e.nodeType === 1; e = e.parentElement) o *= parseFloat(getComputedStyle(e).opacity);
    return o;
  };
  const over = (top, bottom, a) => [0, 1, 2].map((i) => top[i] * a + bottom[i] * (1 - a));
  const lum = (c) => {
    const f = c.map((v) => { const x = v / 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4; });
    return 0.2126 * f[0] + 0.7152 * f[1] + 0.0722 * f[2];
  };
  const ratio = (a, b) => { const l1 = lum(a); const l2 = lum(b); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); };
  const SHAPES = new Set(['circle', 'rect', 'ellipse', 'path', 'polygon', 'line', 'polyline']);
  const backdropAt = (x, y, self) => {
    const layers = [];
    for (const e of document.elementsFromPoint(x, y)) {
      if (e === self || e.tagName.toLowerCase() === 'text' || e.closest('text')) continue;
      const cs = getComputedStyle(e);
      let c = null;
      let a = 0;
      if (e instanceof SVGElement) {
        if (!SHAPES.has(e.tagName.toLowerCase())) continue;
        if (cs.fill !== 'none') {
          c = parse(cs.fill);
          a = c ? c[3] * parseFloat(cs.fillOpacity) * chain(e) : 0;
        } else if (cs.stroke !== 'none') {
          // A shape with no fill is only hit where its stroke is, so the stroke is what lies behind.
          c = parse(cs.stroke);
          a = c ? c[3] * parseFloat(cs.strokeOpacity) * chain(e) : 0;
        } else continue;
      } else {
        c = parse(cs.backgroundColor);
        a = c ? c[3] * chain(e) : 0;
      }
      if (c && a > 0) layers.push({ c, a });
    }
    let bg = [255, 255, 255];
    for (const l of layers.reverse()) bg = over(l.c, bg, l.a);
    return bg;
  };
  const sy = window.scrollY;
  const seenText = new Set();
  for (const t of document.querySelectorAll('svg text')) {
    const txt = t.textContent.trim();
    if (!txt || notRendered(t)) continue;
    const r = t.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) continue;
    // elementsFromPoint only sees the viewport: bring the text into view first.
    if (r.bottom < 4 || r.top > window.innerHeight - 4) window.scrollTo(0, window.scrollY + r.top - window.innerHeight / 2);
    const rr = t.getBoundingClientRect();
    const cs = getComputedStyle(t);
    const fill = parse(cs.fill);
    if (!fill) continue;
    const alpha = fill[3] * parseFloat(cs.fillOpacity) * chain(t);
    const svg = t.ownerSVGElement;
    const vb = svg.viewBox?.baseVal;
    const scale = vb && vb.width ? svg.getBoundingClientRect().width / vb.width : 1;
    const px = parseFloat(cs.fontSize) * scale;
    const need = px >= 24 || (px >= 18.66 && parseInt(cs.fontWeight, 10) >= 700) ? 3 : 4.5;
    let worst = Infinity;
    for (const f of [0.2, 0.5, 0.8]) {
      const x = rr.left + rr.width * f;
      const y = rr.top + rr.height / 2;
      if (x < 0 || y < 0 || x > window.innerWidth || y > window.innerHeight) continue;
      const bg = backdropAt(x, y, t);
      worst = Math.min(worst, ratio(over(fill, bg, alpha), bg));
    }
    const key = `${txt}|${Math.round(worst * 100)}`;
    if (worst < need && !seenText.has(key)) {
      seenText.add(key);
      res.svgContrast.push(`"${txt.slice(0, 30)}" (${where(t)}) ${worst.toFixed(2)}:1, needs ${need}:1`);
    }
  }
  window.scrollTo(0, sy);

  // ---- Network geometry: circles overlapping, lines crossing text or bars, the selection halo
  // touching a circle, labels reaching the group ring. All of them fail the run.
  const marks = [...document.querySelectorAll('svg.network g.net-node')].map((g) => {
    const m = g.querySelector('circle.mark');
    const r = m.getBoundingClientRect();
    return { id: (g.getAttribute('aria-label') || '').split(',')[0], cx: r.left + r.width / 2, cy: r.top + r.height / 2, r: r.width / 2, sel: g.classList.contains('selected') };
  });
  for (let i = 0; i < marks.length; i++) for (let j = i + 1; j < marks.length; j++) {
    const a = marks[i]; const b = marks[j];
    if (Math.hypot(a.cx - b.cx, a.cy - b.cy) < a.r + b.r - 0.5) res.circleOverlaps.push(`${a.id} x ${b.id}`);
  }
  const net = document.querySelector('svg.network');
  if (net && marks.length) {
    // lines against text boxes and the capital/risk bars of the group headings (Liang-Barsky)
    const targets = boxes.filter((b) => b.el.closest('svg.network')).map((b) => ({ left: b.left, right: b.right, top: b.top, bottom: b.bottom, t: b.t }));
    for (const rc of net.querySelectorAll('.group-head rect')) {
      const q = rc.getBoundingClientRect();
      targets.push({ left: q.left, right: q.right, top: q.top, bottom: q.bottom, t: `bar in ${rc.closest('.group-head')?.querySelector('.group-label')?.textContent || 'group'}` });
    }
    const hits = (x1, y1, x2, y2, b) => {
      let t0 = 0; let t1 = 1;
      const dx = x2 - x1; const dy = y2 - y1;
      for (const [p, q] of [[-dx, x1 - b.left], [dx, b.right - x1], [-dy, y1 - b.top], [dy, b.bottom - y1]]) {
        if (p === 0) { if (q < 0) return false; } else { const r = q / p; if (p < 0) { if (r > t1) return false; if (r > t0) t0 = r; } else { if (r < t0) return false; if (r < t1) t1 = r; } }
      }
      return true;
    };
    // The path actually drawn, straight or bent: sampled every 4 px along its length.
    for (const l of net.querySelectorAll('.links line, .links path')) {
      if (l.tagName === 'path') res.lines.bent++; else res.lines.straight++;
      const m = l.getScreenCTM();
      const len = l.getTotalLength();
      const n = Math.max(2, Math.ceil(len / 4));
      const pts = [];
      for (let i = 0; i <= n; i++) { const p = l.getPointAtLength((len * i) / n); pts.push([m.a * p.x + m.c * p.y + m.e, m.b * p.x + m.d * p.y + m.f]); }
      for (const b of targets) {
        for (let i = 1; i < pts.length; i++) {
          if (hits(pts[i - 1][0], pts[i - 1][1], pts[i][0], pts[i][1], b)) { res.net.lineText.push(`${l.tagName === 'path' ? 'curved line' : 'line'} crosses "${b.t}"`); break; }
        }
      }
    }
    // the selection halo (focus ring, r + 4) touching another circle
    for (const a of marks.filter((k) => k.sel)) for (const b of marks) {
      if (b === a) continue;
      const d = Math.hypot(a.cx - b.cx, a.cy - b.cy);
      if (d < a.r + 4 + b.r + 0.5 && d >= a.r + b.r - 0.5) res.net.haloTouch.push(`${a.id} halo touches ${b.id}`);
    }
    // a group ring or a holding circle cut off by the edge of the chart (1 px for strokes)
    const sb = net.getBoundingClientRect();
    for (const c of net.querySelectorAll('circle.group-ring, circle.mark')) {
      if (c.closest('.net-legend')) continue;
      const q = c.getBoundingClientRect();
      if (q.left < sb.left - 1 || q.right > sb.right + 1 || q.top < sb.top - 1 || q.bottom > sb.bottom + 1) {
        const id = c.classList.contains('mark') ? (c.closest('g')?.getAttribute('aria-label') || '').split(',')[0] : 'group ring';
        res.net.ringClip.push(`${id} runs ${Math.round(Math.max(sb.left - q.left, q.right - sb.right, sb.top - q.top, q.bottom - sb.bottom))} px past the chart edge`);
      }
    }
    // a label (name or value) that is not inside its circle and reaches the group ring
    const rings = [...net.querySelectorAll('circle.group-ring')].map((c) => { const q = c.getBoundingClientRect(); return { cx: q.left + q.width / 2, cy: q.top + q.height / 2, r: q.width / 2 }; });
    [...net.querySelectorAll('.net-labels .net-label')].forEach((g, i) => {
      const m = marks[i];
      if (!m) return;
      const ring = rings.find((rg) => Math.hypot(rg.cx - m.cx, rg.cy - m.cy) < rg.r);
      if (!ring) return;
      for (const t of g.querySelectorAll('text')) {
        const q = t.getBoundingClientRect();
        const corners = [[q.left, q.top], [q.right, q.top], [q.left, q.bottom], [q.right, q.bottom]];
        if (corners.every(([x, y]) => Math.hypot(x - m.cx, y - m.cy) <= m.r)) continue; // inside its circle
        const far = Math.max(...corners.map(([x, y]) => Math.hypot(x - ring.cx, y - ring.cy)));
        if (far > ring.r - 1) res.net.wideLabelRing.push(`${t.textContent} label reaches the group ring`);
      }
    });
    for (const k of Object.keys(res.net)) res.net[k] = [...new Set(res.net[k])];
  }
  // Report-only: tap targets, and main actions on phones.
  const controls = 'button, a[href], input:not([type=hidden]), select, textarea, summary, [role=button]';
  for (const el of document.querySelectorAll(controls)) {
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2 || notRendered(el) || el.closest('svg')) continue;
    if (r.width < 24 || r.height < 24) res.smallTargets.push(`${label(el)} ${Math.round(r.width)}x${Math.round(r.height)}`);
  }
  if (vw <= 768) {
    for (const el of document.querySelectorAll('button.primary, .whatif-add button[type=submit]')) {
      const r = el.getBoundingClientRect();
      if (r.height > 1 && !notRendered(el) && r.height < 44) res.shortMainActions.push(`${label(el)} ${Math.round(r.height)}px tall`);
    }
  }
  // 5.1: the share of risk stays visible on a phone.
  const shareCells = [...document.querySelectorAll('.risk-table td[data-label="Share of risk"]')].filter(
    (c) => c.closest('section')?.querySelector('#risk-h'),
  );
  if (shareCells.length) {
    res.shareVisible = shareCells.every((c) => {
      const r = c.getBoundingClientRect();
      return r.width > 1 && r.left >= -1 && r.right <= vw + 1 && !notRendered(c) && c.textContent.trim().length > 0;
    });
  }
  return res;
}

async function axeRun(page) {
  if (!(await page.evaluate(() => !!window.axe))) await page.addScriptTag({ path: axePath });
  return page.evaluate(async () => {
    const x = await window.axe.run(document, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21aa', 'wcag22aa'] },
    });
    return x.violations.map((v) => ({
      id: v.id, impact: v.impact, n: v.nodes.length,
      nodes: v.nodes.slice(0, 3).map((n) => n.target.join(' ')),
    }));
  });
}

// ---------------------------------------------------------------- harness
const snapshots = [];
const failures = [];
let browser;

async function launch() {
  const opts = process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' };
  browser = await chromium.launch(opts);
}

async function newPage(width, theme, { block, exclude } = {}) {
  const ctx = await browser.newContext({
    viewport: { width, height: 900 }, colorScheme: theme, reducedMotion: 'reduce', deviceScaleFactor: 1,
  });
  const page = await ctx.newPage();
  page.bucket = [];
  page.exclude = exclude || null;
  page.on('console', (m) => { if (m.type() === 'error') page.bucket.push({ text: m.text(), url: m.location().url }); });
  page.on('pageerror', (e) => page.bucket.push({ text: `pageerror: ${e.message}`, url: '' }));
  if (block) await page.route('**/api/**', (r) => r.abort());
  return page;
}

const unexpectedErrors = (page) => page.bucket.splice(0).filter((e) => !expectedError(e, page.exclude));

// End of a scenario: give late console errors a moment to arrive, then attribute them to it.
async function finish(page, name) {
  await page.waitForTimeout(400);
  for (const e of unexpectedErrors(page)) failures.push(`${name}: console/page error after the last snapshot: ${e.text.slice(0, 160)}`);
  await page.context().close();
}

// A state the audit meant to photograph must really have been reached.
// `row` is the launch standard the state belongs to; it leads the message and the summary row.
function reached(name, ok, what, row) {
  if (!ok) failures.push(`[${row}] ${name}: state not reached: ${what}`);
  return ok;
}

// Run one scenario; one that cannot be set up is a failure, not a crash of the whole audit.
async function step(name, fn, row) {
  try { await fn(); } catch (e) { failures.push(`[${row}] ${name}: state not reached: ${String(e.message).split('\n')[0]}`); }
}

async function emptyRowCount(page) {
  return page.getByLabel(/^Ticker \d+$/).count();
}

async function fillPortfolio(page, tickers) {
  await page.goto(BASE_URL);
  await page.getByLabel('Ticker 1', { exact: true }).waitFor();
  let n = await emptyRowCount(page);
  while (n < tickers.length) { await page.getByRole('button', { name: '+ Add holding' }).click(); n++; }
  while (n > tickers.length) { await page.getByRole('button', { name: `Delete row ${n}` }).click(); n--; }
  for (let i = 0; i < tickers.length; i++) await page.getByLabel(`Ticker ${i + 1}`, { exact: true }).fill(tickers[i]);
  // Lookups run on blur and may rewrite the rows when they finish: let them settle first.
  await page.getByLabel(`Ticker ${tickers.length}`, { exact: true }).blur();
  await page.waitForFunction(() => !document.querySelector('.builder')?.textContent.includes('Checking'), null, { timeout: 30000 });
  await page.waitForTimeout(300);
  await page.getByRole('button', { name: 'Equal weight' }).click();
}

async function analyze(page) {
  await page.getByRole('button', { name: /^(Analyze risk|Re-analyze)$/ }).click();
  await page.getByRole('heading', { name: 'Where the risk comes from' }).waitFor({ timeout: 60000 });
  await settle(page);
}

// Wait until the network layout stops moving (it is a force simulation).
async function settle(page) {
  let last = '';
  for (let i = 0; i < 30; i++) {
    const cur = await page.evaluate(() =>
      [...document.querySelectorAll('svg.network g.net-node')].map((g) => g.getAttribute('transform')).join(';'),
    );
    if (cur && cur === last) return;
    last = cur;
    await page.waitForTimeout(150);
  }
}

// One measured snapshot: layout checks, axe, screenshot, console errors seen since the last one.
async function capture(page, meta, { full = false, shot = null, lines = null } = {}) {
  const dom = await page.evaluate(inPageChecks);
  const axe = await axeRun(page);
  const errors = unexpectedErrors(page);
  const id = `${meta.width}-${meta.theme}-${meta.holdings ?? 0}h-${meta.state}`;
  const file = `${id}.png`;
  if (shot !== false) await (shot ? shot.screenshot({ path: path.join(OUT, file) }) : page.screenshot({ path: path.join(OUT, file), fullPage: full }));
  const fail = [];
  if (dom.docOverflow) fail.push(`document is ${dom.docOverflow}px wide in a ${meta.width}px viewport`);
  for (const o of dom.offscreen.slice(0, 5)) fail.push(`off-screen: ${o}`);
  for (const o of dom.clipped.slice(0, 5)) fail.push(`clipped text: ${o}`);
  for (const o of dom.overlaps.slice(0, 5)) fail.push(`overlapping text: ${o}`);
  for (const o of dom.svgContrast.slice(0, 5)) fail.push(`low-contrast svg text: ${o}`);
  for (const o of dom.circleOverlaps.slice(0, 5)) fail.push(`overlapping circles: ${o}`);
  for (const k of ['lineText', 'haloTouch', 'wideLabelRing', 'ringClip']) for (const o of dom.net[k].slice(0, 5)) fail.push(`network legibility: ${o}`);
  for (const v of axe.filter((x) => ['serious', 'critical'].includes(x.impact))) {
    fail.push(`axe ${v.impact} ${v.id} (${v.n}): ${v.nodes.join(' | ')}`);
  }
  for (const e of errors.slice(0, 5)) fail.push(`console/page error: ${e.text.slice(0, 160)}`);
  // The network checks must have had something to look at: a snapshot that should show lines (wide,
  // with 7 or 20 holdings, or with a holding selected) and drew none would pass them vacuously.
  const wantsLines = lines ?? (meta.state === 'selected' || (meta.state === 'analyzed' && meta.width >= 768 && [7, 20].includes(meta.holdings)));
  if (wantsLines && dom.lines.straight + dom.lines.bent === 0) fail.push('network legibility: no link line was drawn, so none could be examined');
  if (meta.width === 360 && meta.state === 'analyzed' && dom.shareVisible !== true) {
    fail.push(dom.shareVisible === null ? 'no "Share of risk" cells found in the risk table at 360 px' : '"Share of risk" is not visible in the risk table at 360 px');
  }
  const snap = {
    id, ...meta, file, fail, dom: { fontSizes: dom.fontSizes, minFont: dom.minFont, smallTargets: dom.smallTargets, shortMainActions: dom.shortMainActions, shareVisible: dom.shareVisible, net: dom.net, lines: dom.lines },
    axeMinor: axe.filter((x) => !['serious', 'critical'].includes(x.impact)).map((x) => `${x.id} (${x.impact}, ${x.n})`),
  };
  snapshots.push(snap);
  for (const f of fail) failures.push(`${id}: ${f}`);
  console.log(`${fail.length ? 'FAIL' : 'ok  '} ${id}${fail.length ? '\n      ' + fail.join('\n      ') : ''}`);
  return snap;
}

// ---------------------------------------------------------------- scenarios
async function analyzedMatrix(width, theme, holdings, { extras }) {
  const name = `${width}-${theme}-${holdings}h`;
  const page = await newPage(width, theme);
  await fillPortfolio(page, PORTFOLIOS[holdings]);
  await analyze(page);
  const meta = { width, theme, holdings, state: 'analyzed' };
  await capture(page, meta, { full: true });
  if (extras) {
    // A holding selected in the network (keyboard: Enter on the circle).
    const first = PORTFOLIOS[holdings][0];
    await page.locator(`svg.network g.net-node[aria-label^="${first},"]`).focus();
    await page.keyboard.press('Enter');
    await settle(page);
    reached(name, (await page.locator('svg.network g.net-node.selected').count()) === 1, 'a holding is selected in the network', '4.5');
    const net = page.locator('section', { has: page.locator('#net-h') });
    await capture(page, { ...meta, state: 'selected' }, { shot: net });
  }
  await finish(page, name);
}

async function stateScenarios(width, theme) {
  const holdings = 7;
  const base = { width, theme, holdings };
  const tag = (s) => `${width}-${theme}-${s}`;
  // 4.1 empty landing
  await step(tag('empty'), async () => {
    const page = await newPage(width, theme);
    await page.goto(BASE_URL);
    await page.getByLabel('Ticker 1', { exact: true }).waitFor();
    await page.waitForTimeout(400);
    await capture(page, { ...base, holdings: 0, state: 'empty' }, { full: true });
    await finish(page, tag('empty'));
  }, '4.1');
  // 4.1 loading: the analysis request is held open while we look.
  await step(tag('loading'), async () => {
    const page = await newPage(width, theme);
    await fillPortfolio(page, PORTFOLIOS[holdings]);
    let release;
    const gate = new Promise((r) => { release = r; });
    await page.route('**/api/portfolio/analyze', async (route) => { await gate; await route.continue(); });
    await page.getByRole('button', { name: 'Analyze risk' }).click();
    const busy = page.getByRole('button', { name: 'Analyzing…' });
    await busy.waitFor({ timeout: 10000 });
    reached(tag('loading'), await busy.isDisabled(), 'the button reads "Analyzing…" and is disabled while the request is held', '4.1');
    await page.waitForTimeout(300);
    await capture(page, { ...base, state: 'loading' }, { full: true });
    release();
    await page.getByRole('heading', { name: 'Where the risk comes from' }).waitFor({ timeout: 60000 });
    await finish(page, tag('loading'));
  }, '4.1');
  // 4.1 server unreachable: every /api call is aborted. Only the browser's own failure reports for
  // those /api requests are expected here; an application console.error still fails.
  await step(tag('server-unreachable'), async () => {
    const page = await newPage(width, theme, { block: true, exclude: 'network' });
    await fillPortfolio(page, PORTFOLIOS[holdings]);
    await page.getByRole('button', { name: 'Analyze risk' }).click();
    await page.getByRole('alert').filter({ hasText: 'Cannot reach the analysis server' }).first().waitFor({ timeout: 30000 });
    await page.waitForTimeout(300);
    await capture(page, { ...base, state: 'server-unreachable' }, { full: true });
    await finish(page, tag('server-unreachable'));
  }, '4.1');
  // 4.1 ticker errors: an unknown symbol, a too-new fund and a euro fund.
  await step(tag('ticker-errors'), async () => {
    const page = await newPage(width, theme, { exclude: 'http4xx' });
    await fillPortfolio(page, ['DEMO-BROAD', 'NOSUCHTICKER', 'DEMO-NEWFUND', 'DEMO-EURO']);
    await page.getByLabel('Ticker 4', { exact: true }).blur();
    await page.waitForTimeout(1200);
    await page.getByRole('button', { name: 'Analyze risk' }).click();
    const alert = page.getByRole('alert').filter({ hasText: 'NOSUCHTICKER' }).first();
    await alert.waitFor({ timeout: 30000 });
    reached(tag('ticker-errors'), /DEMO-NEWFUND/.test(await alert.textContent()), 'the error names NOSUCHTICKER and DEMO-NEWFUND', '4.1');
    await page.waitForTimeout(300);
    await capture(page, { ...base, holdings: 4, state: 'ticker-errors' }, { full: true });
    await finish(page, tag('ticker-errors'));
  }, '4.1');
  // 4.5 main path: enter, analyze, out of date, what-if, reload.
  await step(tag('main-path'), async () => {
    const page = await newPage(width, theme);
    await fillPortfolio(page, PORTFOLIOS[holdings]);
    await analyze(page);
    // out of date: change an input after the analysis.
    await page.getByLabel('Weight for DEMO-BROAD (%)', { exact: true }).fill('10');
    await page.waitForTimeout(400);
    reached(tag('out-of-date'), (await page.locator('.results.is-stale').count()) === 1 && (await page.locator('.banner.stale').count()) > 0, 'results are marked out of date, with the stale banner', '4.1');
    await capture(page, { ...base, state: 'out-of-date' }, { full: true });
    await page.getByRole('button', { name: 'Equal weight' }).click();
    await page.getByRole('button', { name: /Re-analyze|Analyze risk/ }).click();
    await page.waitForFunction(() => !document.querySelector('.results.is-stale') && document.querySelector('#risk-h'), null, { timeout: 60000 });
    await settle(page);
    // what-if: add a ticker, then move 10 points from DEMO-BROAD to it.
    const wi = page.locator('section', { has: page.locator('#whatif-h') });
    await wi.getByLabel('Ticker to add to the scenario').fill('DEMO-CLOUD');
    await wi.getByRole('button', { name: 'Add a ticker' }).click();
    await wi.getByLabel('Scenario weight for DEMO-CLOUD (%)').waitFor({ timeout: 15000 });
    const v = parseFloat(await wi.getByLabel('Scenario weight for DEMO-BROAD (%)').inputValue());
    await wi.getByLabel('Scenario weight for DEMO-BROAD (%)').fill(String(Math.round((v - 10) * 100) / 100));
    await wi.getByLabel('Scenario weight for DEMO-CLOUD (%)').fill('10');
    await page.waitForFunction(() => document.querySelector('#whatif-h')?.closest('section')?.textContent.includes('→'), null, { timeout: 15000 });
    await page.waitForTimeout(1500);
    reached(tag('what-if'), (await wi.getByLabel('Scenario weight for DEMO-CLOUD (%)').count()) === 1, 'the added ticker has a row in the what-if table', '4.5');
    await capture(page, { ...base, holdings: 8, state: 'what-if' }, { full: true });
    // reload: does the portfolio survive? (1.5, report only)
    await page.reload();
    await page.getByLabel('Ticker 1', { exact: true }).waitFor();
    await page.waitForTimeout(600);
    reached(tag('after-reload'), await page.evaluate(() => performance.getEntriesByType('navigation')[0]?.type === 'reload'), 'the page was reloaded', '1.5');
    const kept = await page.evaluate(() => {
      const inputs = [...document.querySelectorAll('input[aria-label^="Ticker "]')].filter((i) => /^Ticker \d+$/.test(i.getAttribute('aria-label')));
      return { tickers: inputs.map((i) => i.value).filter(Boolean).length, results: !!document.querySelector('#risk-h') };
    });
    reload.kept = kept.tickers >= PORTFOLIOS[holdings].length;
    reload.detail = `${kept.tickers} of ${PORTFOLIOS[holdings].length} tickers present after reload, results ${kept.results ? 'shown' : 'not shown'}`;
    await capture(page, { ...base, holdings: 0, state: 'after-reload' }, { full: true });
    await finish(page, tag('main-path'));
  }, '4.5');
}
const reload = { kept: null, detail: '' };

// ---------------------------------------------------------------- self-test: known defects
const DEFECTS = {
  wide: {
    expect: (s) => s.fail.some((f) => f.includes('document is ')),
    js: () => { const d = document.createElement('div'); d.textContent = 'injected wide element'; d.style.cssText = 'width:500px;height:20px;background:#fc0'; document.querySelector('.app').appendChild(d); },
  },
  overlap: {
    expect: (s) => s.fail.some((f) => f.startsWith('overlapping text')),
    js: () => {
      for (const t of ['AAAAAAAAAA', 'BBBBBBBBBB']) {
        const s = document.createElement('div'); s.textContent = t; s.style.cssText = 'position:absolute;top:120px;left:20px;font-size:16px;color:#000;background:#fff';
        document.body.appendChild(s);
      }
    },
  },
  clipped: {
    expect: (s) => s.fail.some((f) => f.startsWith('clipped text')),
    js: () => { const d = document.createElement('div'); d.textContent = 'A label that is far too long for its box'; d.style.cssText = 'width:40px;overflow:hidden;white-space:nowrap'; document.querySelector('.app').appendChild(d); },
  },
  nestedclip: {
    // The text sits in a nested span; only an ancestor has overflow:hidden.
    expect: (s) => s.fail.some((f) => f.startsWith('clipped text') && f.includes('% visible')),
    js: () => {
      const d = document.createElement('div');
      d.style.cssText = 'width:60px;overflow:hidden';
      d.innerHTML = '<div><span style="white-space:nowrap">A long label in a nested span</span></div>';
      document.querySelector('.app').appendChild(d);
    },
  },
  svgclip: {
    expect: (s) => s.fail.some((f) => f.startsWith('clipped text') && f.includes('% visible')),
    js: () => {
      const w = document.createElement('div');
      w.innerHTML = '<svg width="200" height="40" style="display:block"><text x="-60" y="25" font-size="14" fill="#111">LONG SVG LABEL THAT STARTS LEFT OF THE VIEWPORT</text></svg>';
      document.querySelector('.app').appendChild(w);
    },
  },
  lowcontrast: {
    expect: (s) => s.fail.some((f) => f.startsWith('low-contrast svg text')),
    js: () => {
      const w = document.createElement('div');
      w.style.cssText = 'background:#fff';
      w.innerHTML = '<svg width="200" height="40" style="display:block"><text x="4" y="25" font-size="14" fill="#ddd">Faint label</text></svg>';
      document.querySelector('.app').appendChild(w);
    },
  },
  circles: {
    expect: (s) => s.fail.some((f) => f.startsWith('overlapping circles')),
    js: () => {
      const g = document.querySelectorAll('svg.network g.net-node');
      g[1].setAttribute('transform', g[0].getAttribute('transform'));
    },
  },
  consoleerror: {
    // An application error must still fail in the state that excludes browser network failures.
    setup: 'unreachable',
    expect: (s) => s.fail.some((f) => f.startsWith('console/page error') && f.includes('app exploded')),
    js: () => { console.error('app exploded'); },
  },
  linetext: {
    // A link line drawn straight through a group heading's bars.
    expect: (s) => s.fail.some((f) => f.startsWith('network legibility') && f.includes('crosses')),
    js: () => {
      const net = document.querySelector('svg.network');
      const bar = net.querySelector('.group-head rect');
      const q = bar.getBBox();
      const l = document.createElementNS('http://www.w3.org/2000/svg', 'line');
      l.setAttribute('class', 'link-line hot pos');
      l.setAttribute('x1', q.x - 20); l.setAttribute('x2', q.x + q.width + 20);
      l.setAttribute('y1', q.y + q.height / 2); l.setAttribute('y2', q.y + q.height / 2);
      l.setAttribute('stroke-width', 2);
      net.querySelector('.links').appendChild(l);
    },
  },
  nolines: {
    // Every drawn link removed from a wide snapshot: the network checks would pass vacuously.
    setup: 'wide',
    lines: true,
    expect: (s) => s.fail.some((f) => f.startsWith('network legibility: no link line was drawn')),
    js: () => { for (const l of document.querySelectorAll('svg.network .links > *')) l.remove(); },
  },
  linepath: {
    // A bent link whose straight chord clears the heading but whose curve runs through the middle of
    // the Capital bar: only sampling the curve itself (not its ends) can see it. The chord is drawn
    // too, as a straight line, and must not be flagged.
    expect: (s) => s.fail.some((f) => f.startsWith('network legibility: curved line crosses')) && !s.fail.some((f) => f.startsWith('network legibility: line crosses')),
    js: () => {
      const net = document.querySelector('svg.network');
      const bar = net.querySelector('.group-head rect');
      const q = bar.getBBox();
      const y0 = q.y - 20; // the bar sits 20 px under the heading's top
      const x1 = q.x - 12; const x2 = q.x + 32; const ye = y0 + 46;
      const add = (tag, attrs) => {
        const e = document.createElementNS('http://www.w3.org/2000/svg', tag);
        e.setAttribute('class', 'link-line hot pos');
        e.setAttribute('stroke-width', 2);
        for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
        net.querySelector('.links').appendChild(e);
      };
      add('path', { d: `M${x1},${ye} Q${(x1 + x2) / 2},${y0 + 1} ${x2},${ye}`, fill: 'none' });
      add('line', { x1, y1: ye, x2, y2: ye });
    },
  },
  halo: {
    // Another circle just outside the selected holding's circle: close enough for its focus ring.
    setup: 'selected',
    expect: (s) => s.fail.some((f) => f.startsWith('network legibility') && f.includes('halo touches')),
    js: () => {
      const nodes = [...document.querySelectorAll('svg.network g.net-node')];
      const a = nodes.find((g) => g.classList.contains('selected'));
      const b = nodes.find((g) => g !== a);
      const ra = a.querySelector('circle.mark').r.baseVal.value;
      const rb = b.querySelector('circle.mark').r.baseVal.value;
      const m = a.transform.baseVal.consolidate().matrix;
      b.setAttribute('transform', `translate(${m.e + ra + rb + 1},${m.f})`);
    },
  },
  labelring: {
    // A group ring pulled in until the widest label under a circle reaches it.
    expect: (s) => s.fail.some((f) => f.startsWith('network legibility') && f.includes('reaches the group ring')),
    js: () => {
      const net = document.querySelector('svg.network');
      const ring = net.querySelector('circle.group-ring');
      const rc = ring.getBoundingClientRect();
      const cx = rc.left + rc.width / 2; const cy = rc.top + rc.height / 2;
      let far = 0;
      for (const t of net.querySelectorAll('.net-labels text')) {
        const q = t.getBoundingClientRect();
        const mx = q.left + q.width / 2; const my = q.top + q.height / 2;
        if (Math.hypot(mx - cx, my - cy) > rc.width / 2) continue;
        for (const [x, y] of [[q.left, q.top], [q.right, q.top], [q.left, q.bottom], [q.right, q.bottom]]) far = Math.max(far, Math.hypot(x - cx, y - cy));
      }
      ring.setAttribute('r', far - 2);
    },
  },
  ringclip: {
    // A group ring pushed out past the left edge of the chart.
    expect: (s) => s.fail.some((f) => f.startsWith('network legibility') && f.includes('past the chart edge')),
    js: () => {
      const ring = document.querySelector('svg.network circle.group-ring');
      ring.setAttribute('cx', Number(ring.getAttribute('r')) - 30);
    },
  },
  strokebackdrop: {
    // Text over a stroke-only shape (fill none): its colour is the stroke's, and it must be counted.
    expect: (s) => s.fail.some((f) => f.startsWith('low-contrast svg text')),
    js: () => {
      const w = document.createElement('div');
      w.innerHTML = '<svg width="200" height="40" style="display:block"><line x1="0" y1="20" x2="200" y2="20" stroke="#333" stroke-width="30" fill="none"/><text x="4" y="25" font-size="14" fill="#444">Label on a stroke</text></svg>';
      document.querySelector('.app').appendChild(w);
    },
  },
  noname: {
    expect: (s) => s.fail.some((f) => f.includes('button-name')),
    js: () => { const b = document.createElement('button'); b.style.cssText = 'width:40px;height:40px'; document.querySelector('.app').appendChild(b); },
  },
};

// A page in the state a defect is injected into: analyzed (default) or server-unreachable.
async function pageFor(defect) {
  if (defect.setup === 'unreachable') {
    const page = await newPage(360, 'light', { block: true, exclude: 'network' });
    await fillPortfolio(page, PORTFOLIOS[7]);
    await page.getByRole('button', { name: 'Analyze risk' }).click();
    await page.getByRole('alert').filter({ hasText: 'Cannot reach the analysis server' }).first().waitFor({ timeout: 30000 });
    return { page, state: 'server-unreachable', width: 360, holdings: 7 };
  }
  const width = defect.setup === 'wide' ? 1440 : 360;
  const page = await newPage(width, 'light');
  await fillPortfolio(page, PORTFOLIOS[7]);
  await analyze(page);
  if (defect.setup === 'selected') {
    await page.locator(`svg.network g.net-node[aria-label^="${PORTFOLIOS[7][0]},"]`).focus();
    await page.keyboard.press('Enter');
    await settle(page);
  }
  return { page, state: 'analyzed', width, holdings: 7 };
}

async function selftest() {
  let missed = 0;
  for (const [name, d] of Object.entries(DEFECTS)) {
    const { page, width } = await pageFor(d);
    await page.evaluate(d.js);
    await page.waitForTimeout(150);
    const before = failures.length;
    const snap = await capture(page, { width, theme: 'light', holdings: 7, state: `selftest-${name}` }, { shot: false, lines: d.lines ?? false });
    const caught = d.expect(snap);
    console.log(`SELFTEST ${name}: ${caught ? 'caught (the run would exit 1)' : 'MISSED'}`);
    if (!caught) missed++;
    failures.length = before; // injected failures are expected; they must not mask the real result
    await page.context().close();
  }
  // A step that cannot reach its state fails the run and names the standard row it affects.
  const before = failures.length;
  await unreachedStep();
  const named = failures.slice(before).some((f) => f.startsWith('[4.1] ') && f.includes('state not reached'));
  console.log(`SELFTEST unreached: ${named ? 'caught (the run would exit 1, naming row 4.1)' : 'MISSED'}`);
  if (!named) missed++;
  failures.length = before;
  return missed;
}

function unreachedStep() {
  return step('selftest-unreached', async () => { throw new Error('the state was never reached'); }, '4.1');
}

// ---------------------------------------------------------------- summary
function status(ok) { return ok ? 'PASS' : 'FAIL'; }
function report(met) { return met ? 'report: met' : 'report: not met'; }
// Findings of steps that could not reach their state carry the standard row they affect, as "[4.1]".
const tagged = (row) => failures.filter((f) => f.startsWith(`[${row}] `));
const stepNote = (row) => (tagged(row).length ? `; ${tagged(row).length} step failure(s): ${tagged(row)[0].slice(0, 120)}` : '');

function writeSummary(elapsedS) {
  const by = (pred) => snapshots.filter(pred);
  const failing = (pred) => by(pred).filter((s) => s.fail.length);
  const at360 = (s) => s.width === 360;
  const sizes = new Set();
  let minFont = Infinity;
  for (const s of snapshots) {
    for (const f of s.dom.fontSizes) sizes.add(f);
    if (s.dom.minFont !== null) minFont = Math.min(minFont, s.dom.minFont);
  }
  const sizeList = [...sizes].sort((a, b) => a - b);
  const perPageMax = Math.max(0, ...snapshots.map((s) => s.dom.fontSizes.length));
  const small = new Map();
  const short = new Map();
  for (const s of snapshots) {
    for (const t of s.dom.smallTargets) small.set(t, (small.get(t) || 0) + 1);
    for (const t of s.dom.shortMainActions) short.set(t, (short.get(t) || 0) + 1);
  }
  const axeMinor = new Map();
  for (const s of snapshots) for (const m of s.axeMinor) axeMinor.set(m, (axeMinor.get(m) || 0) + 1);
  const states = [...new Set(snapshots.map((s) => s.state))];
  const notReached = (n) => failures.some((f) => f.includes('state not reached') && f.includes(n));
  const stateOk = (n) => snapshots.some((s) => s.state === n) && failing((s) => s.state === n).length === 0 && !notReached(n);
  const net = { lineText: 0, haloTouch: 0, wideLabelRing: 0, ringClip: 0 };
  const netWorst = [];
  const examined = { straight: 0, bent: 0, shots: 0 };
  let vacuous = 0;
  for (const s of snapshots) {
    if (!s.dom.net) continue;
    for (const k of Object.keys(net)) net[k] += s.dom.net[k].length;
    if (s.dom.lines.straight + s.dom.lines.bent > 0) examined.shots += 1;
    examined.straight += s.dom.lines.straight;
    examined.bent += s.dom.lines.bent;
    if (s.fail.some((f) => f.startsWith('network legibility: no link line'))) vacuous += 1;
    if (s.dom.net.lineText.length) netWorst.push({ id: s.id, n: s.dom.net.lineText.length, ex: s.dom.net.lineText.slice(0, 2).join('; ') });
  }
  netWorst.sort((a, b) => b.n - a.n);
  const layoutFail = (pred) => failing((s) => pred(s) && s.fail.some((f) => /off-screen|document is|clipped|overlapping|Share of risk/.test(f)));
  const lines = [];
  lines.push('# Visual audit', '');
  lines.push(`Overall: **${failures.length ? 'FAIL' : 'PASS'}** (${snapshots.length} snapshots, ${failures.length} failing findings, ${elapsedS}s). Base URL ${BASE_URL}`, '');
  lines.push('| Standard | Status | Detail |', '|---|---|---|');
  const w360 = by(at360);
  lines.push(`| 5.1 No sideways scroll at 360 px; share of risk visible | ${status(w360.length > 0 && layoutFail(at360).length === 0 && tagged('5.1').length === 0)} | ${w360.length} snapshots at 360 px; document never wider than the viewport, no element off-screen, "Share of risk" cells found and visible in every analyzed snapshot: ${w360.filter((s) => s.state === 'analyzed').every((s) => s.dom.shareVisible === true) ? 'yes' : 'NO'}${stepNote('5.1')} |`);
  const axeFail = snapshots.filter((s) => s.fail.some((f) => f.startsWith('axe ')));
  const svgFail = snapshots.filter((s) => s.fail.some((f) => f.startsWith('low-contrast svg text')));
  lines.push(`| 5.2 WCAG 2.2 AA (axe, plus an SVG text contrast check axe lacks) | ${status(axeFail.length === 0 && svgFail.length === 0)} | serious/critical violations: ${axeFail.length} snapshots affected; SVG text under 4.5:1 (3:1 large): ${svgFail.length} snapshots; moderate/minor (report): ${[...axeMinor.entries()].map(([k, v]) => `${k} in ${v}`).join(', ') || 'none'} |`);
  lines.push(`| 2.2 At most six text sizes, none under 12 px | ${report(perPageMax <= 6 && minFont >= 12)} | ${sizeList.length} distinct sizes across all screens (${sizeList.join(', ')} px), at most ${perPageMax} on one screen; smallest ${Number.isFinite(minFont) ? minFont : 'n/a'} px |`);
  lines.push(`| 5.3 Tap targets 24x24, main actions 44 px tall on phones | ${report(small.size === 0 && short.size === 0)} | ${small.size} control kinds under 24x24${small.size ? ': ' + [...small.keys()].slice(0, 6).join('; ') : ''}; main actions under 44 px at phone widths: ${short.size ? [...short.keys()].join('; ') : 'none'} |`);
  lines.push(`| 1.5 Reload keeps the portfolio | ${reload.kept === null ? 'report: not run' : report(reload.kept)} | ${reload.kept === null ? 'not run' : reload.kept ? 'kept' : 'NOT kept'}: ${reload.detail}${stepNote('1.5')} |`);
  lines.push(`| Network legibility (adjacent to 2.6 and 5.2) | ${status(net.lineText + net.haloTouch + net.wideLabelRing + net.ringClip === 0 && vacuous === 0 && examined.straight + examined.bent > 0 && !snapshots.some((s) => s.fail.some((f) => f.startsWith('overlapping circles'))))} | failing check. Link lines examined: ${examined.straight} straight and ${examined.bent} bent, across ${examined.shots} snapshots (${vacuous} snapshots that should show lines drew none). Drawn link lines (straight or bent, sampled along their length) crossing text or group-heading bars: ${net.lineText} across ${netWorst.length} snapshots; selection halo touching another circle: ${net.haloTouch}; labels reaching the group ring: ${net.wideLabelRing}; rings or circles cut off by the chart edge: ${net.ringClip}; circles overlapping each other: ${snapshots.filter((s) => s.fail.some((f) => f.startsWith('overlapping circles'))).length} snapshots.${netWorst.length ? ` Worst: ${netWorst.slice(0, 3).map((w) => `${w.id} ${w.n} (${w.ex})`).join(' ; ')}.` : ''} |`);
  lines.push(`| 4.1 Empty, loading, error, out-of-date states | ${status(['empty', 'loading', 'server-unreachable', 'ticker-errors', 'out-of-date'].every(stateOk) && tagged('4.1').length === 0)} | each confirmed reached, then clean: ${['empty', 'loading', 'server-unreachable', 'ticker-errors', 'out-of-date'].map((n) => `${n}${stateOk(n) ? '' : ' (missing or failing)'}`).join(', ')}. The design itself is judged from the screenshots.${stepNote('4.1')} |`);
  lines.push(`| 4.5 Real-browser main path | ${status(['analyzed', 'out-of-date', 'what-if', 'after-reload'].every((n) => snapshots.some((s) => s.state === n)) && failures.length === 0)} | enter, analyze, out-of-date, what-if, reload ran in Chrome${stepNote('4.5')} |`, '');
  lines.push('## Coverage', '');
  lines.push(`- Widths ${[...new Set(snapshots.map((s) => s.width))].join(', ')} px; themes ${[...new Set(snapshots.map((s) => s.theme))].join(', ')}; holdings in analyzed state: ${[...new Set(by((s) => s.state === 'analyzed').map((s) => s.holdings))].join(', ')}.`);
  lines.push(`- States: ${states.join(', ')}.`);
  lines.push(`- Allowlist: ${ALLOWLIST.length ? ALLOWLIST.map((a) => `${a.selector}: ${a.reason}`).join('; ') : 'none'}.`);
  lines.push(`- Expected console errors excluded: server-unreachable state, only the browser's failure reports for /api requests; ticker-errors state, only HTTP 4xx reports for /api requests; an application console.error fails everywhere.`, '');
  if (failures.length) { lines.push('## Failing findings', '', ...failures.slice(0, 60).map((f) => `- ${f}`), ''); }
  lines.push('## Snapshots', '', '| id | result | file |', '|---|---|---|');
  for (const s of snapshots) lines.push(`| ${s.id} | ${s.fail.length ? 'FAIL' : 'ok'} | ${s.file} |`);
  fs.writeFileSync(path.join(OUT, 'summary.md'), lines.join('\n') + '\n');
  fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify({ baseUrl: BASE_URL, failures, reload, allowlist: ALLOWLIST, snapshots }, null, 1));
}

// ---------------------------------------------------------------- main
const t0 = Date.now();
try {
  await launch();
  if (SELFTEST) {
    const missed = await selftest();
    console.log(missed ? `\nSELFTEST FAILED: ${missed} defect(s) not caught` : '\nSELFTEST OK: every injected defect is caught');
    await browser.close();
    process.exit(missed ? 1 : 0);
  }
  if (INJECT) {
    const d = DEFECTS[INJECT];
    if (INJECT === 'unreached') await unreachedStep();
    else if (!d) throw new Error(`unknown --inject=${INJECT}; use ${[...Object.keys(DEFECTS), 'unreached'].join(', ')}`);
    else {
      const { page, state, width, holdings } = await pageFor(d);
      await page.evaluate(d.js);
      await page.waitForTimeout(150);
      await capture(page, { width, theme: 'light', holdings, state }, { full: true, lines: d.lines });
    }
  } else if (QUICK) {
    await step('360-light-7h', () => analyzedMatrix(360, 'light', 7, { extras: true }), '5.1');
    await stateScenarios(360, 'light');
  } else {
    // Full matrix of the analyzed state: every width x theme x portfolio size (18 runs). Selected
    // holding, and the other states, on two contrasting configurations to keep the run short.
    for (const width of WIDTHS) for (const theme of THEMES) for (const holdings of [1, 7, 20]) {
      // A holding is selected on 360 light, 1440 dark, and (the most crowded width) 768 light with 20.
      const extras = ((width === 360 && theme === 'light') || (width === 1440 && theme === 'dark')) && holdings !== 1
        || (width === 768 && theme === 'light' && holdings === 20);
      await step(`${width}-${theme}-${holdings}h`, () => analyzedMatrix(width, theme, holdings, { extras }), '5.1');
    }
    await stateScenarios(360, 'light');
    await stateScenarios(1440, 'dark');
  }
} catch (e) {
  failures.push(`audit crashed: ${e.message}`);
  console.error(e);
} finally {
  await browser?.close().catch(() => {});
}
const elapsed = Math.round((Date.now() - t0) / 1000);
writeSummary(elapsed);
console.log(`\n${failures.length ? 'FAILED' : 'PASSED'}: ${snapshots.length} snapshots, ${failures.length} failing findings, ${elapsed}s. Output: ${OUT}`);
process.exit(failures.length ? 1 : 0);
