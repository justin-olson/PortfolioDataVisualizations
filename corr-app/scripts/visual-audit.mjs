// Visual audit of the Portfolio Risk Explorer in a real browser.
//
//   npm run audit:visual                  full matrix (about 4 minutes)
//   npm run audit:visual -- --quick       one width/theme, 7 holdings (about 30 seconds)
//   npm run audit:visual -- --selftest    inject known defects and prove each one is caught
//   npm run audit:visual -- --inject=wide a normal --quick run with one defect injected (exits 1)
//
// Environment: BASE_URL (default http://127.0.0.1:4173, i.e. `vite preview`, which proxies /api to
// the backend), CHROME_PATH (use this Chrome binary instead of the installed Chrome channel),
// AUDIT_OUT (output directory, default corr-app/visual-audit-output).
//
// FAILING checks (exit 1): console or page errors; the document wider than the viewport or a
// visible element off-screen to the side; clipped or overlapping visible text; axe violations of
// impact serious or critical (wcag2a, wcag2aa, wcag21aa, wcag22aa); at 360 px, "Share of risk" not
// visible in the risk table. REPORT-ONLY checks never fail the run: font sizes (2.2), small tap
// targets (5.3), whether a reload keeps the portfolio (1.5), axe moderate and minor.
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
// Console messages that are the browser's own report of an expected HTTP error answer, only
// for states that provoke one on purpose (the API answers a bad portfolio with HTTP 422).
const EXPECTED_HTTP_ERROR = /Failed to load resource: the server responded with a status of 4\d\d/;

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
    const v = visibleRect(el, r);
    if (!v || r.width <= 1 || r.height <= 1) return;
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

async function newPage(width, theme, { block } = {}) {
  const ctx = await browser.newContext({
    viewport: { width, height: 900 }, colorScheme: theme, reducedMotion: 'reduce', deviceScaleFactor: 1,
  });
  const page = await ctx.newPage();
  page.bucket = [];
  page.on('console', (m) => { if (m.type() === 'error') page.bucket.push(m.text()); });
  page.on('pageerror', (e) => page.bucket.push(`pageerror: ${e.message}`));
  if (block) await page.route('**/api/**', (r) => r.abort());
  return page;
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
async function capture(page, meta, { expectHttpErrors = false, expectAllErrors = false, full = false, shot = null } = {}) {
  const dom = await page.evaluate(inPageChecks);
  const axe = await axeRun(page);
  let errors = page.bucket.splice(0);
  if (expectAllErrors) errors = errors.filter((e) => e.startsWith('pageerror:'));
  else if (expectHttpErrors) errors = errors.filter((e) => !EXPECTED_HTTP_ERROR.test(e));
  const id = `${meta.width}-${meta.theme}-${meta.holdings ?? 0}h-${meta.state}`;
  const file = `${id}.png`;
  if (shot !== false) await (shot ? shot.screenshot({ path: path.join(OUT, file) }) : page.screenshot({ path: path.join(OUT, file), fullPage: full }));
  const fail = [];
  if (dom.docOverflow) fail.push(`document is ${dom.docOverflow}px wide in a ${meta.width}px viewport`);
  for (const o of dom.offscreen.slice(0, 5)) fail.push(`off-screen: ${o}`);
  for (const o of dom.clipped.slice(0, 5)) fail.push(`clipped text: ${o}`);
  for (const o of dom.overlaps.slice(0, 5)) fail.push(`overlapping text: ${o}`);
  for (const v of axe.filter((x) => ['serious', 'critical'].includes(x.impact))) {
    fail.push(`axe ${v.impact} ${v.id} (${v.n}): ${v.nodes.join(' | ')}`);
  }
  for (const e of errors.slice(0, 5)) fail.push(`console/page error: ${e.slice(0, 160)}`);
  if (meta.width === 360 && meta.state === 'analyzed' && dom.shareVisible === false) fail.push('"Share of risk" is not visible in the risk table at 360 px');
  const snap = {
    id, ...meta, file, fail, dom: { fontSizes: dom.fontSizes, minFont: dom.minFont, smallTargets: dom.smallTargets, shortMainActions: dom.shortMainActions, shareVisible: dom.shareVisible },
    axeMinor: axe.filter((x) => !['serious', 'critical'].includes(x.impact)).map((x) => `${x.id} (${x.impact}, ${x.n})`),
  };
  snapshots.push(snap);
  for (const f of fail) failures.push(`${id}: ${f}`);
  console.log(`${fail.length ? 'FAIL' : 'ok  '} ${id}${fail.length ? '\n      ' + fail.join('\n      ') : ''}`);
  return snap;
}

// ---------------------------------------------------------------- scenarios
async function analyzedMatrix(width, theme, holdings, { extras }) {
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
    const net = page.locator('section', { has: page.locator('#net-h') });
    await capture(page, { ...meta, state: 'selected' }, { shot: net });
  }
  await page.context().close();
}

