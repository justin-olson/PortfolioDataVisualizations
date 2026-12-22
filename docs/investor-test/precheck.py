"""Check that the test-task portfolios still show what each task needs, on today's data.

Market data moves every day, so a portfolio that demonstrated a negative
contributor last month may not today. Run this on the day of each session,
against the local backend serving market data (not the demo fixture):

    python docs/investor-test/precheck.py                          # http://127.0.0.1:8000
    python docs/investor-test/precheck.py --api http://127.0.0.1:8017

Prints one line per task and exits 1 if any task needs attention. Uses only
the Python standard library. The portfolios match the task cards in README.md;
change both together.
"""

from __future__ import annotations

import argparse
import json
import sys
import urllib.error
import urllib.request

TASKS = {
    1: [("VTI", 35), ("QQQ", 20), ("AAPL", 10), ("MSFT", 10), ("NVDA", 10), ("XLK", 5), ("BND", 10)],
    2: [("SPY", 45), ("AGG", 35), ("GLD", 15), ("MSTR", 5)],
    3: [("VTI", 50), ("QQQ", 10), ("BND", 30), ("GLD", 10)],
    "3-scenario": [("VTI", 30), ("QQQ", 30), ("BND", 30), ("GLD", 10)],
    4: [("SPY", 55), ("QQQ", 25), ("AGG", 10), ("TAIL", 10)],
    5: [("VTI", 50), ("BND", 30), ("ACEM", 10), ("APPL", 10)],
    6: [("VTI", 16), ("VEA", 8), ("VWO", 4), ("BND", 14), ("TIP", 5), ("GLD", 5), ("VNQ", 4), ("XLU", 4),
        ("XLV", 5), ("XLP", 4), ("JNJ", 3), ("PG", 3), ("KO", 3), ("JPM", 3), ("XOM", 3), ("NVDA", 3),
        ("COIN", 3), ("MSTR", 3), ("IBIT", 4), ("HOOD", 3)],
}
CRYPTO = ("COIN", "MSTR", "IBIT", "HOOD")


def _holdings(rows):
    return [{"ticker": t, "weight": w / 100} for t, w in rows]


def post(api: str, body: dict) -> tuple[int, dict]:
    req = urllib.request.Request(
        api + "/api/portfolio/analyze", data=json.dumps(body).encode(), headers={"Content-Type": "application/json"}
    )
    try:
        with urllib.request.urlopen(req, timeout=180) as r:
            return r.status, json.load(r)
    except urllib.error.HTTPError as e:
        return e.code, json.load(e)


def analyze(api: str, rows, scenario=None) -> dict:
    body = {"holdings": _holdings(rows), "source": "market"}
    if scenario:
        body["scenario"] = {"holdings": _holdings(scenario)}
    status, out = post(api, body)
    if status != 200:
        issues = "; ".join(i["reason"] for i in out.get("error", {}).get("issues", [])) or out
        raise RuntimeError(f"analysis failed ({status}): {issues}")
    return out


def share(block: dict) -> dict[str, float]:
    return {h["ticker"]: h["risk_contribution_fraction"] for h in block["holdings"]}


def corr(result: dict, a: str, b: str) -> float:
    s = result["symbols"]
    return result["correlation"][s.index(a)][s.index(b)]


def pct(x: float) -> str:
    return f"{100 * x:.1f}%"


def task1(api):
    r = analyze(api, TASKS[1])
    sh = share(r["baseline"])
    group = ("VTI", "QQQ", "NVDA", "XLK")
    cap = sum(w for t, w in TASKS[1] if t in group) / 100
    risk = sum(sh[t] for t in group)
    ok = min(corr(r, "VTI", "QQQ"), corr(r, "QQQ", "XLK")) >= 0.8 and risk > cap
    fc = r["baseline"]["forecast"]
    detail = (f"VTI/QQQ/NVDA/XLK: {pct(cap)} of capital, {pct(risk)} of risk. Historical "
              f"{pct(r['baseline']['volatility'])}, forecast {pct(fc['horizon_volatility'])} over 21 days "
              f"({pct(fc['annualized_volatility'])} annualized)" if fc else "no forecast shown")
    return ok, detail, "Pick overlapping index and tech funds that correlate at 0.8 or more.", r


