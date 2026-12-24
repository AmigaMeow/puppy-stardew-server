#!/usr/bin/env python3
"""Bring a running TestMode server to a fixture's start date (spec 6.3).

    python3 tools/make_fixture.py --list
    python3 tools/make_fixture.py day_before_spring13 --dry-run
    python3 tools/make_fixture.py day_before_spring13 --assume-testmode --sleep --meta-out /tmp/meta.json

What it does, in this order, and it stops at the first problem:

1. reads the HostGuard state file (file IPC, through ``docker exec`` by default);
2. refuses unless the state file says ``testMode: true`` or ``--assume-testmode``
   is given (the contract's state file has no TestMode field yet);
3. refuses unless the host is ACTIVE/IDLE_PAUSED, the heartbeat is fresh, there
   is a save loaded, no recovery or safe mode is running and nobody is online;
4. ALWAYS takes a backup of the running save first (``backups/e2e/``), and
   stops if the backup fails;
5. sends the whitelisted ``test_console`` commands (world_setyear,
   world_setseason, world_setday, world_settime) and waits for the date;
6. with ``--sleep``: sends ``test_sleep_host`` and waits for the next day. This
   is how festival days are reached: a debug date change does not load the
   festival data for that day, so the fixture goes to the day before and then
   really sleeps one night;
7. prints a meta record (game/SMAPI/HostGuard versions, dates, backup path,
   command line) and writes it to ``--meta-out`` if given.

It never ships or exports game saves (they are game files and personal data).
Exit code: 0 done, 1 done but a check failed, 2 usage error or server not
reachable, 3 refused (TestMode, server state, players online, backup failed).
"""

from __future__ import annotations

import argparse
import json
import shlex
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tests" / "e2e"))

from e2elib import BENCH_VERSION  # noqa: E402
from e2elib.config import load_config  # noqa: E402
from e2elib.fixtures import (FixtureError, known_fixture_names, parse_fixture_name,  # noqa: E402
                             preflight_problems, safety_backup, testmode_allowed)
from e2elib.gamedate import GameDate  # noqa: E402
from e2elib.ipc import CommandError, HostGuardClient, utc_now_iso  # noqa: E402
from e2elib.transport import TransportError, make_transport  # noqa: E402

EXIT_OK, EXIT_CHECK_FAILED, EXIT_USAGE, EXIT_REFUSED = 0, 1, 2, 3


class Refused(RuntimeError):
    pass


def build_parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(description="给 e2e 测试准备夹具：先备份，再用 TestMode 命令改日期")
    ap.add_argument("fixture", nargs="?", help="夹具名，比如 day_before_spring13、date_fall_28、date_winter_28_y2_t1800")
    ap.add_argument("--list", action="store_true", help="列出常用夹具名后退出")
    ap.add_argument("--dry-run", action="store_true", help="只打印要做的步骤，不连服务器")
    ap.add_argument("--sleep", action="store_true", help="改完日期后让房主真睡一晚（节日夹具要用这个才能进入节日当天）")
    ap.add_argument("--assume-testmode", action="store_true",
                    help="状态文件不写 TestMode 时，确认 HostGuard 的 config.json 里 TestMode=true")
    ap.add_argument("--allow-players-online", action="store_true", help="有玩家在线也改日期（不建议）")
    ap.add_argument("--meta-out", type=Path, help="把夹具记录（meta.json）写到这个文件")
    ap.add_argument("--transport", choices=["docker", "local"], help="默认 docker（E2E_TRANSPORT）")
    ap.add_argument("--container", help="容器名（默认 puppy-stardew，E2E_CONTAINER）")
    ap.add_argument("--timeout", type=float, default=300.0, help="等日期变化的秒数（默认 300）")
    return ap


def _date(st: Optional[Dict[str, Any]]) -> Optional[GameDate]:
    return GameDate.from_state(st.get("date")) if isinstance(st, dict) else None


