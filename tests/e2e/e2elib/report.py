"""Reports: ``<report root>/<timestamp>/report.json`` + ``summary.md`` (Chinese).

Failed scenarios also get ``<id>/`` with the last state, the events seen, the
last 500 SMAPI log lines and HostGuard's dump_snapshot answer.
"""

from __future__ import annotations

import json
import re
from collections import Counter, OrderedDict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence

from . import BENCH_VERSION, festivals

STATUS_ZH = {"PASSED": "通过", "FAILED": "失败", "ERROR": "出错", "SKIPPED": "跳过"}
SKIP_ZH = {
    "SKIPPED_MARKED": "场景里写了不跑",
    "SKIPPED_NO_BOT": "没有测试客户端（T2）",
    "SKIPPED_DESTRUCTIVE": "没加 --allow-destructive",
    "SKIPPED_TRANSPORT": "当前传输方式做不到",
    "SKIPPED_PRECONDITION": "前提条件没确认",
    "SKIPPED_TESTMODE": "TestMode 没确认",
    "SKIPPED_PLAYERS_ONLINE": "有玩家在线",
}
_SAFE_NAME = re.compile(r"[^A-Za-z0-9_.-]")


def new_report_dir(root: Path, now: Optional[datetime] = None) -> Path:
    stamp = (now or datetime.now(timezone.utc)).strftime("%Y%m%d-%H%M%SZ")
    root = Path(root)
    path = root / stamp
    n = 2
    while path.exists():
        path = root / f"{stamp}-{n}"
        n += 1
    path.mkdir(parents=True)
    return path


def _md(text: Any) -> str:
    return str(text if text is not None else "").replace("|", "\\|").replace("\n", " ").strip()


