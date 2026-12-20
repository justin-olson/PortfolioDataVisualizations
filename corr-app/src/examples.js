export const MAX_HOLDINGS = 20;

// Demonstrations of the workflow, not investment suggestions. The market
// example mixes a broad index, overlapping tech exposure, bonds, gold and a
// small volatile holding, matching the spec's scripted test tasks.
export const EXAMPLES = {
  market: [
    ['VTI', '35'],
    ['QQQ', '20'],
    ['AAPL', '10'],
    ['MSFT', '10'],
    ['AGG', '15'],
    ['GLD', '5'],
    ['ARKK', '5'],
  ],
  demo: [
    ['DEMO-BROAD', '40'],
    ['DEMO-TECHA', '20'],
    ['DEMO-TECHB', '20'],
    ['DEMO-BOND', '15'],
    ['DEMO-SMALL', '5'],
  ],
};
