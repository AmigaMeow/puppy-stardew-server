"""Scenario files: one YAML file per scenario in ``tests/e2e/scenarios/``.

Fields (spec 6.5 plus extensions)::

    schemaVersion: 1
    id: festival_day_spring13          # == file name without .yaml
    title: 彩蛋节当天，没人在线         # Chinese, shown in reports
    category: festival                 # see CATEGORIES
    tier: T1                           # T1 host only | T2 host + test client
    markers: [slow]                    # see MARKERS
    fixture: day_before_spring13       # see e2elib/fixtures.py
    preconditions: []                  # things the bench cannot set up itself
    setup: ["world_settime 2200"]      # TestMode console commands (whitelist)
    actions: [ {action: advance_day} ] # see ACTIONS
    expect: { ... }                    # see EXPECT_KEYS
    timeout_seconds: 900
    confidence: high                   # high | medium | low (how sure we are the
                                       # scenario models the game correctly)
    notes: "..."                       # optional
    skip_reason: "..."                 # optional: always skipped, with this reason
    generated_by: tools/enumerate_scenarios.py   # optional
"""

from __future__ import annotations

import re
import shlex
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

import yaml

from .fixtures import FixtureError, parse_fixture_name
from .gamedate import SEASONS
from .ipc import COMMAND_TYPES, CONSOLE_WHITELIST, EVENT_TYPES, STATES

SCHEMA_VERSION = 1
TIERS = ("T1", "T2")
MARKERS = ("smoke", "slow", "destructive", "night", "experimental")
CATEGORIES = ("smoke", "festival", "passive_festival", "season", "menu", "event", "recovery",
              "restart", "backup", "chat", "network", "idle")
CONFIDENCE = ("high", "medium", "low")

# Things a scenario needs that the bench cannot create itself. The runner
# skips the scenario unless the operator confirms them with --assume NAME.
PRECONDITIONS: Dict[str, str] = {
    "shipping_bin_items": "房主的出货箱里有东西（晚上会弹出货菜单）",
    "host_levelup_pending": "房主今天的经验够升级（晚上会弹升级菜单）",
    "host_letter_open": "房主现在开着一封信（用 VNC 打开信箱）",
    "host_menu_open": "房主现在开着一个不会自己关的菜单（用 VNC 打开）",
    "wedding_tomorrow": "存档里明天有婚礼",
    "desert_unlocked": "已经修好公交车，能去沙漠",
    "idle_freeze_enabled": "服务器开了实验性的空闲冻结（IDLE_FREEZE=true）",
    "restart_budget": "Supervisor 最近一小时的重启次数还没到上限，而且今天还没有 L5 重启",
    "chat_admin_bot": "测试客户端的玩家 ID 在 Chat.Admins 里（只认玩家 ID，不认名字；在聊天里发 !whoami 能看到自己的 ID）",
}

_NUM = (int, float)
BOT_OPS = ("join", "leave", "disconnect", "sleep", "chat", "enter_festival", "leave_festival",
           "festival_ready")

# action name -> params with types; "needs" lists derived requirements.
ACTIONS: Dict[str, Dict[str, Any]] = {
    "advance_day": {"params": {"nights": int, "timeout_seconds": _NUM}, "needs": ("testmode",)},
    "wait_state": {"params": {"states": list, "timeout_seconds": _NUM}, "required": ("states",)},
    "wait_event": {"params": {"type": str, "detail": dict, "timeout_seconds": _NUM, "since": str},
                   "required": ("type",)},
    "wait_online": {"params": {"count": int, "timeout_seconds": _NUM}, "required": ("count",)},
    "wait_restart": {"params": {"timeout_seconds": _NUM}},
    "sleep": {"params": {"seconds": _NUM}, "required": ("seconds",)},
    "console": {"params": {"name": str, "args": list}, "required": ("name",), "needs": ("testmode",)},
    "hostguard_command": {"params": {"type": str, "args": dict, "expect_accepted": bool, "expect_error": str},
                          "required": ("type",)},
    "kill_game": {"params": {"signal": str}, "needs": ("docker",)},
    "check_udp_listen": {"params": {"port": int}},
    "check_backup": {"params": {"kind": str, "timeout_seconds": _NUM}},
    "supervisor_status": {"params": {"expect": dict, "timeout_seconds": _NUM}, "needs": ("docker",)},
    "supervisor_clear_halt": {"params": {}, "needs": ("docker",)},
    "bot": {"params": {"do": str, "args": dict, "timeout_seconds": _NUM}, "required": ("do",), "tier": "T2"},
}
EXPECT_KEYS = ("day_advanced", "max_stuck_seconds", "final_state", "no_log_patterns", "required_events",
               "final_date", "seen_snapshot", "forbidden_events", "pid_changed", "final_online_count")
