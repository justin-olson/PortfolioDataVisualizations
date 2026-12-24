import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { analyzePortfolio, ApiError, getHealth, lookupSymbol } from './api.js';
import { EXAMPLES, MAX_HOLDINGS } from './examples.js';
import { equalWeights, normalizeWeights, parsePct, toFraction, totalIsValid } from './weights.js';
import PortfolioBuilder from './components/PortfolioBuilder.jsx';
import Summary from './components/Summary.jsx';
import RiskTable from './components/RiskTable.jsx';
import Heatmap from './components/Heatmap.jsx';
import RiskNetwork from './components/RiskNetwork.jsx';
import WhatIf from './components/WhatIf.jsx';
import Methodology from './components/Methodology.jsx';
import Issues from './components/Issues.jsx';
import './App.css';

let nextId = 1;
const row = (ticker = '', weight = '') => ({ id: nextId++, ticker, weight });
const norm = (t) => t.trim().toUpperCase();

function holdingsFrom(rows) {
  return rows.map((r) => ({ ticker: norm(r.ticker), weight: toFraction(parsePct(r.weight)) }));
}

function keyOf(holdings, source) {
  return JSON.stringify([source, holdings]);
}

function toErrorState(e, symbolsInPortfolio) {
  if (e instanceof ApiError) {
    return {
      message: e.message,
      code: e.code,
      issues: e.issues,
      removable: e.issues.map((i) => i.symbol).filter((s) => s && symbolsInPortfolio.includes(s)),
    };
  }
  return { message: String(e?.message || e), issues: [] };
}

export const SCENARIO_DEBOUNCE_MS = 250;

function scenarioError(e) {
  return { message: e?.message || String(e), issues: e instanceof ApiError ? e.issues : [] };
}

// Identity of the estimate behind a response: same symbols, same window and
// the same covariance matrix (exact values) mean the same snapshot.
export function snapshotOf(res) {
  const d = res.data;
  return JSON.stringify([
    res.symbols,
    res.covariance_annualized,
    d.provider,
    d.anchor_session,
    d.last_completed_session,
    d.first_return_date,
    d.last_return_date,
    d.observations,
    d.dropped_dates,
  ]);
}

