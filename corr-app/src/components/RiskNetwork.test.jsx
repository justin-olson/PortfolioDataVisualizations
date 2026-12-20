import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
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
