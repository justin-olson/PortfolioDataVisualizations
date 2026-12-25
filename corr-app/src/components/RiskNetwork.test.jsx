import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import RiskNetwork, { layout, layoutAt } from './RiskNetwork.jsx';
import { buildRiskNetwork } from '../network.js';
import { enclosingCircles, nodeBoxes } from '../networkGeometry.js';

// 20 holdings in four blocks of five with within-block correlation 0.8 and
// a few hedges, to check the layout is deterministic and does not overlap.
function synthetic() {
  const n = 20;
  const symbols = Array.from({ length: n }, (_, i) => `T${String(i).padStart(2, '0')}`);
  const correlation = symbols.map((_, i) =>
    symbols.map((__, j) => (i === j ? 1 : Math.floor(i / 5) === Math.floor(j / 5) ? 0.8 : 0.1)),
  );
  const holdings = symbols.map((t, i) => ({
    ticker: t,
    weight: 0.05,
    standalone_volatility: 0.2,
    risk_contribution: i % 7 === 3 ? -0.002 : 0.001 * (1 + (i % 5) * 3),
    risk_contribution_fraction: null,
  }));
  return buildRiskNetwork({ symbols, correlation, block: { holdings } });
}

describe('risk network layout', () => {
  it.each([390, 860])('places every holding without overlap at width %i', (width) => {
    const net = synthetic();
    expect(net.groups).toHaveLength(4);
    const a = layout(net, width);
    const b = layout(net, width);
    expect(a.nodes.map((d) => [d.x, d.y])).toEqual(b.nodes.map((d) => [d.x, d.y]));
    expect(a.nodes).toHaveLength(20);
    for (const d of a.nodes) {
      expect(d.x - d.r).toBeGreaterThanOrEqual(-0.5);
      expect(d.x + d.r).toBeLessThanOrEqual(width + 0.5);
    }
    for (let i = 0; i < a.nodes.length; i += 1) {
      for (let j = i + 1; j < a.nodes.length; j += 1) {
        const p = a.nodes[i];
        const q = a.nodes[j];
        expect(Math.hypot(p.x - q.x, p.y - q.y)).toBeGreaterThan(p.r + q.r - 0.5);
      }
    }
  });

  it('keeps circle area proportional to absolute contribution', () => {
    const net = synthetic();
    const { nodes } = layout(net, 860);
    const c = Object.fromEntries(net.nodes.map((n) => [n.id, Math.abs(n.contribution)]));
    const big = nodes.reduce((m, d) => (d.r > m.r ? d : m));
    for (const d of nodes) {
      if (d.r > 3) expect((d.r / big.r) ** 2).toBeCloseTo(c[d.id] / c[big.id], 6);
    }
  });

  // Correlation sizing: T01's block-mates correlate 0.8 with it, everyone
  // else 0.1; T19 is given a hedge (-0.6) and T18 no correlation at all.
  function focusOn(net, id, extra = {}) {
    const rho = Object.fromEntries(net.nodes.map((n) => [n.id, n.id === id ? 1 : 0.1]));
    for (const m of ['T00', 'T02', 'T03', 'T04']) rho[m] = 0.8;
    return { id, rho: { ...rho, ...extra } };
  }

  it.each([390, 860])('sizes by correlation with the selection without overlap at width %i', (width) => {
    const net = synthetic();
    const focus = focusOn(net, 'T01', { T19: -0.6, T18: null });
    const a = layout(net, width, focus);
    const b = layout(net, width, focus);
    expect(a.nodes.map((d) => [d.x, d.y, d.r])).toEqual(b.nodes.map((d) => [d.x, d.y, d.r]));
    const r = Object.fromEntries(a.nodes.map((d) => [d.id, d.r]));
    const rMax = r.T01; // the selection is the full-size reference (rho = 1)
    expect(Math.max(...Object.values(r))).toBe(rMax);
    expect((r.T00 / rMax) ** 2).toBeCloseTo(0.8, 6);
    expect((r.T19 / rMax) ** 2).toBeCloseTo(0.6, 6); // area uses |rho|
    expect((r.T10 / rMax) ** 2).toBeCloseTo(0.1, 6);
    expect(r.T18).toBe(3); // unavailable: minimum size, still selectable
    for (const d of a.nodes) {
      expect(d.x - d.r).toBeGreaterThanOrEqual(-0.5);
      expect(d.x + d.r).toBeLessThanOrEqual(width + 0.5);
    }
    for (let i = 0; i < a.nodes.length; i += 1) {
      for (let j = i + 1; j < a.nodes.length; j += 1) {
        const p = a.nodes[i];
        const q = a.nodes[j];
        expect(Math.hypot(p.x - q.x, p.y - q.y)).toBeGreaterThan(p.r + q.r - 0.5);
      }
    }
    // The name and value printed under a circle stay clear of other circles.
    const text = a.nodes.filter((p) => p.below > 0);
    expect(text.length).toBeGreaterThan(0);
    for (const p of text) {
      const box = { x0: p.x - 17, x1: p.x + 17, y0: p.y + p.r, y1: p.y + p.r + p.below };
      for (const q of a.nodes) {
        if (q === p) continue;
        const dx = Math.max(box.x0 - q.x, 0, q.x - box.x1);
        const dy = Math.max(box.y0 - q.y, 0, q.y - box.y1);
        expect(Math.hypot(dx, dy)).toBeGreaterThan(q.r - 0.5);
      }
    }
    // Groups and their order do not change with the sizing.
    expect(a.cells.map((c) => [c.id, c.members])).toEqual(layout(net, width).cells.map((c) => [c.id, c.members]));
  });

  // The selected holding's focus ring is drawn 4 px outside its circle: it must not touch another
  // circle, and keeps a 2 px gap.
  it.each([390, 860])('leaves room for the selected holding\'s focus ring at width %i', (width) => {
    const net = synthetic();
    const focus = focusOn(net, 'T01', { T19: -0.6, T18: null });
    const { nodes } = layout(net, width, focus);
    const sel = nodes.find((d) => d.id === 'T01');
    for (const q of nodes) {
      if (q === sel) continue;
      expect(Math.hypot(sel.x - q.x, sel.y - q.y)).toBeGreaterThanOrEqual(sel.r + 4 + q.r + 2 - 0.01);
    }
  });

  // Every group ring, and so every circle, lies inside the chart even on a phone. A big group of
  // short names does not fit at the natural sizes; then every circle shrinks by one common factor.
  function bigGroup(n, prefix) {
    const symbols = Array.from({ length: n }, (_, i) => `${prefix}${i}`);
    const correlation = symbols.map((_, i) => symbols.map((__, j) => (i === j ? 1 : 0.9)));
    const holdings = symbols.map((t, i) => ({
      ticker: t,
      weight: 1 / n,
      standalone_volatility: 0.2,
      risk_contribution: 0.001 * (1 + (i % 4)),
      risk_contribution_fraction: null,
    }));
    return buildRiskNetwork({ symbols, correlation, block: { holdings } });
  }

  it.each([
    [20, 'H', 280],
    [16, 'HOLD-', 320],
    [16, 'HOLD-', 360],
  ])('shrinks every circle by one common factor when a group of %i (%s) does not fit at width %i', (n, prefix, width) => {
    const net = bigGroup(n, prefix);
    const natural = layoutAt(net, width, null, 1);
    // the ring does not fit at the natural sizes
    expect(natural.cells.some((c) => c.group && c.bodyH > width - 2)).toBe(true);
    const fitted = layout(net, width);
    expect(fitted.scale).toBeLessThan(1);
    // and fits after
    for (const c of fitted.cells.filter((k) => k.group)) expect(c.bodyH).toBeLessThanOrEqual(width - 2);
    for (const d of fitted.nodes) {
      expect(d.x - d.r).toBeGreaterThanOrEqual(-0.5);
      expect(d.x + d.r).toBeLessThanOrEqual(width + 0.5);
    }
    // one factor for every circle (the 3 px floor aside): area keeps meaning the same thing
    const nat = Object.fromEntries(natural.nodes.map((d) => [d.id, d.r]));
    let compared = 0;
    for (const d of fitted.nodes) {
      if (nat[d.id] * fitted.scale <= 3.01) continue;
      expect(d.r).toBeCloseTo(nat[d.id] * fitted.scale, 6);
      compared += 1;
    }
    expect(compared).toBeGreaterThan(0);
  });

  it('keeps the natural sizes when everything fits', () => {
    const net = synthetic();
    expect(layout(net, 860).scale).toBe(1);
  });

  // A group's ring encloses its circles and the box of every label under them, with padding.
  it.each([
    ['without a selection', 390, null],
    ['without a selection', 860, null],
    ['with a selection', 390, 'T01'],
    ['with a selection', 860, 'T01'],
  ])('encloses every label box inside its group ring, %s at width %i', (_, width, sel) => {
    const net = synthetic();
    const focus = sel ? focusOn(net, sel, { T19: -0.6, T18: null }) : null;
    const { nodes, cells } = layout(net, width, focus);
    let checked = 0;
    for (const c of cells.filter((k) => k.group)) {
      const R = c.bodyH / 2;
      const [cx, cy] = [c.cx, c.bodyTop + R];
      for (const d of nodes.filter((n) => n.cell === c.id)) {
        for (const p of enclosingCircles(d, focus)) {
          expect(Math.hypot(p.x - cx, p.y - cy) + p.r).toBeLessThanOrEqual(R + 0.01);
          checked += 1;
        }
        for (const b of nodeBoxes({ ...d, value: focus && d.id !== focus.id ? '\u22120.00' : null })) {
          for (const [x, y] of [[b.x0, b.y0], [b.x1, b.y0], [b.x0, b.y1], [b.x1, b.y1]]) {
            expect(Math.hypot(x - cx, y - cy)).toBeLessThanOrEqual(R - 3);
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(0);
  });
});

const h = (ticker, rc, share, weight = 0.25) => ({
  ticker,
  weight,
  standalone_volatility: 0.2,
  risk_contribution: rc,
  risk_contribution_fraction: share,
});

describe('RiskNetwork', () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('draws a negative group share at its true length, hollow', () => {
    // A, B add risk; C, D are a correlated hedge group offsetting 20%.
    const symbols = ['A', 'B', 'C', 'D'];
    const correlation = [
      [1, 0.9, -0.6, -0.6],
      [0.9, 1, -0.6, -0.6],
      [-0.6, -0.6, 1, 0.9],
      [-0.6, -0.6, 0.9, 1],
    ];
    const block = { holdings: [h('A', 0.06, 0.6), h('B', 0.06, 0.6), h('C', -0.01, -0.1), h('D', -0.01, -0.1)] };
    const { container } = render(
      <RiskNetwork symbols={symbols} correlation={correlation} block={block} selected={null} onSelect={() => {}} />,
    );
    const bars = [...container.querySelectorAll('rect.bar-risk')];
    const neg = bars.find((b) => b.classList.contains('offsets'));
    const pos = bars.find((b) => !b.classList.contains('offsets'));
    expect(Number(neg.getAttribute('width')) / Number(pos.getAttribute('width'))).toBeCloseTo(0.2 / 1.2, 6);
    expect(screen.getAllByText(/−20\.0%/).length).toBeGreaterThan(0);
  });

  const fourSymbols = ['A', 'B', 'C', 'D'];
  const fourProps = {
    symbols: fourSymbols,
    correlation: [
      [1, 0.81, -0.36, 0.04],
      [0.81, 1, -0.3, 0.1],
      [-0.36, -0.3, 1, 0.2],
      [0.04, 0.1, 0.2, 1],
    ],
    block: { holdings: [h('A', 0.08, 0.5), h('B', 0.04, 0.25), h('C', 0.01, 0.0625), h('D', 0.03, 0.1875)] },
    onSelect: () => {},
  };
  const motion = (reduce) =>
    vi.stubGlobal('matchMedia', (q) => ({ matches: reduce && q.includes('reduce'), media: q }));
  const nodeIn = (container) => (id) => container.querySelector(`svg.network g.net-node[aria-label^="${id},"]`);
  const radiusIn = (container) => (id) => Number(nodeIn(container)(id).querySelector('circle.mark').getAttribute('r'));

  it('re-sizes circles to correlation with the selected holding and back', () => {
    motion(true); // reduced motion: sizes change at once
    const symbols = fourSymbols;
    const props = fourProps;
    const { container, rerender } = render(<RiskNetwork {...props} selected={null} />);
    const node = nodeIn(container);
    const radius = radiusIn(container);
    const before = Object.fromEntries(symbols.map((s) => [s, radius(s)]));
    // Risk sizing: area proportional to contribution (A 0.08 vs C 0.01).
    expect((before.C / before.A) ** 2).toBeCloseTo(0.01 / 0.08, 6);
    expect(node('A')).not.toHaveClass('cpos');

    rerender(<RiskNetwork {...props} selected="A" />);
    const rA = radius('A');
    expect((radius('B') / rA) ** 2).toBeCloseTo(0.81, 6);
    expect((radius('C') / rA) ** 2).toBeCloseTo(0.36, 6);
    expect(node('A')).toHaveClass('cpos', 'selected');
    expect(node('B')).toHaveClass('cpos');
    expect(node('C')).toHaveClass('cneg');
    expect(screen.getByText(/Circle area now shows each holding's correlation with/)).toBeInTheDocument();
    expect(screen.getByText('Moves against A (negative correlation)')).toBeInTheDocument();
    expect(screen.queryByText(/Offsets risk \(negative contribution\)/)).not.toBeInTheDocument();

    rerender(<RiskNetwork {...props} selected={null} />);
    expect(Object.fromEntries(symbols.map((s) => [s, radius(s)]))).toEqual(before);
    expect(node('C')).not.toHaveClass('cneg');
    expect(screen.getByText(/Adds risk \(area = contribution\)/)).toBeInTheDocument();
  });

  it('animates the change of size from the old picture to the new one', async () => {
    motion(false);
    const { container, rerender } = render(<RiskNetwork {...fourProps} selected={null} />);
    const radius = radiusIn(container);
    const before = radius('B');
    rerender(<RiskNetwork {...fourProps} selected="A" />);
    // The first frame still shows the risk sizes; the circles then grow.
    expect(radius('B')).toBeCloseTo(before, 6);
    await waitFor(() => expect((radius('B') / radius('A')) ** 2).toBeCloseTo(0.81, 6), { timeout: 3000 });
  });

  // Two groups (A,B) and (C,D); A and C correlate -0.5, so selecting A shows
  // one line inside its group (A-B) and one across groups (A-C). D (0.1) is
  // below the 0.30 line threshold.
  const twoGroups = {
    symbols: ['A', 'B', 'C', 'D'],
    correlation: [
      [1, 0.9, -0.5, 0.1],
      [0.9, 1, 0.1, 0.1],
      [-0.5, 0.1, 1, 0.9],
      [0.1, 0.1, 0.9, 1],
    ],
    block: { holdings: [h('A', 0.05, 0.25), h('B', 0.05, 0.25), h('C', 0.05, 0.25), h('D', 0.05, 0.25)] },
    onSelect: () => {},
  };
  const BLOCKED_NOTE_1 =
    /1 pair at or above 0\.30 has no line because the circles touch or another holding or a label is in the way; each value is printed under its name\./;
  const NARROW_NOTE = /On a narrow screen, lines are drawn only to holdings under the same heading; \d+ lines? to /;

  it('accounts for every pair at or above the slider: drawn lines plus the disclosed count', () => {
    motion(true);
    // One group of eight; A pairs with the other seven at 0.9, all above 0.30. Packed that tightly
    // some pairs have no clear path (a circle or a label is in the way, and no bend clears it);
    // the status line must count exactly those.
    const names = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
    const one = {
      symbols: names,
      correlation: names.map((_, i) => names.map((__, j) => (i === j ? 1 : 0.9))),
      block: { holdings: names.map((t) => h(t, 0.125, 0.125)) },
      onSelect: () => {},
    };
    const { container } = render(<RiskNetwork {...one} selected="A" />);
    const drawn = container.querySelectorAll('.link-line.hot').length;
    const m = container.querySelector('.net-status').textContent.match(/(\d+) pairs? at or above 0\.30 (has|have) no line/);
    const blocked = m ? Number(m[1]) : 0;
    expect(blocked).toBeGreaterThan(0);
    expect(drawn + blocked).toBe(7);
    expect(m[2]).toBe(blocked === 1 ? 'has' : 'have');
  });

  // One group of eight where A pairs with the rest at 0.9 (and with C, E, G at -0.35 or 0.35): in
  // jsdom some of A's lines are straight, some bend round a neighbour's label, and some have no clear path.
  const eight = (neg) => {
    const names = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];
    return {
      symbols: names,
      correlation: names.map((_, i) => names.map((__, j) => (i === j ? 1 : i === 0 || j === 0 ? ((i + j) % 2 === 0 ? neg : 0.9) : 0.9))),
      block: { holdings: names.map((t) => h(t, 0.125, 0.125)) },
      onSelect: () => {},
    };
  };

  it('draws a bent line as a path that keeps the sign encoding, and counts it as drawn, not hidden', () => {
    motion(true);
    const { container } = render(<RiskNetwork {...eight(-0.35)} selected="A" />);
    const paths = [...container.querySelectorAll('.links path.link-line')];
    expect(paths.length).toBeGreaterThan(0);
    for (const p of paths) {
      expect(p.getAttribute('d')).toMatch(/^M[\d.,-]+ Q[\d.,-]+ [\d.,-]+$/);
      expect(p.getAttribute('fill')).toBe('none');
    }
    // the dashed (negative) class and the solid (positive) class both land on bent lines
    expect(paths.some((p) => p.classList.contains('neg'))).toBe(true);
    expect(paths.some((p) => p.classList.contains('pos'))).toBe(true);
    const straight = container.querySelectorAll('.links line.link-line').length;
    const m = container.querySelector('.net-status').textContent.match(/(\d+) pairs? at or above 0\.30 (has|have) no line/);
    const hidden = m ? Number(m[1]) : 0;
    expect(hidden).toBeGreaterThan(0);
    // every shown pair is drawn (straight or bent) or counted as hidden
    expect(straight + paths.length + hidden).toBe(7);
  });

  it('draws no lines while the circles move, and the status text does not change; lines appear after', async () => {
    motion(false);
    const props = eight(0.35);
    const { container, rerender } = render(<RiskNetwork {...props} selected={null} />);
    rerender(<RiskNetwork {...props} selected="A" />);
    const status = () => container.querySelector('.net-status').textContent;
    const links = () => container.querySelectorAll('.links .link-line').length;
    const first = status();
    expect(first).toMatch(/pairs? at or above 0\.30 (has|have) no line/);
    expect(links()).toBe(0);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 200));
    });
    expect(links()).toBe(0);
    expect(status()).toBe(first);
    await waitFor(() => expect(links()).toBeGreaterThan(0), { timeout: 3000 });
    expect(status()).toBe(first);
    const m = status().match(/(\d+) pairs?/);
    expect(links() + Number(m[1])).toBe(7);
  });

  // Pairs of holdings, side by side in a row of groups. `cross` gives the mean correlation between
  // group i and group j (i < j); within a group the pair correlates 0.9. A line between groups that
  // are not neighbours would run through the group between them.
  function groupRow(nGroups, cross) {
    const symbols = Array.from({ length: nGroups * 2 }, (_, i) => String.fromCharCode(65 + i));
    const gi = (i) => Math.floor(i / 2);
    const correlation = symbols.map((_, i) =>
      symbols.map((__, j) => (i === j ? 1 : gi(i) === gi(j) ? 0.9 : (cross[`${Math.min(gi(i), gi(j))}-${Math.max(gi(i), gi(j))}`] ?? 0))),
    );
    return { symbols, correlation, block: { holdings: symbols.map((t) => h(t, 0.05, 1 / symbols.length, 1 / symbols.length)) }, onSelect: () => {} };
  }

  function renderWide(props) {
    const spy = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1200);
    try {
      return render(<RiskNetwork {...props} selected={null} />);
    } finally {
      spy.mockRestore();
    }
  }

  it('says one group-level line is not drawn when another group is in the way (singular)', () => {
    motion(true);
    // Three groups in a row; group 0 and group 2 correlate 0.45 (above the 0.30 slider), but group 1 sits between.
    const { container } = renderWide(groupRow(3, { '0-2': 0.45 }));
    expect(container.querySelectorAll('.links .link-line')).toHaveLength(0);
    const status = container.querySelector('.net-status').textContent;
    expect(status).toContain('Lines show the average correlation between groups. 1 line is not drawn because the groups touch or another group or a label is in the way. Select');
    expect(status).not.toMatch(/lines are not drawn/);
  });

  it('counts several undrawn group-level lines in the plural', () => {
    motion(true);
    // Four groups in a row: 0-2, 0-3 and 1-3 each run through a group between them.
    const { container } = renderWide(groupRow(4, { '0-2': 0.45, '0-3': 0.45, '1-3': 0.45 }));
    expect(container.querySelectorAll('.links .link-line')).toHaveLength(0);
    const status = container.querySelector('.net-status').textContent;
    expect(status).toContain('3 lines are not drawn because the groups touch or another group or a label is in the way.');
    expect(status).not.toMatch(/\b1 line is not drawn/);
  });

  it('adds no group-line disclosure when every group-level line is drawn', () => {
    motion(true);
    // Neighbouring groups only: a clear gap between them, so the line is drawn.
    const { container } = renderWide(groupRow(2, { '0-1': 0.45 }));
    expect(container.querySelectorAll('.links .link-line')).toHaveLength(1);
    expect(container.querySelector('.net-status').textContent).not.toMatch(/not drawn/);
  });

  it('draws selected-holding lines only under the same heading when the groups stack', () => {
    motion(true);
    const { container } = render(<RiskNetwork {...twoGroups} selected="A" />);
    const node = nodeIn(container);
    // Stacked layout: the groups sit one above the other.
    const cy = (id) => node(id).getAttribute('transform').split(',')[1];
    expect(cy('A')).not.toBe(cy('C'));
    // Only A-B (same group) is a candidate; A-C would cross the cell between. A and B touch in
    // the group's packing, so there is no gap to draw it across and the status line says so.
    expect(container.querySelectorAll('.link-line.hot')).toHaveLength(0);
    expect(container.querySelector('.link-line.hot.neg')).toBeNull();
    expect(screen.getByText(BLOCKED_NOTE_1)).toBeInTheDocument();
    // Fading still follows every shown pair, drawn or not.
    expect(node('B')).not.toHaveClass('dim');
    expect(node('C')).not.toHaveClass('dim');
    expect(node('D')).toHaveClass('dim');
    expect(screen.getByText(NARROW_NOTE)).toBeInTheDocument();
    expect(screen.getByText(/; 1 line to another heading is hidden\./)).toBeInTheDocument();
  });

  it('counts several hidden lines in the plural', () => {
    motion(true);
    // A correlates 0.9 with B (same group) and 0.8 / -0.7 with C, D (other group).
    const many = {
      ...twoGroups,
      correlation: [
        [1, 0.9, 0.8, -0.7],
        [0.9, 1, 0.1, 0.1],
        [0.8, 0.1, 1, 0.9],
        [-0.7, 0.1, 0.9, 1],
      ],
    };
    render(<RiskNetwork {...many} selected="A" />);
    expect(screen.getByText(/; 2 lines to other headings are hidden\./)).toBeInTheDocument();
  });

  it('draws the line across groups when the groups sit side by side', () => {
    motion(true);
    const spy = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1200);
    try {
      const { container } = render(<RiskNetwork {...twoGroups} selected="A" />);
      // Side by side: the groups sit left and right of each other, not in one column.
      const x = (id) => Number(nodeIn(container)(id).getAttribute('transform').match(/translate\(([-\d.]+)/)[1]);
      expect(Math.abs(x('A') - x('C'))).toBeGreaterThan(100);
      // A-B (same group, touching) has no line; A-C is across a clear gap and A-D is a negative pair.
      expect(container.querySelectorAll('.link-line.hot').length).toBeGreaterThan(0);
      expect(container.querySelector('.link-line.hot.neg')).not.toBeNull();
      expect(nodeIn(container)('C')).not.toHaveClass('dim');
      expect(nodeIn(container)('D')).toHaveClass('dim');
      expect(screen.queryByText(NARROW_NOTE)).not.toBeInTheDocument();
    } finally {
      spy.mockRestore();
    }
  });

  it('keeps every line, with no note, when nothing is grouped (one cell)', () => {
    motion(true);
    const flat = {
      symbols: ['A', 'B', 'C'],
      correlation: [
        [1, 0.1, -0.5],
        [0.1, 1, 0.1],
        [-0.5, 0.1, 1],
      ],
      block: { holdings: [h('A', 0.05, 0.3), h('B', 0.05, 0.3), h('C', 0.05, 0.4)] },
      onSelect: () => {},
    };
    const { container } = render(<RiskNetwork {...flat} selected="A" />);
    expect(container.querySelectorAll('.link-line.hot')).toHaveLength(1);
    expect(screen.queryByText(NARROW_NOTE)).not.toBeInTheDocument();
  });

  // Dragging. jsdom measures every box as zero, so the svg reports its own
  // width/height attributes and client points map 1:1 to svg points.
  const dragProps = () => {
    const symbols = Array.from({ length: 20 }, (_, i) => `T${String(i).padStart(2, '0')}`);
    const correlation = symbols.map((_, i) =>
      symbols.map((__, j) => (i === j ? 1 : Math.floor(i / 5) === Math.floor(j / 5) ? 0.8 : 0.1)),
    );
    const block = { holdings: symbols.map((t, i) => h(t, 0.001 * (1 + (i % 5) * 3), 0.05, 0.05)) };
    return { symbols, correlation, block, onSelect: () => {} };
  };
  const focusFor = (props, id) => {
    const i = props.symbols.indexOf(id);
    return { id, rho: Object.fromEntries(props.symbols.map((s, j) => [s, props.correlation[i][j]])) };
  };
  const plainLayout = (props, focus = null) =>
    layout(buildRiskNetwork({ symbols: props.symbols, correlation: props.correlation, block: props.block }), 280, focus);
  const stubRect = () => {
    Element.prototype.setPointerCapture = () => {};
    return vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function rect() {
      return {
        left: 0,
        top: 0,
        width: Number(this.getAttribute('width')) || 0,
        height: Number(this.getAttribute('height')) || 0,
      };
    });
  };
  const at = (container, id) => {
    const m = nodeIn(container)(id).getAttribute('transform').match(/translate\(([-\d.]+),([-\d.]+)\)/);
    return [Number(m[1]), Number(m[2])];
  };
  const drag = (container, id, dx, dy) => {
    const [x, y] = at(container, id);
    const svg = container.querySelector('svg.network[role="group"]');
    fireEvent.pointerDown(nodeIn(container)(id), { button: 0, clientX: x, clientY: y });
    fireEvent.pointerMove(svg, { clientX: x + dx, clientY: y + dy });
    fireEvent.pointerUp(nodeIn(container)(id), { clientX: x + dx, clientY: y + dy });
    return [x + dx, y + dy];
  };
  // The button follows the next simulation tick after a drag.
  const pinnedNow = () => waitFor(() => expect(resetBtn()).toBeEnabled());
  const resetBtn = () => screen.getByRole('button', { name: 'Reset layout' });
  const expectNoOverlap = (container, ids) => {
    for (let i = 0; i < ids.length; i += 1) {
      for (let j = i + 1; j < ids.length; j += 1) {
        const [ax, ay] = at(container, ids[i]);
        const [bx, by] = at(container, ids[j]);
        const ra = radiusIn(container)(ids[i]);
        const rb = radiusIn(container)(ids[j]);
        expect(Math.hypot(ax - bx, ay - by)).toBeGreaterThan(ra + rb - 1);
      }
    }
  };

  it('keeps a dragged holding at its relative spot in its group when the layout is rebuilt', () => {
    motion(true);
    const rect = stubRect();
    try {
      const props = dragProps();
      const { container, rerender } = render(<RiskNetwork {...props} selected={null} />);
      const before = plainLayout(props).nodes.find((n) => n.id === 'T07');
      expect(resetBtn()).toBeDisabled();
      const [fx, fy] = drag(container, 'T07', 14, 9);
      const u = (fx - before.bx0) / (before.bx1 - before.bx0);
      const v = (fy - before.by0) / (before.by1 - before.by0);

      rerender(<RiskNetwork {...props} selected="T01" />);
      const after = plainLayout(props, focusFor(props, 'T01')).nodes.find((n) => n.id === 'T07');
      expect(after.bx1 - after.bx0).not.toBeCloseTo(before.bx1 - before.bx0, 3); // the bounds really changed
      const [x, y] = at(container, 'T07');
      expect(x).toBeCloseTo(after.bx0 + u * (after.bx1 - after.bx0), 3);
      expect(y).toBeCloseTo(after.by0 + v * (after.by1 - after.by0), 3);
      expectNoOverlap(container, props.symbols);
      expect(resetBtn()).toBeEnabled();

      // And back again when the selection is cleared.
      rerender(<RiskNetwork {...props} selected={null} />);
      const [x2, y2] = at(container, 'T07');
      expect(x2).toBeCloseTo(before.bx0 + u * (before.bx1 - before.bx0), 3);
      expect(y2).toBeCloseTo(before.by0 + v * (before.by1 - before.by0), 3);
      expectNoOverlap(container, props.symbols);
    } finally {
      rect.mockRestore();
    }
  });

  it('Reset layout forgets the dragged position', async () => {
    motion(true);
    const rect = stubRect();
    try {
      const props = dragProps();
      const { container, rerender } = render(<RiskNetwork {...props} selected={null} />);
      const plain = plainLayout(props).nodes.find((n) => n.id === 'T07');
      drag(container, 'T07', 14, 9);
      await pinnedNow();
      fireEvent.click(resetBtn());
      await waitFor(() => expect(resetBtn()).toBeDisabled());
      // The next rebuild no longer restores it: the holding is at its plain home.
      rerender(<RiskNetwork {...props} selected="T01" />);
      rerender(<RiskNetwork {...props} selected={null} />);
      const [x, y] = at(container, 'T07');
      expect(x).toBeCloseTo(plain.homeX, 3);
      expect(y).toBeCloseTo(plain.homeY, 3);
      expect(resetBtn()).toBeDisabled();
    } finally {
      rect.mockRestore();
    }
  });

  it('Reset layout moves a dragged holding back on its own, without a rebuild', async () => {
    motion(true);
    const rect = stubRect();
    try {
      const props = dragProps();
      const { container, rerender } = render(<RiskNetwork {...props} selected={null} />);
      drag(container, 'T07', 40, 30);
      await pinnedNow();
      // After a rebuild the simulation's targets are the restored (settled) homes.
      rerender(<RiskNetwork {...props} selected="T01" />);
      const plain = plainLayout(props, focusFor(props, 'T01')).nodes.find((n) => n.id === 'T07');
      const away = () => {
        const [x, y] = at(container, 'T07');
        return Math.hypot(x - plain.homeX, y - plain.homeY);
      };
      const start = away();
      expect(start).toBeGreaterThan(10);
      fireEvent.click(resetBtn());
      await waitFor(() => expect(away()).toBeLessThan(start * 0.25), { timeout: 4000 });
    } finally {
      rect.mockRestore();
    }
  });

  it('keeps two pinned holdings apart when a selection enlarges them', async () => {
    motion(true);
    const rect = stubRect();
    try {
      const props = dragProps();
      const { container, rerender } = render(<RiskNetwork {...props} selected={null} />);
      drag(container, 'T07', 14, 9);
      await pinnedNow();
      const [tx, ty] = at(container, 'T07');
      const [bx, by] = at(container, 'T08');
      drag(container, 'T08', tx - bx + 2, ty - by); // dropped right on top of T07
      rerender(<RiskNetwork {...props} selected="T05" />);
      expectNoOverlap(container, props.symbols);
      rerender(<RiskNetwork {...props} selected="T07" />);
      expectNoOverlap(container, props.symbols);
    } finally {
      rect.mockRestore();
    }
  });

  it('a new analysis clears dragged positions', async () => {
    motion(true);
    const rect = stubRect();
    try {
      const props = dragProps();
      const { container, rerender } = render(<RiskNetwork {...props} selected={null} />);
      const plain = plainLayout(props).nodes.find((n) => n.id === 'T07');
      drag(container, 'T07', 14, 9);
      await pinnedNow();
      rerender(<RiskNetwork {...props} correlation={props.correlation.map((r) => [...r])} selected={null} />);
      expect(resetBtn()).toBeDisabled();
      const [x, y] = at(container, 'T07');
      expect(x).toBeCloseTo(plain.homeX, 3);
      expect(y).toBeCloseTo(plain.homeY, 3);
    } finally {
      rect.mockRestore();
    }
  });

  // A group (A, B, E) plus two holdings that join nothing (C, D: "Not grouped").
  const ungroupedProps = () => {
    const symbols = ['A', 'B', 'C', 'D', 'E'];
    const r = [
      [1, 0.9, 0.05, 0.05, 0.9],
      [0.9, 1, 0.05, 0.05, 0.9],
      [0.05, 0.05, 1, 0.05, 0.05],
      [0.05, 0.05, 0.05, 1, 0.05],
      [0.9, 0.9, 0.05, 0.05, 1],
    ];
    const block = { holdings: symbols.map((t) => h(t, 0.05, 0.2)) };
    return { symbols, correlation: r, block, onSelect: () => {} };
  };

  it('keeps a pin on a holding in the Not grouped cell through select and clear', () => {
    motion(true);
    const rect = stubRect();
    try {
      const props = ungroupedProps();
      const { container, rerender } = render(<RiskNetwork {...props} selected={null} />);
      const before = plainLayout(props).nodes.find((n) => n.id === 'C');
      expect(before.cell).toBe('none');
      const [fx, fy] = drag(container, 'C', 12, 7);
      const u = (fx - before.bx0) / (before.bx1 - before.bx0);
      const v = (fy - before.by0) / (before.by1 - before.by0);
      rerender(<RiskNetwork {...props} selected="A" />);
      const sel = plainLayout(props, focusFor(props, 'A')).nodes.find((n) => n.id === 'C');
      let [x, y] = at(container, 'C');
      expect(x).toBeCloseTo(sel.bx0 + u * (sel.bx1 - sel.bx0), 3);
      expect(y).toBeCloseTo(sel.by0 + v * (sel.by1 - sel.by0), 3);
      rerender(<RiskNetwork {...props} selected={null} />);
      [x, y] = at(container, 'C');
      expect(x).toBeCloseTo(before.bx0 + u * (before.bx1 - before.bx0), 3);
      expect(y).toBeCloseTo(before.by0 + v * (before.by1 - before.by0), 3);
    } finally {
      rect.mockRestore();
    }
  });

  it('restores the same relative spot after a width change (stacked, wide, stacked)', async () => {
    motion(true);
    const rect = stubRect();
    let notify = null;
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(cb) {
          notify = cb;
        }
        observe() {}
        disconnect() {}
      },
    );
    let w = 0;
    const spy = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => w);
    try {
      const props = dragProps();
      const { container } = render(<RiskNetwork {...props} selected={null} />);
      const net = buildRiskNetwork({ symbols: props.symbols, correlation: props.correlation, block: props.block });
      const nodeAt = (width) => layout(net, width, null).nodes.find((n) => n.id === 'T07');
      const narrow = nodeAt(280);
      const [fx, fy] = drag(container, 'T07', 14, 9);
      const u = (fx - narrow.bx0) / (narrow.bx1 - narrow.bx0);
      const v = (fy - narrow.by0) / (narrow.by1 - narrow.by0);
      const expectSpot = async (width) => {
        const n = nodeAt(width);
        await waitFor(() => {
          const [x, y] = at(container, 'T07');
          expect(x).toBeCloseTo(n.bx0 + u * (n.bx1 - n.bx0), 3);
          expect(y).toBeCloseTo(n.by0 + v * (n.by1 - n.by0), 3);
        });
      };
      w = 1200;
      act(() => notify());
      expect(nodeAt(1200).bx0).not.toBeCloseTo(narrow.bx0, 1);
      await expectSpot(1200);
      w = 0;
      act(() => notify());
      await expectSpot(280);
    } finally {
      spy.mockRestore();
      rect.mockRestore();
    }
  });

  it('pointercancel mid-drag ends the drag and keeps the last pin', async () => {
    motion(true);
    const rect = stubRect();
    try {
      const onSelect = vi.fn();
      const props = { ...dragProps(), onSelect };
      const { container, rerender } = render(<RiskNetwork {...props} selected={null} />);
      const [x, y] = at(container, 'T07');
      const svg = container.querySelector('svg.network[role="group"]');
      fireEvent.pointerDown(nodeIn(container)('T07'), { button: 0, clientX: x, clientY: y });
      fireEvent.pointerMove(svg, { clientX: x + 14, clientY: y + 9 });
      fireEvent.pointerCancel(nodeIn(container)('T07'));
      await pinnedNow();
      // The drag is over: further moves do nothing, and nothing was selected.
      fireEvent.pointerMove(svg, { clientX: x + 60, clientY: y + 40 });
      expect(onSelect).not.toHaveBeenCalled();
      const [cx, cy] = at(container, 'T07');
      expect(cx).toBeCloseTo(x + 14, 3);
      expect(cy).toBeCloseTo(y + 9, 3);
      rerender(<RiskNetwork {...props} selected="T01" />);
      expect(resetBtn()).toBeEnabled();
    } finally {
      rect.mockRestore();
    }
  });

  it('moves a holding dropped onto another pinned one clear of it; the other stays', async () => {
    motion(true);
    const rect = stubRect();
    try {
      const props = dragProps();
      const { container } = render(<RiskNetwork {...props} selected={null} />);
      drag(container, 'T07', 14, 9);
      await pinnedNow();
      const [tx, ty] = at(container, 'T07');
      const [bx, by] = at(container, 'T08');
      drag(container, 'T08', tx - bx + 2, ty - by); // dropped right on top of T07
      // The drop is drawn on the next tick; then they are apart, T07 unmoved.
      await waitFor(() => expect(at(container, 'T08')).not.toEqual([bx, by]));
      expectNoOverlap(container, ['T07', 'T08']);
      const [tx2, ty2] = at(container, 'T07');
      expect(tx2).toBeCloseTo(tx, 3);
      expect(ty2).toBeCloseTo(ty, 3);
    } finally {
      rect.mockRestore();
    }
  });

  it('a drag over a pinned holding that is cancelled ends clear of it; the other stays', async () => {
    motion(true);
    const rect = stubRect();
    try {
      const props = dragProps();
      const { container } = render(<RiskNetwork {...props} selected={null} />);
      drag(container, 'T07', 14, 9);
      await pinnedNow();
      const [tx, ty] = at(container, 'T07');
      const [bx, by] = at(container, 'T08');
      const svg = container.querySelector('svg.network[role="group"]');
      fireEvent.pointerDown(nodeIn(container)('T08'), { button: 0, clientX: bx, clientY: by });
      fireEvent.pointerMove(svg, { clientX: tx + 2, clientY: ty });
      fireEvent.pointerCancel(nodeIn(container)('T08'));
      await waitFor(() => expect(at(container, 'T08')).not.toEqual([bx, by]));
      expectNoOverlap(container, ['T07', 'T08']);
      const [tx2, ty2] = at(container, 'T07');
      expect(tx2).toBeCloseTo(tx, 3);
      expect(ty2).toBeCloseTo(ty, 3);
    } finally {
      rect.mockRestore();
    }
  });

  it('a cancelled click without movement neither selects nor pins', () => {
    motion(true);
    const rect = stubRect();
    try {
      const onSelect = vi.fn();
      const props = { ...dragProps(), onSelect };
      const { container } = render(<RiskNetwork {...props} selected={null} />);
      const [x, y] = at(container, 'T07');
      fireEvent.pointerDown(nodeIn(container)('T07'), { button: 0, clientX: x, clientY: y });
      fireEvent.pointerCancel(nodeIn(container)('T07'));
      expect(onSelect).not.toHaveBeenCalled();
      expect(resetBtn()).toBeDisabled();
    } finally {
      rect.mockRestore();
    }
  });

  it('a holding dropped on one pinned against a cell wall still ends clear of it, inside its cell', async () => {
    motion(true);
    const rect = stubRect();
    try {
      const props = dragProps();
      const { container } = render(<RiskNetwork {...props} selected={null} />);
      const plain = plainLayout(props).nodes;
      const a = plain.find((n) => n.id === 'T08'); // the larger circle: its wall margin is larger
      const b = plain.find((n) => n.id === 'T07');
      // Pin T08 3 px from the left wall of its cell.
      const [x7, y7] = at(container, 'T08');
      drag(container, 'T08', a.bx0 + 3 - x7, a.by0 + 20 - y7);
      await pinnedNow();
      const [tx, ty] = at(container, 'T08');
      const [bx, by] = at(container, 'T07');
      // Drop T07 just left of it: the push away points into the wall.
      drag(container, 'T07', tx - 2 - bx, ty - by);
      await waitFor(() => expect(at(container, 'T07')).not.toEqual([bx, by]));
      expectNoOverlap(container, ['T07', 'T08']);
      const [x8, y8] = at(container, 'T07');
      expect(x8).toBeGreaterThanOrEqual(b.bx0 - 1e-6);
      expect(x8).toBeLessThanOrEqual(b.bx1 + 1e-6);
      expect(y8).toBeGreaterThanOrEqual(b.by0 - 1e-6);
      expect(y8).toBeLessThanOrEqual(b.by1 + 1e-6);
      const [tx2, ty2] = at(container, 'T08');
      expect(tx2).toBeCloseTo(tx, 3);
      expect(ty2).toBeCloseTo(ty, 3);
    } finally {
      rect.mockRestore();
    }
  });

  it('keeps pins across a re-render with the same analysis but clears them for a new one', async () => {
    motion(true);
    const rect = stubRect();
    try {
      const props = dragProps();
      const { container, rerender } = render(<RiskNetwork {...props} selected={null} />);
      drag(container, 'T07', 14, 9);
      await pinnedNow();
      const [x, y] = at(container, 'T07');
      // Same symbols/correlation identities (a new block object and a new
      // onSelect, as a parent re-render would give): the pin stays.
      rerender(<RiskNetwork {...props} block={{ ...props.block }} onSelect={() => {}} selected="T01" />);
      rerender(<RiskNetwork {...props} selected={null} />);
      expect(resetBtn()).toBeEnabled();
      const [x2, y2] = at(container, 'T07');
      expect(x2).toBeCloseTo(x, 3);
      expect(y2).toBeCloseTo(y, 3);
      // New symbols identity: a new analysis.
      rerender(<RiskNetwork {...props} symbols={[...props.symbols]} selected={null} />);
      expect(resetBtn()).toBeDisabled();
    } finally {
      rect.mockRestore();
    }
  });

  it('a click without movement selects but does not pin', () => {
    motion(true);
    const rect = stubRect();
    try {
      const onSelect = vi.fn();
      const props = { ...dragProps(), onSelect };
      const { container, rerender } = render(<RiskNetwork {...props} selected={null} />);
      drag(container, 'T07', 1, 1); // under the 4 px threshold
      expect(onSelect).toHaveBeenCalledWith('T07');
      expect(resetBtn()).toBeDisabled();
      rerender(<RiskNetwork {...props} selected="T01" />); // a rebuild would restore any pin
      expect(resetBtn()).toBeDisabled();
      onSelect.mockClear();
      drag(container, 'T07', 14, 9); // a real drag does not select
      expect(onSelect).not.toHaveBeenCalled();
    } finally {
      rect.mockRestore();
    }
  });

  it('starts measuring when the chart first appears after a one-holding result', () => {
    const observed = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe(el) {
          observed.push(el);
        }
        disconnect() {}
      },
    );
    const one = { holdings: [h('A', 0.2, 1, 1)] };
    const { rerender } = render(
      <RiskNetwork symbols={['A']} correlation={[[1]]} block={one} selected={null} onSelect={() => {}} />,
    );
    expect(observed).toHaveLength(0);
    const two = { holdings: [h('A', 0.1, 0.5, 0.5), h('B', 0.1, 0.5, 0.5)] };
    rerender(
      <RiskNetwork symbols={['A', 'B']} correlation={[[1, 0.2], [0.2, 1]]} block={two} selected={null} onSelect={() => {}} />,
    );
    expect(observed).toHaveLength(1);
    expect(observed[0]).toHaveClass('network-wrap');
  });
});
