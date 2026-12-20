"""Milestone 3 walk-forward covariance benchmark (spec §6).

Imports the production risk engine from ``backend/app`` so the benchmark
uses exactly the code that serves the product.
"""

from __future__ import annotations

import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
_BACKEND = REPO_ROOT / "backend"
if str(_BACKEND) not in sys.path:
    sys.path.insert(0, str(_BACKEND))
