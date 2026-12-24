#!/usr/bin/env python3
"""e2e test bench runner.

Offline check (no server needed):

    python3 tests/e2e/run.py --dry-run

Real run against a running server with HostGuard (TestMode for most scenarios):

    python3 tests/e2e/run.py --smoke --assume-testmode
    python3 tests/e2e/run.py --id festival_day_spring13 --assume-testmode
    python3 tests/e2e/run.py --tier T1 --assume-testmode --allow-destructive --assume restart_budget

The runner talks to the server only through the HostGuard file IPC (state
file, command files, events.jsonl) and ``docker exec``. Reports go to
tests/e2e/reports/<timestamp>/ (report.json + summary.md).

Exit code: 0 = no failures/errors (skips allowed), 1 = failures or errors,
2 = bad scenarios or the server could not be reached.
"""

from __future__ import annotations

import argparse
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

from e2elib import BENCH_VERSION  # noqa: E402
from e2elib.config import load_config  # noqa: E402
from e2elib.fixtures import FixtureError, heartbeat_age, parse_fixture_name, testmode_allowed  # noqa: E402
from e2elib.ipc import HostGuardClient, utc_now_iso  # noqa: E402
from e2elib.report import new_report_dir, write_report  # noqa: E402
from e2elib.runner import ERROR, FAILED, RunOptions, Runner  # noqa: E402
from e2elib.scenarios import PRECONDITIONS, load_dir, select  # noqa: E402
from e2elib.transport import TransportError, make_transport  # noqa: E402


def build_parser() -> argparse.ArgumentParser:
    ap = argparse.ArgumentParser(description="星露谷服务器 e2e 测试台")
    ap.add_argument("--dry-run", action="store_true", help="只离线校验场景文件并打印计划，不连服务器")
    ap.add_argument("--list", action="store_true", help="列出选中的场景后退出")
    ap.add_argument("--scenarios-dir", type=Path, help="场景目录（默认 tests/e2e/scenarios）")
    ap.add_argument("--id", action="append", dest="ids", metavar="ID", help="只跑这个场景（可重复）")
    ap.add_argument("--smoke", action="store_true", help="只跑冒烟场景")
    ap.add_argument("--tier", action="append", choices=["T1", "T2"], help="只跑这一层（可重复）")
    ap.add_argument("--category", action="append", help="只跑这个类别（可重复）")
    ap.add_argument("--transport", choices=["docker", "local"], help="默认 docker（E2E_TRANSPORT）")
    ap.add_argument("--container", help="容器名（默认 puppy-stardew，E2E_CONTAINER）")
    ap.add_argument("--assume-testmode", action="store_true",
                    help="状态文件不写 TestMode 时，确认 HostGuard 的 config.json 里 TestMode=true")
    ap.add_argument("--assume", action="append", default=[], metavar="NAME",
                    help="确认某个前提条件已经手工准备好（可重复）：" + ", ".join(PRECONDITIONS))
    ap.add_argument("--allow-destructive", action="store_true", help="允许重启/杀游戏进程的场景")
    ap.add_argument("--allow-players-online", action="store_true", help="有真人玩家在线时也跑 T1（不建议）")
    ap.add_argument("--report-dir", type=Path, help="报告根目录（默认 tests/e2e/reports）")
    ap.add_argument("--baseline", type=Path, help="基线 report.json（默认 <报告根目录>/baseline.json，存在才比较）")
    return ap


def dry_run(scenarios, errors, out=print) -> int:
    for e in errors:
        out(f"错误：{e}")
    for s in scenarios:
        try:
            plan = parse_fixture_name(s.fixture)
            steps = " ; ".join(f"{n} {' '.join(a)}" for n, a in plan.console_steps()) or "不改"
        except FixtureError as exc:  # already reported by validation
            steps = f"错误 {exc}"
        acts = ", ".join(a["action"] + (f":{a.get('do') or a.get('type') or ''}" if a.get("do") or a.get("type") else "")
                         for a in s.actions)
        extra = []
        if s.requirements:
            extra.append("需要 " + "/".join(s.requirements))
        if s.preconditions:
            extra.append("前提 " + "/".join(s.preconditions))
        if s.skip_reason:
            extra.append("不跑：" + s.skip_reason)
        out(f"- {s.id} [{s.tier} {s.category}] 夹具 {s.fixture}（{steps}）；动作 {acts}"
            + (f"；{'；'.join(extra)}" if extra else ""))
    if errors:
        out(f"离线检查没通过：{len(errors)} 个错误")
        return 2
    out(f"离线检查通过：{len(scenarios)} 个场景")
    return 0