export default function App() {
  const [source, setSource] = useState('market');
  const [serverDown, setServerDown] = useState(false);
  const [marketAvailable, setMarketAvailable] = useState(true);
  const [rows, setRows] = useState(() => [row(), row()]);
  const [lookups, setLookups] = useState({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);
  const [analysis, setAnalysis] = useState(null); // {result, holdings, source, key}
  const [revised, setRevised] = useState(false);
  const [selected, setSelected] = useState(null);
  const [scenWeights, setScenWeights] = useState({});
  const [addedTickers, setAddedTickers] = useState([]); // scenario-only tickers, in the order added
  const [scen, setScen] = useState({ key: null, result: null, error: null });
  // The last successful scenario response of this analysis: its baseline depends only on the
  // universe and data, so it stays valid while a newer request for other weights is pending.
  const [lastScen, setLastScen] = useState(null);
  const lookupSeq = useRef({});
  const runCount = useRef(0);
  const resultsRef = useRef(null);
  const [scrollToResults, setScrollToResults] = useState(false);

  // On narrow screens the results sit below the form: bring them into view.
  useEffect(() => {
    if (!scrollToResults || !resultsRef.current) return;
    setScrollToResults(false);
    if (window.matchMedia?.('(max-width: 900px)').matches) {
      // Scroll the whole summary card into view (not the heading inside it), keeping its top border visible.
      (resultsRef.current.closest('section') ?? resultsRef.current).scrollIntoView?.({ behavior: 'smooth', block: 'start' });
      resultsRef.current.focus?.({ preventScroll: true });
    }
  }, [scrollToResults]);

  useEffect(() => {
    const ctl = new AbortController();
    getHealth(ctl.signal)
      .then((h) => {
        setSource(h.default_source || 'market');
        // A server started with PRE_PROVIDER=fixture has no market source.
        setMarketAvailable(!h.sources?.market?.demo);
      })
      .catch((e) => {
        if (e.name !== 'AbortError') setServerDown(true);
      });
    return () => ctl.abort();
  }, []);

  const currentKey = keyOf(holdingsFrom(rows), source);
  const stale = analysis !== null && analysis.key !== currentKey;

  const runAnalysis = useCallback(async (rowsToRun, src) => {
    const holdings = holdingsFrom(rowsToRun);
    setBusy(true);
    setError(null);
    try {
      const result = await analyzePortfolio({ holdings, source: src });
      setAnalysis({ id: ++runCount.current, result, holdings, source: src, key: keyOf(holdings, src) });
      setRevised(false);
      setSelected(null);
      setScenWeights(Object.fromEntries(rowsToRun.map((r) => [norm(r.ticker), String(r.weight).trim()])));
      setAddedTickers([]);
      setScen({ key: null, result: null, error: null });
      setLastScen(null);
      setScrollToResults(true);
    } catch (e) {
      setAnalysis(null);
      setError(toErrorState(e, holdings.map((h) => h.ticker)));
    } finally {
      setBusy(false);
    }
  }, []);

  // Scenario: recompute on the server (same covariance) shortly after edits.
  const scenarioHoldings = useMemo(() => {
    if (!analysis) return null;
    const syms = [...analysis.result.symbols, ...addedTickers];
    const vals = syms.map((s) => parsePct(scenWeights[s]));
    if (!totalIsValid(vals)) return null;
    return syms.map((s, i) => ({ ticker: s, weight: toFraction(vals[i]) }));
  }, [analysis, scenWeights, addedTickers]);
  const scenKey = scenarioHoldings ? JSON.stringify(scenarioHoldings) : null;

  useEffect(() => {
    if (!analysis || !scenarioHoldings) return undefined;
    const ctl = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const res = await analyzePortfolio(
          {
            holdings: analysis.holdings,
            scenario: scenarioHoldings,
            source: analysis.source,
            asOf: analysis.result.data.as_of,
          },
          ctl.signal,
        );
        // Baseline and scenario from one response always go on screen
        // together. If the covariance or window differs from the analysis
        // shown (the provider revised prices), replace the baseline too and
        // say so, rather than mixing two estimates. With tickers added the
        // universe differs by design: the main analysis stays as it is, the
        // what-if panel discloses the joint window, and a revision of the
        // baseline's own estimate (its digest) is announced instead.
        if (res.scenario?.added_symbols?.length > 0) {
          if (res.baseline_snapshot !== analysis.result.baseline_snapshot) setRevised('whatif');
        } else if (snapshotOf(res) !== snapshotOf(analysis.result)) {
          setAnalysis((a) => ({ ...a, result: { ...res, scenario: null } }));
          setRevised(true);
        }
        setScen({ key: JSON.stringify(scenarioHoldings), result: res, error: null });
        setLastScen(res);
      } catch (e) {
        if (e.name === 'AbortError') return;
        setScen({ key: JSON.stringify(scenarioHoldings), result: null, error: scenarioError(e) });
      }
    }, SCENARIO_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      ctl.abort();
    };
    // scenKey captures scenarioHoldings by value
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [analysis, scenKey]);

  function changeRow(id, patch) {
    setRows((rs) => rs.map((r) => (r.id === id ? { ...r, ...patch } : r)));
  }

  function blurTicker(id) {
    const r = rows.find((x) => x.id === id);
    const t = r ? norm(r.ticker) : '';
    if (!t) return;
    const k = `${source}:${t}`;
    if (lookups[t]?.source === source && lookups[t].state !== 'error') return;
    const seq = (lookupSeq.current[k] || 0) + 1;
    lookupSeq.current[k] = seq;
    setLookups((l) => ({ ...l, [t]: { state: 'checking', source } }));
    lookupSymbol(t, source)
      .then((res) => {
        if (lookupSeq.current[k] !== seq) return;
        setLookups((l) => ({
          ...l,
          [t]: res.valid
            ? { state: 'ok', name: res.name || t, source }
            : {
                state: 'error',
                reason: [res.issues[0]?.reason || 'Not available.', res.issues[0]?.remediation]
                  .filter(Boolean)
                  .join(' '),
                source,
              },
        }));
      })
      .catch((e) => {
        if (lookupSeq.current[k] !== seq) return;
        setLookups((l) => ({ ...l, [t]: { state: 'error', reason: e.message, source } }));
      });
  }

  function removeRow(id) {
    setRows((rs) => rs.filter((r) => r.id !== id));
  }

  // Remove holdings named in the error. Other issues stay listed; rerun only
  // when nothing else is wrong and the remaining weights still total 100%.
  function removeSymbols(syms) {
    const drop = new Set(syms);
    const remaining = rows.filter((r) => !drop.has(norm(r.ticker)));
    setRows(remaining);
    const left = (error?.issues || []).filter((i) => !drop.has(i.symbol));
    const valid = remaining.length > 0 && totalIsValid(remaining.map((r) => parsePct(r.weight)));
    if (left.length === 0 && valid) {
      setError(null);
      runAnalysis(remaining, source);
      return;
    }
    const total = remaining.reduce((a, r) => a + (parsePct(r.weight) || 0), 0);
    setError({
      ...error,
      issues: left,
      removable: (error?.removable || []).filter((s) => !drop.has(s)),
      note: [
        `Removed ${syms.join(', ')}.`,
        !valid && remaining.length > 0
          ? `Weights now total ${total.toFixed(2)}%. Edit them or use Scale to 100%, then analyze again.`
          : null,
        left.length > 0 ? 'The holdings below still need attention.' : null,
      ]
        .filter(Boolean)
        .join(' '),
    });
  }

  function equalWeight() {
    const w = equalWeights(rows.length);
    setRows((rs) => rs.map((r, i) => ({ ...r, weight: String(w[i]) })));
  }

  function normalize() {
    const n = normalizeWeights(rows.map((r) => parsePct(r.weight)));
    if (n) setRows((rs) => rs.map((r, i) => ({ ...r, weight: String(n[i]) })));
  }

  function loadExample() {
    setRows(EXAMPLES[source].map(([t, w]) => row(t, w)));
    setError(null);
  }

  function switchSource(next) {
    setSource(next);
    setLookups({});
    setError(null);
  }

  const result = analysis?.result;
  const scenarioResult = scen.key === scenKey ? scen.result : null;
  const scenarioPending = Boolean(scenarioHoldings) && scen.key !== scenKey;

  return (
    <div className="app">
      <header className="app-header">
        <div>
          <h1>Portfolio Risk Explorer</h1>
          <p className="hint">Where is the risk in this portfolio, and what changes if I resize, add or remove a holding?</p>
        </div>
        <fieldset className="source">
          <legend>Data</legend>
          <label>
            <input
              type="radio"
              name="source"
              checked={source === 'market'}
              disabled={!marketAvailable}
              onChange={() => switchSource('market')}
            />{' '}
            Market data{!marketAvailable && ' (off on this server)'}
          </label>
          <label>
            <input type="radio" name="source" checked={source === 'demo'} onChange={() => switchSource('demo')} />{' '}
            Demo (synthetic)
          </label>
        </fieldset>
      </header>
      {serverDown && (
        <p className="banner error" role="alert">
          Cannot reach the analysis server. Start the backend (see README) and reload.
        </p>
      )}
      <main className="layout">
        <div className="side">
          <PortfolioBuilder
            rows={rows}
            lookups={Object.fromEntries(Object.entries(lookups).filter(([, v]) => v.source === source))}
            onChangeRow={changeRow}
            onBlurTicker={blurTicker}
            onRemoveRow={removeRow}
            onAddRow={() => rows.length < MAX_HOLDINGS && setRows((rs) => [...rs, row()])}
            onEqualWeight={equalWeight}
            onNormalize={normalize}
            onLoadExample={loadExample}
            onAnalyze={() => runAnalysis(rows, source)}
            busy={busy}
            source={source}
            hasResult={Boolean(result)}
            stale={stale}
          />
          <p className="hint disclaimer">
            Examples are demonstrations, not investment suggestions. Nothing here is a recommendation to buy or sell.
          </p>
        </div>
        <div className="main">
          <Issues error={error} onRemove={removeSymbols} />
          {!result && !error && (
            <section className="panel empty">
              <p>
                Enter holdings and select <strong>Analyze risk</strong>, or load the example portfolio.
              </p>
            </section>
          )}
          {result && (
            <div className={`results ${stale ? 'is-stale' : ''}`}>
              {revised && (
                <p className="banner stale" role="status">
                  {revised === 'whatif'
                    ? 'Prices were revised by the data provider since your analysis. The what-if below uses the revised prices; run the analysis again to update the summary, table and heatmap.'
                    : 'Prices were revised by the data provider since your first analysis. The current figures use the updated data for both portfolios.'}
                </p>
              )}
              <Summary result={result} stale={stale} headingRef={resultsRef} />
              <RiskTable block={result.baseline} selected={selected} onSelect={setSelected} />
              <RiskNetwork
                symbols={result.symbols}
                correlation={result.correlation}
                reason={result.correlation_unavailable_reason}
                block={result.baseline}
                selected={selected}
                onSelect={setSelected}
              />
              <Heatmap
                symbols={result.symbols}
                correlation={result.correlation}
                reason={result.correlation_unavailable_reason}
                block={result.baseline}
                selected={selected}
                onSelect={setSelected}
              />
              <WhatIf
                key={analysis.id}
                main={result}
                baseline={result.baseline}
                forecastModel={result.forecast_model}
                symbols={result.symbols}
                added={addedTickers}
                source={analysis.source}
                weights={scenWeights}
                onChange={setScenWeights}
                onAdd={(sym) => {
                  setAddedTickers((a) => (a.includes(sym) ? a : [...a, sym]));
                  setScenWeights((w) => ({ ...w, [sym]: '0' }));
                }}
                onRemoveAdded={(sym) => {
                  setAddedTickers((a) => a.filter((t) => t !== sym));
                  setScenWeights((w) => Object.fromEntries(Object.entries(w).filter(([k]) => k !== sym)));
                }}
                disabled={stale}
                onReset={() => {
                  setAddedTickers([]);
                  setScenWeights(
                    Object.fromEntries(result.baseline.holdings.map((h) => [h.ticker, String(+(h.weight * 100).toFixed(6))])),
                  );
                }}
                result={scenarioResult}
                lastResult={lastScen}
                pending={scenarioPending}
                error={scen.key === scenKey ? scen.error : null}
              />
              <Methodology result={result} />
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