SCENARIO_KEYS = ("schemaVersion", "id", "title", "category", "tier", "markers", "fixture", "preconditions",
                 "setup", "actions", "expect", "timeout_seconds", "confidence", "notes", "skip_reason",
                 "generated_by")
REQUIRED_KEYS = ("schemaVersion", "id", "title", "category", "tier", "fixture", "actions", "expect",
                 "timeout_seconds")
_ID_RE = re.compile(r"^[a-z0-9][a-z0-9_]*$")
_TEST_COMMANDS = ("test_console", "test_sleep_host")


@dataclass
class Scenario:
    id: str
    title: str
    category: str
    tier: str
    fixture: str
    actions: List[Dict[str, Any]]
    expect: Dict[str, Any]
    timeout_seconds: int
    markers: List[str] = field(default_factory=list)
    preconditions: List[str] = field(default_factory=list)
    setup: List[str] = field(default_factory=list)
    confidence: str = "high"
    notes: Optional[str] = None
    skip_reason: Optional[str] = None
    generated_by: Optional[str] = None
    path: Optional[Path] = None

    @classmethod
    def from_dict(cls, d: Dict[str, Any], path: Optional[Path] = None) -> "Scenario":
        return cls(id=d["id"], title=d["title"], category=d["category"], tier=d["tier"], fixture=d["fixture"],
                   actions=[dict(a) for a in d.get("actions") or []], expect=dict(d.get("expect") or {}),
                   timeout_seconds=int(d["timeout_seconds"]), markers=list(d.get("markers") or []),
                   preconditions=list(d.get("preconditions") or []), setup=list(d.get("setup") or []),
                   confidence=d.get("confidence", "high"), notes=d.get("notes"), skip_reason=d.get("skip_reason"),
                   generated_by=d.get("generated_by"), path=path)

    @property
    def is_smoke(self) -> bool:
        return "smoke" in self.markers

    @property
    def requirements(self) -> List[str]:
        """Derived needs: testmode, writes_save, bot, docker, destructive."""
        return derive_requirements(self.fixture, self.setup, self.actions, self.tier, self.markers)


def derive_requirements(fixture: str, setup: Sequence[str], actions: Sequence[Dict[str, Any]], tier: str,
                        markers: Sequence[str]) -> List[str]:
    needs = set()
    try:
        if parse_fixture_name(fixture).changes_world:
            needs.add("testmode")
    except FixtureError:
        pass
    if setup:
        needs.add("testmode")
    for a in actions:
        spec = ACTIONS.get(a.get("action"), {})
        needs.update(spec.get("needs", ()))
        if a.get("action") == "hostguard_command" and a.get("type") in _TEST_COMMANDS:
            needs.add("testmode")
        if a.get("action") == "hostguard_command" and a.get("type") == "save_now":
            needs.add("writes_save")
    if tier == "T2":
        needs.add("bot")
    if "destructive" in markers:
        needs.add("destructive")
    return sorted(needs)


def parse_console(line: str) -> Tuple[str, List[str]]:
    parts = shlex.split(line)
    if not parts:
        raise ValueError("empty console command")
    return parts[0], parts[1:]


def _is_type(value: Any, typ) -> bool:
    if typ is int:
        return isinstance(value, int) and not isinstance(value, bool)
    if typ == _NUM:
        return isinstance(value, (int, float)) and not isinstance(value, bool)
    return isinstance(value, typ)