def _wait(client: HostGuardClient, pred: Callable[[Dict[str, Any]], bool], timeout: float, what: str,
          clock: Callable[[], float], sleep: Callable[[float], None], interval: float) -> Dict[str, Any]:
    end = clock() + timeout
    while True:
        st = client.read_state()
        if st is not None and pred(st):
            return st
        if clock() >= end:
            raise CommandError(f"等了 {timeout:.0f} 秒还没等到：{what}")
        sleep(interval)


def plan_lines(plan, sleep_night: bool) -> List[str]:
    lines = ["1. 读 HostGuard 状态文件，确认 TestMode、房主状态、没人在线",
             "2. 备份当前存档到 backups/e2e/（失败就停）"]
    n = 3
    for name, args in plan.console_steps():
        lines.append(f"{n}. test_console {name} {' '.join(args)}")
        n += 1
    if sleep_night:
        lines.append(f"{n}. test_sleep_host，等进入下一天")
    elif plan.festival is not None:
        lines.append(f"（没加 --sleep：停在{plan.festival.name_zh}前一天。要进节日当天，加 --sleep 或在场景里用 advance_day）")
    return lines


def make_fixture(plan, client: HostGuardClient, transport, cfg, *, assume_testmode: bool, sleep_night: bool,
                 allow_players_online: bool, timeout: float, out: Callable[[str], None] = print,
                 clock: Callable[[], float] = time.monotonic, sleep: Callable[[float], None] = time.sleep,
                 now: Callable[[], datetime] = lambda: datetime.now(timezone.utc)) -> Dict[str, Any]:
    """Apply ``plan`` to the running server. Raises Refused before anything is changed."""
    state = client.read_state()
    if state is None:
        raise Refused("读不到 HostGuard 状态文件（HostGuard 没装、没启动，或者 Ipc.Enabled=false？）")
    ok, why = testmode_allowed(state, assume_testmode)
    out(f"[fixture] TestMode：{why}")
    if not ok:
        raise Refused("没确认 TestMode，不改存档")
    problems = preflight_problems(state, cfg.heartbeat_max_age, now())
    online = state.get("onlineCount")
    if isinstance(online, int) and online > 0 and not allow_players_online:
        problems.append(f"有 {online} 个玩家在线")
    if problems:
        raise Refused("服务器现在不适合改日期：" + "；".join(problems))

    # Backup first, always. Nothing below runs if this fails.
    try:
        backup = safety_backup(transport, cfg, state, label="pre-fixture", clock=clock, sleep=sleep, now=now())
    except (TransportError, ValueError, OSError) as exc:
        raise Refused(f"备份失败，不改存档：{exc}") from exc
    out(f"[fixture] 已备份：{backup}")

    before = _date(state)
    meta: Dict[str, Any] = {
        "fixture": plan.name, "description": plan.describe_zh(), "plan": plan.to_dict(), "notes": list(plan.notes),
        "benchVersion": BENCH_VERSION, "createdUtc": utc_now_iso(), "versions": state.get("versions"),
        "saveName": (state.get("snapshot") or {}).get("saveName"), "backup": backup,
        "dateBefore": before.to_dict() if before else None, "checks": [],
    }
    for name, args in plan.console_steps():
        res = client.console(name, *args)
        if not res.accepted:
            raise CommandError(f"test_console {name} 被拒绝：{res.error}")
        out(f"[fixture] {name} {' '.join(args)}")
    target = plan.target_date(before.year if before else 1)
    if target is not None:
        _wait(client, lambda st: _date(st) == target, min(timeout, 60.0), f"日期变成 {target}", clock, sleep,
              cfg.poll_interval)
        out(f"[fixture] 日期已是 {target}")
    final = client.read_state() or state
    if sleep_night:
        d0 = _date(final)
        res = client.send("test_sleep_host", {})
        if not res.accepted:
            raise CommandError(f"test_sleep_host 被拒绝：{res.error}")
        final = _wait(
            client,
            lambda st: (_date(st) or d0).ordinal > d0.ordinal
            and st.get("state") in ("ACTIVE", "IDLE_PAUSED"),
            timeout,
            f"从 {d0} 进入下一天",
            clock,
            sleep,
            cfg.poll_interval,
        )
        out(f"[fixture] 睡了一晚：{d0} -> {_date(final)}")
        if plan.festival is not None:
            snap = final.get("snapshot") if isinstance(final.get("snapshot"), dict) else {}
            want = plan.festival.date(_date(final).year)
            meta["checks"].append({"name": "festival_date", "passed": _date(final) == want,
                                   "detail": f"到了 {_date(final)}，节日目录写的是 {want}"})
            meta["checks"].append({"name": "isFestivalDay", "passed": snap.get("isFestivalDay") is True,
                                   "detail": f"snapshot.isFestivalDay={snap.get('isFestivalDay')}"})
            if plan.festival.festival_id:
                meta["checks"].append({"name": "festivalId",
                                       "passed": snap.get("festivalId") == plan.festival.festival_id,
                                       "detail": f"snapshot.festivalId={snap.get('festivalId')!r}，"
                                                 f"期望 {plan.festival.festival_id!r}"})
    after = _date(final)
    meta["dateAfter"] = after.to_dict() if after else None
    meta["timeAfter"] = (final.get("date") or {}).get("time") if isinstance(final.get("date"), dict) else None
    return meta


