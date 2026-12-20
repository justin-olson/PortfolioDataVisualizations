# Research: milestone 3 covariance benchmark

This is the walk-forward M0/M1/M2 comparison from spec §6. It imports the production risk engine in `backend/app` for the §5 data policy, the calendar and the M0 estimator. Protocol: [`docs/research/m3-preregistration.md`](../docs/research/m3-preregistration.md), frozen in [`preregistration/m3-benchmark.json`](preregistration/m3-benchmark.json). Results: [`docs/research/m3-results.md`](../docs/research/m3-results.md).

```bash
cd research
pip install -r requirements.txt
python -m pytest -q                  # offline unit tests (synthetic prices)
python -m benchmark.run fetch        # yfinance snapshot -> .cache/ (git-ignored, never committed)
python -m benchmark.run dev          # development run + candidate selection -> results/m3-development.json
git add results/m3-development.json            # commit it: this freezes the candidate
git commit -m "Record development run"
python -m benchmark.run holdout      # one-shot holdout + promotion gate -> results/m3-holdout.json
```

Commands are one per line so they also work in Windows PowerShell 5, which rejects `&&`. On Windows use `python` and activate a venv with `.venv\Scripts\Activate.ps1`.

`holdout` refuses to run if the development result is missing, uncommitted or modified, or if it was produced from a different pre-registration or data snapshot. Once a holdout result exists it is a one-shot evaluation; `--rerun` exists only to reproduce it.

The result files hold summary statistics only (per-origin cross-sectional QLIKE averages and aggregates). They contain no prices or returns.

| Module | Role |
| --- | --- |
| `benchmark/config.py` | Loads the frozen pre-registration and records its SHA-256 |
| `benchmark/grid.py` | Non-overlapping 21-session origin grid and the development/holdout split |
| `benchmark/models.py` | M0 (production `sample_covariance`), M1 EWMA (λ = 0.94, zero-mean updates after an n−1 seed), M2 scikit-learn Ledoit–Wolf |
| `benchmark/walkforward.py` | Per-origin, per-portfolio windows via `build_return_window`, forecasts f = wᵀCw, realized targets y |
| `benchmark/evaluate.py` | QLIKE, paired Δ, calibration, moving-block bootstrap, development selection, holdout gate |
| `benchmark/data.py` | yfinance download, local cache and snapshot hash |