def main(argv=None) -> int:
    args = build_parser().parse_args(argv)
    for name in args.assume:
        if name not in PRECONDITIONS:
            print(f"未知的前提条件 {name}；可选：{', '.join(PRECONDITIONS)}", file=sys.stderr)
            return 2
    cfg = load_config(transport=args.transport, container=args.container,
                      scenarios_dir=args.scenarios_dir.resolve() if args.scenarios_dir else None,
                      report_dir=args.report_dir.resolve() if args.report_dir else None)
    all_scenarios, errors = load_dir(cfg.scenarios_dir)
    chosen = select(all_scenarios, ids=args.ids, smoke=args.smoke, tiers=args.tier, categories=args.category)
    if args.ids:
        unknown = sorted(set(args.ids) - {s.id for s in all_scenarios})
        if unknown:
            errors.append("没有这些场景：" + ", ".join(unknown))

    if args.dry_run:
        # --dry-run always validates every file, then prints the selected plans
        return dry_run(chosen, errors)
    if errors:
        for e in errors:
            print(f"错误：{e}", file=sys.stderr)
        print("场景文件有错，先跑 --dry-run 修好", file=sys.stderr)
        return 2
    if args.list:
        for s in chosen:
            print(f"{s.id}\t{s.tier}\t{s.category}\t{s.title}")
        return 0
    if not chosen:
        print("没有选中任何场景", file=sys.stderr)
        return 2

    transport = make_transport(cfg)
    client = HostGuardClient(transport, cfg.path("run_dir"), cfg.path("hg_data_dir"))
    try:
        state = client.read_state()
    except TransportError as exc:
        print(f"连不上服务器：{exc}", file=sys.stderr)
        return 2
    if state is None:
        print("读不到 HostGuard 状态文件（HostGuard 没装、没启动，或者 Ipc.Enabled=false？）", file=sys.stderr)
        return 2
    age = heartbeat_age(state)
    print(f"[e2e] HostGuard 状态 {state.get('state')}，日期 {state.get('date')}，在线 {state.get('onlineCount')}，"
          f"心跳 {age:.0f} 秒前" if age is not None else "[e2e] 状态文件没有 wallClockUtc")
    ok, why = testmode_allowed(state, args.assume_testmode)
    print(f"[e2e] TestMode：{why}")

    opts = RunOptions(assume_testmode=args.assume_testmode, assume=set(args.assume),
                      allow_destructive=args.allow_destructive, allow_players_online=args.allow_players_online)
    runner = Runner(cfg, transport, opts)
    started = utc_now_iso()
    results = runner.run(chosen)
    out_dir = new_report_dir(cfg.report_dir)
    run_info = {"id": out_dir.name, "startedUtc": started, "finishedUtc": utc_now_iso(),
                "benchVersion": BENCH_VERSION, "config": cfg.describe(), "versions": state.get("versions"),
                "backup": runner.backup_path, "backupError": runner.backup_error,
                "options": {"assumeTestmode": opts.assume_testmode, "assume": sorted(opts.assume),
                            "allowDestructive": opts.allow_destructive,
                            "allowPlayersOnline": opts.allow_players_online},
                "selected": [s.id for s in chosen]}
    baseline = args.baseline or (cfg.report_dir / "baseline.json")
    write_report(out_dir, results, run_info, baseline)
    print(f"[e2e] 报告：{out_dir / 'summary.md'}")
    bad = [r for r in results if r.status in (FAILED, ERROR)]
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
