"""HostGuard file IPC client (docs/hostguard/architecture.md, "文件 IPC").

- state:    ``<run>/hostguard-state.json`` (written once a second, atomically)
- commands: ``<run>/commands/<unixMillis>-<id>.json`` written as ``.tmp`` then
            renamed; results appear in ``<run>/commands/done/<same name>``,
            broken files are moved to ``<run>/commands/failed/``.
- events:   ``<hg data>/events.jsonl`` (rotated to ``events.1.jsonl`` ...)
"""

from __future__ import annotations

import json
import os
import re
import threading
import time
import uuid
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Callable, Dict, List, Optional, Tuple

from .transport import Transport, TransportError

STATE_FILE = "hostguard-state.json"
EVENTS_FILE = "events.jsonl"
ROTATED_EVENTS_FILE = "events.1.jsonl"

STATES = ("BOOT", "TITLE", "LOADING", "IDLE_PAUSED", "ACTIVE", "WAIT_SLEEP", "DAY_TRANSITION",
          "IN_MENU", "IN_EVENT", "IN_FESTIVAL", "IN_MINIGAME", "STUCK", "RECOVERING", "SAFE_MODE")

EVENT_TYPES = ("state_change", "autopilot_action", "escalate", "recovery_start", "recovery_end",
               "fingerprint_new", "fingerprint_repeated", "rule_hit", "safe_mode_enter",
               "safe_mode_exit", "command_received", "chat_command", "error", "saved", "day_started",
               "save_loaded", "restart_requested", "festival_start", "festival_end", "autoload")

COMMAND_TYPES = ("save_now", "reload_rules", "set_policy", "force_level", "exit_safe_mode", "chat_say",
                 "dump_snapshot", "ready_host", "warp_host_bed", "start_festival_event",
                 "test_console", "test_sleep_host")

# SMAPI console commands HostGuard forwards in TestMode (contract whitelist).
CONSOLE_WHITELIST = ("world_setday", "world_setseason", "world_setyear", "world_settime",
                     "world_freezetime")

_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")


def utc_now_iso() -> str:
    now = datetime.now(timezone.utc)
    return now.strftime("%Y-%m-%dT%H:%M:%S.") + f"{now.microsecond // 1000:03d}Z"


def parse_iso(ts: Optional[str]) -> Optional[datetime]:
    if not ts or not isinstance(ts, str):
        return None
    s = ts.strip()
    if s.endswith("Z"):
        s = s[:-1] + "+00:00"
    try:
        dt = datetime.fromisoformat(s)
    except ValueError:
        # Python < 3.11 does not accept 7-digit fractions (.NET "o" format)
        m = re.match(r"^(.*\.\d{6})\d*(.*)$", s)
        if not m:
            return None
        try:
            dt = datetime.fromisoformat(m.group(1) + m.group(2))
        except ValueError:
            return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt


class CommandError(RuntimeError):
    pass


class CommandTimeout(CommandError):
    pass


@dataclass
class CommandResult:
    id: str
    type: str
    file_name: str
    accepted: bool
    error: Optional[str]
    result: Any
    raw: Dict[str, Any]


def build_command(cmd_type: str, args: Optional[Dict[str, Any]] = None, source: str = "panel",
                  cmd_id: Optional[str] = None, now_ms: Optional[int] = None,
                  requested_utc: Optional[str] = None) -> Tuple[str, Dict[str, Any]]:
    """Return (file name, payload) exactly as the contract describes."""
    if cmd_type not in COMMAND_TYPES:
        raise ValueError(f"command type {cmd_type!r} is not in the HostGuard whitelist")
    cmd_id = cmd_id or ("e2e-" + uuid.uuid4().hex[:16])
    if not _ID_RE.match(cmd_id):
        raise ValueError(f"bad command id {cmd_id!r}")
    if cmd_type == "test_console":
        name = (args or {}).get("name")
        if name not in CONSOLE_WHITELIST:
            raise ValueError(f"console command {name!r} is not whitelisted for test_console")
        if not all(isinstance(a, str) for a in (args or {}).get("args", [])):
            raise ValueError("test_console args must be strings")
    now_ms = int(time.time() * 1000) if now_ms is None else int(now_ms)
    payload = {
        "id": cmd_id,
        "type": cmd_type,
        "args": dict(args or {}),
        "source": source,
        "requestedUtc": requested_utc or utc_now_iso(),
    }
    return f"{now_ms}-{cmd_id}.json", payload


