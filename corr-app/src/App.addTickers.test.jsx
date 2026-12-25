import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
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

function withAdded({ volShift = 0, fcShift = 0, sameWindow = false, snapshot, noForecast = false } = {}) {
  const r = structuredClone(fixtures.scenario);
  r.symbols = [...r.symbols, GOLD];
  r.baseline.volatility += volShift;
  if (snapshot) r.baseline_snapshot = snapshot;
  if (noForecast) {
    r.baseline.forecast = null;
    r.baseline.forecast_unavailable_reason = 'No forecast for these weights.';
  }
  if (fcShift) r.baseline.forecast.horizon_volatility += fcShift;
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
  if (sameWindow) {
    const d = fixtures.analyze.data;
    Object.assign(r.data, {
      observations: d.observations,
      first_return_date: d.first_return_date,
      last_return_date: d.last_return_date,
      dropped_dates: d.dropped_dates,
    });
  } else {
    r.data.observations = 248;
    r.data.first_return_date = '2026-01-05';
    r.data.last_return_date = '2026-12-18';
  }
  return r;
}

let calls;
let lookupReply;
let scenarioReply;
let analyzeReply;
beforeEach(() => {
  calls = [];
  lookupReply = () => jsonResponse(200, { valid: true, name: 'Synthetic gold', issues: [] });
  analyzeReply = () => jsonResponse(200, fixtures.analyze);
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
        return body.scenario ? scenarioReply(body) : analyzeReply();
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
// Requests that include the added ticker (the debounced request after the analysis does not).
const goldCalls = () => scenarioCalls().filter((c) => c.body.scenario.holdings.some((h) => h.ticker === GOLD));
// A scenario mock that answers only requests that include the added ticker; the debounced
// request right after the analysis (no GOLD) gets the plain scenario response.
const hasGold = (body) => body.scenario.holdings.some((h) => h.ticker === GOLD);
const forAdded = (reply) => (body) => (hasGold(body) ? reply() : jsonResponse(200, fixtures.scenario));
const lookupCalls = () => calls.filter((c) => c.url.startsWith('/api/securities/lookup'));
const T = { timeout: 3000 };

describe('results and what-if table accessibility', () => {
  it('moves focus to the summary heading (no extra heading) on a narrow screen after an analysis', async () => {
    window.matchMedia = (q) => ({ matches: q.includes('max-width: 900px'), addEventListener() {}, removeEventListener() {} });
    await analyze();
    await waitFor(() => expect(document.activeElement?.id).toBe('summary-h'), T);
    expect(document.activeElement.tagName).toBe('H2');
    expect(screen.queryByRole('heading', { name: 'Analysis results' })).not.toBeInTheDocument();
  });

  it('labels every value cell of the what-if table for the stacked phone layout', async () => {
    await analyze();
    const input = screen.getByLabelText(`Scenario weight for ${fixtures.analyze.symbols[0]} (%)`);
    const row = input.closest('tr');
    const labels = [...row.querySelectorAll('td[data-label]')].map((td) => td.getAttribute('data-label'));
    expect(labels).toEqual([
      'Current weight',
      'Scenario weight (%)',
      'Share of risk, current → scenario',
      'Contribution (pp), current → scenario',
      'Change (pp)',
    ]);
    expect(row.querySelector('td.c-remove button')).not.toBeNull();
  });
});

describe('adding and removing tickers in the what-if', () => {
  it('looks the ticker up, adds it at 0% and sends it in the scenario', async () => {
    await analyze();
    await addTicker(' demo-gold ');
    expect(screen.getByRole('status')).toHaveTextContent('Checking DEMO-GOLD…');
    const input = await screen.findByLabelText(`Scenario weight for ${GOLD} (%)`);
    expect(input).toHaveValue('0');
    expect(lookupCalls()).toHaveLength(1);
    expect(lookupCalls()[0].url).toContain('symbol=DEMO-GOLD');
    expect(lookupCalls()[0].url).toContain('source=demo');
    const row = within(input.closest('tr'));
    expect(row.getByText('added')).toBeInTheDocument();
    expect(row.getAllByText(/–/).length).toBeGreaterThan(0);
    await waitFor(() => expect(goldCalls().length).toBeGreaterThan(0), T);
    const req = goldCalls().at(-1).body;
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
    expect(
      await screen.findByText('NOPE was not added. NOPE was not found. Check the spelling or choose another ticker.', {
        exact: false,
      }),
    ).toBeInTheDocument();
    expect(screen.queryByLabelText('Scenario weight for NOPE (%)')).not.toBeInTheDocument();
  });

  it('never tells the user to remove a holding or rerun the analysis when the add form refuses a ticker', async () => {
    lookupReply = () =>
      jsonResponse(200, {
        valid: false,
        issues: [
          {
            symbol: 'DEMO-EURO',
            code: 'non_usd_currency',
            reason: 'DEMO-EURO is priced in EUR; only USD instruments are supported.',
            remediation: 'Remove or replace this holding and run the analysis again.',
          },
        ],
      });
    await analyze();
    await addTicker('DEMO-EURO');
    const status = await screen.findByText(/DEMO-EURO was not added\./);
    expect(status.textContent).toBe(
      '\u26a0 DEMO-EURO was not added. DEMO-EURO is priced in EUR; only USD instruments are supported. Choose another ticker.',
    );
    expect(status.textContent).not.toMatch(/remove or replace|run the analysis again/i);
    expect(screen.queryByLabelText('Scenario weight for DEMO-EURO (%)')).not.toBeInTheDocument();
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
    expect(screen.getByRole('status')).toHaveTextContent('DEMO-GOLD added at 0%.');
    fireEvent.click(screen.getByRole('button', { name: `Remove ${GOLD} from the scenario` }));
    expect(screen.queryByLabelText(`Scenario weight for ${GOLD} (%)`)).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Set DEMO-TECHA to 0% in the scenario' }));
    // The current holding stays as a row, at 0%.
    expect(screen.getByLabelText('Scenario weight for DEMO-TECHA (%)')).toHaveValue('0');
    expect(screen.getByText(/Scenario weights total 80\.00%/)).toBeInTheDocument();
    // Nothing left to set on a holding already at 0%.
    expect(screen.getByRole('button', { name: 'Set DEMO-TECHA to 0% in the scenario' })).toBeDisabled();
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
  const mainHist = formatPct(fixtures.analyze.baseline.volatility);
  const mainFc = formatPct(fixtures.analyze.baseline.forecast.horizon_volatility);
  const note = () => screen.findByText(/Both columns use the \d+ trading days/, {}, T);

  it('states the facts when the window and the figures differ', async () => {
    const shifted = withAdded({ volShift: 0.02, fcShift: 0.01 });
    scenarioReply = forAdded(() => jsonResponse(200, shifted));
    await analyze();
    await addTicker();
    const n = await note();
    expect(n).toHaveTextContent('Both columns use the 248 trading days (2026-01-05 to 2026-12-18)');
    expect(n).toHaveTextContent(`on which all ${shifted.symbols.length} tickers have prices.`);
    expect(n).toHaveTextContent(`The analysis above used ${fixtures.analyze.data.observations} days.`);
    const hereH = formatPct(shifted.baseline.volatility);
    const hereF = formatPct(shifted.baseline.forecast.horizon_volatility);
    expect(hereH).not.toBe(mainHist);
    expect(n).toHaveTextContent(
      `Current here: historical ${hereH} (above ${mainHist}); forecast ${hereF} (above ${mainFc}).`,
    );
    expect(n).not.toHaveTextContent('matches');
  });

  it('says Current matches when the window, historical and forecast all match', async () => {
    scenarioReply = forAdded(() => jsonResponse(200, withAdded({ sameWindow: true })));
    await analyze();
    await addTicker();
    const n = await note();
    expect(n).toHaveTextContent('on which all 6 tickers have prices. Current matches the figures above.');
    expect(n).not.toHaveTextContent('The analysis above used');
    expect(n).not.toHaveTextContent('precision');
  });

  it('says matches to the precision shown when only the window differs and the displayed figures are equal', async () => {
    const r = withAdded({ volShift: 1e-7 });
    expect(formatPct(r.baseline.volatility)).toBe(mainHist);
    scenarioReply = forAdded(() => jsonResponse(200, r));
    await analyze();
    await addTicker();
    const n = await note();
    expect(n).toHaveTextContent(`The analysis above used ${fixtures.analyze.data.observations} days.`);
    expect(n).toHaveTextContent('Current matches the figures above to the precision shown.');
  });

  it('does not say matches when only the forecast differs', async () => {
    const r = withAdded({ sameWindow: true, fcShift: 0.01 });
    scenarioReply = forAdded(() => jsonResponse(200, r));
    await analyze();
    await addTicker();
    const n = await note();
    expect(n).not.toHaveTextContent('matches');
    expect(n).toHaveTextContent(`historical ${mainHist} (above ${mainHist}); forecast ${formatPct(r.baseline.forecast.horizon_volatility)} (above ${mainFc}).`);
  });

  it('says not available for a missing forecast on the joint side', async () => {
    scenarioReply = forAdded(() => jsonResponse(200, withAdded({ sameWindow: true, noForecast: true })));
    await analyze();
    await addTicker();
    const n = await note();
    expect(n).toHaveTextContent(`forecast not available (above ${mainFc}).`);
  });

  it('says not available for a missing forecast in the main analysis', async () => {
    const noFc = structuredClone(fixtures.analyze);
    noFc.baseline.forecast = null;
    noFc.baseline.forecast_unavailable_reason = 'No forecast for these weights.';
    analyzeReply = () => jsonResponse(200, noFc);
    const r = withAdded({ sameWindow: true });
    scenarioReply = forAdded(() => jsonResponse(200, r));
    await analyze();
    await addTicker();
    const n = await note();
    expect(n).toHaveTextContent(`forecast ${formatPct(r.baseline.forecast.horizon_volatility)} (above not available).`);
  });

  it('shows Current as pending, not the main figure, until a response with the added ticker exists', async () => {
    scenarioReply = forAdded(() => new Promise(() => {})); // never answers
    await analyze();
    await addTicker();
    await screen.findByLabelText(`Scenario weight for ${GOLD} (%)`);
    const table = screen.getByRole('heading', { name: /What if/ }).closest('section').querySelector('.compare-table');
    const currentCells = within(table).getAllByRole('row')[1].querySelectorAll('td');
    expect(currentCells[0]).toHaveTextContent('…');
    expect(currentCells[0]).not.toHaveTextContent(mainHist);
    const row = screen.getByLabelText('Scenario weight for DEMO-TECHA (%)').closest('tr');
    expect(within(row).getAllByRole('cell')[2]).toHaveTextContent('… →');
  });

  const currentVolCell = () =>
    screen.getByRole('heading', { name: /What if/ }).closest('section').querySelector('.compare-table tbody tr td');

  it('shows a dash, not an ellipsis, beside the error when the first request for an added ticker failed', async () => {
    scenarioReply = forAdded(() =>
      jsonResponse(422, {
        error: {
          code: 'data_unavailable',
          message: 'Price data for some holdings cannot support this analysis.',
          issues: [{ symbol: GOLD, code: 'scenario_coverage', reason: `Adding ${GOLD} leaves 236 of 252.`, remediation: 'Remove it.' }],
        },
      }));
    await analyze();
    await addTicker();
    await screen.findByRole('alert', {}, T);
    expect(currentVolCell()).toHaveTextContent('–');
    expect(currentVolCell()).not.toHaveTextContent('…');
    expect(screen.queryByText('Current needs a valid scenario.')).not.toBeInTheDocument();
  });

  it('shows a dash and a hint when a ticker is added while the scenario weights are invalid', async () => {
    await analyze();
    fireEvent.change(screen.getByLabelText('Scenario weight for DEMO-TECHA (%)'), { target: { value: '15' } });
    await addTicker();
    await screen.findByLabelText(`Scenario weight for ${GOLD} (%)`);
    expect(currentVolCell()).toHaveTextContent('–');
    expect(screen.getByText('Current needs a valid scenario.')).toBeInTheDocument();
    expect(goldCalls()).toHaveLength(0);
  });

  it('keeps the last baseline, contributions and note while weights are being recomputed', async () => {
    const first = withAdded({ volShift: 0.02 });
    let release;
    let n = 0;
    scenarioReply = (body) => {
      if (!body.scenario.holdings.some((h) => h.ticker === GOLD)) return jsonResponse(200, fixtures.scenario);
      n += 1;
      return n === 1 ? jsonResponse(200, first) : new Promise((r) => (release = r));
    };
    await analyze();
    await addTicker();
    await note();
    const section = () => screen.getByRole('heading', { name: /What if/ }).closest('section');
    const currentVol = () => section().querySelector('.compare-table tbody tr td').textContent;
    const shown = formatPct(first.baseline.volatility);
    expect(currentVol()).toBe(shown);
    const techa = () => within(screen.getByLabelText('Scenario weight for DEMO-TECHA (%)').closest('tr')).getAllByRole('cell')[3].textContent;
    const techaBefore = techa();
    // Move 5 pp from TECHA to GOLD: a new, valid scenario request that stays pending.
    fireEvent.change(screen.getByLabelText('Scenario weight for DEMO-TECHA (%)'), { target: { value: '15' } });
    fireEvent.change(screen.getByLabelText(`Scenario weight for ${GOLD} (%)`), { target: { value: '5' } });
    await waitFor(() => expect(goldCalls()).toHaveLength(2), T);
    expect(section()).toHaveTextContent('Updating…');
    expect(currentVol()).toBe(shown);
    expect(techa().split('→')[0]).toBe(techaBefore.split('→')[0]);
    expect(section()).toHaveTextContent(/Both columns use the 248 trading days/);
    release(await jsonResponse(200, first));
  });

  it('shows no revised banner when tickers are added and the baseline is unchanged', async () => {
    const other = withAdded();
    const S = other.covariance_annualized;
    [S[0][0], S[1][1]] = [S[1][1], S[0][0]]; // a different joint estimate; the baseline's own digest is the same
    scenarioReply = forAdded(() => jsonResponse(200, other));
    await analyze();
    const hero = () => document.querySelector('.hero-value').closest('section').textContent;
    const heroBefore = hero();
    await addTicker();
    await note();
    expect(goldCalls().length).toBeGreaterThan(0);
    expect(screen.queryByText(/Prices were revised by the data provider/)).not.toBeInTheDocument();
    const table = screen.getByRole('heading', { name: 'Where the risk comes from' }).closest('section');
    expect(within(table).queryByText(GOLD)).not.toBeInTheDocument();
    expect(hero()).toBe(heroBefore);
  });

  it('announces a revision when the baseline snapshot differs, without replacing the main analysis', async () => {
    scenarioReply = forAdded(() => jsonResponse(200, withAdded({ snapshot: 'f'.repeat(64) })));
    await analyze();
    const heroBefore = document.querySelector('.hero-value').closest('section').textContent;
    // The post-analysis request (no added ticker) is answered first and raises no banner.
    await waitFor(() => expect(scenarioCalls().length).toBeGreaterThan(0), T);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect(goldCalls()).toHaveLength(0);
    expect(screen.queryByText(/Prices were revised by the data provider/)).not.toBeInTheDocument();
    await addTicker();
    await waitFor(() => expect(goldCalls().length).toBeGreaterThan(0), T);
    const banner = await screen.findByText(/Prices were revised by the data provider since your analysis\./, {}, T);
    expect(banner).toHaveTextContent(
      'The what-if below uses the revised prices; run the analysis again to update the summary, table and heatmap.',
    );
    expect(document.querySelector('.hero-value').closest('section').textContent).toBe(heroBefore);
    expect(calls.filter((c) => c.url === '/api/portfolio/analyze' && !c.body.scenario)).toHaveLength(1); // no auto-refetch
    const table = screen.getByRole('heading', { name: 'Where the risk comes from' }).closest('section');
    expect(within(table).queryByText(GOLD)).not.toBeInTheDocument();
  });

  it('lists each failing symbol, reason and remediation when the scenario fails', async () => {
    scenarioReply = forAdded(() =>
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
      }));
    await analyze();
    await addTicker();
    const alert = await screen.findByRole('alert', {}, T);
    expect(alert).toHaveTextContent('Price data for some holdings cannot support this analysis.');
    expect(alert).toHaveTextContent(`${GOLD}: ${GOLD} has insufficient available history. Remove it from the scenario.`);
    // The main analysis stays.
    expect(screen.getByText(fixtures.analyze.model.label)).toBeInTheDocument();
  });
});

describe('focus and announcements after Remove / Set to 0', () => {
  const removeBtn = (s) => screen.getByRole('button', { name: `Remove ${s} from the scenario` });
  const zeroBtn = (s) => screen.getByRole('button', { name: `Set ${s} to 0% in the scenario` });
  const status = () => document.querySelector('.whatif-add [role="status"]');

  it('Set to 0 moves focus to the next enabled row button and announces it', async () => {
    await analyze();
    zeroBtn('DEMO-TECHA').focus();
    fireEvent.click(zeroBtn('DEMO-TECHA'));
    expect(zeroBtn('DEMO-TECHA')).toBeDisabled();
    expect(zeroBtn('DEMO-TECHB')).toHaveFocus();
    expect(status()).toHaveTextContent('DEMO-TECHA set to 0% in the scenario.');
  });

  it('removing an added row focuses the next row button, else the previous, else the add box', async () => {
    await analyze();
    await addTicker();
    await screen.findByLabelText(`Scenario weight for ${GOLD} (%)`);
    // GOLD is last: the previous enabled row button gets focus.
    fireEvent.click(removeBtn(GOLD));
    expect(zeroBtn('DEMO-SMALL')).toHaveFocus();
    expect(status()).toHaveTextContent('DEMO-GOLD removed from the scenario.');
    // Zero every holding in turn: nothing enabled is left, so the add box gets focus.
    for (const t of ['DEMO-BROAD', 'DEMO-TECHA', 'DEMO-TECHB', 'DEMO-BOND', 'DEMO-SMALL']) {
      fireEvent.click(zeroBtn(t));
    }
    expect(screen.getByLabelText('Ticker to add to the scenario')).toHaveFocus();
  });

  it('keeps the checking status when a lookup is still running', async () => {
    await analyze();
    lookupReply = () => new Promise(() => {});
    await addTicker('TLT');
    fireEvent.click(zeroBtn('DEMO-TECHA'));
    expect(status()).toHaveTextContent('Checking TLT…');
  });

  it('passes the analysis date to the lookup', async () => {
    await analyze();
    await addTicker();
    await screen.findByLabelText(`Scenario weight for ${GOLD} (%)`);
    const url = new URL(lookupCalls()[0].url, 'http://x');
    expect(url.searchParams.get('as_of')).toBe(fixtures.analyze.data.as_of);
  });
});

describe('a lookup that completes while the panel is disabled', () => {
  it('does not add the ticker or start a scenario request, and says why', async () => {
    await analyze();
    let resolve;
    lookupReply = () => new Promise((r) => (resolve = r));
    await addTicker();
    // Edit the portfolio above: the what-if panel is greyed out as stale.
    fireEvent.change(screen.getByLabelText('Ticker 1'), { target: { value: 'DEMO-BROAD' } });
    fireEvent.change(screen.getAllByLabelText(/^Weight/)[0] ?? screen.getByLabelText('Ticker 1'), { target: { value: '41' } });
    await waitFor(() => expect(screen.getByLabelText('Scenario weight for DEMO-TECHA (%)')).toBeDisabled());
    await act(async () => {
      resolve({ ok: true, status: 200, json: () => Promise.resolve({ valid: true, name: 'x', issues: [] }) });
    });
    expect(screen.queryByLabelText(`Scenario weight for ${GOLD} (%)`)).not.toBeInTheDocument();
    expect(screen.getByText(/DEMO-GOLD was not added: the analysis above is out of date\. Run the analysis again\./)).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 400)); // longer than the debounce
    expect(goldCalls()).toHaveLength(0);
  });
});

