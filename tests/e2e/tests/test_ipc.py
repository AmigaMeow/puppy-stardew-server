import json
import re

import pytest

from e2elib.ipc import (CommandTimeout, EventReader, HostGuardClient, LogWatcher, build_command, parse_iso,
                        split_complete_lines)
from e2elib.transport import LocalTransport
from e2e_fakes import FakeClock, FakeHostGuard


def test_build_command_matches_contract():
    name, payload = build_command("save_now", None, "panel", cmd_id="abc", now_ms=1700000000123,
                                  requested_utc="2026-12-16T05:00:00.000Z")
    assert name == "1700000000123-abc.json"
    assert payload == {"id": "abc", "type": "save_now", "args": {}, "source": "panel",
                       "requestedUtc": "2026-12-16T05:00:00.000Z"}


def test_build_command_whitelists():
    with pytest.raises(ValueError):
        build_command("rm_rf", {})
    with pytest.raises(ValueError):
        build_command("test_console", {"name": "debug", "args": ["warp"]})
    with pytest.raises(ValueError):
        build_command("test_console", {"name": "world_setday", "args": [12]})
    with pytest.raises(ValueError):
        build_command("save_now", {}, cmd_id="../x")
    name, _ = build_command("test_console", {"name": "world_setday", "args": ["12"]})
    assert re.match(r"^\d+-e2e-[0-9a-f]{16}\.json$", name)


def test_parse_iso_variants():
    assert parse_iso("2026-12-16T05:00:00.000Z").year == 2026
    assert parse_iso("2026-12-16T05:00:00.1234567Z").microsecond == 123456  # .NET "o" format
    assert parse_iso("2026-12-16T05:00:00").tzinfo is not None
    assert parse_iso("nope") is None and parse_iso(None) is None


def test_client_round_trip_and_atomic_write(tmp_path):
    fake = FakeHostGuard(tmp_path)
    clock = FakeClock()
    c = HostGuardClient(fake, str(fake.run), str(fake.hg), command_timeout=2, min_interval=5.5, poll_interval=0.1,
                        clock=clock, sleep=clock.sleep)
    r = c.console("world_setday", "20")
    assert r.accepted and fake.state["date"]["day"] == 20
    t0 = clock()
    c.console("world_setday", "21")
    assert clock() - t0 >= 5.5          # same type at most once per 5 s (contract)
    assert list((fake.cmd / "done").iterdir()) and not list(fake.cmd.glob("*.json"))
    assert not list(fake.cmd.glob("*.tmp"))


def test_client_times_out_without_hostguard(tmp_path):
    (tmp_path / "commands").mkdir()
    clock = FakeClock()
    c = HostGuardClient(LocalTransport(), str(tmp_path), str(tmp_path), command_timeout=3, poll_interval=0.5,
                        clock=clock, sleep=clock.sleep)
    with pytest.raises(CommandTimeout):
        c.send("dump_snapshot")
    written = list((tmp_path / "commands").glob("*.json"))
    assert len(written) == 1
    body = json.loads(written[0].read_text())
    assert body["type"] == "dump_snapshot" and body["source"] == "panel"


def test_rate_limited_is_retried(tmp_path):
    fake = FakeHostGuard(tmp_path)
    calls = {"n": 0}
    orig = fake._process

    def flaky(path):
        calls["n"] += 1
        fake.reject = {"dump_snapshot": "rate_limited"} if calls["n"] == 1 else {}
        orig(path)
    fake._process = flaky
    clock = FakeClock()
    c = HostGuardClient(fake, str(fake.run), str(fake.hg), min_interval=0, clock=clock, sleep=clock.sleep)
    assert c.send("dump_snapshot").accepted and calls["n"] == 2


def test_event_reader_partial_lines_and_rotation(tmp_path):
    t = LocalTransport()
    r = EventReader(t, str(tmp_path))
    cur = r.mark()
    assert cur.offset == 0 and r.read_new(cur) == []
    ev = tmp_path / "events.jsonl"
    ev.write_text('{"type":"saved"}\n{"type":"day_st')
    assert [e["type"] for e in r.read_new(cur)] == ["saved"]
    with open(ev, "a") as fh:
        fh.write('arted"}\nnot json\n')
    assert [e["type"] for e in r.read_new(cur)] == ["day_started"]
    assert r.bad_lines == 1
    # rotation: old file moved to events.1.jsonl with one more line, new file started
    with open(ev, "a") as fh:
        fh.write('{"type":"escalate"}\n')
    ev.rename(tmp_path / "events.1.jsonl")
    (tmp_path / "events.jsonl").write_text('{"type":"autoload"}\n')
    assert [e["type"] for e in r.read_new(cur)] == ["escalate", "autoload"]
    assert r.rotations == 1


def test_split_complete_lines():
    assert split_complete_lines(b"a\nb") == ([b"a"], 2)
    assert split_complete_lines(b"abc") == ([], 0)


def test_log_watcher_follows_new_smapi_log(tmp_path):
    log = tmp_path / "SMAPI-latest.txt"
    log.write_text("[05:00:00 INFO  SMAPI] SMAPI 4.5.2 started 05:00\nold line\n")
    w = LogWatcher(LocalTransport(), str(log))
    w.start()
    with open(log, "a") as fh:
        fh.write("new line 1\n")
    w.checkpoint()
    log.write_text("[06:00:00 INFO  SMAPI] SMAPI 4.5.2 started 06:00\nafter restart\n")  # game restarted
    w.checkpoint()
    assert "old line" not in w.text()
    assert "new line 1" in w.text() and "after restart" in w.text()
    assert w.restarts == 1
