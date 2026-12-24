"""Run scenarios against a live server through the file IPC (and docker exec).

Nothing here starts, stops or rebuilds containers. A scenario can only:

- send whitelisted HostGuard commands (``run/commands/``),
- read the state file, ``events.jsonl`` and the SMAPI log,
- with the docker transport: read ``/proc/net/udp{,6}``, call the Supervisor's
  local REST API from inside the container, and ``pkill`` the game for the
  crash scenarios (``destructive`` marker, needs ``--allow-destructive``),
- drive an optional external test client (``E2E_BOT_CMD``) for T2.

Before the first scenario that changes the world the runner takes one safety
backup of the running save (``backups/e2e/``) and refuses to go on if that
fails.
"""

from __future__ import annotations

import json
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any, Callable, Dict, List, Optional, Sequence, Set, Tuple

from .bot import BotDriver
from .fixtures import (FixtureError, parse_fixture_name, preflight_problems, heartbeat_age, safety_backup,
                       testmode_allowed)
from .gamedate import GameDate
from .ipc import CommandError, EventReader, HostGuardClient, LogWatcher, utc_now_iso
from .judge import (ActionRecord, Check, Observation, Sample, Verdict, collect_fingerprints, detail_matches,
                    event_matches, judge, signature)
from .netproc import find_port, read_udp_sockets
from .scenarios import PRECONDITIONS, Scenario, parse_console
from .transport import TransportError, Unsupported

NORMAL_STATES = ("ACTIVE", "IDLE_PAUSED")

PASSED, FAILED, SKIPPED, ERROR = "PASSED", "FAILED", "SKIPPED", "ERROR"


class WaitTimeout(RuntimeError):
    pass


class ScenarioTimeout(RuntimeError):
    pass


class ActionFailed(RuntimeError):
    pass


@dataclass
class RunOptions:
    assume_testmode: bool = False
    assume: Set[str] = field(default_factory=set)
    allow_destructive: bool = False
    allow_players_online: bool = False


@dataclass
class ScenarioResult:
    id: str
    title: str
    category: str
    tier: str
    status: str
    reason: str = ""
    skip_code: str = ""
    seconds: float = 0.0
    confidence: str = "high"
    fixture: str = "current"
    verdict: Optional[Verdict] = None
    actions: List[ActionRecord] = field(default_factory=list)
    start_date: Optional[str] = None
    end_date: Optional[str] = None
    versions: Optional[Dict[str, Any]] = None
    artifacts: Dict[str, str] = field(default_factory=dict)  # file name -> text

    def to_dict(self) -> Dict[str, Any]:
        return {"id": self.id, "title": self.title, "category": self.category, "tier": self.tier,
                "status": self.status, "reason": self.reason, "skipCode": self.skip_code,
                "seconds": round(self.seconds, 1), "confidence": self.confidence, "fixture": self.fixture,
                "verdict": self.verdict.to_dict() if self.verdict else None,
                "actions": [a.to_dict() for a in self.actions], "startDate": self.start_date,
                "endDate": self.end_date, "versions": self.versions, "artifacts": sorted(self.artifacts)}