def _validate_event_matcher(item: Any, where: str, errors: List[str]) -> None:
    if isinstance(item, str):
        etype = item
    elif isinstance(item, dict) and "type" in item and set(item) <= {"type", "detail", "min_count"}:
        etype = item["type"]
        if "detail" in item and not isinstance(item["detail"], dict):
            errors.append(f"{where}: detail must be a mapping")
        if "min_count" in item and (not _is_type(item["min_count"], int) or item["min_count"] < 1):
            errors.append(f"{where}: min_count must be a positive integer")
    else:
        errors.append(f"{where}: must be an event type or {{type, detail, min_count}}")
        return
    if etype not in EVENT_TYPES:
        errors.append(f"{where}: unknown event type {etype!r}")


def _validate_action(a: Any, i: int, d: Dict[str, Any], w: str, errors: List[str]) -> None:
    aw = f"{w}: actions[{i}]"
    if not isinstance(a, dict) or "action" not in a:
        errors.append(f"{aw}: must be a mapping with an 'action' key")
        return
    name = a["action"]
    spec = ACTIONS.get(name)
    if spec is None:
        errors.append(f"{aw}: unknown action {name!r}")
        return
    if spec.get("tier") == "T2" and d.get("tier") != "T2":
        errors.append(f"{aw}: action {name!r} needs tier T2")
    for p, v in a.items():
        if p == "action":
            continue
        typ = spec["params"].get(p)
        if typ is None:
            errors.append(f"{aw}: unknown parameter {p!r} for {name}")
        elif not _is_type(v, typ):
            errors.append(f"{aw}: parameter {p!r} has the wrong type")
    for p in spec.get("required", ()):
        if p not in a:
            errors.append(f"{aw}: {name} needs {p!r}")
    if "timeout_seconds" in a and _is_type(a["timeout_seconds"], _NUM) and a["timeout_seconds"] <= 0:
        errors.append(f"{aw}: timeout_seconds must be positive")
    if name == "advance_day" and "nights" in a and _is_type(a["nights"], int) and not 1 <= a["nights"] <= 28:
        errors.append(f"{aw}: nights must be 1..28")
    if name == "wait_state":
        states = a.get("states")
        if not isinstance(states, list) or not states or any(s not in STATES for s in states):
            errors.append(f"{aw}: states must be a non-empty list of known states")
    if name == "wait_event":
        if a.get("type") not in EVENT_TYPES:
            errors.append(f"{aw}: unknown event type {a.get('type')!r}")
        if a.get("since", "action") not in ("action", "scenario"):
            errors.append(f"{aw}: since must be 'action' or 'scenario'")
    if name == "console":
        if a.get("name") not in CONSOLE_WHITELIST:
            errors.append(f"{aw}: console {a.get('name')!r} is not whitelisted")
        if any(not isinstance(x, str) for x in a.get("args") or []):
            errors.append(f"{aw}: console args must be strings")
    if name == "hostguard_command" and a.get("type") not in COMMAND_TYPES:
        errors.append(f"{aw}: unknown HostGuard command {a.get('type')!r}")
    if name == "hostguard_command" and a.get("type") == "test_console":
        errors.append(f"{aw}: use the 'console' action for test_console")
    if name == "kill_game" and a.get("signal", "KILL") not in ("KILL", "TERM", "INT", "QUIT"):
        errors.append(f"{aw}: signal must be KILL, TERM, INT or QUIT")
    if name == "kill_game" and "destructive" not in (d.get("markers") or []):
        errors.append(f"{aw}: kill_game needs the 'destructive' marker")
    if name == "supervisor_clear_halt" and "destructive" not in (d.get("markers") or []):
        errors.append(f"{aw}: supervisor_clear_halt needs the 'destructive' marker")
    if name == "hostguard_command" and a.get("type") == "force_level":
        lvl = (a.get("args") or {}).get("level")
        if lvl not in ("L1", "L2", "L3", "L4", "L5"):
            errors.append(f"{aw}: force_level needs args.level L1..L5")
        if lvl == "L5" and "destructive" not in (d.get("markers") or []):
            errors.append(f"{aw}: force_level L5 restarts the game and needs the 'destructive' marker")
    if name == "check_backup" and a.get("kind", "daily") not in ("daily", "season-end"):
        errors.append(f"{aw}: kind must be daily or season-end")
    if name == "check_udp_listen" and not 1 <= a.get("port", 24642) <= 65535:
        errors.append(f"{aw}: port out of range")
    if name == "bot" and a.get("do") not in BOT_OPS:
        errors.append(f"{aw}: bot 'do' must be one of {BOT_OPS}")


