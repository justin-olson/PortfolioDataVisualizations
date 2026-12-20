"""Download (once) and load the pre-registered price snapshot.

Raw prices live only in research/.cache/ (git-ignored). Results record the
snapshot's SHA-256 so a rerun can show it used the same data.
"""

from __future__ import annotations

import hashlib
import json
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import pandas as pd

from . import REPO_ROOT
from .config import Prereg

CACHE_DIR = REPO_ROOT / "research" / ".cache"
PRICES = CACHE_DIR / "m3-adjusted-closes.csv"
MANIFEST = CACHE_DIR / "m3-manifest.json"


def fetch(pre: Prereg) -> dict:
    import yfinance as yf

    cfg = pre.raw["data"]
    if yf.__version__ != cfg["provider_version"]:
        raise SystemExit(f"yfinance {yf.__version__} installed; pre-registration pins {cfg['provider_version']}")
    end_exclusive = date.fromisoformat(cfg["download_end_inclusive"]) + timedelta(days=1)
    s = cfg["download_settings"]
    df = yf.download(
        pre.symbols, start=cfg["download_start"], end=end_exclusive.isoformat(),
        interval=s["interval"], auto_adjust=s["auto_adjust"], actions=s["actions"],
        repair=s["repair"], back_adjust=s["back_adjust"], progress=False, threads=False,
        group_by="column",
    )
    close = df["Close"][pre.symbols]
    close.index = pd.DatetimeIndex(close.index).tz_localize(None).normalize()
    close.index.name = "date"
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    close.to_csv(PRICES, float_format="%.10g")
    manifest = {
        "downloaded_at_utc": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "yfinance_version": yf.__version__,
        "settings": s,
        "rows": int(len(close)),
        "first_date": close.index[0].date().isoformat(),
        "last_date": close.index[-1].date().isoformat(),
        "snapshot_sha256": snapshot_sha256(),
    }
    MANIFEST.write_text(json.dumps(manifest, indent=2))
    return manifest


def snapshot_sha256(path: Path = PRICES) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def load(pre: Prereg) -> tuple[dict[str, pd.Series], dict]:
    """Per-symbol adjusted-close series with NaN rows dropped (pre-registered cleaning)."""
    if not PRICES.exists():
        raise SystemExit("No price snapshot; run `python -m benchmark.run fetch` first.")
    df = pd.read_csv(PRICES, index_col="date", parse_dates=["date"])
    prices = {s: df[s].dropna().astype(float) for s in pre.symbols}
    manifest = json.loads(MANIFEST.read_text())
    if manifest["snapshot_sha256"] != snapshot_sha256():
        raise SystemExit("Price snapshot does not match its manifest hash.")
    return prices, manifest
