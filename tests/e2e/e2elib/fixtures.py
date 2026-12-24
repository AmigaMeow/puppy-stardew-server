"""Fixture plans: how to bring a running TestMode server to a start date.

Spec 6.3 describes fixtures as exported save folders. This bench does NOT
ship game saves (they are game files and personal data). Instead a fixture is
a *plan* of whitelisted TestMode commands (``test_console`` with
``world_setyear/world_setseason/world_setday/world_settime``) that is applied
to the save the server already runs, after a safety backup.

Debug date changes do not load festival data for the new day, so a festival
day is never set directly: a fixture goes to the day *before* and the
scenario (or ``tools/make_fixture.py --sleep``) then really sleeps one night
with ``test_sleep_host``.

Fixture name grammar (also used in scenario files)::

    current                                  use the world as it is
    date_<season>_<day>[_y<year>][_t<HHMM>]  set this date (and time)
    day_before_<festival key>[_t<HHMM>]      day before a catalog festival
"""

from __future__ import annotations

import re
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Callable, Dict, List, Optional, Tuple

from . import festivals
from .gamedate import SEASONS, GameDate
from .ipc import parse_iso

_NAME_RE = re.compile(
    r"^(?:(?P<current>current)"
    r"|date_(?P<season>spring|summer|fall|winter)_(?P<day>\d{1,2})(?:_y(?P<year>\d{1,3}))?(?:_t(?P<time1>\d{3,4}))?"
    r"|day_before_(?P<fest>[a-z0-9]+?)(?:_t(?P<time2>\d{3,4}))?)$"
)

# States from which it is safe to change the date.
SAFE_START_STATES = ("ACTIVE", "IDLE_PAUSED")


class FixtureError(ValueError):
    pass


def valid_game_time(value: int) -> bool:
    return 600 <= value <= 2600 and value % 100 < 60 and value % 10 == 0


@dataclass
class FixturePlan:
    name: str
    season: Optional[str] = None
    day: Optional[int] = None
    year: Optional[int] = None  # None = keep the current year
    time: Optional[int] = None
    festival: Optional[festivals.Festival] = None
    notes: List[str] = field(default_factory=list)

    @property
    def is_current(self) -> bool:
        return self.season is None

    @property
    def changes_world(self) -> bool:
        return not self.is_current or self.time is not None

    def target_date(self, current_year: int) -> Optional[GameDate]:
        if self.is_current:
            return None
        return GameDate.of(self.season, self.day, self.year or current_year)

    def next_day(self, current_year: int) -> Optional[GameDate]:
        d = self.target_date(current_year)
        return None if d is None else d.plus_days(1)

    def console_steps(self) -> List[Tuple[str, List[str]]]:
        steps: List[Tuple[str, List[str]]] = []
        if self.year is not None:
            steps.append(("world_setyear", [str(self.year)]))
        if self.season is not None:
            steps.append(("world_setseason", [self.season]))
            steps.append(("world_setday", [str(self.day)]))
        if self.time is not None:
            steps.append(("world_settime", [str(self.time)]))
        return steps

    def describe_zh(self) -> str:
        if self.is_current:
            return "不改日期，直接用当前存档的状态"
        y = f"第 {self.year} 年" if self.year else "当前年份"
        s = f"{y} {self.season} {self.day} 日"
        if self.time is not None:
            s += f" {self.time:04d}"
        if self.festival:
            s += f"（{self.festival.name_zh}前一天，睡一晚就到节日当天）"
        return s

    def to_dict(self) -> Dict[str, Any]:
        return {"name": self.name, "season": self.season, "day": self.day, "year": self.year,
                "time": self.time, "festival": self.festival.key if self.festival else None,
                "consoleSteps": [{"name": n, "args": a} for n, a in self.console_steps()]}


def parse_fixture_name(name: str) -> FixturePlan:
    if not isinstance(name, str):
        raise FixtureError("fixture name must be a string")
    m = _NAME_RE.match(name)
    if not m:
        raise FixtureError(f"bad fixture name {name!r} (use current, date_<season>_<day>[_y<year>][_t<HHMM>] "
                           "or day_before_<festival>[_t<HHMM>])")
    if m.group("current"):
        return FixturePlan(name)
    t = m.group("time1") or m.group("time2")
    time_value = int(t) if t else None
    if time_value is not None and not valid_game_time(time_value):
        raise FixtureError(f"{name}: time must be 0600..2600 in steps of 10 minutes")
    if m.group("fest"):
        try:
            fest = festivals.get(m.group("fest"))
        except KeyError as exc:
            raise FixtureError(str(exc)) from None
        before = fest.day_before(1)
        plan = FixturePlan(name, before.season, before.day, None, time_value, fest)
        if fest.confidence != "high":
            plan.notes.append(f"{fest.name_zh} 的日期没有在游戏数据里核对过")
        return plan
    day = int(m.group("day"))
    if not 1 <= day <= 28:
        raise FixtureError(f"{name}: day must be 1..28")
    year = int(m.group("year")) if m.group("year") else None
    if year is not None and year < 1:
        raise FixtureError(f"{name}: year must be >= 1")
    plan = FixturePlan(name, m.group("season"), day, year, time_value)
    for f in festivals.festival_on(GameDate.of(plan.season, day, year or 1)):
        plan.notes.append(f"{plan.season} {day} 是{f.name_zh}；用 debug 命令直接设到节日当天不会加载节日数据，"
                          f"测节日请用 day_before_{f.key}")
    return plan