async function stateScenarios(width, theme) {
  const holdings = 7;
  const base = { width, theme, holdings };
  // 4.1 empty landing
  {
    const page = await newPage(width, theme);
    await page.goto(BASE_URL);
    await page.getByLabel('Ticker 1', { exact: true }).waitFor();
    await page.waitForTimeout(400);
    await capture(page, { ...base, holdings: 0, state: 'empty' }, { full: true });
    await page.context().close();
  }
  // 4.1 loading: the analysis request is held open while we look.
  {
    const page = await newPage(width, theme);
    await fillPortfolio(page, PORTFOLIOS[holdings]);
    let release;
    const gate = new Promise((r) => { release = r; });
    await page.route('**/api/portfolio/analyze', async (route) => { await gate; await route.continue(); });
    await page.getByRole('button', { name: 'Analyze risk' }).click();
    await page.getByRole('button', { name: 'Analyzing…' }).waitFor();
    await page.waitForTimeout(300);
    await capture(page, { ...base, state: 'loading' }, { full: true });
    release();
    await page.getByRole('heading', { name: 'Where the risk comes from' }).waitFor({ timeout: 60000 });
    await page.context().close();
  }
  // 4.1 server unreachable: every /api call is aborted. The browser's own console errors for the
  // refused requests are expected here and only here; uncaught page errors still fail.
  {
    const page = await newPage(width, theme, { block: true });
    await fillPortfolio(page, PORTFOLIOS[holdings]);
    await page.getByRole('button', { name: 'Analyze risk' }).click();
    await page.getByRole('alert').first().waitFor({ timeout: 30000 });
    await page.waitForTimeout(300);
    await capture(page, { ...base, state: 'server-unreachable' }, { expectAllErrors: true, full: true });
    await page.context().close();
  }
  // 4.1 ticker errors: an unknown symbol, a too-new fund and a euro fund.
  {
    const page = await newPage(width, theme);
    await fillPortfolio(page, ['DEMO-BROAD', 'NOSUCHTICKER', 'DEMO-NEWFUND', 'DEMO-EURO']);
    await page.getByLabel('Ticker 4', { exact: true }).blur();
    await page.waitForTimeout(1200);
    await page.getByRole('button', { name: 'Analyze risk' }).click();
    await page.getByRole('alert').first().waitFor({ timeout: 30000 });
    await page.waitForTimeout(300);
    await capture(page, { ...base, holdings: 4, state: 'ticker-errors' }, { expectHttpErrors: true, full: true });
    await page.context().close();
  }
  // 4.5 main path: enter, analyze, out of date, what-if, reload.
  {
    const page = await newPage(width, theme);
    await fillPortfolio(page, PORTFOLIOS[holdings]);
    await analyze(page);
    // out of date: change an input after the analysis.
    await page.getByLabel('Weight for DEMO-BROAD (%)', { exact: true }).fill('10');
    await page.waitForTimeout(400);
    await capture(page, { ...base, state: 'out-of-date' }, { full: true });
    await page.getByRole('button', { name: 'Equal weight' }).click();
    await page.getByRole('button', { name: /Re-analyze|Analyze risk/ }).click();
    await page.getByText('Where the risk comes from').waitFor();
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
    await capture(page, { ...base, holdings: 8, state: 'what-if' }, { full: true });
    // reload: does the portfolio survive? (1.5, report only)
    await page.reload();
    await page.getByLabel('Ticker 1', { exact: true }).waitFor();
    await page.waitForTimeout(600);
    const kept = await page.evaluate(() => {
      const inputs = [...document.querySelectorAll('input[aria-label^="Ticker "]')].filter((i) => /^Ticker \d+$/.test(i.getAttribute('aria-label')));
      return { tickers: inputs.map((i) => i.value).filter(Boolean).length, results: !!document.querySelector('#risk-h') };
    });
    reload.kept = kept.tickers >= PORTFOLIOS[holdings].length;
    reload.detail = `${kept.tickers} of ${PORTFOLIOS[holdings].length} tickers present after reload, results ${kept.results ? 'shown' : 'not shown'}`;
    await capture(page, { ...base, holdings: 0, state: 'after-reload' }, { full: true });
    await page.context().close();
  }
}
const reload = { kept: null, detail: '' };

