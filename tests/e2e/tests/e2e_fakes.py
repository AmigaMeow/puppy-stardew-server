"""Test doubles: a fake HostGuard that answers the file IPC on a temp folder.

``FakeHostGuard`` is a ``LocalTransport`` whose ``write_atomic`` processes a
command file the moment it lands in ``run/commands/`` (like HostGuard would
on its next tick), writes ``done/<name>``, updates the state file and appends
to ``events.jsonl``. Reading the state file refreshes ``wallClockUtc`` so the
heartbeat looks alive. ``journal`` records backups and commands in order.
"""

from __future__ import annotations

import copy
import json
import os
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

from e2elib.config import load_config
from e2elib.gamedate import GameDate
from e2elib.transport import LocalTransport, TransportError

FIXTURES = Path(__file__).resolve().parents[2] / "fixtures"
SAVE = "Farm_123456789"


def iso_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%f")[:-3] + "Z"


def load_fixture_json(rel: str) -> Dict[str, Any]:
    return json.loads((FIXTURES / rel).read_text(encoding="utf-8"))


def load_fixture_events(rel: str) -> List[Dict[str, Any]]:
    return [json.loads(line) for line in (FIXTURES / rel).read_text(encoding="utf-8").splitlines() if line.strip()]


class FakeClock:
    def __init__(self):
        self.t = 1000.0

    def __call__(self) -> float:
        return self.t

    def sleep(self, seconds: float) -> None:
        self.t += max(seconds, 0.001)


class FakeHostGuard(LocalTransport):
    def __init__(self, root: Path, state: Optional[Dict[str, Any]] = None, test_mode: Optional[bool] = True):
        self.root = Path(root)
        self.run = self.root / "run"
        self.cmd = self.run / "commands"
        self.hg = self.root / "hg"
        self.saves = self.root / "saves"
        self.backups = self.root / "backups"
        for d in (self.cmd / "done", self.cmd / "failed", self.hg, self.saves / SAVE, self.backups):
            d.mkdir(parents=True, exist_ok=True)
        (self.saves / SAVE / SAVE).write_text("<SaveGame/>", encoding="utf-8")
        (self.saves / SAVE / "SaveGameInfo").write_text("<Farmer/>", encoding="utf-8")
        self.state = copy.deepcopy(state or load_fixture_json("hostguard/state-idle-testmode.json"))
        self.state.pop("testMode", None)
        if test_mode is not None:
            self.state["testMode"] = test_mode
        self.test_mode_accepts = bool(test_mode) if test_mode is not None else True
        self.fail_backup = False
        self.reject: Dict[str, str] = {}  # command type -> error
        self.journal: List[str] = []
        self.tick = 0
        self._write_state()

    # -- config for these paths -----------------------------------------
    def config(self, **overrides):
        env = {"E2E_TRANSPORT": "local", "E2E_RUN_DIR": str(self.run), "E2E_HG_DATA_DIR": str(self.hg),
               "E2E_SAVES_DIR": str(self.saves), "E2E_BACKUPS_DIR": str(self.backups),
               "E2E_SMAPI_LOG": str(self.root / "SMAPI-latest.txt"),
               "E2E_SUPERVISOR_DIR": str(self.root / "sup"), "E2E_REPORT_DIR": str(self.root / "reports")}
        cfg = load_config(env)
        base = dict(poll_interval=0.05, command_min_interval=0.0, command_timeout=5.0, settle_seconds=0.0,
                    backup_stable_timeout=5.0)
        base.update(overrides)
        return cfg.with_overrides(**base)

    # -- state/events ----------------------------------------------------
    def _write_state(self) -> None:
        self.state["wallClockUtc"] = iso_now()
        (self.run / "hostguard-state.json").write_text(json.dumps(self.state), encoding="utf-8")

    def emit(self, etype: str, detail: Optional[Dict[str, Any]] = None, **extra) -> None:
        self.tick += 1
        ev = {"ts": iso_now(), "tick": self.tick, "level": "info", "type": etype, "state": self.state.get("state"),
              "from": None, "to": None, "rule": None, "action": None, "fingerprintId": None, "detail": detail or {}}
        ev.update(extra)
        with open(self.hg / "events.jsonl", "a", encoding="utf-8") as fh:
            fh.write(json.dumps(ev, ensure_ascii=False) + "\n")

    def read_bytes(self, path: str):
        if path == str(self.run / "hostguard-state.json"):
            self._write_state()
        return super().read_bytes(path)

    def backup_save(self, saves_dir, save_name, dest_dir, dest_name):
        self.journal.append("backup")
        if self.fail_backup:
            raise TransportError("disk full (fake)")
        return super().backup_save(saves_dir, save_name, dest_dir, dest_name)

    # -- command processing ---------------------------------------------
    def write_atomic(self, directory, final_name, data):
        path = super().write_atomic(directory, final_name, data)
        if os.path.abspath(directory) == str(self.cmd):
            self._process(Path(path))
        return path

    def _date(self) -> GameDate:
        d = self.state["date"]
        return GameDate.of(d["season"], d["day"], d["year"])

    def _set_date(self, g: GameDate) -> None:
        self.state["date"].update({"season": g.season, "day": g.day, "year": g.year, "dayNumber": g.ordinal})

    def _process(self, path: Path) -> None:
        cmd = json.loads(path.read_text(encoding="utf-8"))
        ctype, args = cmd["type"], cmd.get("args") or {}
        self.journal.append("command:" + ctype + (":" + args.get("name", "") if ctype == "test_console" else ""))
        self.emit("command_received", {"id": cmd["id"], "type": ctype, "source": cmd.get("source")})
        accepted, error, result = True, None, {}
        if ctype in self.reject:
            accepted, error = False, self.reject[ctype]
        elif ctype in ("test_console", "test_sleep_host") and not self.test_mode_accepts:
            accepted, error = False, "test_mode_off"
        elif ctype == "test_console":
            name, a = args["name"], args.get("args") or []
            d = self._date()
            if name == "world_setday":
                self._set_date(GameDate.of(d.season, int(a[0]), d.year))
            elif name == "world_setseason":
                self._set_date(GameDate.of(a[0], d.day, d.year))
            elif name == "world_setyear":
                self._set_date(GameDate.of(d.season, d.day, int(a[0])))
            elif name == "world_settime":
                self.state["date"]["time"] = int(a[0])
        elif ctype == "test_sleep_host":
            nxt = self._date().plus_days(1)
            self.emit("saved", {"saveName": SAVE, "season": nxt.season, "day": nxt.day, "year": nxt.year,
                                "isSeasonEnd": False})
            self._set_date(nxt)
            self.state["date"]["time"] = 600
            snap = self.state["snapshot"]
            fest = {"spring13": "spring13", "spring24": "spring24"}.get(f"{nxt.season}{nxt.day}")
            snap["isFestivalDay"] = fest is not None
            snap["festivalId"] = fest
            self.emit("day_started", {"season": nxt.season, "day": nxt.day, "year": nxt.year})
        result = {"ok": accepted}
        done = {"id": cmd["id"], "accepted": accepted, "error": error, "result": result, "finishedUtc": iso_now()}
        (self.cmd / "done" / path.name).write_text(json.dumps(done), encoding="utf-8")
        path.unlink()
        self._write_state()
