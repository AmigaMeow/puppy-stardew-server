"""Festival catalog for Stardew Valley 1.6 (hand-written, see notes).

Spec 6.4 asks to export the festival list from the game's content data. This
machine has no game files, so the list below is written by hand and every
entry carries a ``confidence``:

- ``high``: the eight classic festivals. Their dates match the hard-coded
  dates in ``src/HostGuard/Util/FestivalDates.cs`` (adapted from
  JunimoServer) and the HostGuard festival handler. Their festival id is the
  ``<season><day>`` key used by ``Data/Festivals`` and by the state file
  (``snapshot.festivalId``, e.g. ``"spring13"`` in the contract example).
- ``medium``: the 1.6 "passive" festivals (Desert Festival, Trout Derby,
  SquidFest, Night Market). Dates are from memory of the 1.6 wiki and were
  NOT checked against ``Data/PassiveFestivals`` here. Their ids are a guess,
  so scenarios for them never assert a festival id; they only check that the
  host gets through the days without getting stuck.

When a real run reaches a festival day, the ``seen_snapshot`` check of the
``festival_day_*`` scenarios compares the catalog id with what HostGuard
reports, so a wrong catalog entry shows up as a failed check instead of being
silently accepted.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import List, Optional, Tuple

from .gamedate import GameDate


@dataclass(frozen=True)
class Festival:
    key: str            # scenario/fixture key, lower case, [a-z0-9]
    name_zh: str
    name_en: str
    season: str
    days: Tuple[int, ...]
    kind: str           # "main" (ready check, festival map) | "passive" (no ready check)
    festival_id: Optional[str]  # value expected in snapshot.festivalId, None = unknown
    location: Optional[str]
    confidence: str     # "high" | "medium"
    note: str = ""

    @property
    def first_day(self) -> int:
        return self.days[0]

    def date(self, year: int = 1) -> GameDate:
        return GameDate.of(self.season, self.first_day, year)

    def day_before(self, year: int = 1) -> GameDate:
        d = self.date(year)
        if d.ordinal == 1:
            raise ValueError("festival on spring 1, year 1 has no day before")
        return d.plus_days(-1)


FESTIVALS: List[Festival] = [
    Festival("spring13", "彩蛋节", "Egg Festival", "spring", (13,), "main", "spring13", "Town", "high"),
    Festival("spring24", "花舞节", "Flower Dance", "spring", (24,), "main", "spring24", "Forest", "high"),
    Festival("summer11", "夏威夷宴会", "Luau", "summer", (11,), "main", "summer11", "Beach", "high"),
    Festival("summer28", "月光水母之舞", "Dance of the Moonlight Jellies", "summer", (28,), "main",
             "summer28", "Beach", "high", "晚上 22:00 开始；也是季末，会和季末存档/备份同一天"),
    Festival("fall16", "星露谷展览会", "Stardew Valley Fair", "fall", (16,), "main", "fall16", "Town", "high"),
    Festival("fall27", "万灵节", "Spirit's Eve", "fall", (27,), "main", "fall27", "Town", "high",
             "晚上 22:00 开始，只能离开、没有主活动"),
    Festival("winter8", "冰雪节", "Festival of Ice", "winter", (8,), "main", "winter8", "Forest", "high"),
    Festival("winter25", "冬日星盛宴", "Feast of the Winter Star", "winter", (25,), "main", "winter25",
             "Town", "high"),
    Festival("desertfestival", "沙漠节", "Desert Festival", "spring", (15, 16, 17), "passive", None, "Desert",
             "medium", "1.6 新增；要先修好公交车才去得了沙漠。日期未在游戏数据里核对"),
    Festival("troutderby", "鳟鱼大赛", "Trout Derby", "summer", (20, 21), "passive", None, "Forest",
             "medium", "1.6 新增。日期未在游戏数据里核对"),
    Festival("squidfest", "鱿鱼节", "SquidFest", "winter", (12, 13), "passive", None, "Beach",
             "medium", "1.6 新增。日期未在游戏数据里核对"),
    Festival("nightmarket", "夜市", "Night Market", "winter", (15, 16, 17), "passive", None, "Beach",
             "medium", "日期未在游戏数据里核对"),
]

BY_KEY = {f.key: f for f in FESTIVALS}


def get(key: str) -> Festival:
    try:
        return BY_KEY[key]
    except KeyError:
        raise KeyError(f"unknown festival {key!r}; known: {', '.join(sorted(BY_KEY))}") from None


def main_festivals() -> List[Festival]:
    return [f for f in FESTIVALS if f.kind == "main"]


def festival_on(date: GameDate) -> List[Festival]:
    return [f for f in FESTIVALS if f.season == date.season and date.day in f.days]
