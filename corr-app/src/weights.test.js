import { describe, expect, it } from 'vitest';
import {
  equalWeights,
  formatPct,
  formatPp,
  normalizeWeights,
  parsePct,
  toFraction,
  totalIsValid,
  totalPct,
} from './weights.js';

describe('weights', () => {
  it('parses percent text strictly', () => {
    expect(parsePct('12.5')).toBe(12.5);
    expect(parsePct(' 7% ')).toBe(7);
    expect(parsePct('')).toBeNaN();
    expect(parsePct('1e2')).toBeNaN();
    expect(parsePct('abc')).toBeNaN();
  });

  it('equal weights are whole hundredths summing to exactly 100', () => {
    for (let n = 1; n <= 20; n += 1) {
      const w = equalWeights(n);
      expect(w).toHaveLength(n);
      expect(totalPct(w)).toBe(100);
      expect(Math.max(...w) - Math.min(...w)).toBeLessThanOrEqual(0.01 + 1e-12);
    }
    expect(equalWeights(3)).toEqual([33.34, 33.33, 33.33]);
  });

  it('normalize scales to 100 and keeps zeros', () => {
    expect(normalizeWeights([1, 1, 2])).toEqual([25, 25, 50]);
    const n = normalizeWeights([10, 0, 20, 20]);
    expect(n[1]).toBe(0);
    expect(totalPct(n)).toBe(100);
    expect(normalizeWeights([0, 0])).toBeNull();
    expect(normalizeWeights([-1, 2])).toBeNull();
  });

  it('total tolerance matches the API (0.01 percentage point)', () => {
    expect(totalIsValid([33.33, 33.33, 33.34])).toBe(true);
    expect(totalIsValid([50, 49.99])).toBe(true);
    expect(totalIsValid([50, 49.98])).toBe(false);
    expect(totalIsValid([50, NaN])).toBe(false);
    expect(totalIsValid([120, -20])).toBe(false);
  });

  it('never rounds what is sent', () => {
    expect(toFraction(33.333)).toBeCloseTo(0.33333, 12);
  });

  it('formats signed percentage points', () => {
    expect(formatPp(0.0123)).toBe('+1.23 pp');
    expect(formatPp(-0.0123)).toBe('\u22121.23 pp');
    expect(formatPct(-0.01)).toBe('\u22121.0%');
    expect(formatPp(0)).toBe('0.00 pp');
    expect(formatPp(-0.00001)).toBe('0.00 pp');
  });
});
