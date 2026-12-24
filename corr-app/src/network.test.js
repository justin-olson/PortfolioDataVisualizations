import { describe, expect, it } from 'vitest';
import { averageLinkage, buildRiskNetwork, correlationDistance, CUT_DISTANCE, distanceToSegment, MIN_LINE_PX, trimSegmentToCircles, visibleSegment } from './network.js';
import fixtures from './test/fixtures/demo-responses.json';

describe('correlationDistance', () => {
  it('maps +1, 0, -1 to 0, sqrt 2, 2', () => {
    expect(correlationDistance(1)).toBe(0);
    expect(correlationDistance(0)).toBeCloseTo(Math.SQRT2, 12);
    expect(correlationDistance(-1)).toBe(2);
    expect(correlationDistance(0.5)).toBeCloseTo(CUT_DISTANCE, 12);
    expect(correlationDistance(null)).toBe(Infinity);
  });
});

describe('averageLinkage', () => {
  it('uses the average of member distances, not the closest pair', () => {
    // A-B tight; C close to A (0.9) but uncorrelated with B (0.0).
    // Average distance from C to {A,B} = (0.447 + 1.414) / 2 = 0.93 <= 1 -> joins.
    const corr = [
      [1, 0.95, 0.9],
      [0.95, 1, 0],
      [0.9, 0, 1],
    ];
    const { groups, merges } = averageLinkage(corr);
    expect(merges[0].members).toEqual([0, 1]);
    expect(merges[1].distance).toBeCloseTo((correlationDistance(0.9) + correlationDistance(0)) / 2, 12);
    expect(groups).toEqual([[0, 1, 2]]);
    // A stricter cut keeps C apart.
    expect(averageLinkage(corr, 0.9).groups).toEqual([[0, 1], [2]]);
  });

  it('is deterministic under ties and never joins unavailable pairs', () => {
    const corr = [
      [1, 0.8, 0.8, null],
      [0.8, 1, 0.8, null],
      [0.8, 0.8, 1, null],
      [null, null, null, 1],
    ];
    const a = averageLinkage(corr);
    expect(a.merges[0].members).toEqual([0, 1]);
    expect(a.groups).toEqual([[0, 1, 2], [3]]);
  });
});

describe('buildRiskNetwork', () => {
  const res = fixtures.analyze;
  const net = buildRiskNetwork({ symbols: res.symbols, correlation: res.correlation, block: res.baseline });

  it('groups the demo portfolio by correlation', () => {
    expect(net.groups).toHaveLength(1);
    expect([...net.groups[0].members].sort()).toEqual(['DEMO-BROAD', 'DEMO-TECHA', 'DEMO-TECHB']);
    expect(net.ungrouped.sort()).toEqual(['DEMO-BOND', 'DEMO-SMALL']);
  });

  it('aggregates group risk as the sum of member contributions from the same response', () => {
    const g = net.groups[0];
    const members = res.baseline.holdings.filter((h) => g.members.includes(h.ticker));
    expect(g.contribution).toBeCloseTo(members.reduce((a, h) => a + h.risk_contribution, 0), 12);
    expect(g.share).toBeCloseTo(members.reduce((a, h) => a + h.risk_contribution_fraction, 0), 12);
    expect(g.weight).toBeCloseTo(0.8, 12);
    const all = net.nodes.reduce((a, n) => a + n.contribution, 0);
    expect(all).toBeCloseTo(res.baseline.volatility, 10);
  });

  it('filters links for display only', () => {
    const loose = buildRiskNetwork({ symbols: res.symbols, correlation: res.correlation, block: res.baseline, threshold: 0 });
    const strict = buildRiskNetwork({ symbols: res.symbols, correlation: res.correlation, block: res.baseline, threshold: 0.9 });
    expect(loose.links.every((l) => l.shown)).toBe(true);
    expect(strict.links.filter((l) => l.shown)).toHaveLength(1);
    expect(strict.groups).toEqual(loose.groups);
    expect(loose.links).toHaveLength(10);
    expect(loose.links.filter((l) => l.r < 0).length).toBe(4);
  });

  it('has no pairwise statistic for one holding', () => {
    const one = buildRiskNetwork({
      symbols: ['X'],
      correlation: [[1]],
      block: { holdings: [{ ticker: 'X', weight: 1, risk_contribution: 0.2, risk_contribution_fraction: 1, standalone_volatility: 0.2 }] },
    });
    expect(one.links).toEqual([]);
    expect(one.groups).toEqual([]);
  });

  it('keeps group and holding endpoints apart even when a ticker looks like a group id', () => {
    const symbols = ['A', 'B', 'G1'];
    const correlation = [
      [1, 0.9, 0.1],
      [0.9, 1, 0.1],
      [0.1, 0.1, 1],
    ];
    const holdings = symbols.map((t) => ({
      ticker: t, weight: 1 / 3, risk_contribution: 0.05, risk_contribution_fraction: 1 / 3, standalone_volatility: 0.2,
    }));
    const net2 = buildRiskNetwork({ symbols, correlation, block: { holdings }, threshold: 0 });
    expect(net2.groups[0].id).toBe('G1');
    expect(net2.ungrouped).toEqual(['G1']);
    expect(net2.unitLinks).toEqual([
      { source: { kind: 'group', id: 'G1' }, target: { kind: 'holding', id: 'G1' }, r: 0.1, shown: true },
    ]);
  });
});

