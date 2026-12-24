import json
from datetime import datetime, timezone

import make_fixture
from e2e_fakes import FakeClock, FakeHostGuard


def _main(fake, argv, monkeypatch):
    cfg = fake.config()
    monkeypatch.setattr(make_fixture, "load_config", lambda env=None, **kw: cfg)
    clock = FakeClock()
    out = []
    code = make_fixture.main(argv, transport=fake, out=out.append, clock=clock, sleep=clock.sleep)
    return code, "\n".join(out)


def test_list_and_dry_run_are_offline(capsys):
    assert make_fixture.main(["--list"]) == 0
    assert make_fixture.main(["day_before_spring13", "--dry-run", "--sleep"]) == 0
    text = capsys.readouterr().out
    assert "world_setday 12" in text and "备份" in text and "test_sleep_host" in text
    assert make_fixture.main(["date_spring_31", "--dry-run"]) == 2
    assert make_fixture.main([]) == 2


def test_refuses_without_testmode(tmp_path, monkeypatch):
    fake = FakeHostGuard(tmp_path, test_mode=None)
    code, text = _main(fake, ["day_before_spring13"], monkeypatch)
    assert code == 3 and "TestMode" in text
    assert fake.journal == []


def test_refuses_when_backup_fails(tmp_path, monkeypatch):
    fake = FakeHostGuard(tmp_path)
    fake.fail_backup = True
    code, text = _main(fake, ["day_before_spring13", "--sleep"], monkeypatch)
    assert code == 3 and "备份失败" in text
    assert fake.journal == ["backup"]


def test_refuses_with_players_online(tmp_path, monkeypatch):
    fake = FakeHostGuard(tmp_path)
    fake.state.update(state="ACTIVE", onlineCount=1, onlinePlayers=["Alice"])
    code, text = _main(fake, ["day_before_spring13", "--assume-testmode"], monkeypatch)
    assert code == 3 and "在线" in text and fake.journal == []


def test_day_before_then_sleep_reaches_festival(tmp_path, monkeypatch):
    fake = FakeHostGuard(tmp_path)
    fake.state["date"].update(season="winter", day=20)
    meta_path = tmp_path / "meta" / "meta.json"
    code, text = _main(fake, ["day_before_spring13", "--sleep", "--meta-out", str(meta_path)], monkeypatch)
    assert code == 0, text
    assert fake.journal == ["backup", "command:test_console:world_setseason", "command:test_console:world_setday",
                            "command:test_sleep_host"]
    meta = json.loads(meta_path.read_text(encoding="utf-8"))
    assert meta["dateBefore"] == {"season": "winter", "day": 20, "year": 1}
    assert meta["dateAfter"] == {"season": "spring", "day": 13, "year": 1}
    assert meta["versions"]["game"] == "1.6.15" and meta["backup"].endswith(".tar.gz")
    assert all(c["passed"] for c in meta["checks"]) and len(meta["checks"]) == 3


def test_festival_check_failure_is_reported(tmp_path, monkeypatch):
    fake = FakeHostGuard(tmp_path)
    orig = fake._process

    def no_festival(path):
        orig(path)
        fake.state["snapshot"]["isFestivalDay"] = False
        fake.state["snapshot"]["festivalId"] = None
        fake._write_state()
    fake._process = no_festival
    code, text = _main(fake, ["day_before_spring24", "--sleep"], monkeypatch)
    assert code == 1 and "核对没通过" in text
