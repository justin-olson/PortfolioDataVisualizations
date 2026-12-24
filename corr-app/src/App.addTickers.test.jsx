import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import App from './App.jsx';
import fixtures from './test/fixtures/demo-responses.json';
import { formatPct } from './weights.js';

// The API is mocked with responses recorded from the backend's fixture. The
// add-ticker responses are derived from the recorded scenario response by
// adding one scenario-only ticker the way the backend does.

const GOLD = 'DEMO-GOLD';

function jsonResponse(status, body) {
  return Promise.resolve({ ok: status < 400, status, json: () => Promise.resolve(body) });
}

function withAdded(volatilityShift = 0) {
  const r = structuredClone(fixtures.scenario);
  r.symbols = [...r.symbols, GOLD];
  r.baseline.volatility += volatilityShift;
  r.baseline.holdings.push({
    ticker: GOLD,
    weight: 0,
    standalone_volatility: 0.12,
    risk_contribution: 0,
    risk_contribution_fraction: 0,
  });
  r.scenario.holdings.push({
    ticker: GOLD,
    weight: 0.1,
    standalone_volatility: 0.12,
    risk_contribution: 0.004,
    risk_contribution_fraction: 0.05,
  });
  r.scenario.risk_contribution_change[GOLD] = 0.004;
  r.scenario.added_symbols = [GOLD];
  r.data.observations = 248;
  r.data.first_return_date = '2026-01-05';
  r.data.last_return_date = '2026-12-18';
  return r;
}