def validate_scenario(d: Any, file_stem: Optional[str] = None) -> List[str]:
    if not isinstance(d, dict):
        return [f"{file_stem or '?'}: scenario file must be a mapping"]
    sid = d.get("id", file_stem or "?")
    w = f"scenario {sid}"
    errors: List[str] = []
    for key in d:
        if key not in SCENARIO_KEYS:
            errors.append(f"{w}: unknown key {key!r}")
    for key in REQUIRED_KEYS:
        if key not in d:
            errors.append(f"{w}: missing {key!r}")
    if errors:
        return errors
    if d["schemaVersion"] != SCHEMA_VERSION:
        errors.append(f"{w}: schemaVersion must be {SCHEMA_VERSION}")
    if not isinstance(d["id"], str) or not _ID_RE.match(d["id"]):
        errors.append(f"{w}: id must match {_ID_RE.pattern}")
    elif file_stem is not None and d["id"] != file_stem:
        errors.append(f"{w}: id must equal the file name ({file_stem})")
    if not isinstance(d["title"], str) or not d["title"].strip():
        errors.append(f"{w}: title must be a non-empty string")
    if d["category"] not in CATEGORIES:
        errors.append(f"{w}: category must be one of {CATEGORIES}")
    if d["tier"] not in TIERS:
        errors.append(f"{w}: tier must be one of {TIERS}")
    try:
        parse_fixture_name(d["fixture"])
    except FixtureError as exc:
        errors.append(f"{w}: fixture: {exc}")
    if not _is_type(d["timeout_seconds"], int) or d["timeout_seconds"] <= 0:
        errors.append(f"{w}: timeout_seconds must be a positive integer")
    if d.get("confidence", "high") not in CONFIDENCE:
        errors.append(f"{w}: confidence must be one of {CONFIDENCE}")
    markers = d.get("markers") or []
    if not isinstance(markers, list):
        errors.append(f"{w}: markers must be a list")
        markers = []
    for m in markers:
        if m not in MARKERS:
            errors.append(f"{w}: unknown marker {m!r} (known: {MARKERS})")
    if "smoke" in markers and (d["tier"] != "T1" or "destructive" in markers):
        errors.append(f"{w}: smoke scenarios must be T1 and not destructive")
    for p in d.get("preconditions") or []:
        if p not in PRECONDITIONS:
            errors.append(f"{w}: unknown precondition {p!r}")
    for key in ("skip_reason", "notes", "generated_by"):
        if d.get(key) is not None and not isinstance(d[key], str):
            errors.append(f"{w}: {key} must be a string")

    for i, line in enumerate(d.get("setup") or []):
        if not isinstance(line, str):
            errors.append(f"{w}: setup[{i}] must be a string")
            continue
        try:
            name, _args = parse_console(line)
        except ValueError as exc:
            errors.append(f"{w}: setup[{i}]: {exc}")
            continue
        if name not in CONSOLE_WHITELIST:
            errors.append(f"{w}: setup[{i}]: {name!r} is not in the test_console whitelist")

    actions = d["actions"]
    if not isinstance(actions, list):
        errors.append(f"{w}: actions must be a list")
        actions = []
    for i, a in enumerate(actions):
        _validate_action(a, i, d, w, errors)

    exp = d["expect"]
    if not isinstance(exp, dict) or not exp:
        return errors + [f"{w}: expect must be a non-empty mapping"]
    for key in exp:
        if key not in EXPECT_KEYS:
            errors.append(f"{w}: unknown expect key {key!r}")
    for key in ("day_advanced", "pid_changed"):
        if key in exp and not isinstance(exp[key], bool):
            errors.append(f"{w}: expect.{key} must be a bool")
    if "max_stuck_seconds" in exp and (not _is_type(exp["max_stuck_seconds"], int) or exp["max_stuck_seconds"] < 0):
        errors.append(f"{w}: expect.max_stuck_seconds must be a non-negative integer")
    if "final_online_count" in exp and (not _is_type(exp["final_online_count"], int) or exp["final_online_count"] < 0):
        errors.append(f"{w}: expect.final_online_count must be a non-negative integer")
    if "final_state" in exp:
        fs = exp["final_state"]
        states = [fs] if isinstance(fs, str) else fs
        if not isinstance(states, list) or not states or any(s not in STATES for s in states):
            errors.append(f"{w}: expect.final_state must be a state or a non-empty list of states")
    for i, pat in enumerate(exp.get("no_log_patterns") or []):
        try:
            re.compile(pat)
        except (re.error, TypeError) as exc:
            errors.append(f"{w}: expect.no_log_patterns[{i}] is not a valid regex: {exc}")
    for key in ("required_events", "forbidden_events"):
        for i, item in enumerate(exp.get(key) or []):
            _validate_event_matcher(item, f"{w}: expect.{key}[{i}]", errors)
    if "final_date" in exp:
        fd = exp["final_date"]
        if not isinstance(fd, dict) or not fd or not set(fd) <= {"season", "day", "year", "year_delta"}:
            errors.append(f"{w}: expect.final_date keys: season, day, year, year_delta")
        else:
            if "season" in fd and fd["season"] not in SEASONS:
                errors.append(f"{w}: expect.final_date.season invalid")
            if "day" in fd and not (_is_type(fd["day"], int) and 1 <= fd["day"] <= 28):
                errors.append(f"{w}: expect.final_date.day must be 1..28")
            if "year" in fd and "year_delta" in fd:
                errors.append(f"{w}: expect.final_date: use year or year_delta, not both")
    seen = exp.get("seen_snapshot") or []
    if not isinstance(seen, list):
        errors.append(f"{w}: expect.seen_snapshot must be a list")
    else:
        for i, item in enumerate(seen):
            if not isinstance(item, dict) or not item:
                errors.append(f"{w}: expect.seen_snapshot[{i}] must be a non-empty mapping")
    if "pid_changed" in exp and not any(a.get("action") in ("wait_restart",) for a in actions if isinstance(a, dict)):
        errors.append(f"{w}: expect.pid_changed needs a wait_restart action")
    return errors


