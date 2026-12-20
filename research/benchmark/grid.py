"""Pre-registered walk-forward origin grid (non-overlapping 21-session blocks)."""

from __future__ import annotations

from dataclasses import dataclass
from datetime import date, timedelta

from app import calendar as cal

from .config import Prereg


@dataclass(frozen=True)
class Origin:
    split: str  # "development" or "holdout"
    origin: date  # last close the forecast may use
    targets: tuple[date, ...]  # the 21 target sessions


def sessions_between(start: date, end: date) -> list[date]:
    out, d = [], start
    while d <= end:
        if cal.is_session(d):
            out.append(d)
        d += timedelta(days=1)
    return out


def build_grid(pre: Prereg) -> list[Origin]:
    wf = pre.raw["walk_forward"]
    h = int(wf["horizon_sessions"])
    dev_first_origin = pre.d("walk_forward", "development", "first_origin_on_or_after")
    dev_last_target = pre.d("walk_forward", "development", "last_target_session_on_or_before")
    hold_first = pre.d("walk_forward", "holdout", "first_target_session_on_or_after")
    hold_last = pre.d("walk_forward", "holdout", "last_target_session_on_or_before")

    sessions = sessions_between(date(2000, 1, 3), hold_last)
    g0 = sessions.index(hold_first)  # a block starts here; KeyError if not a session

    out: list[Origin] = []
    start = g0 % h
    if start == 0:
        start = h  # every block needs an origin session before it
    while start + h <= len(sessions):
        block = tuple(sessions[start : start + h])
        origin = sessions[start - 1]
        if block[0] >= hold_first and block[-1] <= hold_last:
            out.append(Origin("holdout", origin, block))
        elif origin >= dev_first_origin and block[-1] <= dev_last_target:
            out.append(Origin("development", origin, block))
        start += h
    return out
