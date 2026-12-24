#!/usr/bin/env python3
"""List e2e scenarios, check coverage, (re)generate the generated ones.

    python3 tools/enumerate_scenarios.py              # table of all scenarios
    python3 tools/enumerate_scenarios.py --json       # same, as JSON
    python3 tools/enumerate_scenarios.py --check      # validate + coverage + generated files up to date
    python3 tools/enumerate_scenarios.py --write      # write generated scenarios (festivals, season ends)
    python3 tools/enumerate_scenarios.py --festivals  # the festival catalog

Offline only: reads and writes files under tests/e2e/scenarios/, never talks
to a server. Exit code 0 = OK, 1 = problems found.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "tests" / "e2e"))

import yaml  # noqa: E402

from e2elib import catalog, festivals  # noqa: E402
from e2elib.config import SCENARIOS_DIR  # noqa: E402
from e2elib.scenarios import load_dir, scenario_files  # noqa: E402


def generated_problems(directory: Path):
    """Generated files that are missing or differ from what catalog.py produces."""
    problems = []
    wanted = {d["id"]: d for d in catalog.generated_scenarios()}
    for sid, d in wanted.items():
        p = directory / f"{sid}.yaml"
        if not p.exists():
            problems.append(f"缺少生成的场景 {p.name}（运行 --write）")
            continue
        on_disk = yaml.safe_load(p.read_text(encoding="utf-8"))
        if on_disk != d:
            problems.append(f"{p.name} 和生成器的结果不一样（运行 --write 重新生成）")
    for p in scenario_files(directory):
        try:
            d = yaml.safe_load(p.read_text(encoding="utf-8"))
        except yaml.YAMLError:
            continue
        if isinstance(d, dict) and d.get("generated_by") == catalog.GENERATOR and p.stem not in wanted:
            problems.append(f"{p.name} 标了是生成的，但生成器已经不再生成它")
    return problems


def write_generated(directory: Path) -> int:
    directory.mkdir(parents=True, exist_ok=True)
    n = 0
    for d in catalog.generated_scenarios():
        p = directory / f"{d['id']}.yaml"
        text = catalog.render_yaml(d)
        if not p.exists() or p.read_text(encoding="utf-8") != text:
            p.write_text(text, encoding="utf-8")
            n += 1
    return n


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="e2e 场景清单、覆盖检查和生成")
    ap.add_argument("--dir", type=Path, default=SCENARIOS_DIR, help="场景目录（默认 tests/e2e/scenarios）")
    g = ap.add_mutually_exclusive_group()
    g.add_argument("--check", action="store_true", help="校验场景、检查覆盖和生成文件是否最新")
    g.add_argument("--write", action="store_true", help="写入/更新生成的场景文件")
    g.add_argument("--festivals", action="store_true", help="列出节日目录")
    ap.add_argument("--json", action="store_true", help="用 JSON 输出")
    args = ap.parse_args(argv)

    if args.festivals:
        rows = [{"key": f.key, "nameZh": f.name_zh, "nameEn": f.name_en, "season": f.season, "days": list(f.days),
                 "kind": f.kind, "festivalId": f.festival_id, "confidence": f.confidence, "note": f.note}
                for f in festivals.FESTIVALS]
        if args.json:
            print(json.dumps(rows, ensure_ascii=False, indent=2))
        else:
            for r in rows:
                days = ",".join(str(x) for x in r["days"])
                print(f"{r['key']:<16} {r['season']:<7} {days:<9} {r['kind']:<8} {r['confidence']:<7} {r['nameZh']}")
        return 0

    if args.write:
        n = write_generated(args.dir)
        print(f"写入/更新了 {n} 个生成的场景文件（目录 {args.dir}）")
        return 0

    scenarios, errors = load_dir(args.dir)
    if args.check:
        problems = list(errors) + generated_problems(args.dir)
        cov = catalog.coverage(scenarios)
        missing = [(k, label) for k, label, ids in cov if not ids]
        for k, label in missing:
            problems.append(f"覆盖缺口：{label}（{k}）没有场景")
        t2 = [s.id for s in scenarios if s.tier == "T2"]
        print(f"场景 {len(scenarios)} 个（T1 {len(scenarios) - len(t2)}，T2 {len(t2)}），"
              f"覆盖主题 {len(cov) - len(missing)}/{len(cov)}")
        uncertain = [s.id for s in scenarios if s.confidence != "high"]
        if uncertain:
            print(f"把握不大的场景（confidence 不是 high）{len(uncertain)} 个：{', '.join(uncertain)}")
        marked = [s.id for s in scenarios if s.skip_reason]
        if marked:
            print(f"标了不跑的场景：{', '.join(marked)}")
        if problems:
            print("发现问题：")
            for p in problems:
                print(f"  - {p}")
            return 1
        print("检查通过")
        return 0

    if errors:
        for e in errors:
            print(f"错误：{e}", file=sys.stderr)
    if args.json:
        print(json.dumps([{"id": s.id, "title": s.title, "category": s.category, "tier": s.tier,
                           "markers": s.markers, "fixture": s.fixture, "preconditions": s.preconditions,
                           "requirements": s.requirements, "confidence": s.confidence,
                           "skipReason": s.skip_reason} for s in scenarios], ensure_ascii=False, indent=2))
    else:
        for s in scenarios:
            marks = ",".join(s.markers)
            print(f"{s.id:<34} {s.tier} {s.category:<16} {s.fixture:<28} {s.confidence:<6} {marks:<20} {s.title}")
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
