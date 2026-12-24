// Risk network model (spec v0.2 item 2 and Appendix A, "Network v0.2").
//
// Everything here derives from one analyze response: the correlation matrix
// and the baseline risk contributions shown in the risk table. Nothing is
// re-estimated, so groups and totals always match the table and heatmap.

// Correlation distance d = sqrt(2 (1 - rho)): 0 for rho = +1, sqrt(2) for
// rho = 0, 2 for rho = -1.
export function correlationDistance(rho) {
  if (rho === null || rho === undefined || !Number.isFinite(rho)) return Infinity;
  const r = Math.max(-1, Math.min(1, rho));
  return Math.sqrt(2 * (1 - r));
}

// Cut rule, fixed in advance: two groups join while the average correlation
// distance between their members is at most 1.0, the distance of a
// correlation of exactly 0.5. Chosen on the synthetic development fixture
// (see docs/risk-network.md), not tuned per portfolio.
export const CUT_DISTANCE = 1.0;
export const CUT_CORRELATION = 0.5;

// Deterministic agglomerative clustering with average linkage (UPGMA).
// Ties are broken by the lowest member index of each group, so the result
// does not depend on floating point accidents of iteration order. A pair
// with unavailable correlation has infinite distance and never joins.
// Returns groups as sorted arrays of indices, plus the merge history.
export function averageLinkage(corr, cut = CUT_DISTANCE) {
  const n = corr.length;
  let groups = Array.from({ length: n }, (_, i) => [i]);
  const dist = (a, b) => {
    let s = 0;
    for (const i of a) {
      for (const j of b) {
        const d = correlationDistance(corr[i][j]);
        if (d === Infinity) return Infinity;
        s += d;
      }
    }
    return s / (a.length * b.length);
  };
  const merges = [];
  while (groups.length > 1) {
    let best = null;
    for (let a = 0; a < groups.length; a += 1) {
      for (let b = a + 1; b < groups.length; b += 1) {
        const d = dist(groups[a], groups[b]);
        if (best === null || d < best.d - 1e-12) best = { a, b, d };
      }
    }
    if (!best || !(best.d <= cut + 1e-12)) break;
    const joined = [...groups[best.a], ...groups[best.b]].sort((x, y) => x - y);
    merges.push({ members: joined, distance: best.d });
    groups = groups.filter((_, k) => k !== best.a && k !== best.b);
    groups.push(joined);
    groups.sort((x, y) => x[0] - y[0]);
  }
  return { groups, merges };
}

