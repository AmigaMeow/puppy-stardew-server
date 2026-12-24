from datetime import datetime, timedelta, timezone

import pytest

from e2elib.fixtures import (FixtureError, heartbeat_age, known_fixture_names, parse_fixture_name,
                             preflight_problems)
from e2elib.fixtures import testmode_allowed as tm_allowed
from e2elib.gamedate import GameDate
from e2e_fakes import load_fixture_json


def test_current_changes_nothing():
    p = parse_fixture_name("current")
    assert p.is_current and not p.changes_world and p.console_steps() == []


def test_day_before_festival_goes_to_previous_day_not_festival_day():
    p = parse_fixture_name("day_before_spring13")
    assert p.console_steps() == [("world_setseason", ["spring"]), ("world_setday", ["12"])]
    assert p.festival.key == "spring13"
    assert p.next_day(1) == GameDate.of("spring", 13, 1)


def test_date_with_year_and_time():
    p = parse_fixture_name("date_winter_28_y2_t1800")
    assert p.console_steps() == [("world_setyear", ["2"]), ("world_setseason", ["winter"]),
                                 ("world_setday", ["28"]), ("world_settime", ["1800"])]
    assert p.target_date(1) == GameDate.of("winter", 28, 2)


def test_direct_festival_date_gets_a_warning():
    p = parse_fixture_name("date_spring_13")
    assert any("day_before_spring13" in n for n in p.notes)


@pytest.mark.parametrize("name", ["date_spring_29", "date_spring_0", "date_autumn_3", "day_before_nope",
                                  "date_fall_3_t2610", "date_fall_3_t0615", "date_fall_3_t0500", "foo", "",
                                  "date_fall_3_y0"])
def test_bad_names(name):
    with pytest.raises(FixtureError):
        parse_fixture_name(name)


def test_known_names_parse():
    for name in known_fixture_names():
        parse_fixture_name(name)


def test_testmode_gate():
    st = load_fixture_json("hostguard/state-active.json")
    assert tm_allowed(st, False)[0] is False          # contract has no field -> refuse
    assert tm_allowed(st, True)[0] is True            # explicit flag
    assert tm_allowed(dict(st, testMode=True), False)[0] is True
    assert tm_allowed(dict(st, testMode=False), True)[0] is False  # state says off: flag cannot override


def test_preflight():
    st = load_fixture_json("hostguard/state-idle-testmode.json")
    now = datetime(2026, 12, 16, 6, 0, 5, tzinfo=timezone.utc)
    assert heartbeat_age(st, now) == pytest.approx(5.0)
    assert preflight_problems(st, 20, now) == []
    assert any("没更新" in p for p in preflight_problems(st, 20, now + timedelta(minutes=5)))
    assert any("RECOVERING" in p for p in preflight_problems(dict(st, state="RECOVERING"), 20, now))
    assert preflight_problems(load_fixture_json("hostguard/state-title.json"), 1e9, now)
    assert preflight_problems(None, 20, now) == ["读不到 HostGuard 状态文件"]