// ---------------------------------------------------------------- self-test: known defects
const DEFECTS = {
  wide: {
    expect: (s) => s.fail.some((f) => f.startsWith('document is ')),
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
  noname: {
    expect: (s) => s.fail.some((f) => f.includes('button-name')),
    js: () => { const b = document.createElement('button'); b.style.cssText = 'width:40px;height:40px'; document.querySelector('.app').appendChild(b); },
  },
};

async function selftest() {
  let missed = 0;
  for (const [name, d] of Object.entries(DEFECTS)) {
    const page = await newPage(360, 'light');
    await fillPortfolio(page, PORTFOLIOS[7]);
    await analyze(page);
    await page.evaluate(d.js);
    const before = failures.length;
    const snap = await capture(page, { width: 360, theme: 'light', holdings: 7, state: `selftest-${name}` }, { shot: false });
    const caught = d.expect(snap);
    console.log(`SELFTEST ${name}: ${caught ? 'caught (the run would exit 1)' : 'MISSED'}`);
    if (!caught) missed++;
    failures.length = before; // injected failures are expected; they must not mask the real result
    await page.context().close();
  }
  return missed;
}

// ---------------------------------------------------------------- summary
function status(ok) { return ok ? 'PASS' : 'FAIL'; }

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
  const stateOk = (n) => snapshots.some((s) => s.state === n) && failing((s) => s.state === n).length === 0;
  const layoutFail = (pred) => failing((s) => pred(s) && s.fail.some((f) => /off-screen|document is|clipped|overlapping|Share of risk/.test(f)));
  const lines = [];
  lines.push('# Visual audit', '');
  lines.push(`Overall: **${failures.length ? 'FAIL' : 'PASS'}** (${snapshots.length} snapshots, ${failures.length} failing findings, ${elapsedS}s). Base URL ${BASE_URL}`, '');
  lines.push('| Standard | Status | Detail |', '|---|---|---|');
  const w360 = by(at360);
  lines.push(`| 5.1 No sideways scroll at 360 px; share of risk visible | ${status(w360.length > 0 && layoutFail(at360).length === 0)} | ${w360.length} snapshots at 360 px; document never wider than the viewport, no element off-screen, "Share of risk" visible: ${w360.some((s) => s.dom.shareVisible === false) ? 'NO' : 'yes'} |`);
  const axeFail = snapshots.filter((s) => s.fail.some((f) => f.startsWith('axe ')));
  lines.push(`| 5.2 WCAG 2.2 AA (axe) | ${status(axeFail.length === 0)} | serious/critical violations: ${axeFail.length} snapshots affected; moderate/minor (report): ${[...axeMinor.entries()].map(([k, v]) => `${k} in ${v}`).join(', ') || 'none'} |`);
  lines.push(`| 2.2 At most six text sizes, none under 12 px | report | ${sizeList.length} distinct sizes across all screens (${sizeList.join(', ')} px), at most ${perPageMax} on one screen; smallest ${Number.isFinite(minFont) ? minFont : 'n/a'} px |`);
  lines.push(`| 5.3 Tap targets 24x24, main actions 44 px tall on phones | report | ${small.size} control kinds under 24x24${small.size ? ': ' + [...small.keys()].slice(0, 6).join('; ') : ''}; main actions under 44 px at phone widths: ${short.size ? [...short.keys()].join('; ') : 'none'} |`);
  lines.push(`| 1.5 Reload keeps the portfolio | report | ${reload.kept === null ? 'not run' : reload.kept ? 'kept' : 'NOT kept'}: ${reload.detail} |`);
  lines.push(`| 4.1 Empty, loading, error, out-of-date states | ${status(['empty', 'loading', 'server-unreachable', 'ticker-errors', 'out-of-date'].every(stateOk))} | captured and clean: ${['empty', 'loading', 'server-unreachable', 'ticker-errors', 'out-of-date'].map((n) => `${n}${stateOk(n) ? '' : ' (missing or failing)'}`).join(', ')}. The design itself is judged from the screenshots. |`);
  lines.push(`| 4.5 Real-browser main path | ${status(['analyzed', 'out-of-date', 'what-if', 'after-reload'].every((n) => snapshots.some((s) => s.state === n)) && failures.length === 0)} | enter, analyze, out-of-date, what-if, reload ran in Chrome |`, '');
  lines.push('## Coverage', '');
  lines.push(`- Widths ${[...new Set(snapshots.map((s) => s.width))].join(', ')} px; themes ${[...new Set(snapshots.map((s) => s.theme))].join(', ')}; holdings in analyzed state: ${[...new Set(by((s) => s.state === 'analyzed').map((s) => s.holdings))].join(', ')}.`);
  lines.push(`- States: ${states.join(', ')}.`);
  lines.push(`- Allowlist: ${ALLOWLIST.length ? ALLOWLIST.map((a) => `${a.selector}: ${a.reason}`).join('; ') : 'none'}.`);
  lines.push(`- Expected console errors excluded: server-unreachable state (all browser network errors), ticker-errors state (HTTP 4xx from the API), nowhere else.`, '');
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
    if (!d) throw new Error(`unknown --inject=${INJECT}; use ${Object.keys(DEFECTS).join(', ')}`);
    const page = await newPage(360, 'light');
    await fillPortfolio(page, PORTFOLIOS[7]);
    await analyze(page);
    await page.evaluate(d.js);
    await capture(page, { width: 360, theme: 'light', holdings: 7, state: 'analyzed' }, { full: true });
  } else if (QUICK) {
    await analyzedMatrix(360, 'light', 7, { extras: true });
    await stateScenarios(360, 'light');
  } else {
    // Full matrix of the analyzed state: every width x theme x portfolio size (18 runs). Selected
    // holding, and the other states, on two contrasting configurations to keep the run short.
    for (const width of WIDTHS) for (const theme of THEMES) for (const holdings of [1, 7, 20]) {
      const extras = (width === 360 && theme === 'light') || (width === 1440 && theme === 'dark');
      await analyzedMatrix(width, theme, holdings, { extras: extras && holdings !== 1 });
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