// Build what the network view draws. `threshold` filters links for display
// only: it never changes groups, sizes or totals.
export function buildRiskNetwork({ symbols, correlation, block, threshold = CUT_CORRELATION }) {
  const byTicker = Object.fromEntries(block.holdings.map((h) => [h.ticker, h]));
  const nodes = symbols.map((s, i) => {
    const h = byTicker[s];
    return {
      id: s,
      index: i,
      weight: h.weight,
      contribution: h.risk_contribution,
      share: h.risk_contribution_fraction ?? null,
      standalone: h.standalone_volatility,
      negative: h.risk_contribution < 0,
      group: null,
    };
  });

  if (!correlation || symbols.length < 2) {
    return { nodes, links: [], unitLinks: [], groups: [], ungrouped: nodes.map((n) => n.id) };
  }

  const { groups: raw } = averageLinkage(correlation);
  const sum = (xs, f) => xs.reduce((a, x) => a + f(x), 0);
  const multi = raw
    .filter((g) => g.length > 1)
    .map((g) => {
      const members = g.map((i) => nodes[i]);
      let pairSum = 0;
      let pairs = 0;
      let minR = Infinity;
      for (let a = 0; a < g.length; a += 1) {
        for (let b = a + 1; b < g.length; b += 1) {
          const r = correlation[g[a]][g[b]];
          pairSum += r;
          pairs += 1;
          minR = Math.min(minR, r);
        }
      }
      const shares = members.map((m) => m.share);
      return {
        members: [...members].sort((x, y) => y.contribution - x.contribution || x.index - y.index).map((m) => m.id),
        weight: sum(members, (m) => m.weight),
        // Aggregate = sum of member contributions (Appendix A); cross-group
        // interaction stays embedded in each member's contribution.
        contribution: sum(members, (m) => m.contribution),
        share: shares.some((s) => s === null) ? null : sum(members, (m) => m.share),
        meanCorrelation: pairSum / pairs,
        minCorrelation: minR,
      };
    })
    .sort((x, y) => y.contribution - x.contribution || x.members[0].localeCompare(y.members[0]));

  multi.forEach((g, k) => {
    g.id = `G${k + 1}`;
    // Named by its largest contributors: descriptive, not a claimed factor.
    g.label = g.members.length <= 3 ? g.members.join(', ') : `${g.members.slice(0, 2).join(', ')} +${g.members.length - 2}`;
    g.members.forEach((m) => {
      nodes[symbols.indexOf(m)].group = g.id;
    });
  });

  const links = [];
  for (let i = 0; i < symbols.length; i += 1) {
    for (let j = i + 1; j < symbols.length; j += 1) {
      const r = correlation[i][j];
      if (r === null || r === undefined) continue;
      links.push({ source: symbols[i], target: symbols[j], r, shown: Math.abs(r) >= threshold });
    }
  }

  const ungroupedFirst = nodes
    .filter((n) => n.group === null)
    .sort((x, y) => y.contribution - x.contribution || x.index - y.index)
    .map((n) => n.id);
  const ungrouped = ungroupedFirst;

  // Summary lines between units (a group, or a holding not in a group): the
  // mean correlation over all cross pairs. Drawn when nothing is selected.
  const units = [
    // Typed endpoints: a ticker can never collide with a group id.
    ...multi.map((g) => ({ id: { kind: 'group', id: g.id }, idx: g.members.map((m) => symbols.indexOf(m)) })),
    ...ungrouped.map((m) => ({ id: { kind: 'holding', id: m }, idx: [symbols.indexOf(m)] })),
  ];
  const unitLinks = [];
  for (let a = 0; a < units.length; a += 1) {
    for (let b = a + 1; b < units.length; b += 1) {
      let s = 0;
      let k = 0;
      for (const i of units[a].idx) {
        for (const j of units[b].idx) {
          const r = correlation[i][j];
          if (r === null || r === undefined) continue;
          s += r;
          k += 1;
        }
      }
      if (k === 0) continue;
      const r = s / k;
      unitLinks.push({ source: units[a].id, target: units[b].id, r, shown: Math.abs(r) >= threshold });
    }
  }

  return { nodes, links, unitLinks, groups: multi, ungrouped };
}

// Trim the segment between two circle centers so it starts and ends on the
// circles' edges (radius ra at a, rb at b). Returns null when the circles touch
// or overlap, since there is no visible gap to draw a line across.
export function trimSegmentToCircles(a, b, ra, rb) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const d = Math.hypot(dx, dy);
  if (!(d > ra + rb + 1e-6)) return null;
  const ux = dx / d;
  const uy = dy / d;
  return { x1: a.x + ux * ra, y1: a.y + uy * ra, x2: b.x - ux * rb, y2: b.y - uy * rb };
}

// A line between two circles is drawn only when its path is clear: the trimmed
// segment (edge to edge) must be at least MIN_LINE_PX long and must not run through
// any other circle (its radius plus LINE_CLEARANCE). Otherwise it would read as a
// line to the wrong circle, or as a rendering artifact, so the caller discloses it
// instead. `obstacles` are {id, x, y, r}; ids in `ignore` (the two endpoints) are skipped.
export const MIN_LINE_PX = 8;
export const LINE_CLEARANCE = 2;

export function distanceToSegment(p, s) {
  const dx = s.x2 - s.x1;
  const dy = s.y2 - s.y1;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p.x - s.x1) * dx + (p.y - s.y1) * dy) / len2));
  return Math.hypot(s.x1 + t * dx - p.x, s.y1 + t * dy - p.y);
}

export function visibleSegment(a, b, ra, rb, obstacles = [], ignore = []) {
  const s = trimSegmentToCircles(a, b, ra, rb);
  if (!s) return null;
  if (Math.hypot(s.x2 - s.x1, s.y2 - s.y1) < MIN_LINE_PX) return null;
  for (const o of obstacles) {
    if (ignore.includes(o.id)) continue;
    if (distanceToSegment(o, s) < o.r + LINE_CLEARANCE) return null;
  }
  return s;
}
