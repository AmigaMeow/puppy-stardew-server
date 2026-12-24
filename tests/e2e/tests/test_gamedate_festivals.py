import pytest

from e2elib import festivals
from e2elib.gamedate import GameDate


def test_ordinal_round_trip():
    for n in (1, 28, 29, 112, 113, 500):
        assert GameDate.from_ordinal(n).ordinal == n


def test_year_and_season_rollover():
    assert GameDate.of("winter", 28, 1).plus_days(1) == GameDate.of("spring", 1, 2)
    assert GameDate.of("spring", 28, 3).plus_days(1) == GameDate.of("summer", 1, 3)
    assert GameDate.of("spring", 13, 1).plus_days(-1) == GameDate.of("spring", 12, 1)


@pytest.mark.parametrize("bad", [("spring", 0, 1), ("spring", 29, 1), ("autumn", 3, 1), ("fall", 3, 0)])
def test_bad_dates_rejected(bad):
    with pytest.raises(ValueError):
        GameDate.of(*bad)


def test_from_state_is_none_safe():
    assert GameDate.from_state(None) is None
    assert GameDate.from_state({"season": "fall"}) is None
    assert GameDate.from_state({"season": "fall", "day": 16, "year": 2}) == GameDate.of("fall", 16, 2)


def test_classic_festival_dates_match_hostguard_festivaldates():
    # Same dates as src/HostGuard/Util/FestivalDates.cs
    want = {"spring13": ("spring", 13), "spring24": ("spring", 24), "summer11": ("summer", 11),
            "summer28": ("summer", 28), "fall16": ("fall", 16), "fall27": ("fall", 27),
            "winter8": ("winter", 8), "winter25": ("winter", 25)}
    main = {f.key: (f.season, f.first_day) for f in festivals.main_festivals()}
    assert main == want
    for f in festivals.main_festivals():
        assert f.confidence == "high"
        assert f.festival_id == f.key


def test_passive_festivals_are_marked_uncertain():
    passive = [f for f in festivals.FESTIVALS if f.kind == "passive"]
    assert {f.key for f in passive} == {"desertfestival", "troutderby", "squidfest", "nightmarket"}
    for f in passive:
        assert f.confidence != "high"
        assert f.festival_id is None


def test_day_before_and_lookup():
    assert festivals.get("spring13").day_before() == GameDate.of("spring", 12, 1)
    assert festivals.get("winter8").day_before() == GameDate.of("winter", 7, 1)
    assert [f.key for f in festivals.festival_on(GameDate.of("summer", 28, 1))] == ["summer28"]
    with pytest.raises(KeyError):
        festivals.get("nope")
