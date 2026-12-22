import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import App, { SCENARIO_DEBOUNCE_MS } from './App.jsx';
import fixtures from './test/fixtures/demo-responses.json';
import { formatPct, formatPp } from './weights.js';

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

  it('shows the validated forecast separately from the historical figure', async () => {
    await loadExampleAndAnalyze();
    const fm = fixtures.analyze.forecast_model;
    const fc = fixtures.analyze.baseline.forecast;
    const box = screen.getByRole('group', { name: `${fm.label} ${fm.status}` });
    expect(within(box).getByText(formatPct(fc.horizon_volatility))).toBeInTheDocument();
    expect(within(box).getByText(`${fm.annualized_label}: ${formatPct(fc.annualized_volatility)}`)).toBeInTheDocument();
    expect(within(box).getByText('validated')).toBeInTheDocument();
    expect(within(box).getByText(fm.note)).toBeInTheDocument();
    // The demo portfolio is not a benchmark portfolio, and the page says so.
    const notes = fixtures.analyze.baseline.forecast_scope_notes;
    expect(notes.length).toBe(2);
    for (const n of notes) expect(within(box).getByText(n)).toBeInTheDocument();
    // The historical headline keeps its own label and note.
    expect(within(box).queryByText(fixtures.analyze.model.label)).not.toBeInTheDocument();
    expect(screen.getByText('Historical estimate, not a forecast.')).toBeInTheDocument();
    expect(screen.getByText(fm.evidence.document)).toBeInTheDocument();
  });

  it('explains a missing forecast instead of showing a number', async () => {
    const none = structuredClone(fixtures.analyze);
    none.baseline.forecast = null;
    none.baseline.forecast_unavailable_reason = 'No forecast for these weights.';
    none.baseline.forecast_scope_notes = [];
    vi.stubGlobal('fetch', vi.fn((url) => {
      if (url === '/api/health') return jsonResponse(200, { ...fixtures.health, default_source: 'demo' });
      if (url === '/api/portfolio/analyze') return jsonResponse(200, none);
      return jsonResponse(200, { valid: true, name: 'Synthetic', issues: [] });
    }));
    await loadExampleAndAnalyze();
    const box = screen.getByRole('group', { name: `${none.forecast_model.label} validated` });
    expect(within(box).getByText('No forecast for these weights.')).toBeInTheDocument();
    expect(within(box).queryByText(/%$/)).not.toBeInTheDocument();
    expect(within(box).queryByText(/Outside what the benchmark tested/)).not.toBeInTheDocument();
    // The what-if row says the same, instead of dropping the forecast row.
    const row = within(screen.getByRole('row', { name: new RegExp(none.forecast_model.label) }));
    expect(row.getByText('Not available')).toBeInTheDocument();
    expect(screen.getByText('Current: No forecast for these weights.')).toBeInTheDocument();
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
    // Remaining weights total 75%, so nothing reruns until the user fixes them,
    // and the other failing holding stays listed.
    expect(screen.getByText(/75.00% \(must be 100%\)/)).toBeInTheDocument();
    expect(screen.getByText(/Weights now total 75.00%/)).toBeInTheDocument();
    expect(screen.queryByText(/DEMO-EURO is priced in EUR/)).not.toBeInTheDocument();
    expect(screen.getByText(/DEMO-NEWFUND has insufficient available history/)).toBeInTheDocument();
    expect(calls.filter((c) => c.url === '/api/portfolio/analyze')).toHaveLength(1);
  });

  it('offers removing all unavailable holdings at once', async () => {
    render(<App />);
    await waitFor(() => expect(screen.getByLabelText('Demo (synthetic)')).toBeChecked());
    fireEvent.click(screen.getByText('+ Add holding'));
    const set = (i, t, w) => {
      fireEvent.change(screen.getByLabelText(`Ticker ${i}`), { target: { value: t } });
      fireEvent.change(screen.getAllByLabelText(/^Weight for/)[i - 1], { target: { value: w } });
    };
    set(1, 'DEMO-BROAD', '100');
    set(2, 'DEMO-NEWFUND', '0');
    set(3, 'DEMO-EURO', '0');
    fireEvent.click(screen.getByRole('button', { name: 'Analyze risk' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Remove all 2 unavailable holdings' }));
    // Weights still total 100%, so it reruns straight away.
    await waitFor(() => expect(calls.filter((c) => c.url === '/api/portfolio/analyze')).toHaveLength(2));
    expect(calls.filter((c) => c.url === '/api/portfolio/analyze')[1].body.holdings).toEqual([
      { ticker: 'DEMO-BROAD', weight: 1 },
    ]);
  });

  it('heatmap cells are reachable by keyboard and select a holding', async () => {
    await loadExampleAndAnalyze();
    const first = fixtures.analyze.baseline.ranking_by_risk_contribution[0];
    const cell = screen.getByRole('gridcell', { name: new RegExp(`^${first} and ${first}:`) });
    expect(cell).toHaveAttribute('tabindex', '0');
    cell.focus();
    fireEvent.keyDown(cell, { key: 'ArrowRight' });
    const second = fixtures.analyze.baseline.ranking_by_risk_contribution[1];
    const next = screen.getByRole('gridcell', { name: new RegExp(`^${first} and ${second}:`) });
    expect(next).toHaveFocus();
    fireEvent.keyDown(next, { key: 'Enter' });
    expect(screen.getAllByRole('button', { name: 'Clear selection' })).toHaveLength(2);
    fireEvent.keyDown(next, { key: 'Escape' });
    expect(screen.queryByRole('button', { name: 'Clear selection' })).not.toBeInTheDocument();
  });

  it('risk network groups holdings from the same response and shares the selection', async () => {
    await loadExampleAndAnalyze();
    const net = screen.getByRole('region', { name: 'Correlated groups and their risk' });
    // Demo: broad + both tech funds form one group; bond and small stay apart.
    const b = fixtures.analyze.baseline.holdings;
    const members = ['DEMO-BROAD', 'DEMO-TECHA', 'DEMO-TECHB'].map((t) => b.find((h) => h.ticker === t));
    const share = members.reduce((x, h) => x + h.risk_contribution_fraction, 0);
    const name = [...members]
      .sort((x, y) => y.risk_contribution - x.risk_contribution)
      .map((h) => h.ticker)
      .join(', ');
    const row = within(net).getByRole('row', { name: new RegExp(`^${name} `) });
    expect(within(row).getByText(formatPct(share, 1))).toBeInTheDocument();
    expect(within(row).getByText('80.0%')).toBeInTheDocument();
    expect(within(net).getByRole('row', { name: /^Not grouped / })).toHaveTextContent('DEMO-BOND');

    const node = within(net).getByRole('button', { name: /^DEMO-BOND, not grouped:/ });
    fireEvent.keyDown(node, { key: 'Enter' });
    expect(node).toHaveAttribute('aria-pressed', 'true');
    expect(within(net).getByText(/Circle area now shows each holding's correlation with/)).toBeInTheDocument();
    expect(within(net).getByText(/Moves with DEMO-BOND/)).toBeInTheDocument();
    // The heatmap follows the same selection.
    expect(screen.getAllByRole('button', { name: 'Clear selection' })).toHaveLength(2);
    const r = fixtures.analyze.correlation[3][0].toFixed(2).replace('-', '\u2212');
    expect(within(net).getAllByText(r).length).toBeGreaterThan(0);
    // One tab stop: arrow keys move between holdings.
    const nodes = net.querySelectorAll('g.net-node');
    expect([...nodes].filter((el) => el.getAttribute('tabindex') === '0')).toHaveLength(1);
    fireEvent.keyDown(node, { key: 'Home' });
    expect(nodes[0]).toHaveFocus();
    // The line threshold is display-only: groups are unchanged.
    fireEvent.change(within(net).getByRole('slider'), { target: { value: '0.95' } });
    expect(within(net).getByRole('row', { name: new RegExp(`^${name} `) })).toBeInTheDocument();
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
    const delta = formatPp(fixtures.scenario.scenario.volatility_change);
    expect((await screen.findAllByText(delta)).length).toBeGreaterThan(0);
    // The forecast comparison uses the same response's EWMA estimate.
    const fc = within(screen.getByRole('row', { name: new RegExp(fixtures.scenario.forecast_model.label) }));
    const change = fixtures.scenario.scenario.forecast_change;
    expect(fc.getByText(formatPp(change.horizon_volatility))).toBeInTheDocument();
    expect(fc.getByText(formatPp(change.annualized_volatility))).toBeInTheDocument();
    expect(fc.getByText(formatPct(fixtures.scenario.scenario.forecast.horizon_volatility))).toBeInTheDocument();
    // The scenario's own scope notes are shown with the comparison.
    const scope = screen.getByText('Scenario forecast, outside what the benchmark tested:').parentElement;
    for (const n of fixtures.scenario.scenario.forecast_scope_notes) {
      expect(within(scope).getByText(n)).toBeInTheDocument();
    }
  });

  it('what-if tells a scenario with no forecast apart from one not computed yet', async () => {
    const none = structuredClone(fixtures.scenario);
    none.scenario.forecast = null;
    none.scenario.forecast_change = null;
    none.scenario.forecast_unavailable_reason = 'Scenario forecast is negligible.';
    const realFetch = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn((url, opts) => {
      const body = opts?.body ? JSON.parse(opts.body) : null;
      if (body?.scenario) return jsonResponse(200, none);
      return realFetch(url, opts);
    }));
    await loadExampleAndAnalyze();
    const row = () => within(screen.getByRole('row', { name: new RegExp(none.forecast_model.label) }));
    // Not computed yet: dashes, no reason.
    expect(row().queryByText('Not available')).not.toBeInTheDocument();
    expect(row().getAllByText('–')).toHaveLength(2);
    fireEvent.change(screen.getByLabelText('Scenario weight for DEMO-TECHA (%)'), { target: { value: '5' } });
    fireEvent.change(screen.getByLabelText('Scenario weight for DEMO-BOND (%)'), { target: { value: '30' } });
    expect(await screen.findByText('Scenario: Scenario forecast is negligible.', {}, { timeout: 2000 })).toBeInTheDocument();
    expect(row().getAllByText('Not available')).toHaveLength(2); // scenario and change
    expect(row().getByText(formatPct(none.baseline.forecast.horizon_volatility))).toBeInTheDocument();
    expect(screen.queryByText('Scenario forecast, outside what the benchmark tested:')).not.toBeInTheDocument();
  });
});

describe('price revision between baseline and scenario', () => {
  it('replaces the baseline from the same response and says so', async () => {
    const revised = structuredClone(fixtures.scenario);
    const S = revised.covariance_annualized;
    [S[0][0], S[1][1]] = [S[1][1], S[0][0]];
    revised.baseline.holdings[0].risk_contribution_fraction = 0.5;
    const realFetch = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn((url, opts) => {
      const body = opts?.body ? JSON.parse(opts.body) : null;
      if (body?.scenario) {
        calls.push({ url, body });
        return jsonResponse(200, revised);
      }
      return realFetch(url, opts);
    }));
    await loadExampleAndAnalyze();
    fireEvent.change(screen.getByLabelText('Scenario weight for DEMO-TECHA (%)'), { target: { value: '5' } });
    fireEvent.change(screen.getByLabelText('Scenario weight for DEMO-BOND (%)'), { target: { value: '30' } });
    await screen.findByText(/Prices were revised by the data provider/, {}, { timeout: 2000 });
    expect(screen.getAllByText(/^50\.0% →/).length).toBe(1);
  });
});

describe('snapshot', () => {
  it('detects a covariance revision even when total volatility is unchanged', async () => {
    const { snapshotOf } = await import('./App.jsx');
    const a = fixtures.analyze;
    const swapped = structuredClone(a);
    const S = swapped.covariance_annualized;
    [S[0][0], S[1][1]] = [S[1][1], S[0][0]];
    expect(snapshotOf(swapped)).not.toBe(snapshotOf(a));
    expect(snapshotOf(structuredClone(a))).toBe(snapshotOf(a));
    expect(snapshotOf(fixtures.scenario)).toBe(snapshotOf(a));
  });
});