class ScenarioFileError(ValueError):
    pass


def load_file(path: Path) -> Tuple[Optional[Scenario], List[str]]:
    path = Path(path)
    try:
        with open(path, "r", encoding="utf-8") as fh:
            doc = yaml.safe_load(fh)
    except (OSError, yaml.YAMLError) as exc:
        return None, [f"{path.name}: cannot read YAML: {exc}"]
    errors = validate_scenario(doc, path.stem)
    if errors:
        return None, errors
    return Scenario.from_dict(doc, path), []


def scenario_files(directory: Path) -> List[Path]:
    return sorted(p for p in Path(directory).glob("*.yaml") if not p.name.startswith("."))


def load_dir(directory: Path) -> Tuple[List[Scenario], List[str]]:
    scenarios, errors = [], []
    files = scenario_files(directory)
    if not files:
        errors.append(f"no scenario files in {directory}")
    for p in files:
        sc, errs = load_file(p)
        errors.extend(errs)
        if sc is not None:
            scenarios.append(sc)
    return scenarios, errors


def load_all(directory: Path) -> List[Scenario]:
    scenarios, errors = load_dir(directory)
    if errors:
        raise ScenarioFileError("; ".join(errors[:20]))
    return scenarios


def select(scenarios: Sequence[Scenario], ids: Optional[Sequence[str]] = None, smoke: bool = False,
           tiers: Optional[Sequence[str]] = None, categories: Optional[Sequence[str]] = None) -> List[Scenario]:
    out = []
    for s in scenarios:
        if ids and s.id not in ids:
            continue
        if smoke and not s.is_smoke:
            continue
        if tiers and s.tier not in tiers:
            continue
        if categories and s.category not in categories:
            continue
        out.append(s)
    return out
