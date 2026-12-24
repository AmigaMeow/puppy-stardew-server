"""Bench configuration.

Every value can be set with an environment variable (``E2E_*``) so that the
same settings apply to ``tests/e2e/run.py``, ``tools/make_fixture.py`` and the
optional live pytest smoke test.

Two transports:

- ``docker`` (default): paths are container paths from
  docs/hostguard/architecture.md ("容器内路径") and files are read and written
  with ``docker exec``.
- ``local``: paths are host paths. The data volumes are bind mounts
  (docker-compose.yml), so the defaults are the ``data/...`` folders below the
  project dir. The run dir is NOT a volume, so the local transport needs
  ``E2E_RUN_DIR`` (for example an extra bind mount of ``HOSTGUARD_RUN_DIR``).
"""

from __future__ import annotations

import os
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Dict, Mapping, Optional

REPO_ROOT = Path(__file__).resolve().parents[3]
E2E_DIR = REPO_ROOT / "tests" / "e2e"
SCENARIOS_DIR = E2E_DIR / "scenarios"
REPORTS_DIR = E2E_DIR / "reports"

CONTAINER_PATHS = {
    "run_dir": "/home/steam/.local/share/puppy-stardew/run",
    "hg_data_dir": "/home/steam/.local/share/puppy-stardew/logs/hostguard",
    "supervisor_dir": "/home/steam/.local/share/puppy-stardew/logs/supervisor",
    "smapi_log": "/home/steam/.config/StardewValley/ErrorLogs/SMAPI-latest.txt",
    "saves_dir": "/home/steam/.config/StardewValley/Saves",
    "backups_dir": "/home/steam/.local/share/puppy-stardew/backups",
}

# Relative to the project dir (where docker-compose.yml lives).
HOST_PATHS = {
    "run_dir": None,
    "hg_data_dir": "data/logs/hostguard",
    "supervisor_dir": "data/logs/supervisor",
    "smapi_log": "data/saves/ErrorLogs/SMAPI-latest.txt",
    "saves_dir": "data/saves/Saves",
    "backups_dir": "data/backups",
}

ENV_KEYS = {
    "run_dir": "E2E_RUN_DIR",
    "hg_data_dir": "E2E_HG_DATA_DIR",
    "supervisor_dir": "E2E_SUPERVISOR_DIR",
    "smapi_log": "E2E_SMAPI_LOG",
    "saves_dir": "E2E_SAVES_DIR",
    "backups_dir": "E2E_BACKUPS_DIR",
}

# The bench keeps its own safety backups apart from the Supervisor's
# backups/hostguard/ tree and from the panel's backups in the root folder
# (the panel deletes root-level .tar.gz files beyond MAX_BACKUPS).
E2E_BACKUP_SUBDIR = "e2e"


def _truthy(value: Optional[str]) -> bool:
    return (value or "").strip().lower() in ("1", "true", "yes", "on")


@dataclass
class BenchConfig:
    transport: str = "docker"  # "docker" | "local"
    container: str = "puppy-stardew"
    docker: str = "docker"
    docker_user: str = "steam"
    project_dir: Path = REPO_ROOT
    paths: Dict[str, Optional[str]] = field(default_factory=dict)
    report_dir: Path = REPORTS_DIR
    scenarios_dir: Path = SCENARIOS_DIR
    supervisor_api_port: int = 18701
    kill_pattern: str = "StardewModdingAPI"
    bot_cmd: Optional[str] = None  # optional external BotClient driver (T2)
    # Timing (seconds). Unit tests shrink these.
    poll_interval: float = 1.0
    command_timeout: float = 30.0
    command_min_interval: float = 5.5  # contract: same type at most once per 5 s
    exec_timeout: float = 30.0
    heartbeat_max_age: float = 20.0
    settle_seconds: float = 3.0
    backup_stable_timeout: float = 30.0

    def path(self, key: str) -> Optional[str]:
        return self.paths.get(key)

    def with_overrides(self, **kwargs) -> "BenchConfig":
        return replace(self, **kwargs)

    def describe(self) -> Dict[str, str]:
        """Non-secret summary written into reports."""
        out = {"transport": self.transport, "container": self.container}
        for key in ENV_KEYS:
            out[key] = str(self.path(key))
        out["botClient"] = "configured" if self.bot_cmd else "none"
        return out


def load_config(env: Optional[Mapping[str, str]] = None, **overrides) -> BenchConfig:
    """Build a config from environment variables plus explicit overrides (None = keep)."""
    env = os.environ if env is None else env
    project_dir = Path(env.get("E2E_PROJECT_DIR") or REPO_ROOT).resolve()
    transport = (overrides.pop("transport", None) or env.get("E2E_TRANSPORT") or "docker").strip().lower()
    if transport not in ("docker", "local"):
        raise ValueError(f"E2E_TRANSPORT must be 'docker' or 'local', got {transport!r}")

    paths: Dict[str, Optional[str]] = {}
    for key, env_key in ENV_KEYS.items():
        value = env.get(env_key)
        if value:
            paths[key] = value if transport == "docker" else str((project_dir / value).resolve())
        elif transport == "docker":
            paths[key] = CONTAINER_PATHS[key]
        else:
            rel = HOST_PATHS[key]
            paths[key] = str((project_dir / rel).resolve()) if rel else None
    if transport == "docker" and env.get("HOSTGUARD_RUN_DIR") and not env.get("E2E_RUN_DIR"):
        paths["run_dir"] = env["HOSTGUARD_RUN_DIR"]

    def host_path(env_key: str, default: Path) -> Path:
        value = env.get(env_key)
        return (project_dir / value).resolve() if value else default

    port = env.get("SUPERVISOR_API_PORT") or "18701"
    cfg = BenchConfig(
        transport=transport,
        container=env.get("E2E_CONTAINER") or "puppy-stardew",
        docker=env.get("E2E_DOCKER") or "docker",
        docker_user=env.get("E2E_DOCKER_USER") or "steam",
        project_dir=project_dir,
        paths=paths,
        report_dir=host_path("E2E_REPORT_DIR", REPORTS_DIR),
        scenarios_dir=host_path("E2E_SCENARIOS_DIR", SCENARIOS_DIR),
        supervisor_api_port=int(port) if port.isdigit() else 18701,
        kill_pattern=env.get("E2E_KILL_PATTERN") or "StardewModdingAPI",
        bot_cmd=env.get("E2E_BOT_CMD") or None,
    )
    if _truthy(env.get("E2E_FAST")):
        cfg.poll_interval = 0.5
    for key, value in overrides.items():
        if value is None:
            continue
        if not hasattr(cfg, key):
            raise TypeError(f"unknown config field {key}")
        setattr(cfg, key, value)
    return cfg