class Session:
    """Observation of one scenario: state samples, new events, SMAPI log."""

    def __init__(self, cfg, transport, clock: Callable[[], float] = time.monotonic,
                 sleep: Callable[[float], None] = time.sleep):
        self.cfg = cfg
        self.t = transport
        self.clock = clock
        self._sleep = sleep
        self.client = HostGuardClient(transport, cfg.path("run_dir"), cfg.path("hg_data_dir"),
                                      command_timeout=cfg.command_timeout, min_interval=cfg.command_min_interval,
                                      poll_interval=min(0.5, cfg.poll_interval), clock=clock, sleep=self.idle)
        self.events = EventReader(transport, cfg.path("hg_data_dir") or "")
        self.log = LogWatcher(transport, cfg.path("smapi_log"))
        self.obs = Observation()
        self.cursor = None
        self.t0 = clock()
        self._last_poll = None
        self.deadline: Optional[float] = None

    def begin(self) -> Optional[Dict[str, Any]]:
        self.t0 = self.clock()
        self.obs = Observation()
        try:
            self.cursor = self.events.mark()
        except TransportError:
            self.cursor = None
        self.log.start()
        return self.poll(force=True)

    def poll(self, force: bool = False) -> Optional[Dict[str, Any]]:
        now = self.clock()
        if not force and self._last_poll is not None and now - self._last_poll < self.cfg.poll_interval * 0.5:
            return self.obs.last_state()
        self._last_poll = now
        state, err = None, None
        try:
            state = self.client.read_state()
            if state is None:
                err = "state file missing or unreadable"
        except TransportError as exc:
            err = str(exc)
        self.obs.samples.append(Sample(now - self.t0, state, err))
        try:
            if self.cursor is None:
                self.cursor = self.events.mark()
            else:
                self.obs.events.extend(self.events.read_new(self.cursor))
        except TransportError:
            pass
        return state

    def idle(self, seconds: float) -> None:
        self.poll()
        self._sleep(seconds)

    def remaining(self) -> float:
        if self.deadline is None:
            return float("inf")
        return self.deadline - self.clock()

    def wait_for(self, pred: Callable[[Optional[Dict[str, Any]]], bool], timeout: float, what: str):
        rem = self.remaining()
        limit_by_scenario = rem < timeout
        end = self.clock() + min(timeout, max(0.0, rem))
        while True:
            st = self.poll(force=True)
            if st is not None and pred(st):
                return st
            if self.clock() >= end:
                if limit_by_scenario:
                    raise ScenarioTimeout(f"场景总时间用完，还在等：{what}")
                raise WaitTimeout(f"等了 {timeout:.0f} 秒还没等到：{what}")
            self._sleep(self.cfg.poll_interval)

    def sleep_for(self, seconds: float) -> None:
        end = self.clock() + seconds
        while self.clock() < end:
            if self.remaining() <= 0:
                raise ScenarioTimeout("场景总时间用完")
            self.poll()
            self._sleep(min(self.cfg.poll_interval, max(0.0, end - self.clock())))

    def finish(self, settle: float) -> None:
        try:
            if settle > 0:
                end = self.clock() + settle
                while self.clock() < end:
                    self.poll(force=True)
                    self._sleep(self.cfg.poll_interval)
            else:
                self.poll(force=True)
        finally:
            self.log.checkpoint()
            self.obs.log_text = self.log.text()
            self.obs.end_utc = utc_now_iso()


def _date(st: Optional[Dict[str, Any]]) -> Optional[GameDate]:
    return GameDate.from_state(st.get("date")) if isinstance(st, dict) else None


def _send_ok(session: Session, cmd_type: str, args: Optional[Dict[str, Any]] = None) -> Any:
    res = session.client.send(cmd_type, args)
    if not res.accepted:
        raise ActionFailed(f"HostGuard 拒绝了 {cmd_type}：{res.error}")
    return res.result


