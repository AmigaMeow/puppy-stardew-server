"""Scenario verdicts from recorded observations. Pure functions, no I/O.

An ``Observation`` is what the runner recorded while a scenario ran: state
file samples, HostGuard events, the SMAPI log written meanwhile and the game
date when the actions started. ``judge()`` turns it plus ``expect`` into a list
of named checks. Every check explains itself in ``detail`` so reports are
readable without opening the raw data.
"""

from __future__ import annotations

import hashlib
import re
from dataclasses import dataclass, field
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple

from .gamedate import GameDate
from .ipc import EVENT_TYPES, STATES, parse_iso

# States in which "no progress" is expected and must not count as stuck.
IDLE_STATES = ("IDLE_PAUSED", "TITLE", "BOOT")
STUCK_STATES = ("STUCK", "RECOVERING")


@dataclass
class Sample:
    t: float  # seconds since the scenario started (runner clock)
    state: Optional[Dict[str, Any]]
    error: Optional[str] = None


@dataclass
class Observation:
    samples: List[Sample] = field(default_factory=list)
    events: List[Dict[str, Any]] = field(default_factory=list)
    log_text: str = ""
    start_date: Optional[GameDate] = None
    end_utc: Optional[str] = None  # wall clock when observation stopped
    start_pid: Optional[int] = None
    actions: List["ActionRecord"] = field(default_factory=list)

    def states(self) -> List[Dict[str, Any]]:
        return [s.state for s in self.samples if isinstance(s.state, dict)]

    def last_state(self) -> Optional[Dict[str, Any]]:
        st = self.states()
        return st[-1] if st else None

    def last_date(self) -> Optional[GameDate]:
        for st in reversed(self.states()):
            d = GameDate.from_state(st.get("date"))
            if d is not None:
                return d
        return None


@dataclass
class ActionRecord:
    index: int
    action: str
    passed: bool
    detail: str
    seconds: float = 0.0

    def to_dict(self) -> Dict[str, Any]:
        return {"index": self.index, "action": self.action, "passed": self.passed, "detail": self.detail,
                "seconds": round(self.seconds, 1)}


@dataclass
class Check:
    name: str
    passed: bool
    detail: str

    def to_dict(self) -> Dict[str, Any]:
        return {"name": self.name, "passed": self.passed, "detail": self.detail}


@dataclass
class Verdict:
    passed: bool
    checks: List[Check]
    max_stuck_seconds: float
    fingerprints: List[str]
    signature: str
    warnings: List[str] = field(default_factory=list)

    def failed_checks(self) -> List[Check]:
        return [c for c in self.checks if not c.passed]

    def to_dict(self) -> Dict[str, Any]:
        return {"passed": self.passed, "checks": [c.to_dict() for c in self.checks],
                "maxStuckSeconds": round(self.max_stuck_seconds, 1), "fingerprints": self.fingerprints,
                "signature": self.signature, "warnings": self.warnings}


# ---------------------------------------------------------------------------
# matchers


def detail_matches(actual: Any, expected: Dict[str, Any]) -> bool:
    if not isinstance(actual, dict):
        return False
    for k, v in expected.items():
        if isinstance(v, dict):
            if not detail_matches(actual.get(k), v):
                return False
        elif actual.get(k) != v:
            return False
    return True


def event_matches(ev: Dict[str, Any], matcher: Any) -> bool:
    if isinstance(matcher, str):
        return ev.get("type") == matcher
    if ev.get("type") != matcher.get("type"):
        return False
    return detail_matches(ev.get("detail") or {}, matcher.get("detail") or {})


def matcher_label(matcher: Any) -> str:
    if isinstance(matcher, str):
        return matcher
    label = matcher["type"]
    if matcher.get("detail"):
        label += str(matcher["detail"])
    if matcher.get("min_count", 1) != 1:
        label += f" x{matcher['min_count']}"
    return label


def snapshot_matches(state: Dict[str, Any], expected: Dict[str, Any]) -> bool:
    snap = state.get("snapshot") if isinstance(state.get("snapshot"), dict) else {}
    for k, v in expected.items():
        if k in snap:
            if snap.get(k) != v:
                return False
        elif state.get(k) != v:
            return False
    return True


# ---------------------------------------------------------------------------
# stuck time


def _runs(samples: Sequence[Sample], pred) -> List[float]:
    """Durations of contiguous sample runs where pred(state) holds."""
    out, start, last_t = [], None, None
    for s in samples:
        if not isinstance(s.state, dict):
            continue
        if pred(s.state):
            if start is None:
                start = s.t
        elif start is not None:
            out.append(s.t - start)
            start = None
        last_t = s.t
    if start is not None and last_t is not None:
        out.append(last_t - start)
    return out


