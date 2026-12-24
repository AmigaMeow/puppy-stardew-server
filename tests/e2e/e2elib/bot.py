"""Optional T2 test client hook.

The bench has no client of its own. T2 scenarios need a second game instance
(for example JunimoServer's test client container, spec 6.2 / evaluation
notes) driven by an external program. Set ``E2E_BOT_CMD`` to that program; it
is called as::

    <E2E_BOT_CMD split by shlex> <op> <json args>

and must exit 0 when the step is done (non-zero = failed; stderr is shown in
the report, cut to 300 characters). Without ``E2E_BOT_CMD`` every T2 scenario
is reported as skipped (coverage gap), never as passed.
"""

from __future__ import annotations

import json
import shlex
import subprocess
from typing import Any, Dict, Optional, Tuple


class BotDriver:
    def __init__(self, command: Optional[str]):
        self.argv = shlex.split(command) if command else []

    @property
    def available(self) -> bool:
        return bool(self.argv)

    def run(self, op: str, args: Optional[Dict[str, Any]] = None, timeout: float = 120.0) -> Tuple[bool, str]:
        if not self.argv:
            return False, "no test client configured (E2E_BOT_CMD)"
        cmd = self.argv + [op, json.dumps(args or {}, ensure_ascii=False)]
        try:
            proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=timeout, shell=False)
        except FileNotFoundError:
            return False, f"test client program not found: {self.argv[0]}"
        except subprocess.TimeoutExpired:
            return False, f"test client step {op} timed out after {timeout:.0f}s"
        if proc.returncode != 0:
            return False, f"test client step {op} failed (exit {proc.returncode}): " + \
                proc.stderr.decode("utf-8", errors="replace").strip()[:300]
        return True, f"test client step {op} done"