class ActionExecutor:
    def __init__(self, runner: "Runner", session: Session, scenario: Scenario):
        self.r = runner
        self.s = session
        self.sc = scenario

    def run(self, index: int, a: Dict[str, Any]) -> ActionRecord:
        name = a["action"]
        start = self.s.clock()
        self._event_mark = len(self.s.obs.events)
        try:
            detail = getattr(self, "do_" + name)(a)
            ok = True
        except (ActionFailed, WaitTimeout, CommandError, Unsupported, TransportError) as exc:
            ok, detail = False, str(exc)
        return ActionRecord(index, name, ok, detail or "ok", self.s.clock() - start)

    # -- actions ----------------------------------------------------------
    def do_advance_day(self, a):
        nights = a.get("nights", 1)
        timeout = a.get("timeout_seconds", 300)
        lines = []
        for _ in range(nights):
            d0 = _date(self.s.poll(force=True))
            if d0 is None:
                raise ActionFailed("状态文件里没有日期")
            _send_ok(self.s, "test_sleep_host")
            st = self.s.wait_for(
                lambda st: (_date(st) or d0).ordinal > d0.ordinal
                and st.get("state") in ("ACTIVE", "IDLE_PAUSED"),
                timeout,
                f"从 {d0} 进入下一天",
            )
            lines.append(f"{d0} -> {_date(st)}")
        return "; ".join(lines)

    def do_wait_state(self, a):
        states = a["states"]
        st = self.s.wait_for(lambda st: st.get("state") in states, a.get("timeout_seconds", 120),
                             "状态变成 " + "/".join(states))
        return f"state {st.get('state')}"

    def do_wait_event(self, a):
        matcher = {"type": a["type"], "detail": a.get("detail") or {}}
        first = 0 if a.get("since", "action") == "scenario" else self._event_mark

        def seen(_st):
            return any(event_matches(ev, matcher) for ev in self.s.obs.events[first:])
        self.s.wait_for(seen, a.get("timeout_seconds", 120), f"事件 {a['type']}")
        return f"event {a['type']} seen"

    def do_wait_online(self, a):
        n = a["count"]

        def ok(st):
            players = st.get("onlinePlayers")
            return st.get("onlineCount") == n and (not isinstance(players, list) or len(players) == n)
        self.s.wait_for(ok, a.get("timeout_seconds", 60), f"在线人数变成 {n}")
        return f"online {n}"

    def do_wait_restart(self, a):
        pid0 = self.s.obs.start_pid
        if pid0 is None:
            raise ActionFailed("场景开始时没读到游戏进程号")
        st = self.s.wait_for(lambda st: st.get("pid") not in (None, pid0) and st.get("state") in NORMAL_STATES,
                             a.get("timeout_seconds", 600), "游戏重启后回到 ACTIVE/IDLE_PAUSED")
        return f"pid {pid0} -> {st.get('pid')}"

    def do_sleep(self, a):
        self.s.sleep_for(float(a["seconds"]))
        return f"slept {a['seconds']}s"

    def do_console(self, a):
        res = self.s.client.console(a["name"], *a.get("args", []))
        if not res.accepted:
            raise ActionFailed(f"test_console {a['name']} 被拒绝：{res.error}")
        return f"{a['name']} {' '.join(a.get('args', []))}".strip()

    def do_hostguard_command(self, a):
        res = self.s.client.send(a["type"], a.get("args") or {})
        if "expect_error" in a:
            if res.accepted or res.error != a["expect_error"]:
                raise ActionFailed(f"{a['type']}: 期望 error={a['expect_error']}，实际 accepted={res.accepted} "
                                   f"error={res.error}")
            return f"{a['type']} rejected as expected ({res.error})"
        want = a.get("expect_accepted", True)
        if res.accepted != want:
            raise ActionFailed(f"{a['type']}: accepted={res.accepted} error={res.error}（期望 accepted={want}）")
        return f"{a['type']} accepted={res.accepted}"

    def do_kill_game(self, a):
        self.s.t.kill_game(self.r.cfg.kill_pattern, a.get("signal", "KILL"))
        return f"sent SIG{a.get('signal', 'KILL')}"

    def do_check_udp_listen(self, a):
        port = a.get("port", 24642)
        socks = read_udp_sockets(self.s.t)
        if socks is None:
            raise ActionFailed("读不到 /proc/net/udp 和 /proc/net/udp6")
        hits = find_port(socks, port)
        if not hits:
            raise ActionFailed(f"UDP {port} 没有在监听（udp 和 udp6 都查过）")
        return ", ".join(f"{h.family} port {port} rx_queue={h.rx_queue_bytes} bytes" for h in hits)

    def do_check_backup(self, a):
        kind = a.get("kind", "daily")
        saved = [ev for ev in self.s.obs.events if ev.get("type") == "saved"]
        if not saved:
            raise ActionFailed("这个场景里没看到 saved 事件")
        d = saved[-1].get("detail") or {}
        save, season, day, year = d.get("saveName"), d.get("season"), d.get("day"), d.get("year")
        if not all(x is not None for x in (save, season, day, year)):
            raise ActionFailed(f"saved 事件缺字段：{d}")
        if kind == "season-end" and not d.get("isSeasonEnd"):
            raise ActionFailed(f"saved 事件不是季末（{season} {day}）")
        directory = (self.r.cfg.path("backups_dir") or "").rstrip("/") + "/hostguard/" + kind
        prefix, suffix = f"{save}-", f"-{season}{day}y{year}.tar.gz"
        found: List[str] = []

        def has_file(_st):
            names = self.s.t.list_dir(directory) or []
            found[:] = [n for n in names if n.startswith(prefix) and n.endswith(suffix)]
            return bool(found)
        self.s.wait_for(has_file, a.get("timeout_seconds", 120), f"{directory} 里出现 {prefix}…{suffix}")
        return f"backup {kind}/{found[-1]}"

    def do_supervisor_status(self, a):
        want = a.get("expect") or {}
        seen: Dict[str, Any] = {}

        def ok(_st):
            status, body = self.s.t.supervisor_api("GET", "/api/status", self.r.cfg.supervisor_api_port)
            sup = body.get("supervisor") if isinstance(body, dict) else None
            seen["status"], seen["sup"] = status, sup
            return status == 200 and isinstance(sup, dict) and detail_matches(sup, want)
        try:
            self.s.wait_for(ok, a.get("timeout_seconds", 30), f"Supervisor 状态符合 {want}")
        except WaitTimeout as exc:
            sup = seen.get("sup") or {}
            short = {k: sup.get(k) for k in ("state", "halted", "haltedReason")} if isinstance(sup, dict) else sup
            raise ActionFailed(f"{exc}（HTTP {seen.get('status')}，supervisor={short}）")
        return f"supervisor matches {want}"

    def do_supervisor_clear_halt(self, a):
        status, _body = self.s.t.supervisor_api("POST", "/api/halt/clear", self.r.cfg.supervisor_api_port, {})
        if status != 200:
            raise ActionFailed(f"POST /api/halt/clear 返回 HTTP {status}")
        return "halt cleared"

    def do_bot(self, a):
        ok, detail = self.r.bot.run(a["do"], a.get("args") or {}, a.get("timeout_seconds", 120))
        if not ok:
            raise ActionFailed(detail)
        return detail