def main(argv=None, transport=None, out: Callable[[str], None] = print, clock=time.monotonic, sleep=time.sleep,
         now=lambda: datetime.now(timezone.utc), env=None) -> int:
    args = build_parser().parse_args(argv)
    if args.list:
        for name in known_fixture_names():
            out(f"{name:<28} {parse_fixture_name(name).describe_zh()}")
        return EXIT_OK
    if not args.fixture:
        out("要给一个夹具名（--list 看常用的）")
        return EXIT_USAGE
    try:
        plan = parse_fixture_name(args.fixture)
    except FixtureError as exc:
        out(f"夹具名不对：{exc}")
        return EXIT_USAGE
    out(f"[fixture] {plan.name}：{plan.describe_zh()}")
    for note in plan.notes:
        out(f"[fixture] 注意：{note}")
    if args.dry_run:
        for line in plan_lines(plan, args.sleep):
            out("  " + line)
        out("[fixture] 离线预览，没连服务器")
        return EXIT_OK

    cfg = load_config(env, transport=args.transport, container=args.container)
    transport = transport or make_transport(cfg)
    client = HostGuardClient(transport, cfg.path("run_dir"), cfg.path("hg_data_dir"),
                             command_timeout=cfg.command_timeout, min_interval=cfg.command_min_interval,
                             poll_interval=min(0.5, cfg.poll_interval), clock=clock, sleep=sleep)
    try:
        meta = make_fixture(plan, client, transport, cfg, assume_testmode=args.assume_testmode,
                            sleep_night=args.sleep, allow_players_online=args.allow_players_online,
                            timeout=args.timeout, out=out, clock=clock, sleep=sleep, now=now)
    except Refused as exc:
        out(f"[fixture] 拒绝：{exc}")
        return EXIT_REFUSED
    except TransportError as exc:
        out(f"[fixture] 连不上服务器：{exc}")
        return EXIT_USAGE
    except CommandError as exc:
        out(f"[fixture] 失败：{exc}（备份已做，可以用它恢复）")
        return EXIT_CHECK_FAILED
    meta["command"] = "python3 tools/make_fixture.py " + " ".join(shlex.quote(a) for a in (argv or sys.argv[1:]))
    text = json.dumps(meta, ensure_ascii=False, indent=2) + "\n"
    if args.meta_out:
        args.meta_out.parent.mkdir(parents=True, exist_ok=True)
        args.meta_out.write_text(text, encoding="utf-8")
        out(f"[fixture] 记录写到 {args.meta_out}")
    else:
        out(text.rstrip())
    failed = [c for c in meta["checks"] if not c["passed"]]
    for c in failed:
        out(f"[fixture] 核对没通过：{c['name']}：{c['detail']}")
    return EXIT_CHECK_FAILED if failed else EXIT_OK


if __name__ == "__main__":
    sys.exit(main())
