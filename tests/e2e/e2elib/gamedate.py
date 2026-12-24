"""Stardew calendar arithmetic (4 seasons x 28 days)."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any, Dict, Optional

SEASONS = ("spring", "summer", "fall", "winter")
DAYS_PER_SEASON = 28


@dataclass(frozen=True, order=True)
class GameDate:
    year: int
    season_index: int
    day: int

    @property
    def season(self) -> str:
        return SEASONS[self.season_index]

    @classmethod
    def of(cls, season: str, day: int, year: int) -> "GameDate":
        season = str(season).lower()
        if season not in SEASONS:
            raise ValueError(f"unknown season {season!r}")
        if not 1 <= int(day) <= DAYS_PER_SEASON:
            raise ValueError(f"day must be 1..28, got {day}")
        if int(year) < 1:
            raise ValueError(f"year must be >= 1, got {year}")
        return cls(int(year), SEASONS.index(season), int(day))

    @classmethod
    def from_state(cls, date: Optional[Dict[str, Any]]) -> Optional["GameDate"]:
        """Parse the ``date`` object of the HostGuard state file (None-safe)."""
        if not isinstance(date, dict):
            return None
        try:
            return cls.of(date["season"], date["day"], date["year"])
        except (KeyError, TypeError, ValueError):
            return None

    @property
    def ordinal(self) -> int:
        """Days since spring 1 year 1, counting from 1."""
        return (self.year - 1) * 4 * DAYS_PER_SEASON + self.season_index * DAYS_PER_SEASON + self.day

    @classmethod
    def from_ordinal(cls, ordinal: int) -> "GameDate":
        if ordinal < 1:
            raise ValueError("date before spring 1, year 1")
        n = ordinal - 1
        year, rest = divmod(n, 4 * DAYS_PER_SEASON)
        season_index, day0 = divmod(rest, DAYS_PER_SEASON)
        return cls(year + 1, season_index, day0 + 1)

    def plus_days(self, days: int) -> "GameDate":
        return GameDate.from_ordinal(self.ordinal + days)

    def to_dict(self) -> Dict[str, Any]:
        return {"season": self.season, "day": self.day, "year": self.year}

    def __str__(self) -> str:
        return f"{self.season} {self.day}, year {self.year}"