describe('trimSegmentToCircles', () => {
  it('starts and ends on the circle edges, along the line between the centers', () => {
    const s = trimSegmentToCircles({ x: 0, y: 0 }, { x: 100, y: 0 }, 10, 20);
    expect(s).toEqual({ x1: 10, y1: 0, x2: 80, y2: 0 });
    const t = trimSegmentToCircles({ x: 0, y: 0 }, { x: 30, y: 40 }, 5, 10);
    expect(t.x1).toBeCloseTo(3, 10);
    expect(t.y1).toBeCloseTo(4, 10);
    expect(t.x2).toBeCloseTo(24, 10);
    expect(t.y2).toBeCloseTo(32, 10);
  });

  it('works in either direction and with circles of the same center side', () => {
    const s = trimSegmentToCircles({ x: 100, y: 50 }, { x: 0, y: 50 }, 10, 20);
    expect(s).toEqual({ x1: 90, y1: 50, x2: 20, y2: 50 });
  });

  it('draws nothing when the circles touch or overlap', () => {
    expect(trimSegmentToCircles({ x: 0, y: 0 }, { x: 30, y: 0 }, 10, 20)).toBeNull();
    expect(trimSegmentToCircles({ x: 0, y: 0 }, { x: 25, y: 0 }, 10, 20)).toBeNull();
    expect(trimSegmentToCircles({ x: 0, y: 0 }, { x: 0, y: 0 }, 10, 20)).toBeNull();
  });
});

describe('visibleSegment (a line is drawn only when its path is clear)', () => {
  const a = { x: 0, y: 0 };
  const b = { x: 200, y: 0 };
  const ra = 20;
  const rb = 20;

  it('draws a clear path edge to edge', () => {
    expect(visibleSegment(a, b, ra, rb, [{ id: 'far', x: 100, y: 80, r: 20 }])).toEqual({ x1: 20, y1: 0, x2: 180, y2: 0 });
  });

  it('draws nothing when the path runs through a third circle', () => {
    expect(visibleSegment(a, b, ra, rb, [{ id: 'mid', x: 100, y: 5, r: 20 }])).toBeNull();
  });

  it('treats grazing within the clearance as blocked, and just outside it as clear', () => {
    // Circle edge 1 px from the line: inside the 2 px clearance.
    expect(visibleSegment(a, b, ra, rb, [{ id: 'graze', x: 100, y: 21, r: 20 }])).toBeNull();
    // Edge exactly the clearance (2 px) away or more is clear.
    expect(visibleSegment(a, b, ra, rb, [{ id: 'near', x: 100, y: 23, r: 20 }])).not.toBeNull();
  });

  it('draws nothing for a stub shorter than the minimum, and does for one just long enough', () => {
    expect(visibleSegment(a, { x: 20 + 20 + MIN_LINE_PX - 1, y: 0 }, ra, rb)).toBeNull();
    expect(visibleSegment(a, { x: 20 + 20 + MIN_LINE_PX + 1, y: 0 }, ra, rb)).not.toBeNull();
  });

  it('ignores the two endpoints own circles, but not other circles', () => {
    const own = [
      { id: 'a', x: 0, y: 0, r: 20 },
      { id: 'b', x: 200, y: 0, r: 20 },
    ];
    expect(visibleSegment(a, b, ra, rb, own, ['a', 'b'])).not.toBeNull();
    expect(visibleSegment(a, b, ra, rb, own, ['a'])).toBeNull();
    expect(visibleSegment(a, b, ra, rb, [...own, { id: 'c', x: 100, y: 0, r: 5 }], ['a', 'b'])).toBeNull();
  });

  it('measures distance to the segment, not to the infinite line', () => {
    // On the line but beyond the far end of the trimmed segment.
    expect(visibleSegment(a, b, ra, rb, [{ id: 'beyond', x: 260, y: 0, r: 20 }])).not.toBeNull();
    expect(distanceToSegment({ x: 5, y: 3 }, { x1: 0, y1: 0, x2: 0, y2: 0 })).toBeCloseTo(Math.hypot(5, 3), 10);
  });
});
