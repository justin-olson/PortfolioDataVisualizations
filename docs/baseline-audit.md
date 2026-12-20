# Baseline audit of master (2026-12-19)

Run before milestone 1, per spec §4 ("inspect the current master, run existing build/test steps, and document any failures"). Nothing here was fixed in milestone 1; frontend repair is a separate PR.

Environment: Node 22, npm 10.9.

| Step | Result |
| --- | --- |
| `cd corr-app && npm ci` | **Fails.** `package-lock.json` is out of sync with `package.json` (`lock file's typescript@5.4.5 does not satisfy typescript@4.9.5`). |
| `npx react-scripts test --watchAll=false` | **Fails** (no dependencies installed): `Cannot find module '@testing-library/jest-dom'`. The only test is the Create React App boilerplate. |
| `npx react-scripts build` | **Fails** (no dependencies installed): `Can't resolve 'react'`. |

Next step for the frontend (milestone 2): regenerate the lockfile with `npm install`, or move to Vite as the spec allows if `react-scripts` cannot build reliably. Create React App is deprecated.

Prior-audit findings still present on master: `corr-app/src/App.js` loads static CSV files; Python correlation code works on price levels rather than returns. The new backend does not reuse that code.