class Runner:
    def __init__(self, cfg, transport, options: Optional[RunOptions] = None, bot: Optional[BotDriver] = None,
                 clock: Callable[[], float] = time.monotonic, sleep: Callable[[float], None] = time.sleep,
                 now: Callable[[], datetime] = lambda: datetime.now(timezone.utc),
                 log: Callable[[str], None] = print):
        self.cfg = cfg
        self.t = transport
        self.opt = options or RunOptions()
        self.bot = bot or BotDriver(cfg.bot_cmd)
        self.clock = clock
        self.sleep = sleep
        self.now = now
        self.log = log
        self.backup_path: Optional[str] = None
        self.backup_error: Optional[str] = None

    # -- gating -----------------------------------------------------------
    def skip_for(self, sc: Scenario, state: Optional[Dict[str, Any]]) -> Optional[Tuple[str, str]]:
        if sc.skip_reason:
            return "SKIPPED_MARKED", sc.skip_reason
        needs = sc.requirements
        if "bot" in needs and not self.bot.available:
            return "SKIPPED_NO_BOT", "T2 场景需要测试客户端（E2E_BOT_CMD），没有配置"
        if "destructive" in needs and not self.opt.allow_destructive:
            return "SKIPPED_DESTRUCTIVE", "会重启或杀游戏进程，需要 --allow-destructive"
        if "docker" in needs and self.cfg.transport != "docker":
            return "SKIPPED_TRANSPORT", "需要 docker 传输方式（docker exec）"
        missing = [p for p in sc.preconditions if p not in self.opt.assume]
        if missing:
            return "SKIPPED_PRECONDITION", "前提条件没确认：" + "；".join(
                f"{p}（{PRECONDITIONS[p]}）" for p in missing) + "。确认后用 --assume 名字"
        if "testmode" in needs:
            ok, why = testmode_allowed(state, self.opt.assume_testmode)
            if not ok:
                return "SKIPPED_TESTMODE", why
        if sc.tier == "T1" and not self.opt.allow_players_online and isinstance(state, dict) \
                and isinstance(state.get("onlineCount"), int) and state["onlineCount"] > 0:
            return "SKIPPED_PLAYERS_ONLINE", f"有 {state['onlineCount']} 个玩家在线，T1 场景只在没人时跑"
        return None

    def ensure_backup(self, state: Dict[str, Any]) -> Optional[str]:
        """One safety backup per run before the world is changed. Returns an error text or None."""
        if self.backup_path:
            return None
        if self.backup_error:
            return self.backup_error
        try:
            self.backup_path = safety_backup(self.t, self.cfg, state, clock=self.clock, sleep=self.sleep,
                                             now=self.now())
            self.log(f"[e2e] 安全备份：{self.backup_path}")
            return None
        except (TransportError, ValueError, OSError) as exc:
            self.backup_error = f"安全备份失败，不改存档：{exc}"
            return self.backup_error

    # -- one scenario -----------------------------------------------------
    def run_scenario(self, sc: Scenario) -> ScenarioResult:
        res = ScenarioResult(sc.id, sc.title, sc.category, sc.tier, SKIPPED, confidence=sc.confidence,
                             fixture=sc.fixture)
        session = Session(self.cfg, self.t, self.clock, self.sleep)
        started = self.clock()
        state = session.begin()
        if isinstance(state, dict):
            res.versions = state.get("versions")
        skip = self.skip_for(sc, state)
        if skip:
            res.skip_code, res.reason = skip
            return res
        try:
            plan = parse_fixture_name(sc.fixture)
        except FixtureError as exc:
            res.status, res.reason = ERROR, str(exc)
            return res
        changes_world = bool({"testmode", "writes_save", "destructive"} & set(sc.requirements))
        if changes_world:
            problems = preflight_problems(state, self.cfg.heartbeat_max_age, self.now())
            if problems:
                res.status, res.reason = ERROR, "服务器现在不适合跑这个场景：" + "；".join(problems)
                return res
            err = self.ensure_backup(state)
            if err:
                res.status, res.reason = ERROR, err
                return res
        else:
            age = heartbeat_age(state, self.now())
            if age is None or age > self.cfg.heartbeat_max_age:
                res.status, res.reason = ERROR, "读不到新鲜的 HostGuard 状态文件（HostGuard 没在运行？）"
                return res

        # The scenario's own time limit starts after the safety backup.
        session.deadline = self.clock() + sc.timeout_seconds
        timed_out: Optional[str] = None
        try:
            self._apply_fixture(session, plan, state)
            for line in sc.setup:
                name, args = parse_console(line)
                r = session.client.console(name, *args)
                if not r.accepted:
                    raise ActionFailed(f"setup {line!r} 被拒绝：{r.error}")
            st = session.poll(force=True)
            session.obs.start_date = _date(st)
            session.obs.start_pid = st.get("pid") if isinstance(st, dict) else None
            res.start_date = str(session.obs.start_date) if session.obs.start_date else None
            ex = ActionExecutor(self, session, sc)
            for i, a in enumerate(sc.actions):
                if session.remaining() <= 0:
                    raise ScenarioTimeout("场景总时间用完")
                rec = ex.run(i, a)
                session.obs.actions.append(rec)
                if not rec.passed:
                    break
        except ScenarioTimeout as exc:
            timed_out = str(exc)
        except (ActionFailed, WaitTimeout, CommandError, TransportError, ValueError) as exc:
            session.obs.actions.append(ActionRecord(-1, "fixture/setup", False, str(exc)))
        finally:
            session.finish(self.cfg.settle_seconds if not timed_out else 0)

        verdict = judge(sc.expect, session.obs)
        extra: List[Check] = []
        if timed_out:
            extra.append(Check("timeout", False, f"{timed_out}（上限 {sc.timeout_seconds} 秒）"))
        last = session.obs.last_state()
        age = heartbeat_age(last, self.now())
        extra.append(Check("heartbeat_fresh", age is not None and age <= self.cfg.heartbeat_max_age,
                           f"最后一次状态是 {age:.0f} 秒前写的" if age is not None else "没有状态"))
        if extra:
            verdict.checks.extend(extra)
            if any(not c.passed for c in extra) and verdict.passed:
                verdict.passed = False
                verdict.signature = signature(verdict.failed_checks(), session.obs,
                                              collect_fingerprints(session.obs))
        res.verdict = verdict
        res.actions = list(session.obs.actions)
        end = session.obs.last_date()
        res.end_date = str(end) if end else None
        res.status = PASSED if verdict.passed else FAILED
        if not verdict.passed:
            res.reason = "；".join(f"{c.name}: {c.detail}" for c in verdict.failed_checks())[:600]
            self._collect_failure(session, res)
        res.seconds = self.clock() - started
        return res

    def _apply_fixture(self, session: Session, plan, state: Dict[str, Any]) -> None:
        steps = plan.console_steps()
        if not steps:
            return
        cur = _date(state)
        year = cur.year if cur else 1
        for name, args in steps:
            r = session.client.console(name, *args)
            if not r.accepted:
                raise ActionFailed(f"夹具 {plan.name}: {name} 被拒绝：{r.error}")
        target = plan.target_date(year)
        if target is not None:
            session.wait_for(lambda st: _date(st) == target, 30, f"日期变成 {target}")

    def _collect_failure(self, session: Session, res: ScenarioResult) -> None:
        last = session.obs.last_state()
        if last is not None:
            res.artifacts["state.json"] = json.dumps(last, ensure_ascii=False, indent=2)
        if session.obs.events:
            res.artifacts["events.jsonl"] = "".join(json.dumps(e, ensure_ascii=False) + "\n"
                                                    for e in session.obs.events)
        try:
            tail = self.t.tail_lines(self.cfg.path("smapi_log") or "", 500) if self.cfg.path("smapi_log") else None
        except TransportError:
            tail = None
        if tail:
            res.artifacts["smapi-tail.txt"] = tail
        try:  # ask HostGuard for a full snapshot in its own logs folder
            r = session.client.send("dump_snapshot", {}, retries_on_rate_limit=0)
            res.artifacts["dump_snapshot.txt"] = json.dumps(r.raw, ensure_ascii=False, indent=2)
        except (CommandError, TransportError):
            pass

    # -- many scenarios ---------------------------------------------------
    def run(self, scenarios: Sequence[Scenario]) -> List[ScenarioResult]:
        results = []
        for sc in scenarios:
            self.log(f"[e2e] {sc.id}：{sc.title}")
            r = self.run_scenario(sc)
            self.log(f"[e2e]   -> {r.status} {r.reason[:200]}")
            results.append(r)
            if r.status in (FAILED, ERROR) and r.skip_code == "":
                self._wait_normal()
        return results

    def _wait_normal(self, timeout: float = 120.0) -> None:
        """Give the server a chance to settle before the next scenario."""
        s = Session(self.cfg, self.t, self.clock, self.sleep)
        s.begin()
        try:
            s.wait_for(lambda st: st.get("state") in NORMAL_STATES, timeout, "回到 ACTIVE/IDLE_PAUSED")
        except (WaitTimeout, ScenarioTimeout):
            self.log("[e2e]   服务器没回到正常状态，后面的场景可能会受影响")
