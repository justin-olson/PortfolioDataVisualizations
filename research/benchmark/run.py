"""CLI: fetch data, then development selection, then the one-shot holdout.

    cd research
    python -m benchmark.run fetch      # download snapshot into .cache/
    python -m benchmark.run dev        # writes results/m3-development.json
    # commit the development result (it freezes the candidate), then:
    python -m benchmark.run holdout    # writes results/m3-holdout.json, once
    python -m benchmark.run verify     # recompute the holdout and compare; writes nothing

``dev``, ``holdout`` and ``verify`` refuse to run from a working tree with
uncommitted changes to backend/ or research/ (results excepted), so the
recorded code commit is the code that ran. ``holdout`` checks the frozen
development artifact (committed, same pre-registration and data snapshot)
before any holdout forecast or loss is computed, and refuses if a holdout
result already exists. ``verify`` reproduces the committed holdout result and
fails on any difference without replacing it.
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


VOLATILE_KEYS = {"runtime_seconds", "code_commit"}
GATE_DECISION_KEYS = ("candidate", "criteria", "promoted")


def _tree_clean() -> bool:
    status = subprocess.run(
        ["git", "status", "--porcelain", "--", "backend", "research", ":!research/results"],
        cwd=REPO_ROOT, capture_output=True, text=True,
    )
    return status.returncode == 0 and status.stdout.strip() == ""


def _require_clean_tree() -> None:
    if not _tree_clean():
        raise SystemExit("Uncommitted changes in backend/ or research/; commit them so the "
                         "recorded code commit is the code that runs.")


def _check_frozen(artifact: dict, pre, manifest: dict, what: str) -> None:
    for key, current in (("prereg_sha256", pre.sha256), ("data_snapshot_sha256", manifest["snapshot_sha256"])):
        if artifact[key] != current:
            raise SystemExit(f"{key} differs from the {what}; refused before any holdout evaluation.")


def _evaluate(split: str, pre, prices, manifest) -> dict:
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
    return {**header, **summary}


def _holdout(pre, prices, manifest, dev: dict) -> dict:
    out = _evaluate("holdout", pre, prices, manifest)
    out["frozen_candidate"] = dev["selection"]["candidate"]
    out["gate"] = holdout_gate(out, out["frozen_candidate"])
    return out


def main(argv: list[str] | None = None) -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("step", choices=["fetch", "dev", "holdout", "verify"])
    args = ap.parse_args(argv)
    RESULTS.mkdir(parents=True, exist_ok=True)
    pre = load_prereg()

    if args.step == "fetch":
        print(json.dumps(data_mod.fetch(pre), indent=2))
        return

    _require_clean_tree()
    prices, manifest = data_mod.load(pre)

    if args.step == "dev":
        out = _evaluate("development", pre, prices, manifest)
        out["selection"] = select_on_development(out)
        DEV_OUT.write_text(json.dumps(out, indent=2) + "\n")
        print(json.dumps({k: out[k] for k in ("matched_origins", "grid_origins", "selection")}, indent=2))
        return

    # Every guard below runs before any holdout forecast or loss is computed.
    if not DEV_OUT.exists() or not _committed_and_clean(DEV_OUT):
        raise SystemExit("Commit the development result (which freezes the candidate) before the holdout.")
    dev = json.loads(DEV_OUT.read_text())
    _check_frozen(dev, pre, manifest, "frozen development result")

    if args.step == "holdout":
        if HOLD_OUT.exists():
            raise SystemExit("Holdout already evaluated; it is one-shot. Use `verify` to reproduce it.")
        out = _holdout(pre, prices, manifest, dev)
        HOLD_OUT.write_text(json.dumps(out, indent=2) + "\n")
        print(json.dumps(out["gate"], indent=2))
        return

    # verify: recompute and compare with the committed artifact; never write.
    if not HOLD_OUT.exists() or not _committed_and_clean(HOLD_OUT):
        raise SystemExit("No committed, unmodified holdout result to verify.")
    committed = json.loads(HOLD_OUT.read_text())
    _check_frozen(committed, pre, manifest, "committed holdout result")
    fresh = json.loads(json.dumps(_holdout(pre, prices, manifest, dev)))
    diffs = sorted(k for k in set(committed) | set(fresh)
                   if k not in VOLATILE_KEYS | {"gate"} and committed.get(k) != fresh.get(k))
    # The gate gained informational fields after the holdout ran; its decision
    # (candidate, every criterion value and pass flag, promotion) must match.
    diffs += [f"gate.{k}" for k in GATE_DECISION_KEYS
              if committed.get("gate", {}).get(k) != fresh.get("gate", {}).get(k)]
    print(json.dumps({"committed_code_commit": committed["code_commit"], "current_code_commit": fresh["code_commit"],
                      "identical": not diffs, "differing_keys": diffs}, indent=2))
    if diffs:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
