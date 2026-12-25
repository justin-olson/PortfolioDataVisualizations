import { describe, expect, it } from 'vitest';
import { CLEARANCE, enclosingCircles, nodeBoxes, pathHitsBox, routeLine, routePoints, textWidth } from './networkGeometry.js';

const A = { x: 40, y: 100 };
const B = { x: 240, y: 100 };
const bounds = { x1: 280, y1: 200 };
const clear = (r, boxes, pad = CLEARANCE) => boxes.every((b) => !pathHitsBox(routePoints(r), b, pad));

describe('routeLine', () => {
  it('draws the straight edge-to-edge line when nothing is in the way', () => {
    const r = routeLine(A, B, 20, 20, { bounds });
    expect(r.curved).toBe(false);
    expect([r.x1, r.x2]).toEqual([60, 220]);
  });

  it('bends round a text box that blocks the straight line, and the bend is clear of it', () => {
    const box = { x0: 120, x1: 160, y0: 92, y1: 107, owner: 'x' };
    const r = routeLine(A, B, 20, 20, { boxes: [box], bounds });
    expect(r).not.toBeNull();
    expect(r.curved).toBe(true);
    // still starts and ends on the two circles' edges
    expect(Math.hypot(r.x1 - A.x, r.y1 - A.y)).toBeCloseTo(20, 5);
    expect(Math.hypot(r.x2 - B.x, r.y2 - B.y)).toBeCloseTo(20, 5);
    expect(clear(r, [box])).toBe(true);
    // and stays inside the chart
    for (const [x, y] of routePoints(r)) {
      expect(x).toBeGreaterThanOrEqual(0);
      expect(y).toBeGreaterThanOrEqual(0);
      expect(x).toBeLessThanOrEqual(bounds.x1);
      expect(y).toBeLessThanOrEqual(bounds.y1);
    }
  });

  it('keeps a wider stroke further from the text it passes', () => {
    const box = { x0: 120, x1: 160, y0: 92, y1: 107, owner: 'x' };
    const r = routeLine(A, B, 20, 20, { boxes: [box], bounds, width: 4 });
    expect(clear(r, [box], CLEARANCE + 2)).toBe(true);
  });

  it('is deterministic', () => {
    const o = { boxes: [{ x0: 120, x1: 160, y0: 92, y1: 107, owner: 'x' }], bounds };
    expect(routeLine(A, B, 20, 20, o)).toEqual(routeLine(A, B, 20, 20, o));
  });

  it('hides the line when text fills every way round', () => {
    // A wall of text from the top to the bottom of the chart between the two circles.
    const wall = { x0: 120, x1: 160, y0: -50, y1: 400, owner: 'x' };
    expect(routeLine(A, B, 20, 20, { boxes: [wall], bounds })).toBeNull();
  });

  it('hides the line when a circle blocks it and there is no way round inside the chart', () => {
    // a circle as tall as the chart: nowhere to bend
    const circles = [{ id: 'mid', x: 140, y: 100, r: 110 }];
    expect(routeLine(A, B, 20, 20, { circles, bounds })).toBeNull();
  });

  it('goes round a circle in the way, never hugging it, when there is room', () => {
    const circles = [{ id: 'mid', x: 140, y: 100, r: 30 }];
    const r = routeLine(A, B, 20, 20, { circles, bounds });
    expect(r.curved).toBe(true);
    const pts = routePoints(r);
    for (const [x, y] of pts) expect(Math.hypot(x - 140, y - 100)).toBeGreaterThanOrEqual(30 + CLEARANCE + 4 - 1e-6);
  });

  it('never routes through the circles at its own ends', () => {
    const circles = [{ id: 'a', ...A, r: 20 }, { id: 'b', ...B, r: 20 }];
    const wall = { x0: 120, x1: 160, y0: 90, y1: 110, owner: 'x' };
    const r = routeLine(A, B, 20, 20, { circles, ignore: ['a', 'b'], boxes: [wall], bounds });
    expect(r.curved).toBe(true);
    for (const [x, y] of routePoints(r).slice(1, -1)) {
      expect(Math.hypot(x - A.x, y - A.y)).toBeGreaterThanOrEqual(20 - 1e-6);
      expect(Math.hypot(x - B.x, y - B.y)).toBeGreaterThanOrEqual(20 - 1e-6);
    }
  });

  it('lets a holding\'s own label sit right at its circle without hiding the line', () => {
    // The label of A hangs just under A's circle; a line leaving to the right is fine.
    const own = { x0: 20, x1: 60, y0: 119, y1: 134, owner: 'A' };
    expect(routeLine(A, B, 20, 20, { boxes: [own], owners: ['A'], bounds }).curved).toBe(false);
  });
});

describe('text boxes', () => {
  it('has a name box under a circle whose name does not fit inside, and none when it is inside', () => {
    const out = nodeBoxes({ id: 'ABC', x: 100, y: 50, r: 10, inside: false, value: null });
    expect(out).toHaveLength(1);
    const w = textWidth('ABC', 'name');
    expect(out[0].x1 - out[0].x0).toBeCloseTo(w, 6);
    expect(out[0].y0).toBeGreaterThan(50); // under the circle's centre
    expect(nodeBoxes({ id: 'ABC', x: 100, y: 50, r: 30, inside: true, value: null })).toEqual([]);
  });

  it('adds a value box under the name, or under the circle when the name is inside', () => {
    const outside = nodeBoxes({ id: 'ABC', x: 100, y: 50, r: 10, inside: false, value: '0.50' });
    expect(outside).toHaveLength(2);
    expect(outside[1].y0).toBeGreaterThan(outside[0].y0);
    const inside = nodeBoxes({ id: 'ABC', x: 100, y: 50, r: 20, inside: true, value: '0.50' });
    expect(inside).toHaveLength(1);
    // a large circle prints the value inside it, as a second line: no box outside
    expect(nodeBoxes({ id: 'ABC', x: 100, y: 50, r: 30, inside: true, value: '0.50' })).toEqual([]);
  });

  it('asks the group ring to enclose the corners of every label box with padding', () => {
    const node = { id: 'DEMO-LONGBOND', x: 0, y: 0, r: 6, inside: false };
    const pts = enclosingCircles(node, null);
    const [b] = nodeBoxes({ ...node, value: null });
    const corners = pts.filter((p) => p.r === 0);
    expect(corners).toHaveLength(4);
    expect(Math.min(...corners.map((p) => p.x))).toBeLessThan(b.x0);
    expect(Math.max(...corners.map((p) => p.x))).toBeGreaterThan(b.x1);
    expect(Math.max(...corners.map((p) => p.y))).toBeGreaterThan(b.y1);
  });
});