def stuck_from_events(events: Sequence[Dict[str, Any]], end_utc: Optional[str]) -> List[float]:
    """Durations between a state_change into STUCK/RECOVERING and the change out of them."""
    out: List[float] = []
    entered = None
    for ev in events:
        if ev.get("type") != "state_change":
            continue
        ts = parse_iso(ev.get("ts"))
        to = ev.get("to") or ev.get("state")
        if to in STUCK_STATES:
            if entered is None and ts is not None:
                entered = ts
        elif entered is not None and ts is not None:
            out.append((ts - entered).total_seconds())
            entered = None
    end = parse_iso(end_utc)
    if entered is not None and end is not None:
        out.append(max(0.0, (end - entered).total_seconds()))
    return out


def max_stuck(obs: Observation) -> Tuple[float, str]:
    best, why = 0.0, "never stuck"
    for st in obs.states():
        if st.get("state") in IDLE_STATES:
            continue
        nps = st.get("noProgressSeconds")
        if isinstance(nps, (int, float)) and nps > best:
            best, why = float(nps), f"noProgressSeconds={nps} in state {st.get('state')}"
    for d in _runs(obs.samples, lambda s: s.get("state") in STUCK_STATES):
        if d > best:
            best, why = d, f"{d:.0f}s in STUCK/RECOVERING (state samples)"
    for d in stuck_from_events(obs.events, obs.end_utc):
        if d > best:
            best, why = d, f"{d:.0f}s in STUCK/RECOVERING (state_change events)"
    return best, why


def collect_fingerprints(obs: Observation) -> List[str]:
    fps = set()
    for ev in obs.events:
        fp = ev.get("fingerprintId")
        if isinstance(fp, str) and fp:
            fps.add(fp)
    for st in obs.states():
        fp = st.get("lastFingerprintId")
        if isinstance(fp, str) and fp:
            fps.add(fp)
    return sorted(fps)


def signature(failed: Iterable[Check], obs: Observation, fingerprints: Sequence[str]) -> str:
    """Grouping key for failure aggregation: HostGuard fingerprint ids when present,
    otherwise a synthetic hash of what failed and where the host was."""
    if fingerprints:
        return "fp:" + ",".join(fingerprints)
    st = obs.last_state() or {}
    snap = st.get("snapshot") if isinstance(st.get("snapshot"), dict) else {}
    key = "|".join([",".join(sorted(c.name for c in failed)), str(st.get("state")), str(snap.get("menuType")),
                    str(snap.get("eventId")), str(snap.get("festivalId")), str(snap.get("location"))])
    return "syn-" + hashlib.sha256(key.encode()).hexdigest()[:12]


# ---------------------------------------------------------------------------
# contract sanity of what HostGuard wrote


def state_problems(st: Dict[str, Any]) -> List[str]:
    """Contract violations in one state file sample (architecture.md, 状态文件)."""
    out: List[str] = []
    if st.get("schemaVersion") != 1:
        out.append(f"schemaVersion={st.get('schemaVersion')!r}")
    name = st.get("state")
    if name not in STATES:
        out.append(f"unknown state {name!r}")
    count, players = st.get("onlineCount"), st.get("onlinePlayers")
    if isinstance(count, int) and isinstance(players, list) and count != len(players):
        out.append(f"onlineCount={count} but onlinePlayers has {len(players)} names")
    if name == "IDLE_PAUSED" and isinstance(count, int) and count > 0:
        out.append(f"IDLE_PAUSED with onlineCount={count}")
    if name == "TITLE" and st.get("date") is not None:
        out.append("TITLE with a non-null date")
    return out


def state_sanity(obs: Observation) -> Check:
    bad: Dict[str, int] = {}
    for st in obs.states():
        for p in state_problems(st):
            bad[p] = bad.get(p, 0) + 1
    if not bad:
        return Check("state_sanity", True, f"{len(obs.states())} samples follow the contract")
    detail = "; ".join(f"{k} (x{v})" for k, v in sorted(bad.items())[:5])
    return Check("state_sanity", False, detail)


def event_warnings(events: Sequence[Dict[str, Any]]) -> List[str]:
    unknown = sorted({str(ev.get("type")) for ev in events if ev.get("type") not in EVENT_TYPES})
    return [f"events.jsonl has event types outside the contract: {', '.join(unknown)}"] if unknown else []


# ---------------------------------------------------------------------------


