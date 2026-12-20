"""CLI: fetch data, then development selection, then the one-shot holdout.

    cd research
    python -m benchmark.run fetch      # download snapshot into .cache/
    python -m benchmark.run dev        # writes results/m3-development.json
    # commit the development result (it freezes the candidate), then:
    python -m benchmark.run holdout    # writes results/m3-holdout.json

``holdout`` refuses to run unless the development result is committed and
unchanged, was made from the same pre-registration and data snapshot, and no
holdout result exists yet (use --rerun only to reproduce a committed result).
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
import time
from pathlib import Path

import numpy as np
import sklearn

from . import REPO_ROOT
from . import data as data_mod
from .config import load_prereg
from .evaluate import holdout_gate, select_on_development, summarize
from .grid import build_grid
from .walkforward import run

RESULTS = REPO_ROOT / "research" / "results"
DEV_OUT = RESULTS / "m3-development.json"
HOLD_OUT = RESULTS / "m3-holdout.json"


def _git_commit() -> str:
    return subprocess.run(["git", "rev-parse", "HEAD"], cwd=REPO_ROOT, capture_output=True, text=True).stdout.strip()


def _committed_and_clean(path: Path) -> bool:
    rel = str(path.relative_to(REPO_ROOT))
    tracked = subprocess.run(["git", "ls-files", "--error-unmatch", rel], cwd=REPO_ROOT, capture_output=True)
    clean = subprocess.run(["git", "diff", "--quiet", "HEAD", "--", rel], cwd=REPO_ROOT)
    return tracked.returncode == 0 and clean.returncode == 0


def _evaluate(split: str) -> tuple[dict, object]:
    pre = load_prereg()
    prices, manifest = data_mod.load(pre)
    origins = [o for o in build_grid(pre) if o.split == split]
    t0 = time.perf_counter()
    results = run(prices, pre.portfolios, origins)
    summary = summarize(results, pre.portfolios, pre.groups, bootstrap=(split == "holdout"))
    summary["runtime_seconds"] = round(time.perf_counter() - t0, 1)
    header = {
        "split": split,
        "prereg_sha256": pre.sha256,
        "data_snapshot_sha256": manifest["snapshot_sha256"],
        "data_downloaded_at_utc": manifest["downloaded_at_utc"],
        "code_commit": _git_commit(),
        "versions": {"python": sys.version.split()[0], "numpy": np.__version__, "scikit-learn": sklearn.__version__,
                     "yfinance": manifest["yfinance_version"]},
        "first_target": origins[0].targets[0].isoformat(),
        "last_target": origins[-1].targets[-1].isoformat(),
    }
    return {**header, **summary}, pre


def main(argv: list[str] | None = None) -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("step", choices=["fetch", "dev", "holdout"])
    ap.add_argument("--rerun", action="store_true", help="reproduce an existing holdout result")
    args = ap.parse_args(argv)
    RESULTS.mkdir(parents=True, exist_ok=True)

    if args.step == "fetch":
        print(json.dumps(data_mod.fetch(load_prereg()), indent=2))
        return

    if args.step == "dev":
        out, _ = _evaluate("development")
        out["selection"] = select_on_development(out)
        DEV_OUT.write_text(json.dumps(out, indent=2) + "\n")
        print(json.dumps({k: out[k] for k in ("matched_origins", "grid_origins", "selection")}, indent=2))
        return

    if not DEV_OUT.exists() or not _committed_and_clean(DEV_OUT):
        raise SystemExit("Commit the development result (which freezes the candidate) before the holdout.")
    if HOLD_OUT.exists() and not args.rerun:
        raise SystemExit("Holdout already evaluated; it is one-shot. Use --rerun only to reproduce it.")
    dev = json.loads(DEV_OUT.read_text())
    out, pre = _evaluate("holdout")
    for k in ("prereg_sha256", "data_snapshot_sha256"):
        if dev[k] != out[k]:
            raise SystemExit(f"{k} differs from the development run; holdout refused.")
    out["frozen_candidate"] = dev["selection"]["candidate"]
    out["gate"] = holdout_gate(out, out["frozen_candidate"])
    HOLD_OUT.write_text(json.dumps(out, indent=2) + "\n")
    print(json.dumps(out["gate"], indent=2))


if __name__ == "__main__":
    main()
