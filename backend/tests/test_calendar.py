from datetime import date, datetime, timezone

import pytest

from app import calendar as cal

ET = cal.EXCHANGE_TZ


def test_2026_nyse_holidays():
    assert cal.holidays(2026) == {
        date(2026, 1, 1),
        date(2026, 1, 19),
        date(2026, 2, 16),
        date(2026, 4, 3),
        date(2026, 5, 25),
        date(2026, 6, 19),
        date(2026, 7, 3),  # July 4 is a Saturday
        date(2026, 9, 7),
        date(2026, 11, 26),
        date(2026, 12, 25),
    }


def test_observance_rules():
    assert date(2022, 1, 1) not in cal.holidays(2022)  # Saturday: no Friday closure
    assert not cal.is_session(date(2023, 1, 2))  # Sunday Jan 1 -> Monday
    assert not cal.is_session(date(2021, 12, 24))  # Christmas Saturday -> Friday
    assert cal.is_session(date(2021, 6, 18))  # Juneteenth not observed before 2022
    assert not cal.is_session(date(2025, 1, 9))  # special closure
    assert not cal.is_session(date(2024, 3, 29))  # Good Friday 2024


@pytest.mark.parametrize(
    "as_of,expected",
    [
        (datetime(2026, 12, 18, 16, 30, tzinfo=ET), date(2026, 12, 18)),  # at cutoff
        (datetime(2026, 12, 18, 16, 29, tzinfo=ET), date(2026, 12, 17)),  # before cutoff
        (datetime(2026, 12, 18, 10, 0, tzinfo=ET), date(2026, 12, 17)),  # intraday
        (datetime(2026, 12, 19, 12, 0, tzinfo=ET), date(2026, 12, 18)),  # Saturday
        (datetime(2026, 12, 21, 9, 0, tzinfo=ET), date(2026, 12, 18)),  # Monday morning
        (datetime(2026, 12, 28, 8, 0, tzinfo=ET), date(2026, 12, 24)),  # after Christmas
        # 21:00 UTC Dec 18 is 16:00 ET: session not yet complete.
        (datetime(2026, 12, 18, 21, 0, tzinfo=timezone.utc), date(2026, 12, 17)),
        (datetime(2026, 12, 18, 22, 0, tzinfo=timezone.utc), date(2026, 12, 18)),
    ],
)
def test_last_completed_session(as_of, expected):
    assert cal.last_completed_session(as_of) == expected


def test_naive_as_of_rejected():
    with pytest.raises(ValueError):
        cal.last_completed_session(datetime(2026, 12, 18, 18, 0))


def test_sessions_ending_skips_weekends_and_holidays():
    s = cal.sessions_ending(date(2026, 11, 30), 4)
    assert s == [date(2026, 11, 24), date(2026, 11, 25), date(2026, 11, 27), date(2026, 11, 30)]
    assert len(cal.sessions_ending(date(2026, 12, 18), 253)) == 253
