from e2elib.gamedate import GameDate
from e2elib.judge import (ActionRecord, Observation, Sample, judge, max_stuck, state_problems, stuck_from_events)
from e2e_fakes import load_fixture_events, load_fixture_json


def _obs(states, events=(), log="", start=None):
    o = Observation(samples=[Sample(float(i), s) for i, s in enumerate(states)], events=list(events), log_text=log)
    o.start_date = start
    o.end_utc = "2026-12-16T08:01:00.000Z"
    return o


def _with_date(st, season, day, year=1, state=None):
    st = dict(st, date=dict(st["date"], season=season, day=day, year=year))
    if state:
        st["state"] = state
    return st


def test_day_advance_passes():
    idle = load_fixture_json("hostguard/state-idle-testmode.json")
    after = _with_date(idle, "spring", 13)
    obs = _obs([idle, after], load_fixture_events("hostguard/events-day-advance.jsonl"),
               start=GameDate.of("spring", 12, 1))
    v = judge({"day_advanced": True, "final_date": {"season": "spring", "day": 13, "year_delta": 0},
               "final_state": ["ACTIVE", "IDLE_PAUSED"], "max_stuck_seconds": 60,
               "required_events": ["day_started", {"type": "saved", "detail": {"day": 13}}],
               "forbidden_events": ["restart_requested"]}, obs)
    assert v.passed, [c.to_dict() for c in v.failed_checks()]


def test_day_not_advanced_fails_with_signature():
    idle = load_fixture_json("hostguard/state-idle-testmode.json")
    obs = _obs([idle, idle], start=GameDate.of("spring", 12, 1))
    v = judge({"day_advanced": True, "required_events": ["saved"]}, obs)
    assert not v.passed
    assert {c.name for c in v.failed_checks()} == {"day_advanced", "required_events"}
    assert v.signature.startswith("syn-")


def test_stuck_time_from_events_and_fingerprint_signature():
    evs = load_fixture_events("hostguard/events-stuck-recovered.jsonl")
    assert stuck_from_events(evs, None) == [4.0]  # STUCK 08:00:10 -> ACTIVE 08:00:14
    active = load_fixture_json("hostguard/state-active.json")
    obs = _obs([active], evs)
    assert max_stuck(obs)[0] == 4.0
    v = judge({"max_stuck_seconds": 3}, obs)
    assert not v.passed and v.signature == "fp:a1b2c3d4e5f6"
    assert judge({"max_stuck_seconds": 5, "required_events": ["recovery_start", "recovery_end"]}, obs).passed


def test_still_stuck_at_end_counts_until_end():
    evs = load_fixture_events("hostguard/events-stuck-recovered.jsonl")[:2]
    assert stuck_from_events(evs, "2026-12-16T08:01:00.000Z") == [50.0]


def test_no_progress_seconds_counts_but_not_when_idle():
    st = load_fixture_json("hostguard/state-disconnecting-counted.json")
    assert max_stuck(_obs([st]))[0] == 75
    assert max_stuck(_obs([dict(st, state="IDLE_PAUSED", onlineCount=0, onlinePlayers=[])]))[0] == 0


def test_disconnecting_player_counted_breaks_state_sanity():
    st = load_fixture_json("hostguard/state-disconnecting-counted.json")
    assert any("onlineCount=2" in p for p in state_problems(st))
    v = judge({"final_online_count": 1}, _obs([st]))
    names = {c.name for c in v.failed_checks()}
    assert names == {"state_sanity", "final_online_count"}


def test_title_state_is_fine():
    assert state_problems(load_fixture_json("hostguard/state-title.json")) == []
    assert state_problems(load_fixture_json("hostguard/state-active.json")) == []


def test_log_patterns_and_snapshot():
    from e2e_fakes import FIXTURES
    log = (FIXTURES / "smapi/SMAPI-latest-sample.txt").read_text(encoding="utf-8")
    active = load_fixture_json("hostguard/state-active.json")
    v = judge({"no_log_patterns": [r"ERROR HostGuard\]"], "seen_snapshot": [{"festivalId": "spring13"},
                                                                          {"state": "ACTIVE", "isFestivalDay": True}]},
              _obs([active], log=log))
    failed = v.failed_checks()
    assert [c.name for c in failed] == ["no_log_patterns"] and "示例错误" in failed[0].detail
    v2 = judge({"seen_snapshot": [{"festivalId": "summer28"}]}, _obs([active]))
    assert not v2.passed


def test_failed_action_fails_verdict_and_unknown_events_warn():
    active = load_fixture_json("hostguard/state-active.json")
    obs = _obs([active], [{"type": "party_started"}])
    obs.actions = [ActionRecord(0, "advance_day", False, "timeout")]
    v = judge({"final_state": "ACTIVE"}, obs)
    assert [c.name for c in v.failed_checks()] == ["actions"]
    assert v.warnings and "party_started" in v.warnings[0]


def test_nothing_observed():
    v = judge({"final_state": "ACTIVE"}, Observation())
    assert not v.passed and v.checks[0].name == "observed"
