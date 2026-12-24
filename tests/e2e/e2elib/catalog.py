"""Generated scenarios (festivals, season ends) and the coverage list.

``tools/enumerate_scenarios.py --write`` writes the generated scenarios to
``tests/e2e/scenarios/`` and ``--check`` verifies that the files on disk match
what this module would generate, and that every topic in ``COVERAGE`` has at
least one scenario.
"""

from __future__ import annotations

from typing import Any, Callable, Dict, List, Sequence, Tuple

import yaml

from . import festivals
from .gamedate import SEASONS, GameDate

GENERATOR = "tools/enumerate_scenarios.py"
NORMAL = ["ACTIVE", "IDLE_PAUSED"]
# SMAPI log lines look like "[12:00:00 ERROR HostGuard] ...".
COMMON_NO_LOG = [r"ERROR HostGuard\]", r"\[HostGuard\].*处理出错", r"联机服务状态异常"]
COMMON_FORBIDDEN = ["safe_mode_enter", "restart_requested"]


def _festival_day(f: festivals.Festival) -> Dict[str, Any]:
    after = f.date(1).plus_days(1)
    snap: Dict[str, Any] = {"isFestivalDay": True}
    if f.festival_id:
        snap["festivalId"] = f.festival_id
    return {
        "id": f"festival_day_{f.key}",
        "title": f"{f.name_zh}当天没人在线，房主能睡过去",
        "category": "festival",
        "tier": "T1",
        "markers": ["slow"],
        "fixture": f"day_before_{f.key}",
        "actions": [
            {"action": "advance_day"},
            {"action": "wait_state", "states": NORMAL, "timeout_seconds": 120},
            {"action": "sleep", "seconds": 20},
            {"action": "advance_day"},
        ],
        "expect": {
            "day_advanced": True,
            "final_date": {"season": after.season, "day": after.day},
            "max_stuck_seconds": 60,
            "final_state": NORMAL,
            "seen_snapshot": [snap],
            "required_events": [{"type": "day_started", "min_count": 2}, "saved"],
            "forbidden_events": list(COMMON_FORBIDDEN),
            "no_log_patterns": list(COMMON_NO_LOG),
        },
        "timeout_seconds": 1200,
        "confidence": f.confidence,
        "notes": (f"夹具先用 debug 命令设到{f.name_zh}前一天，再真睡一晚进入节日当天（debug 直接设到节日当天不会加载节日数据）。"
                  "seen_snapshot 顺便核对节日目录里的日期和 festivalId。" + (f.note and f" {f.note}")),
    }


def _festival_attend(f: festivals.Festival) -> Dict[str, Any]:
    night = f.key in ("summer28", "fall27")
    open_time = "2200" if night else "0900"
    actions: List[Dict[str, Any]] = [
        {"action": "bot", "do": "join", "args": {"count": 1}},
        {"action": "wait_online", "count": 1, "timeout_seconds": 120},
        {"action": "bot", "do": "sleep", "args": {"bot": 0}},
        {"action": "advance_day"},
        {"action": "console", "name": "world_settime", "args": [open_time]},
        {"action": "bot", "do": "enter_festival", "args": {"bot": 0}},
        {"action": "wait_event", "type": "festival_start", "timeout_seconds": 180},
    ]
    if f.key != "fall27":  # Spirit's Eve has no main event (leave only)
        actions.append({"action": "hostguard_command", "type": "start_festival_event"})
        actions.append({"action": "sleep", "seconds": 60})
    actions += [
        {"action": "bot", "do": "leave_festival", "args": {"bot": 0}},
        {"action": "wait_event", "type": "festival_end", "timeout_seconds": 2400},
        {"action": "wait_state", "states": NORMAL, "timeout_seconds": 300},
        {"action": "bot", "do": "leave"},
        {"action": "wait_online", "count": 0, "timeout_seconds": 60},
    ]
    return {
        "id": f"festival_attend_{f.key}",
        "title": f"{f.name_zh}：一个测试客户端参加，房主跟进去、走完、回家",
        "category": "festival",
        "tier": "T2",
        "markers": ["slow"],
        "fixture": f"day_before_{f.key}",
        "actions": actions,
        "expect": {
            "day_advanced": True,
            "max_stuck_seconds": 120,
            "final_state": NORMAL,
            "final_online_count": 0,
            "required_events": ["festival_start", "festival_end"],
            "forbidden_events": list(COMMON_FORBIDDEN),
            "no_log_patterns": list(COMMON_NO_LOG),
        },
        "timeout_seconds": 3600,
        "confidence": "medium" if night or f.confidence != "high" else "high",
        "notes": (f"入场时间按 {open_time} 设置。客户端离开节日后等 festival_end；"
                  "节日兜底大约 33 分钟，所以等待上限给 40 分钟。"
                  + (" 夜间节日的入场时间和主活动没有实测过。" if night else "")),
    }


