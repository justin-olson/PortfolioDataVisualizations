// Weight helpers. The UI works in percent with two decimals (hundredths of a
// percent); the API takes fractions and rejects totals off 100% by more than
// 0.01 percentage point. Nothing here runs implicitly: equal-weight and
// normalize are explicit user actions (spec section 3).

export const TOTAL_TOLERANCE_PCT = 0.01;

export function parsePct(text) {
  if (typeof text === 'number') return text;
  const t = String(text ?? '').trim().replace(/%$/, '');
  if (t === '' || !/^[+-]?(\d+\.?\d*|\.\d+)$/.test(t)) return NaN;
  return Number(t);
}

export function totalPct(values) {
  // Sum in integer hundredths when possible so 33.33 + 33.33 + 33.34 is exactly 100.
  const hundredths = values.map((v) => Math.round(v * 100));
  if (values.every((v, i) => Math.abs(v * 100 - hundredths[i]) < 1e-6)) {
    return hundredths.reduce((a, b) => a + b, 0) / 100;
  }
  return values.reduce((a, b) => a + b, 0);
}

export function weightProblems(values) {
  const problems = [];
  values.forEach((v, i) => {
    if (!Number.isFinite(v)) problems.push({ index: i, reason: 'Enter a number.' });
    else if (v < 0) problems.push({ index: i, reason: 'Weights cannot be negative (no short positions).' });
  });
  return problems;
}

export function totalIsValid(values) {
  if (values.length === 0 || weightProblems(values).length) return false;
  return Math.abs(totalPct(values) - 100) <= TOTAL_TOLERANCE_PCT + 1e-9;
}

// Split 100% into n parts of whole hundredths that sum to exactly 100.
export function equalWeights(n) {
  if (n <= 0) return [];
  const base = Math.floor(10000 / n);
  let rest = 10000 - base * n;
  return Array.from({ length: n }, () => {
    const extra = rest > 0 ? 1 : 0;
    rest -= extra;
    return (base + extra) / 100;
  });
}

// Scale nonnegative weights to 100% in whole hundredths (largest remainder).
// Returns null when there is nothing to scale (all zero or invalid).
export function normalizeWeights(values) {
  if (weightProblems(values).length) return null;
  const sum = values.reduce((a, b) => a + b, 0);
  if (!(sum > 0)) return null;
  const raw = values.map((v) => (v / sum) * 10000);
  const floors = raw.map(Math.floor);
  let rest = 10000 - floors.reduce((a, b) => a + b, 0);
  const order = raw
    .map((r, i) => [r - floors[i], i])
    .sort((a, b) => b[0] - a[0] || a[1] - b[1]);
  for (let k = 0; k < rest; k += 1) floors[order[k][1]] += 1;
  return floors.map((h) => h / 100);
}

export function toFraction(pct) {
  return pct / 100; // never rounded: the server sees exactly what was entered
}

const MINUS = '\u2212';

function signedFixed(v, digits, plus) {
  const s = Math.abs(v).toFixed(digits);
  if (Number(s) === 0) return (0).toFixed(digits);
  if (v < 0) return `${MINUS}${s}`;
  return plus ? `+${s}` : s;
}

export function formatPct(fraction, digits = 1) {
  if (fraction === null || fraction === undefined || !Number.isFinite(fraction)) return '–';
  return `${signedFixed(fraction * 100, digits, false)}%`;
}

export function formatPp(fraction, digits = 2, signed = true) {
  if (fraction === null || fraction === undefined || !Number.isFinite(fraction)) return '–';
  return `${signedFixed(fraction * 100, digits, signed)} pp`;
}
