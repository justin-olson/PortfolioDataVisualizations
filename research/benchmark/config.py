"""Load the frozen pre-registration. Nothing in it is edited by code."""

from __future__ import annotations

import hashlib
import json
from dataclasses import dataclass
from datetime import date
from pathlib import Path

from . import REPO_ROOT

PREREG_PATH = REPO_ROOT / "research" / "preregistration" / "m3-benchmark.json"


@dataclass(frozen=True)
class Portfolio:
    id: str
    group: str
    symbols: tuple[str, ...]
    weights: tuple[float, ...]


@dataclass(frozen=True)
class Prereg:
    raw: dict
    sha256: str

    @property
    def symbols(self) -> list[str]:
        return list(self.raw["panel"]["symbols"])

    @property
    def groups(self) -> list[str]:
        return list(self.raw["panel"]["groups"])

    @property
    def portfolios(self) -> list[Portfolio]:
        out = []
        for p in self.raw["panel"]["portfolios"]:
            syms = tuple(p["weights"])
            out.append(Portfolio(p["id"], p["group"], syms, tuple(float(p["weights"][s]) for s in syms)))
        return out

    def d(self, *keys: str) -> date:
        node = self.raw
        for k in keys:
            node = node[k]
        return date.fromisoformat(node)


def load_prereg(path: Path = PREREG_PATH) -> Prereg:
    data = path.read_bytes()
    return Prereg(json.loads(data), hashlib.sha256(data).hexdigest())