def known_fixture_names() -> List[str]:
    """Fixture names worth listing (the grammar accepts more)."""
    names = ["current"]
    names += [f"day_before_{f.key}" for f in festivals.FESTIVALS]
    names += [f"date_{s}_28" for s in SEASONS]
    return names


# ---------------------------------------------------------------------------
# safety checks shared by tools/make_fixture.py and the runner


def testmode_flag(state: Optional[Dict[str, Any]]) -> Optional[bool]:
    """TestMode as reported by the state file, None when the file does not say.

    HostGuard writes a top-level ``testMode`` boolean (config.json ``TestMode``)
    in every state file (docs/hostguard/architecture.md, "状态文件" under
    "实现与约定的差异"). None means the field is missing or not a boolean, for
    example a state file from an older HostGuard; then --assume-testmode decides."""
    if not isinstance(state, dict):
        return None
    value = state.get("testMode")
    return value if isinstance(value, bool) else None


def testmode_allowed(state: Optional[Dict[str, Any]], assume_testmode: bool) -> Tuple[bool, str]:
    flag = testmode_flag(state)
    if flag is True:
        return True, "状态文件显示 TestMode=true"
    if flag is False:
        return False, "状态文件显示 TestMode=false，HostGuard 会拒绝测试命令"
    if assume_testmode:
        return True, "状态文件没写 TestMode，按 --assume-testmode 继续（HostGuard 没开 TestMode 时会拒绝命令）"
    return False, "状态文件没写 TestMode；确认 config.json 里 TestMode=true 后加 --assume-testmode"


def heartbeat_age(state: Optional[Dict[str, Any]], now: Optional[datetime] = None) -> Optional[float]:
    if not isinstance(state, dict):
        return None
    ts = parse_iso(state.get("wallClockUtc"))
    if ts is None:
        return None
    now = now or datetime.now(timezone.utc)
    return (now - ts).total_seconds()


def preflight_problems(state: Optional[Dict[str, Any]], max_age: float,
                       now: Optional[datetime] = None) -> List[str]:
    """Reasons why the world must not be changed right now (empty = OK)."""
    if not isinstance(state, dict):
        return ["读不到 HostGuard 状态文件"]
    problems = []
    age = heartbeat_age(state, now)
    if age is None:
        problems.append("状态文件里没有可用的 wallClockUtc")
    elif age > max_age:
        problems.append(f"状态文件 {age:.0f} 秒没更新（HostGuard 可能没在运行）")
    if state.get("state") not in SAFE_START_STATES:
        problems.append(f"房主状态是 {state.get('state')}，只有 {'/'.join(SAFE_START_STATES)} 时才改日期")
    if GameDate.from_state(state.get("date")) is None:
        problems.append("状态文件里没有游戏日期（存档没加载？）")
    if state.get("safeMode"):
        problems.append("HostGuard 处在安全模式")
    if state.get("recovery"):
        problems.append("HostGuard 正在恢复")
    snap = state.get("snapshot") if isinstance(state.get("snapshot"), dict) else {}
    if not snap.get("saveName"):
        problems.append("状态文件里没有 saveName，没法先备份")
    return problems


def wait_save_stable(transport, save_dir: str, timeout: float, clock: Callable[[], float] = time.monotonic,
                     sleep: Callable[[float], None] = time.sleep) -> bool:
    """Contract rule for backups: two checks 1 s apart with the same size and mtime."""
    end = clock() + timeout
    last = transport.dir_stats(save_dir)
    while clock() < end:
        sleep(1.0)
        cur = transport.dir_stats(save_dir)
        if cur is not None and cur == last:
            return True
        last = cur
    return False


def safety_backup(transport, cfg, state: Dict[str, Any], label: str = "pre-e2e",
                  clock: Callable[[], float] = time.monotonic,
                  sleep: Callable[[float], None] = time.sleep,
                  now: Optional[datetime] = None) -> str:
    """Back up the running save before anything changes it. Raises on failure."""
    from .transport import TransportError  # local import keeps this module light

    snap = state.get("snapshot") if isinstance(state.get("snapshot"), dict) else {}
    save = snap.get("saveName")
    if not isinstance(save, str) or not save or "/" in save:
        raise TransportError("no usable saveName in the state file")
    saves_dir = cfg.path("saves_dir")
    backups_dir = cfg.path("backups_dir")
    if not saves_dir or not backups_dir:
        raise TransportError("saves_dir/backups_dir not configured")
    if not wait_save_stable(transport, saves_dir.rstrip("/") + "/" + save, cfg.backup_stable_timeout, clock, sleep):
        raise TransportError("save folder kept changing; backup not taken")
    stamp = (now or datetime.now(timezone.utc)).strftime("%Y%m%d-%H%M%S")
    from .config import E2E_BACKUP_SUBDIR
    dest_dir = backups_dir.rstrip("/") + "/" + E2E_BACKUP_SUBDIR
    return transport.backup_save(saves_dir, save, dest_dir, f"{save}-{stamp}-{label}.tar.gz")
