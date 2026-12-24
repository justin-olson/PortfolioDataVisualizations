import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import RiskNetwork, { layout } from './RiskNetwork.jsx';
import { buildRiskNetwork } from '../network.js';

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
  const NARROW_NOTE = /On a narrow screen, lines are drawn only to holdings under the same heading; \d+ lines? to /;

  it('draws selected-holding lines only under the same heading when the groups stack', () => {
    motion(true);
    const { container } = render(<RiskNetwork {...twoGroups} selected="A" />);
    const node = nodeIn(container);
    // Stacked layout: the groups sit one above the other.
    const cy = (id) => node(id).getAttribute('transform').split(',')[1];
    expect(cy('A')).not.toBe(cy('C'));
    // Only A-B (same group) is drawn; A-C would cross the cell between.
    expect(container.querySelectorAll('.link-line.hot')).toHaveLength(1);
    expect(container.querySelector('.link-line.hot.pos')).not.toBeNull();
    expect(container.querySelector('.link-line.hot.neg')).toBeNull();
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
      expect(container.querySelectorAll('.link-line.hot')).toHaveLength(2);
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
