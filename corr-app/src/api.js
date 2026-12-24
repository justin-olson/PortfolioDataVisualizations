// Thin client for the backend API. All analytics are computed server-side so
// baseline, scenario and heatmap always share one covariance estimate.

export class ApiError extends Error {
  constructor(status, body) {
    const err = body?.error;
    super(err?.message || `Request failed (${status})`);
    this.status = status;
    this.code = err?.code || 'http_error';
    this.issues = err?.issues || [];
  }
}

async function request(path, options = {}) {
  let res;
  try {
    res = await fetch(path, options);
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    throw new ApiError(0, {
      error: {
        code: 'network',
        message: 'Cannot reach the analysis server. Is the backend running on port 8000?',
        issues: [],
      },
    });
  }
  let body = null;
  try {
    body = await res.json();
  } catch {
    body = null;
  }
  if (!res.ok) throw new ApiError(res.status, body);
  return body;
}

export function getHealth(signal) {
  return request('/api/health', { signal });
}

export function lookupSymbol(symbol, source, signal, asOf) {
  const q = new URLSearchParams({ symbol, source });
  if (asOf) q.set('as_of', asOf); // check against the analysis date, not the provider's default
  return request(`/api/securities/lookup?${q}`, { signal });
}

export function analyzePortfolio({ holdings, scenario, source, asOf }, signal) {
  return request('/api/portfolio/analyze', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      holdings,
      scenario: scenario ? { holdings: scenario } : undefined,
      source,
      as_of: asOf,
    }),
    signal,
  });
}