describe('scenario coverage error', () => {
  it('lists the added ticker with its reason and remediation', async () => {
    scenarioReply = forAdded(() =>
      jsonResponse(422, {
        error: {
          code: 'data_unavailable',
          message: 'Price data for some holdings cannot support this analysis.',
          issues: [
            {
              symbol: GOLD,
              code: 'scenario_coverage',
              reason: `Adding ${GOLD} leaves 236 of 252 return dates with prices for every ticker (minimum 240).`,
              remediation: `Remove ${GOLD} from the scenario, or choose another ticker.`,
            },
          ],
        },
      }));
    await analyze();
    await addTicker();
    const alert = await screen.findByRole('alert', {}, T);
    expect(alert).toHaveTextContent(`${GOLD}: Adding ${GOLD} leaves 236 of 252 return dates`);
    expect(alert).toHaveTextContent(`Remove ${GOLD} from the scenario, or choose another ticker.`);
    expect(alert).not.toHaveTextContent('Remove or replace this holding');
  });
});

describe('a lookup that resolves late', () => {
  function deferLookup() {
    let resolve;
    const pending = new Promise((r) => {
      resolve = r;
    });
    lookupReply = () => pending;
    return () => resolve({ ok: true, status: 200, json: () => Promise.resolve({ valid: true, name: 'x', issues: [] }) });
  }

  it('does not add a ticker to a newer analysis', async () => {
    await analyze();
    const finish = deferLookup();
    await addTicker('TLT');
    expect(screen.getByRole('status')).toHaveTextContent('Checking TLT…');
    fireEvent.change(screen.getByLabelText('Ticker 1'), { target: { value: 'DEMO-BROAD' } });
    fireEvent.click(screen.getByRole('button', { name: 'Analyze risk' }));
    await waitFor(() => expect(calls.filter((c) => c.url === '/api/portfolio/analyze' && !c.body.scenario)).toHaveLength(2));
    // The new analysis replaces the panel (and its checking status).
    await waitFor(() => expect(document.querySelector('.whatif-add [role="status"]')).toHaveTextContent(/^$/));
    await act(async () => {
      finish();
    });
    expect(screen.queryByLabelText('Scenario weight for TLT (%)')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('');
  });

  it('does not add a ticker after Reset', async () => {
    await analyze();
    const finish = deferLookup();
    await addTicker('TLT');
    fireEvent.click(screen.getByText('Reset to current weights'));
    await act(async () => {
      finish();
    });
    expect(screen.queryByLabelText('Scenario weight for TLT (%)')).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('');
    expect(screen.getByLabelText('Ticker to add to the scenario')).toHaveValue('');
  });
});

describe('analysis failure without a failing holding', () => {
  it('shows the failure message as the panel heading, not "Holdings removed"', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((url) => {
        if (url === '/api/health') return jsonResponse(200, { ...fixtures.health, default_source: 'demo' });
        if (url.startsWith('/api/securities/lookup')) return jsonResponse(200, { valid: true, name: 'x', issues: [] });
        return Promise.reject(new Error('Cannot reach the analysis server. Is the backend running on port 8000?'));
      }),
    );
    render(<App />);
    await waitFor(() => expect(screen.getByLabelText('Demo (synthetic)')).toBeChecked());
    fireEvent.click(screen.getByText('Load example'));
    fireEvent.click(screen.getByRole('button', { name: 'Analyze risk' }));
    expect(await screen.findByRole('heading', { name: /Cannot reach the analysis server/ })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Holdings removed' })).not.toBeInTheDocument();
  });
});
