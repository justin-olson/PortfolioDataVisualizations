import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import App, { SCENARIO_DEBOUNCE_MS } from './App.jsx';
import fixtures from './test/fixtures/demo-responses.json';

// Deterministic smoke test: the API is mocked with responses recorded from
// the backend's synthetic fixture (no network, no market data).

function jsonResponse(status, body) {
  return Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body) });
}

let calls;
beforeEach(() => {
  calls = [];
  vi.stubGlobal(
    'fetch',
    vi.fn((url, opts = {}) => {
      const body = opts.body ? JSON.parse(opts.body) : null;
      calls.push({ url, body });
      if (url === '/api/health') return jsonResponse(200, { ...fixtures.health, default_source: 'demo' });
      if (url.startsWith('/api/securities/lookup')) {
        return jsonResponse(200, { valid: true, name: 'Synthetic', issues: [] });
      }
      if (url === '/api/portfolio/analyze') {
        if (body.holdings.some((h) => h.ticker === 'DEMO-EURO')) return jsonResponse(422, fixtures.error);
        return jsonResponse(200, body.scenario ? fixtures.scenario : fixtures.analyze);
      }
      return jsonResponse(404, {});
    }),
  );
  window.matchMedia = window.matchMedia || (() => ({ matches: false }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function loadExampleAndAnalyze() {
  render(<App />);
  await waitFor(() => expect(screen.getByLabelText('Demo (synthetic)')).toBeChecked());
  fireEvent.click(screen.getByText('Load example'));
  expect(screen.getByText('100.00%')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Analyze risk' }));
  await screen.findByText(fixtures.analyze.model.label);
}

describe('App', () => {
  it('analyzes the example and shows labeled results', async () => {
    await loadExampleAndAnalyze();
    const analyze = calls.find((c) => c.url === '/api/portfolio/analyze');
    expect(analyze.body.source).toBe('demo');
    expect(analyze.body.holdings).toEqual(fixtures.analyze.symbols.map((t, i) => ({
      ticker: t,
      weight: fixtures.analyze.baseline.holdings[i].weight,
    })));
    expect(screen.getByText('Historical estimate, not a forecast.')).toBeInTheDocument();
    expect(screen.getByText(/Demo data: synthetic prices/)).toBeInTheDocument();
    const vol = `${(fixtures.analyze.baseline.volatility * 100).toFixed(1)}%`;
    expect(screen.getAllByText(vol).length).toBeGreaterThan(0);
    // Risk table is ranked by contribution.
    const table = screen.getByRole('heading', { name: 'Where the risk comes from' }).closest('section');
    const tickers = within(table)
      .getAllByRole('rowheader')
      .map((th) => th.textContent)
      .filter((t) => t !== 'Total');
    expect(tickers).toEqual(fixtures.analyze.baseline.ranking_by_risk_contribution);
    // Heatmap exists, with a table view holding exact values.
    fireEvent.click(screen.getByText('Show as table'));
    expect(screen.getAllByText('1.00').length).toBe(fixtures.analyze.symbols.length);
  });

  it('blocks analysis until weights total 100%', async () => {
    render(<App />);
    fireEvent.change(screen.getByLabelText('Ticker 1'), { target: { value: 'spy' } });
    fireEvent.change(screen.getByLabelText('Ticker 2'), { target: { value: 'agg' } });
    fireEvent.change(screen.getByLabelText('Weight for SPY (%)'), { target: { value: '60' } });
    fireEvent.change(screen.getByLabelText('Weight for AGG (%)'), { target: { value: '30' } });
    expect(screen.getByRole('button', { name: 'Analyze risk' })).toBeDisabled();
    expect(screen.getByText(/90.00% \(must be 100%\)/)).toBeInTheDocument();
    fireEvent.click(screen.getByText('Scale to 100%'));
    expect(screen.getByLabelText('Weight for SPY (%)')).toHaveValue('66.67');
    expect(screen.getByLabelText('Weight for AGG (%)')).toHaveValue('33.33');
    expect(screen.getByRole('button', { name: 'Analyze risk' })).toBeEnabled();
  });

  it('shows every failing holding with a remove action', async () => {
    render(<App />);
    await waitFor(() => expect(screen.getByLabelText('Demo (synthetic)')).toBeChecked());
    const set = (i, t, w) => {
      fireEvent.change(screen.getByLabelText(`Ticker ${i}`), { target: { value: t } });
      fireEvent.change(screen.getAllByLabelText(/^Weight for/)[i - 1], { target: { value: w } });
    };
    fireEvent.click(screen.getByText('+ Add holding'));
    set(1, 'DEMO-BROAD', '50');
    set(2, 'DEMO-NEWFUND', '25');
    set(3, 'DEMO-EURO', '25');
    fireEvent.click(screen.getByRole('button', { name: 'Analyze risk' }));
    await screen.findByText(/DEMO-EURO is priced in EUR/);
    expect(screen.getByText(/DEMO-NEWFUND has insufficient available history/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Remove DEMO-EURO' }));
    // Remaining weights total 75%, so nothing reruns until the user fixes them.
    expect(screen.getByText(/75.00% \(must be 100%\)/)).toBeInTheDocument();
    expect(screen.queryByText(/DEMO-EURO is priced in EUR/)).not.toBeInTheDocument();
  });

  it('what-if sends a weight-only scenario on the same window and keeps the baseline', async () => {
    await loadExampleAndAnalyze();
    vi.useFakeTimers();
    const input = screen.getByLabelText('Scenario weight for DEMO-TECHA (%)');
    fireEvent.change(input, { target: { value: '5' } });
    fireEvent.change(screen.getByLabelText('Scenario weight for DEMO-BOND (%)'), { target: { value: '30' } });
    await act(async () => {
      vi.advanceTimersByTime(SCENARIO_DEBOUNCE_MS + 10);
    });
    vi.useRealTimers();
    await waitFor(() => expect(calls.some((c) => c.body?.scenario)).toBe(true));
    const req = calls.filter((c) => c.body?.scenario).at(-1).body;
    expect(req.as_of).toBe(fixtures.analyze.data.as_of);
    expect(req.holdings.map((h) => h.weight)).toEqual(fixtures.analyze.baseline.holdings.map((h) => h.weight));
    expect(req.scenario.holdings.find((h) => h.ticker === 'DEMO-TECHA').weight).toBeCloseTo(0.05, 12);
    const delta = fixtures.scenario.scenario.volatility_change * 100;
    await screen.findByText(`${delta > 0 ? '+' : ''}${delta.toFixed(2)} pp`);
  });
});
