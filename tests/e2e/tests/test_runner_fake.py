"""Runner against the fake HostGuard: gating, backup-before-change, judging."""

import tarfile

import pytest

from e2elib.config import SCENARIOS_DIR
from e2elib.runner import ERROR, FAILED, PASSED, SKIPPED, RunOptions, Runner
from e2elib.scenarios import Scenario, load_file
from e2e_fakes import SAVE, FakeClock, FakeHostGuard


def _runner(fake, **opts):
    clock = FakeClock()
    logs = []
    r = Runner(fake.config(), fake, RunOptions(**opts), clock=clock, sleep=clock.sleep, log=logs.append)
    return r


def _sc(sid):
    sc, errs = load_file(SCENARIOS_DIR / f"{sid}.yaml")
    assert not errs
    return sc


def test_advance_day_basic_passes_and_backs_up_first(tmp_path):
    fake = FakeHostGuard(tmp_path)
    r = _runner(fake)
    res = r.run_scenario(_sc("advance_day_basic"))
    assert res.status == PASSED, res.reason
    assert fake.journal[0] == "backup" and "command:test_sleep_host" in fake.journal
    assert res.start_date == "spring 12, year 1" and res.end_date == "spring 13, year 1"
    with tarfile.open(r.backup_path) as tar:
        assert f"{SAVE}/{SAVE}" in tar.getnames()
    assert "/backups/e2e/" in r.backup_path


def test_festival_day_scenario_goes_through_day_before_and_sleeps(tmp_path):
    fake = FakeHostGuard(tmp_path)
    fake.state["date"].update(season="fall", day=3)
    res = _runner(fake).run_scenario(_sc("festival_day_spring13"))
    assert res.status == PASSED, res.reason
    cmds = [j for j in fake.journal if j.startswith("command:test")]
    assert cmds[:2] == ["command:test_console:world_setseason", "command:test_console:world_setday"]
    assert cmds.count("command:test_sleep_host") == 2
    assert res.end_date == "spring 14, year 1"


def test_testmode_not_confirmed_skips_without_touching_anything(tmp_path):
    fake = FakeHostGuard(tmp_path, test_mode=None)  # state file has no testMode field
    res = _runner(fake).run_scenario(_sc("advance_day_basic"))
    assert res.status == SKIPPED and res.skip_code == "SKIPPED_TESTMODE"
    assert fake.journal == []
    res2 = _runner(fake, assume_testmode=True).run_scenario(_sc("advance_day_basic"))
    assert res2.status == PASSED, res2.reason


def test_testmode_false_in_state_cannot_be_overridden(tmp_path):
    fake = FakeHostGuard(tmp_path, test_mode=False)
    res = _runner(fake, assume_testmode=True).run_scenario(_sc("advance_day_basic"))
    assert res.skip_code == "SKIPPED_TESTMODE" and fake.journal == []


def test_backup_failure_stops_before_any_command(tmp_path):
    fake = FakeHostGuard(tmp_path)
    fake.fail_backup = True
    res = _runner(fake).run_scenario(_sc("advance_day_basic"))
    assert res.status == ERROR and "备份" in res.reason
    assert fake.journal == ["backup"]


def test_gates(tmp_path):
    fake = FakeHostGuard(tmp_path)
    r = _runner(fake)
    assert r.run_scenario(_sc("ip_join_bot")).skip_code == "SKIPPED_NO_BOT"
    assert r.run_scenario(_sc("restart_l5")).skip_code == "SKIPPED_DESTRUCTIVE"
    assert r.run_scenario(_sc("night_ship_menu")).skip_code == "SKIPPED_PRECONDITION"
    assert r.run_scenario(_sc("save_write_kill")).skip_code == "SKIPPED_MARKED"
    fake.state.update(onlineCount=1, onlinePlayers=["Alice"], state="ACTIVE")
    assert r.run_scenario(_sc("advance_day_basic")).skip_code == "SKIPPED_PLAYERS_ONLINE"
    assert fake.journal == []


def test_rejected_test_command_fails_scenario(tmp_path):
    fake = FakeHostGuard(tmp_path)
    fake.reject["test_sleep_host"] = "not_in_bed"
    res = _runner(fake).run_scenario(_sc("advance_day_basic"))
    assert res.status == FAILED
    assert "not_in_bed" in res.reason
    assert "state.json" in res.artifacts and "events.jsonl" in res.artifacts


def test_read_only_scenario_needs_fresh_heartbeat(tmp_path):
    fake = FakeHostGuard(tmp_path)
    res = _runner(fake).run_scenario(_sc("smoke_state_heartbeat"))
    assert res.status == PASSED, res.reason
    assert fake.journal == []  # no backup for read-only scenarios
    (fake.run / "hostguard-state.json").unlink()
    fake.read_bytes = lambda path: None  # HostGuard gone
    res = _runner(fake).run_scenario(_sc("smoke_state_heartbeat"))
    assert res.status == ERROR


def test_scenario_timeout_is_a_failure(tmp_path):
    fake = FakeHostGuard(tmp_path)
    sc = Scenario(id="t", title="t", category="smoke", tier="T1", fixture="current",
                  actions=[{"action": "wait_state", "states": ["IN_FESTIVAL"], "timeout_seconds": 600}],
                  expect={"final_state": ["IDLE_PAUSED"]}, timeout_seconds=30)
    res = _runner(fake).run_scenario(sc)
    assert res.status == FAILED and "timeout" in res.reason


def test_check_backup_finds_supervisor_daily_file(tmp_path):
    fake = FakeHostGuard(tmp_path)
    daily = fake.backups / "hostguard" / "daily"
    daily.mkdir(parents=True)
    (daily / f"{SAVE}-20261216-060012-spring13y1.tar.gz").write_bytes(b"x")
    res = _runner(fake).run_scenario(_sc("backup_after_save"))
    assert res.status == PASSED, res.reason


@pytest.mark.parametrize("sid", ["year_end", "season_end_fall"])
def test_season_end(tmp_path, sid):
    fake = FakeHostGuard(tmp_path)
    res = _runner(fake).run_scenario(_sc(sid))
    assert res.status == PASSED, res.reason