def build_report(results: Sequence[Dict[str, Any]], run_info: Dict[str, Any],
                 baseline: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    counts = Counter(r["status"] for r in results)
    by_cat: Dict[str, Counter] = OrderedDict()
    for r in results:
        by_cat.setdefault(r["category"], Counter())[r["status"]] += 1
    festival_cov = {}
    for f in festivals.FESTIVALS:
        mine = [r for r in results if r["id"].endswith("_" + f.key) and r["category"] in ("festival", "passive_festival")]
        festival_cov[f.key] = {"nameZh": f.name_zh, "passed": [r["id"] for r in mine if r["status"] == "PASSED"],
                               "notPassed": [r["id"] for r in mine if r["status"] != "PASSED"]}
    groups: Dict[str, List[str]] = OrderedDict()
    for r in results:
        if r["status"] == "FAILED" and r.get("verdict"):
            groups.setdefault(r["verdict"].get("signature") or "unknown", []).append(r["id"])
    diff = []
    if baseline:
        old = {r["id"]: r["status"] for r in baseline.get("results", []) if isinstance(r, dict) and "id" in r}
        for r in results:
            if r["id"] in old and old[r["id"]] != r["status"]:
                diff.append({"id": r["id"], "before": old[r["id"]], "now": r["status"]})
            elif r["id"] not in old:
                diff.append({"id": r["id"], "before": None, "now": r["status"]})
    return {
        "benchVersion": BENCH_VERSION,
        "run": run_info,
        "counts": {k: counts.get(k, 0) for k in ("PASSED", "FAILED", "ERROR", "SKIPPED")},
        "byCategory": {k: dict(v) for k, v in by_cat.items()},
        "skipReasons": dict(Counter(r.get("skipCode") for r in results if r["status"] == "SKIPPED")),
        "festivalCoverage": festival_cov,
        "failureGroups": [{"signature": k, "scenarios": v} for k, v in groups.items()],
        "baselineDiff": diff if baseline else None,
        "results": list(results),
    }


def render_summary(rep: Dict[str, Any]) -> str:
    run = rep["run"]
    c = rep["counts"]
    out: List[str] = []
    out.append(f"# e2e 测试报告 {run.get('id', '')}")
    out.append("")
    out.append(f"- 开始时间（UTC）：{run.get('startedUtc')}，结束：{run.get('finishedUtc')}")
    out.append(f"- 传输方式：{run.get('config', {}).get('transport')}，容器：{run.get('config', {}).get('container')}")
    v = run.get("versions") or {}
    out.append(f"- 版本：游戏 {v.get('game', '未知')}，SMAPI {v.get('smapi', '未知')}，"
               f"HostGuard {v.get('hostguard', '未知')}，规则表 {v.get('rules', '未知')}")
    out.append(f"- 安全备份：{run.get('backup') or '这次没有改存档，没做'}")
    if run.get("dryRun"):
        out.append("- 这是离线检查（--dry-run），没有连服务器")
    out.append("")
    out.append("## 总数")
    out.append("")
    out.append("| 通过 | 失败 | 出错 | 跳过 |")
    out.append("|---|---|---|---|")
    out.append(f"| {c['PASSED']} | {c['FAILED']} | {c['ERROR']} | {c['SKIPPED']} |")
    out.append("")
    out.append("“出错”是测试台或环境的问题（比如服务器没准备好、备份失败），不算 HostGuard 的结果。")
    out.append("")
    out.append("## 每个场景")
    out.append("")
    out.append("| 场景 | 说明 | 层级 | 结果 | 用时（秒） | 原因 |")
    out.append("|---|---|---|---|---|---|")
    for r in rep["results"]:
        reason = r.get("reason") or ""
        if r["status"] == "SKIPPED" and r.get("skipCode"):
            reason = f"{SKIP_ZH.get(r['skipCode'], r['skipCode'])}：{reason}"
        conf = "" if r.get("confidence", "high") == "high" else f"（把握：{r.get('confidence')}）"
        out.append(f"| `{r['id']}` | {_md(r['title'])}{conf} | {r['tier']} | {STATUS_ZH.get(r['status'], r['status'])} "
                   f"| {r.get('seconds', 0)} | {_md(reason)[:300]} |")
    out.append("")
    out.append("## 覆盖情况")
    out.append("")
    out.append("| 类别 | 通过 | 失败 | 出错 | 跳过 |")
    out.append("|---|---|---|---|---|")
    for cat, cnt in rep["byCategory"].items():
        out.append(f"| {cat} | {cnt.get('PASSED', 0)} | {cnt.get('FAILED', 0)} | {cnt.get('ERROR', 0)} | {cnt.get('SKIPPED', 0)} |")
    out.append("")
    out.append("节日：")
    out.append("")
    for key, cov in rep["festivalCoverage"].items():
        state = "有场景通过" if cov["passed"] else ("没有通过的场景" if cov["notPassed"] else "这次没跑")
        out.append(f"- {cov['nameZh']}（`{key}`）：{state}")
    if rep["skipReasons"]:
        out.append("")
        out.append("跳过原因：")
        out.append("")
        for code, n in rep["skipReasons"].items():
            out.append(f"- {SKIP_ZH.get(code, code)}：{n} 个")
    out.append("")
    out.append("## 失败按指纹归类")
    out.append("")
    if rep["failureGroups"]:
        out.append("| 指纹 | 场景 |")
        out.append("|---|---|")
        for g in rep["failureGroups"]:
            out.append(f"| `{g['signature']}` | {', '.join(g['scenarios'])} |")
        out.append("")
        out.append("`fp:` 开头的是 HostGuard 记下的指纹；`syn-` 开头的是测试台按失败项和房主位置算的，HostGuard 没给指纹。")
    else:
        out.append("没有失败。")
    out.append("")
    out.append("## 和基线比较")
    out.append("")
    if rep["baselineDiff"] is None:
        out.append("没有基线文件，没比较。")
    elif not rep["baselineDiff"]:
        out.append("和基线一样。")
    else:
        out.append("| 场景 | 基线 | 这次 |")
        out.append("|---|---|---|")
        for d in rep["baselineDiff"]:
            before = STATUS_ZH.get(d["before"], "新场景") if d["before"] else "新场景"
            out.append(f"| `{d['id']}` | {before} | {STATUS_ZH.get(d['now'], d['now'])} |")
    failed = [r for r in rep["results"] if r["status"] == "FAILED"]
    if failed:
        out.append("")
        out.append("## 失败详情")
        for r in failed:
            out.append("")
            out.append(f"### `{r['id']}`")
            out.append("")
            for chk in (r.get("verdict") or {}).get("checks", []):
                mark = "通过" if chk["passed"] else "**没通过**"
                out.append(f"- {chk['name']}：{mark}，{_md(chk['detail'])[:400]}")
            if r.get("artifacts"):
                out.append(f"- 采集的文件：`{r['id']}/` 下的 {', '.join(r['artifacts'])}")
    warnings = sorted({w for r in rep["results"] for w in ((r.get("verdict") or {}).get("warnings") or [])})
    if warnings:
        out.append("")
        out.append("## 提醒")
        out.append("")
        for w in warnings:
            out.append(f"- {w}")
    out.append("")
    return "\n".join(out)


def write_report(out_dir: Path, results, run_info: Dict[str, Any],
                 baseline_path: Optional[Path] = None) -> Path:
    baseline = None
    if baseline_path and Path(baseline_path).is_file():
        try:
            baseline = json.loads(Path(baseline_path).read_text(encoding="utf-8"))
        except ValueError:
            baseline = None
    dicts = [r.to_dict() if hasattr(r, "to_dict") else r for r in results]
    rep = build_report(dicts, run_info, baseline)
    out_dir = Path(out_dir)
    (out_dir / "report.json").write_text(json.dumps(rep, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    (out_dir / "summary.md").write_text(render_summary(rep), encoding="utf-8")
    for r in results:
        arts = getattr(r, "artifacts", None)
        if not arts:
            continue
        sub = out_dir / _SAFE_NAME.sub("_", r.id)
        sub.mkdir(exist_ok=True)
        for name, text in arts.items():
            (sub / _SAFE_NAME.sub("_", name)).write_text(text, encoding="utf-8")
    return out_dir