def judge(expect: Dict[str, Any], obs: Observation) -> Verdict:
    checks: List[Check] = []
    last = obs.last_state()
    end_date = obs.last_date()

    if not obs.states():
        checks.append(Check("observed", False, "no readable HostGuard state during the scenario"))
    else:
        checks.append(state_sanity(obs))

    if obs.actions:
        bad = [a for a in obs.actions if not a.passed]
        checks.append(Check("actions", not bad,
                            "; ".join(f"#{a.index} {a.action}: {a.detail}" for a in bad)
                            if bad else f"all {len(obs.actions)} actions done"))

    if "pid_changed" in expect:
        want = bool(expect["pid_changed"])
        end_pid = last.get("pid") if last else None
        changed = obs.start_pid is not None and end_pid is not None and end_pid != obs.start_pid
        known = obs.start_pid is not None and end_pid is not None
        checks.append(Check("pid_changed", known and changed == want,
                            f"pid {obs.start_pid} -> {end_pid} (expected changed={want})"))

    if "final_online_count" in expect:
        want_n = expect["final_online_count"]
        n = last.get("onlineCount") if last else None
        players = last.get("onlinePlayers") if last else None
        ok = n == want_n and (not isinstance(players, list) or len(players) == want_n)
        checks.append(Check("final_online_count", ok, f"onlineCount={n}, onlinePlayers={players} (expected {want_n})"))

    if "day_advanced" in expect:
        want = bool(expect["day_advanced"])
        if obs.start_date is None or end_date is None:
            checks.append(Check("day_advanced", False, f"cannot compare dates (start={obs.start_date}, end={end_date})"))
        else:
            advanced = end_date.ordinal > obs.start_date.ordinal
            checks.append(Check("day_advanced", advanced == want,
                                f"start {obs.start_date} -> end {end_date} (advanced={advanced}, expected {want})"))

    if "final_date" in expect:
        fd = expect["final_date"]
        if end_date is None:
            checks.append(Check("final_date", False, "no final date observed"))
        else:
            problems = []
            if "season" in fd and end_date.season != fd["season"]:
                problems.append(f"season {end_date.season} != {fd['season']}")
            if "day" in fd and end_date.day != fd["day"]:
                problems.append(f"day {end_date.day} != {fd['day']}")
            if "year" in fd and end_date.year != fd["year"]:
                problems.append(f"year {end_date.year} != {fd['year']}")
            if "year_delta" in fd:
                if obs.start_date is None:
                    problems.append("no start date for year_delta")
                elif end_date.year - obs.start_date.year != fd["year_delta"]:
                    problems.append(f"year changed by {end_date.year - obs.start_date.year}, expected {fd['year_delta']}")
            checks.append(Check("final_date", not problems, "; ".join(problems) or f"final date {end_date}"))

    stuck, why = max_stuck(obs)
    if "max_stuck_seconds" in expect:
        limit = expect["max_stuck_seconds"]
        checks.append(Check("max_stuck_seconds", stuck <= limit, f"max stuck {stuck:.0f}s (limit {limit}s): {why}"))

    if "final_state" in expect:
        fs = expect["final_state"]
        allowed = [fs] if isinstance(fs, str) else list(fs)
        actual = last.get("state") if last else None
        checks.append(Check("final_state", actual in allowed, f"final state {actual} (expected {'|'.join(allowed)})"))

    pats = expect.get("no_log_patterns") or []
    if pats:
        hits = []
        for pat in pats:
            m = re.search(pat, obs.log_text, re.MULTILINE)
            if m:
                line_start = obs.log_text.rfind("\n", 0, m.start()) + 1
                line_end = obs.log_text.find("\n", m.end())
                line = obs.log_text[line_start: line_end if line_end >= 0 else None]
                hits.append(f"/{pat}/ matched: {line.strip()[:200]}")
        checks.append(Check("no_log_patterns", not hits,
                            "; ".join(hits) or f"{len(pats)} patterns, {len(obs.log_text)} log chars, no match"))

    req = expect.get("required_events") or []
    if req:
        missing = []
        for m in req:
            need = m.get("min_count", 1) if isinstance(m, dict) else 1
            n = sum(1 for ev in obs.events if event_matches(ev, m))
            if n < need:
                missing.append(f"{matcher_label(m)} (seen {n})")
        checks.append(Check("required_events", not missing,
                            ("missing: " + ", ".join(missing)) if missing else f"all {len(req)} seen"))

    forb = expect.get("forbidden_events") or []
    if forb:
        seen = [matcher_label(m) for m in forb if any(event_matches(ev, m) for ev in obs.events)]
        checks.append(Check("forbidden_events", not seen,
                            ("seen: " + ", ".join(seen)) if seen else f"none of {len(forb)} seen"))

    for i, want in enumerate(expect.get("seen_snapshot") or []):
        hit = any(snapshot_matches(st, want) for st in obs.states())
        checks.append(Check(f"seen_snapshot[{i}]", hit, f"{want} {'observed' if hit else 'never observed'}"))

    fps = collect_fingerprints(obs)
    failed = [c for c in checks if not c.passed]
    return Verdict(passed=not failed, checks=checks, max_stuck_seconds=stuck, fingerprints=fps,
                   signature=signature(failed, obs, fps) if failed else "", warnings=event_warnings(obs.events))