class HostGuardClient:
    def __init__(self, transport: Transport, run_dir: Optional[str], hg_data_dir: Optional[str],
                 command_timeout: float = 30.0, min_interval: float = 5.5, poll_interval: float = 0.5,
                 source: str = "panel", clock: Callable[[], float] = time.monotonic,
                 sleep: Callable[[float], None] = time.sleep):
        self.t = transport
        self.run_dir = run_dir
        self.hg_data_dir = hg_data_dir
        self.command_timeout = command_timeout
        self.min_interval = min_interval
        self.poll_interval = poll_interval
        self.source = os.environ.get("E2E_COMMAND_SOURCE") or source
        self.clock = clock
        self.sleep = sleep
        self._last_sent: Dict[str, float] = {}
        self._lock = threading.Lock()
        self.sent: List[CommandResult] = []

    # -- paths ------------------------------------------------------------
    def _need_run_dir(self) -> str:
        if not self.run_dir:
            raise TransportError("run dir is not configured (set E2E_RUN_DIR for the local transport)")
        return self.run_dir.rstrip("/")

    @property
    def state_path(self) -> str:
        return self._need_run_dir() + "/" + STATE_FILE

    @property
    def commands_dir(self) -> str:
        return self._need_run_dir() + "/commands"

    @property
    def events_path(self) -> str:
        return (self.hg_data_dir or "").rstrip("/") + "/" + EVENTS_FILE

    # -- state ------------------------------------------------------------
    def read_state(self) -> Optional[Dict[str, Any]]:
        raw = self.t.read_bytes(self.state_path)
        if raw is None:
            return None
        try:
            data = json.loads(raw.decode("utf-8-sig"))
        except (ValueError, UnicodeDecodeError):
            return None
        return data if isinstance(data, dict) else None

    def ipc_ready(self) -> bool:
        return self.t.list_dir(self.commands_dir) is not None

    # -- commands ---------------------------------------------------------
    def _respect_rate_limit(self, cmd_type: str) -> None:
        last = self._last_sent.get(cmd_type)
        if last is not None:
            wait = self.min_interval - (self.clock() - last)
            if wait > 0:
                self.sleep(wait)

    def send(self, cmd_type: str, args: Optional[Dict[str, Any]] = None, timeout: Optional[float] = None,
             retries_on_rate_limit: int = 3, deadline: Optional[Callable[[], float]] = None) -> CommandResult:
        """Send one command and wait for its result file. Thread-safe (serialised)."""
        with self._lock:
            attempt = 0
            while True:
                self._respect_rate_limit(cmd_type)
                res = self._send_once(cmd_type, args, timeout or self.command_timeout, deadline)
                if res.accepted or res.error != "rate_limited" or attempt >= retries_on_rate_limit:
                    return res
                attempt += 1

    def _send_once(self, cmd_type, args, timeout, deadline) -> CommandResult:
        name, payload = build_command(cmd_type, args, self.source)
        data = (json.dumps(payload, ensure_ascii=False, separators=(",", ":")) + "\n").encode("utf-8")
        self.t.write_atomic(self.commands_dir, name, data)
        self._last_sent[cmd_type] = self.clock()
        done_path = f"{self.commands_dir}/done/{name}"
        failed_path = f"{self.commands_dir}/failed/{name}"
        end = self.clock() + timeout
        if deadline is not None:
            end = min(end, deadline())
        while True:
            raw = self.t.read_bytes(done_path)
            if raw is not None:
                try:
                    result = json.loads(raw.decode("utf-8-sig"))
                except ValueError as exc:
                    raise CommandError(f"unreadable result for {cmd_type}: {exc}") from exc
                res = CommandResult(payload["id"], cmd_type, name, bool(result.get("accepted")),
                                    result.get("error"), result.get("result"), result)
                self.sent.append(res)
                return res
            if self.t.size(failed_path) is not None:
                raise CommandError(f"HostGuard rejected command file {name} (moved to failed/)")
            if self.clock() >= end:
                raise CommandTimeout(f"no result for {cmd_type} ({name}) within {timeout:.0f}s; "
                                     "is HostGuard running with Ipc.Enabled=true?")
            self.sleep(self.poll_interval)

    def console(self, name: str, *args: str, **kw) -> CommandResult:
        return self.send("test_console", {"name": name, "args": [str(a) for a in args]}, **kw)


