"""The synthetic fixture: older series must never change; the added symbols must be usable."""

import hashlib

from fastapi.testclient import TestClient

from app.main import create_app
from app.providers import FixtureProvider, _EXTRA_SPECS, _FIXTURE_SPECS

client = TestClient(create_app(FixtureProvider()))

# sha256 over each series' float64 bytes plus its index (int64 ns), recorded before the extra
# symbols were added. Known-answer tests depend on these series, so they must stay byte-identical.
ORIGINAL_SERIES_SHA256 = {
    "DEMO-BOND": "8ac018ca35011118c0615ad8839ed47e335b4999517e74c68def59f18d1d417b",
    "DEMO-BROAD": "4131a30fcf64c61bd085489e884acae730b8d2e323856887bb1dcdbce0cdd828",
    "DEMO-EURO": "2bee1a73dca59e484bf83419a379dba200181a40d2f779d9b44e51de133c3c88",
    "DEMO-GOLD": "f1c7c8d6cb9f4a0945f79ddf0455fb27e05825dcd87e5f1a399a3624f938c880",
    "DEMO-NEWFUND": "cb9c14f94ba9052b2eace4eb1924f75a0e97e71036b7aa6b333e324cff7015f9",
    "DEMO-SMALL": "a2bf192a5473a975eaf35bb047180eb734c115f2f669b67de33435389630ad6a",
    "DEMO-TECHA": "701dbb655bd8c7405ce94a8826f88d1196183529a2cc79519b34b3c349b37a0b",
    "DEMO-TECHB": "441af9cafd680eea1049f7400bad02bdb2a8fdf9819b304bbbb7c71e81df3984",
}


def test_original_fixture_series_are_byte_identical():
    prices = FixtureProvider()._prices
    for sym, expected in ORIGINAL_SERIES_SHA256.items():
        s = prices[sym]
        digest = hashlib.sha256(s.to_numpy().tobytes() + str(list(s.index.astype("int64"))).encode()).hexdigest()
        assert digest == expected, sym


def test_extra_symbols_are_demo_prefixed_and_distinct():
    assert len(_EXTRA_SPECS) >= 14
    assert not set(_EXTRA_SPECS) & set(_FIXTURE_SPECS)
    assert all(s.startswith("DEMO-") and not s.startswith("DEMO-P") for s in _EXTRA_SPECS)


def test_twenty_usable_symbols_analyze_with_mixed_correlations():
    usable = sorted(set(_FIXTURE_SPECS) | set(_EXTRA_SPECS))
    assert len(usable) == 20
    r = client.post("/api/portfolio/analyze", json={"holdings": [{"ticker": s, "weight": 0.05} for s in usable]})
    assert r.status_code == 200, r.text
    j = r.json()
    assert len(j["symbols"]) == 20
    flat = [c for row in j["correlation"] for c in row]
    assert min(flat) < -0.1 and max(c for c in flat if c < 0.999) > 0.6  # hedges and tight clusters
    assert any(h["risk_contribution"] < 0 for h in j["baseline"]["holdings"])  # some offset risk
