"""Live T1 smoke run (spec 6.8: ``pytest tests/e2e -m smoke``).

Needs a running server with HostGuard; skipped unless ``E2E_LIVE=1``. Uses
the same settings as run.py (``E2E_TRANSPORT``, ``E2E_CONTAINER`` ...). The
smoke scenarios include advance_day_basic and backup_after_save, which change
the save date, so they also need ``E2E_ASSUME_TESTMODE=1`` unless the state
file reports TestMode; the runner backs up the save first.
"""

import os

import pytest

from e2elib.config import load_config
from e2elib.report import new_report_dir, write_report
from e2elib.runner import ERROR, FAILED, RunOptions, Runner
from e2elib.scenarios import load_all, select
from e2elib.transport import make_transport


@pytest.mark.smoke
@pytest.mark.skipif(os.environ.get("E2E_LIVE") != "1", reason="需要真实服务器：设置 E2E_LIVE=1")
def test_live_smoke():
    cfg = load_config()
    transport = make_transport(cfg)
    runner = Runner(cfg, transport, RunOptions(assume_testmode=os.environ.get("E2E_ASSUME_TESTMODE") == "1"))
    results = runner.run(select(load_all(cfg.scenarios_dir), smoke=True))
    out = new_report_dir(cfg.report_dir)
    write_report(out, results, {"id": out.name, "config": cfg.describe(), "backup": runner.backup_path})
    bad = [f"{r.id}: {r.reason}" for r in results if r.status in (FAILED, ERROR)]
    assert not bad, f"报告：{out / 'summary.md'}\n" + "\n".join(bad)
