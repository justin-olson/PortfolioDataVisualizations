import { describe, expect, it } from 'vitest';
import { layout } from './RiskNetwork.jsx';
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