def _passive_festival(f: festivals.Festival) -> Dict[str, Any]:
    nights = len(f.days)
    after = f.date(1).plus_days(nights)
    return {
        "id": f"passive_festival_{f.key}",
        "title": f"{f.name_zh}（1.6 被动节日）期间没人在线，房主每天都能睡过去",
        "category": "passive_festival",
        "tier": "T1",
        "markers": ["slow"],
        "fixture": f"day_before_{f.key}",
        "actions": [{"action": "advance_day", "nights": nights + 1}],
        "expect": {
            "day_advanced": True,
            "final_date": {"season": after.season, "day": after.day},
            "max_stuck_seconds": 60,
            "final_state": NORMAL,
            "required_events": [{"type": "day_started", "min_count": nights + 1}],
            "forbidden_events": list(COMMON_FORBIDDEN),
            "no_log_patterns": list(COMMON_NO_LOG),
        },
        "timeout_seconds": 600 * (nights + 1),
        "confidence": f.confidence,
        "notes": f"{f.note} 节日 id 不确定，所以不核对 festivalId。".strip(),
    }


def _season_end(season: str) -> Dict[str, Any]:
    idx = SEASONS.index(season)
    if season == "winter":
        return {
            "id": "year_end",
            "title": "冬 28 日过夜，进入下一年春 1 日",
            "category": "season",
            "tier": "T1",
            "markers": [],
            "fixture": "date_winter_28",
            "actions": [{"action": "advance_day"}],
            "expect": {
                "day_advanced": True,
                "final_date": {"season": "spring", "day": 1, "year_delta": 1},
                "max_stuck_seconds": 60,
                "final_state": NORMAL,
                "required_events": ["day_started", "saved"],
                "forbidden_events": list(COMMON_FORBIDDEN),
                "no_log_patterns": list(COMMON_NO_LOG),
            },
            "timeout_seconds": 600,
            "confidence": "high",
        }
    nxt = SEASONS[idx + 1]
    note = None
    if season == "summer":
        note = "夏 28 是月光水母节；这里用 debug 直接设到 28 日，节日数据不会加载，只测换季。节日见 festival_day_summer28。"
    d = {
        "id": f"season_end_{season}",
        "title": f"{season} 28 日过夜，进入 {nxt} 1 日",
        "category": "season",
        "tier": "T1",
        "markers": [],
        "fixture": f"date_{season}_28",
        "actions": [{"action": "advance_day"}],
        "expect": {
            "day_advanced": True,
            "final_date": {"season": nxt, "day": 1, "year_delta": 0},
            "max_stuck_seconds": 60,
            "final_state": NORMAL,
            "required_events": ["day_started", "saved"],
            "forbidden_events": list(COMMON_FORBIDDEN),
            "no_log_patterns": list(COMMON_NO_LOG),
        },
        "timeout_seconds": 600,
        "confidence": "high",
    }
    if note:
        d["notes"] = note
    return d


