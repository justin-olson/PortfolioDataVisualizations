"""US equity trading-session calendar (NYSE full-day closures).

Rule-based holidays plus a short list of known unscheduled closures since 2000.
Early-close days (e.g. the day after Thanksgiving) are full sessions here.
Unscheduled future closures cannot be known in advance; the calendar is
versioned so results record which rules were applied.
"""

from __future__ import annotations

from datetime import date, datetime, time, timedelta
from functools import lru_cache
from zoneinfo import ZoneInfo

CALENDAR_VERSION = "us-equity-sessions-2026.1"
EXCHANGE_TZ = ZoneInfo("America/New_York")
# A session counts as completed once this New York local time has passed on
# that day. 16:30 ET leaves a margin after the 16:00 close (and is well after
# 13:00 early closes) for official closing prices to settle.
SESSION_COMPLETE_CUTOFF = time(16, 30)
MIN_SUPPORTED_YEAR = 2000

# Unscheduled full-day closures (not derivable from rules).
SPECIAL_CLOSURES = frozenset(
    {
        date(2001, 9, 11),
        date(2001, 9, 12),
        date(2001, 9, 13),
        date(2001, 9, 14),
        date(2004, 6, 11),  # President Reagan national day of mourning
        date(2007, 1, 2),  # President Ford national day of mourning
        date(2012, 10, 29),  # Hurricane Sandy
        date(2012, 10, 30),  # Hurricane Sandy
        date(2018, 12, 5),  # President G.H.W. Bush national day of mourning
        date(2025, 1, 9),  # President Carter national day of mourning
    }
)


def _nth_weekday(year: int, month: int, weekday: int, n: int) -> date:
    d = date(year, month, 1)
    d += timedelta(days=(weekday - d.weekday()) % 7)
    return d + timedelta(weeks=n - 1)


def _last_weekday(year: int, month: int, weekday: int) -> date:
    d = date(year, month + 1, 1) - timedelta(days=1) if month < 12 else date(year, 12, 31)
    return d - timedelta(days=(d.weekday() - weekday) % 7)


def _easter(year: int) -> date:
    """Gregorian Easter Sunday (anonymous Gregorian algorithm)."""
    a = year % 19
    b, c = divmod(year, 100)
    d, e = divmod(b, 4)
    f = (b + 8) // 25
    g = (b - f + 1) // 3
    h = (19 * a + b - d - g + 15) % 30
    i, k = divmod(c, 4)
    l = (32 + 2 * e + 2 * i - h - k) % 7
    m = (a + 11 * h + 22 * l) // 451
    month, day = divmod(h + l - 7 * m + 114, 31)
    return date(year, month, day + 1)


def _observed(d: date) -> date:
    """Saturday holidays move to Friday, Sunday holidays to Monday."""
    if d.weekday() == 5:
        return d - timedelta(days=1)
    if d.weekday() == 6:
        return d + timedelta(days=1)
    return d


@lru_cache(maxsize=None)
def holidays(year: int) -> frozenset[date]:
    out = set()
    new_year = date(year, 1, 1)
    # NYSE does not close on Friday Dec 31 when Jan 1 falls on a Saturday.
    if new_year.weekday() == 6:
        out.add(new_year + timedelta(days=1))
    elif new_year.weekday() != 5:
        out.add(new_year)
    out.add(_nth_weekday(year, 1, 0, 3))  # Martin Luther King Jr. Day
    out.add(_nth_weekday(year, 2, 0, 3))  # Washington's Birthday
    out.add(_easter(year) - timedelta(days=2))  # Good Friday
    out.add(_last_weekday(year, 5, 0))  # Memorial Day
    if year >= 2022:
        out.add(_observed(date(year, 6, 19)))  # Juneteenth
    out.add(_observed(date(year, 7, 4)))  # Independence Day
    out.add(_nth_weekday(year, 9, 0, 1))  # Labor Day
    out.add(_nth_weekday(year, 11, 3, 4))  # Thanksgiving
    out.add(_observed(date(year, 12, 25)))  # Christmas
    return frozenset(out)


def is_session(d: date) -> bool:
    if d.year < MIN_SUPPORTED_YEAR:
        raise ValueError(f"calendar supports dates from {MIN_SUPPORTED_YEAR} onward")
    return d.weekday() < 5 and d not in holidays(d.year) and d not in SPECIAL_CLOSURES


def previous_session(d: date) -> date:
    d -= timedelta(days=1)
    while not is_session(d):
        d -= timedelta(days=1)
    return d


def last_completed_session(as_of: datetime) -> date:
    """Most recent session whose close (plus the cutoff margin) is before ``as_of``.

    ``as_of`` must be timezone-aware so that the exchange-local date is unambiguous.
    """
    if as_of.tzinfo is None:
        raise ValueError("as_of must be timezone-aware")
    local = as_of.astimezone(EXCHANGE_TZ)
    d = local.date()
    if is_session(d) and local.time() >= SESSION_COMPLETE_CUTOFF:
        return d
    return previous_session(d)


def sessions_ending(end: date, count: int) -> list[date]:
    """The ``count`` sessions ending at (and including) session ``end``, oldest first."""
    if not is_session(end):
        raise ValueError(f"{end} is not a trading session")
    out = [end]
    while len(out) < count:
        out.append(previous_session(out[-1]))
    return out[::-1]
