"""pytest setup for the e2e bench.

``python3 -m pytest tests/e2e -q`` runs the offline unit tests in
``tests/e2e/tests/``. The live smoke test (``-m smoke``) only runs when
``E2E_LIVE=1`` is set and a server with HostGuard is reachable.
"""

import sys
from pathlib import Path

E2E_DIR = Path(__file__).resolve().parent
REPO_ROOT = E2E_DIR.parents[1]
for p in (E2E_DIR, E2E_DIR / "tests", REPO_ROOT / "tools"):
    if str(p) not in sys.path:
        sys.path.insert(0, str(p))

collect_ignore = ["run.py"]


def pytest_configure(config):
    config.addinivalue_line("markers", "smoke: live T1 smoke scenarios against a running server (E2E_LIVE=1)")