def generated_scenarios() -> List[Dict[str, Any]]:
    out: List[Dict[str, Any]] = []
    for f in festivals.FESTIVALS:
        if f.kind == "main":
            out.append(_festival_day(f))
            out.append(_festival_attend(f))
        else:
            out.append(_passive_festival(f))
    for s in SEASONS:
        out.append(_season_end(s))
    for d in out:
        d.setdefault("preconditions", [])
        d["generated_by"] = GENERATOR
    return [_ordered(d) for d in out]


_KEY_ORDER = ("schemaVersion", "id", "title", "category", "tier", "markers", "fixture", "preconditions", "setup",
              "actions", "expect", "timeout_seconds", "confidence", "notes", "skip_reason", "generated_by")


def _ordered(d: Dict[str, Any]) -> Dict[str, Any]:
    d = dict(d)
    d["schemaVersion"] = 1
    return {k: d[k] for k in _KEY_ORDER if k in d and d[k] is not None}


class _NoAliasDumper(yaml.SafeDumper):
    def ignore_aliases(self, data):  # write repeated lists out in full, no &id001 anchors
        return True


def render_yaml(d: Dict[str, Any]) -> str:
    header = f"# 由 {GENERATOR} 生成，不要手改；改 tests/e2e/e2elib/catalog.py 后重新生成。\n"
    return header + yaml.dump(d, Dumper=_NoAliasDumper, allow_unicode=True, sort_keys=False, width=110,
                              default_flow_style=None)


# ---------------------------------------------------------------------------
# coverage: topic -> predicate on scenario ids/categories

def _ids(prefixes: Sequence[str]) -> Callable[[Sequence[Any]], List[str]]:
    def pick(scenarios):
        return [s.id for s in scenarios if any(s.id == p or s.id.startswith(p) for p in prefixes)]
    return pick


def coverage_topics() -> List[Tuple[str, str, Callable]]:
    topics: List[Tuple[str, str, Callable]] = []
    for f in festivals.FESTIVALS:
        if f.kind == "main":
            topics.append((f"festival_day:{f.key}", f"{f.name_zh}当天（T1）", _ids([f"festival_day_{f.key}"])))
            topics.append((f"festival_attend:{f.key}", f"{f.name_zh}参加（T2）", _ids([f"festival_attend_{f.key}"])))
        else:
            topics.append((f"passive_festival:{f.key}", f"{f.name_zh}（被动节日）", _ids([f"passive_festival_{f.key}"])))
    topics += [
        ("season_end", "季末换季", _ids(["season_end_"])),
        ("year_end", "年末", _ids(["year_end"])),
        ("wedding", "婚礼", _ids(["wedding"])),
        ("ship_menu_night", "晚上的出货菜单", _ids(["night_ship_menu"])),
        ("levelup_menu", "升级菜单", _ids(["night_levelup_menu"])),
        ("mail", "信件", _ids(["mail_"])),
        ("stuck_menu_recovery", "卡住的菜单能恢复", _ids(["stuck_menu_recovery"])),
        ("recovery_ladder", "恢复阶梯", _ids(["recovery_force_"])),
        ("restart", "重启后回到联机", _ids(["restart_l5", "host_crash_restart"])),
        ("restart_limit", "受限重启（HALTED）", _ids(["restart_limit_halted"])),
        ("backup_after_save", "存档后备份", _ids(["backup_after_save"])),
        ("chat_event", "聊天 !event", _ids(["chat_event"])),
        ("chat_unstick", "聊天 !unstick", _ids(["chat_unstick"])),
        ("chat_restart_vote", "聊天 !restart 投票", _ids(["chat_restart_vote"])),
        ("ip_join", "IP 直连加入", _ids(["ip_join_"])),
        ("smoke", "冒烟", lambda scs: [s.id for s in scs if "smoke" in s.markers]),
    ]
    return topics


def coverage(scenarios: Sequence[Any]) -> List[Tuple[str, str, List[str]]]:
    return [(key, label, pick(scenarios)) for key, label, pick in coverage_topics()]


def first_festival_date(key: str) -> GameDate:
    return festivals.get(key).date(1)