def task2(api):
    r = analyze(api, TASKS[2])
    s = share(r["baseline"])["MSTR"]
    return s >= 0.15, f"MSTR: 5% of capital, {pct(s)} of risk", "Try COIN or SMCI in place of MSTR.", r


def task3(api):
    r = analyze(api, TASKS[3], TASKS["3-scenario"])
    sc = r["scenario"]
    ok = sc["volatility_change"] >= 0.005 and sc["largest_positive_contributor"] == "QQQ"
    fcc = sc["forecast_change"]
    detail = (f"scenario {100 * sc['volatility_change']:+.2f} pp historical"
              + (f", {100 * fcc['horizon_volatility']:+.2f} pp forecast" if fcc else ", no forecast change")
              + f"; largest contributor becomes {sc['largest_positive_contributor']}")
    return ok, detail, "Move more weight into QQQ (e.g. 40%) so the difference is clear.", r


def task4(api):
    r = analyze(api, TASKS[4])
    s = share(r["baseline"])["TAIL"]
    return s < 0, f"TAIL: 10% of capital, {pct(s)} of risk", "Try BTAL, or SH (an inverse S&P 500 fund), in place of TAIL.", None


def task5(api):
    status, out = post(api, {"holdings": _holdings(TASKS[5]), "source": "market"})
    codes = {i.get("symbol"): i["code"] for i in out.get("error", {}).get("issues", [])}
    ok = status == 422 and codes == {"ACEM": "insufficient_history", "APPL": "unknown_symbol"}
    return ok, f"HTTP {status}, issues {codes}", (
        "ACEM has a year of history from about November 2027: replace it with a fund listed in the last year."
    ), None


def task6(api):
    r = analyze(api, TASKS[6])
    sh = share(r["baseline"])
    cap = sum(w for t, w in TASKS[6] if t in CRYPTO) / 100
    risk = sum(sh[t] for t in CRYPTO)
    pair = min(corr(r, a, b) for i, a in enumerate(CRYPTO) for b in CRYPTO[i + 1:])
    top = r["baseline"]["largest_positive_contributor"]
    ok = risk >= 2.5 * cap and pair >= 0.5
    detail = (f"COIN/MSTR/IBIT/HOOD: {pct(cap)} of capital, {pct(risk)} of risk, lowest pairwise correlation "
              f"{pair:.2f}; largest single contributor {top}")
    return ok, detail, "Find a cluster of names that move together today and carry far more risk than capital.", r


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--api", default="http://127.0.0.1:8000", help="backend base URL")
    api = ap.parse_args().api.rstrip("/")
    try:
        with urllib.request.urlopen(api + "/api/health", timeout=30) as r:
            health = json.load(r)
    except OSError as e:
        print(f"No backend at {api} ({e}). Start it (backend/README.md) and try again.")
        return 1
    if health["sources"]["market"]["demo"]:
        print("The backend is serving demo data only. Start it without PRE_PROVIDER=fixture.")
        return 1

    failed = 0
    data_through = None
    names = {1: "Overlapping holdings", 2: "Small volatile holding", 3: "Compare two allocations",
             4: "Negative contributor", 5: "Invalid and too-new tickers", 6: "Hidden shared risk"}
    for n, check in enumerate((task1, task2, task3, task4, task5, task6), start=1):
        try:
            ok, detail, fix, result = check(api)
        except Exception as e:  # report every task, then exit non-zero
            ok, detail, fix, result = False, str(e), "Fix the error above.", None
        if result and not data_through:
            data_through = result["data"]["last_completed_session"]
        failed += not ok
        print(f"[{'ready' if ok else 'CHECK'}] Task {n}, {names[n]}: {detail}")
        if not ok:
            print(f"        {fix} Update the task card in README.md and TASKS in this script to match.")
    print(f"\nData through {data_through or 'unknown'}. Write this date on each session sheet.")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