let calls;
let lookupReply;
let scenarioReply;
beforeEach(() => {
  calls = [];
  lookupReply = () => jsonResponse(200, { valid: true, name: 'Synthetic gold', issues: [] });
  scenarioReply = (body) => {
    const added = body.scenario.holdings.some((h) => h.ticker === GOLD);
    return jsonResponse(200, added ? withAdded() : fixtures.scenario);
  };
  vi.stubGlobal(
    'fetch',
    vi.fn((url, opts = {}) => {
      const body = opts.body ? JSON.parse(opts.body) : null;
      calls.push({ url, body });
      if (url === '/api/health') return jsonResponse(200, { ...fixtures.health, default_source: 'demo' });
      if (url.startsWith('/api/securities/lookup')) return lookupReply(url);
      if (url === '/api/portfolio/analyze') {
        return body.scenario ? scenarioReply(body) : jsonResponse(200, fixtures.analyze);
      }
      return jsonResponse(404, {});
    }),
  );
  window.matchMedia = window.matchMedia || (() => ({ matches: false }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function analyze() {
  render(<App />);
  await waitFor(() => expect(screen.getByLabelText('Demo (synthetic)')).toBeChecked());
  fireEvent.click(screen.getByText('Load example'));
  fireEvent.click(screen.getByRole('button', { name: 'Analyze risk' }));
  await screen.findByText(fixtures.analyze.model.label);
}

async function addTicker(sym = GOLD) {
  fireEvent.change(screen.getByLabelText('Ticker to add to the scenario'), { target: { value: sym } });
  fireEvent.click(screen.getByRole('button', { name: 'Add a ticker' }));
}

const scenarioCalls = () => calls.filter((c) => c.body?.scenario);
const lookupCalls = () => calls.filter((c) => c.url.startsWith('/api/securities/lookup'));
const T = { timeout: 3000 };

describe('adding and removing tickers in the what-if', () => {
  it('looks the ticker up, adds it at 0% and sends it in the scenario', async () => {
    await analyze();
    await addTicker(' demo-gold ');
    expect(screen.getByText('Checking…')).toBeInTheDocument();
    const input = await screen.findByLabelText(`Scenario weight for ${GOLD} (%)`);
    expect(input).toHaveValue('0');
    expect(lookupCalls()).toHaveLength(1);
    expect(lookupCalls()[0].url).toContain('symbol=DEMO-GOLD');
    expect(lookupCalls()[0].url).toContain('source=demo');
    const row = within(input.closest('tr'));
    expect(row.getByText('added')).toBeInTheDocument();
    expect(row.getAllByText(/–/).length).toBeGreaterThan(0);
    await waitFor(() => expect(scenarioCalls().length).toBeGreaterThan(0), T);
    const req = scenarioCalls().at(-1).body;
    expect(req.scenario.holdings.at(-1)).toEqual({ ticker: GOLD, weight: 0 });
    expect(req.scenario.holdings).toHaveLength(fixtures.analyze.symbols.length + 1);
    // The baseline request is unchanged: added tickers are scenario-only.
    expect(req.holdings.map((h) => h.ticker)).toEqual(fixtures.analyze.symbols);
  });

  it('does not add a ticker the lookup rejects, and shows why', async () => {
    lookupReply = () =>
      jsonResponse(200, {
        valid: false,
        issues: [{ symbol: 'NOPE', code: 'unknown_symbol', reason: 'NOPE was not found.', remediation: 'Check the spelling.' }],
      });
    await analyze();
    await addTicker('nope');
    expect(await screen.findByText(/NOPE was not found\. Check the spelling\./)).toBeInTheDocument();
    expect(screen.queryByLabelText('Scenario weight for NOPE (%)')).not.toBeInTheDocument();
  });

  it('shows a lookup failure as a message', async () => {
    lookupReply = () => jsonResponse(502, { error: { code: 'provider_unavailable', message: 'Provider is down.', issues: [] } });
    await analyze();
    await addTicker();
    expect(await screen.findByText(/Provider is down\./)).toBeInTheDocument();
    expect(screen.queryByLabelText(`Scenario weight for ${GOLD} (%)`)).not.toBeInTheDocument();
  });

  it('refuses empty, malformed and duplicate tickers without a lookup', async () => {
    await analyze();
    fireEvent.click(screen.getByRole('button', { name: 'Add a ticker' }));
    expect(screen.getByText(/Enter a ticker to add\./)).toBeInTheDocument();
    await addTicker('bad ticker');
    expect(screen.getByText(/is not a valid ticker/)).toBeInTheDocument();
    await addTicker('demo-broad');
    expect(screen.getByText(/DEMO-BROAD is already in the scenario\./)).toBeInTheDocument();
    expect(lookupCalls()).toHaveLength(0);
  });

  it('refuses a ticker that would exceed 20 in total', async () => {
    await analyze();
    // 5 holdings; 15 more fills the scenario to 20.
    for (let i = 0; i < 15; i += 1) {
      await addTicker(`DEMO-X${i}`);
      await screen.findByLabelText(`Scenario weight for DEMO-X${i} (%)`);
    }
    await addTicker('DEMO-ONEMORE');
    expect(screen.getByText(/at most 20 tickers in total\./)).toBeInTheDocument();
    expect(lookupCalls()).toHaveLength(15);
  });

  it('removes an added row, and sets a current holding to 0', async () => {
    await analyze();
    await addTicker();
    await screen.findByLabelText(`Scenario weight for ${GOLD} (%)`);
    fireEvent.click(screen.getByRole('button', { name: `Remove ${GOLD} from the scenario` }));
    expect(screen.queryByLabelText(`Scenario weight for ${GOLD} (%)`)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Remove DEMO-TECHA from the scenario' }));
    // The current holding stays as a row, at 0%.
    expect(screen.getByLabelText('Scenario weight for DEMO-TECHA (%)')).toHaveValue('0');
    expect(screen.getByText(/Scenario weights total 80\.00%/)).toBeInTheDocument();
  });

  it('reset and a new analysis clear added tickers', async () => {
    await analyze();
    await addTicker();
    await screen.findByLabelText(`Scenario weight for ${GOLD} (%)`);
    fireEvent.click(screen.getByText('Reset to current weights'));
    expect(screen.queryByLabelText(`Scenario weight for ${GOLD} (%)`)).not.toBeInTheDocument();

    await addTicker();
    await screen.findByLabelText(`Scenario weight for ${GOLD} (%)`);
    fireEvent.change(screen.getByLabelText('Ticker 1'), { target: { value: 'DEMO-BROAD' } });
    fireEvent.click(screen.getByRole('button', { name: 'Analyze risk' }));
    await waitFor(() => expect(screen.queryByLabelText(`Scenario weight for ${GOLD} (%)`)).not.toBeInTheDocument());
  });

  it('includes added tickers in the remaining-weight tools', async () => {
    await analyze();
    await addTicker();
    await screen.findByLabelText(`Scenario weight for ${GOLD} (%)`);
    fireEvent.change(screen.getByLabelText('Scenario weight for DEMO-TECHA (%)'), { target: { value: '5' } });
    const tools = screen.getByText(/Scenario weights total 85\.00%/).closest('.whatif-tools');
    const select = within(tools).getByRole('combobox');
    expect(within(select).getByRole('option', { name: GOLD })).toBeInTheDocument();
    fireEvent.change(select, { target: { value: GOLD } });
    fireEvent.click(within(tools).getByRole('button', { name: 'Apply' }));
    expect(screen.getByLabelText(`Scenario weight for ${GOLD} (%)`)).toHaveValue('15');
  });
});

describe('disclosure and estimate mixing with added tickers', () => {
  it('says Current changed when the joint window moves the baseline', async () => {
    const shifted = withAdded(0.002); // 0.2 pp
    scenarioReply = () => jsonResponse(200, shifted);
    await analyze();
    await addTicker();
    const main = formatPct(fixtures.analyze.baseline.volatility, 2);
    const here = formatPct(shifted.baseline.volatility, 2);
    const note = await screen.findByText(/Both columns use the 248 trading days/, {}, T);
    expect(note).toHaveTextContent('(2026-01-05 to 2026-12-18)');
    expect(note).toHaveTextContent(`all ${shifted.symbols.length} tickers have prices`);
    expect(note).toHaveTextContent(`so Current here is ${here}, not the ${main} shown above.`);
    expect(note).not.toHaveTextContent('Current is unchanged');
  });

  it('says Current is unchanged when it is the same', async () => {
    await analyze();
    await addTicker();
    const note = await screen.findByText(/Both columns use the 248 trading days/, {}, T);
    expect(note).toHaveTextContent('on which all 6 tickers have prices. Current is unchanged.');
  });

  it('does not replace the main analysis or show a revised banner when tickers are added', async () => {
    const other = withAdded();
    const S = other.covariance_annualized;
    [S[0][0], S[1][1]] = [S[1][1], S[0][0]]; // a different estimate, as a joint window gives
    scenarioReply = () => jsonResponse(200, other);
    await analyze();
    const summaryBefore = screen.getAllByText(formatPct(fixtures.analyze.baseline.volatility)).length;
    await addTicker();
    await screen.findByText(/Both columns use the 248 trading days/, {}, T);
    expect(screen.queryByText(/Prices were revised by the data provider/)).not.toBeInTheDocument();
    // The risk table is still the 5-holding main analysis.
    const table = screen.getByRole('heading', { name: 'Where the risk comes from' }).closest('section');
    expect(within(table).queryByText(GOLD)).not.toBeInTheDocument();
    expect(screen.getAllByText(formatPct(fixtures.analyze.baseline.volatility)).length).toBeGreaterThanOrEqual(
      summaryBefore,
    );
  });

  it('lists each failing symbol, reason and remediation when the scenario fails', async () => {
    scenarioReply = () =>
      jsonResponse(422, {
        error: {
          code: 'data_unavailable',
          message: 'Price data for some holdings cannot support this analysis.',
          issues: [
            {
              symbol: GOLD,
              code: 'insufficient_history',
              reason: `${GOLD} has insufficient available history.`,
              remediation: 'Remove it from the scenario.',
            },
          ],
        },
      });
    await analyze();
    await addTicker();
    const alert = await screen.findByRole('alert', {}, T);
    expect(alert).toHaveTextContent('Price data for some holdings cannot support this analysis.');
    expect(alert).toHaveTextContent(`${GOLD}: ${GOLD} has insufficient available history. Remove it from the scenario.`);
    // The main analysis stays.
    expect(screen.getByText(fixtures.analyze.model.label)).toBeInTheDocument();
  });
});