# ---------------------------------------------------------------------------
# events.jsonl incremental reader


@dataclass
class EventCursor:
    offset: int = 0


def split_complete_lines(data: bytes) -> Tuple[List[bytes], int]:
    """Return complete lines and the number of bytes they span (partial tail excluded)."""
    end = data.rfind(b"\n")
    if end < 0:
        return [], 0
    return data[: end + 1].splitlines(), end + 1


def parse_event_lines(lines: List[bytes]) -> Tuple[List[Dict[str, Any]], int]:
    events, bad = [], 0
    for line in lines:
        line = line.strip()
        if not line:
            continue
        try:
            ev = json.loads(line.decode("utf-8-sig"))
        except (ValueError, UnicodeDecodeError):
            bad += 1
            continue
        if isinstance(ev, dict):
            events.append(ev)
        else:
            bad += 1
    return events, bad


class EventReader:
    def __init__(self, transport: Transport, hg_data_dir: str):
        self.t = transport
        self.dir = hg_data_dir.rstrip("/")
        self.bad_lines = 0
        self.rotations = 0

    @property
    def path(self) -> str:
        return f"{self.dir}/{EVENTS_FILE}"

    def mark(self) -> EventCursor:
        return EventCursor(self.t.size(self.path) or 0)

    def read_new(self, cursor: EventCursor) -> List[Dict[str, Any]]:
        """Read events after ``cursor`` and advance it. Handles one rotation."""
        size = self.t.size(self.path)
        events: List[Dict[str, Any]] = []
        if size is None:
            return events
        if size < cursor.offset:
            # Rotated: the tail of the old file now lives in events.1.jsonl.
            self.rotations += 1
            old = self.t.read_from(f"{self.dir}/{ROTATED_EVENTS_FILE}", cursor.offset) or b""
            lines, _ = split_complete_lines(old if old.endswith(b"\n") else old + b"\n")
            evs, bad = parse_event_lines(lines)
            events.extend(evs)
            self.bad_lines += bad
            cursor.offset = 0
        data = self.t.read_from(self.path, cursor.offset) or b""
        lines, consumed = split_complete_lines(data)
        evs, bad = parse_event_lines(lines)
        events.extend(evs)
        self.bad_lines += bad
        cursor.offset += consumed
        return events


class LogWatcher:
    """Collects the SMAPI log written since ``start()``, across game restarts."""

    def __init__(self, transport: Transport, path: Optional[str]):
        self.t = transport
        self.path = path
        self.offset = 0
        self.head: Optional[bytes] = None
        self.chunks: List[str] = []
        self.restarts = 0

    HEAD_BYTES = 160  # SMAPI's first line carries a timestamp, so it changes per launch

    def start(self) -> None:
        if not self.path:
            return
        try:
            self.offset = self.t.size(self.path) or 0
            self.head = self.t.read_head(self.path, self.HEAD_BYTES) if self.offset else None
        except TransportError:
            self.offset, self.head = 0, None

    def checkpoint(self) -> None:
        if not self.path:
            return
        try:
            size = self.t.size(self.path)
            if size is None:
                return
            head = self.t.read_head(self.path, self.HEAD_BYTES)
            known = self.head is not None and self.offset > 0
            if size < self.offset or (known and head is not None and head[: len(self.head)] != self.head):
                self.restarts += 1  # SMAPI started a new SMAPI-latest.txt
                self.offset = 0
            if self.offset == 0:
                self.head = head
            data = self.t.read_from(self.path, self.offset) or b""
        except TransportError:
            return
        self.offset += len(data)
        if data:
            self.chunks.append(data.decode("utf-8", errors="replace"))

    def text(self) -> str:
        return "".join(self.chunks)
