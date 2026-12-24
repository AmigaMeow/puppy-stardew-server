import subprocess
import sys
from pathlib import Path

import yaml

E2E = Path(__file__).resolve().parents[1]
RUN = E2E / "run.py"
ROOT = E2E.parents[1]


def _run(*args):
    return subprocess.run([sys.executable, "-B", str(RUN), *args], stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                          universal_newlines=True, timeout=60)


def test_dry_run_validates_everything_offline():
    p = _run("--dry-run")
    assert p.returncode == 0, p.stdout + p.stderr
    assert "离线检查通过" in p.stdout and "festival_day_spring13" in p.stdout


def test_dry_run_fails_on_bad_scenario(tmp_path):
    (tmp_path / "bad.yaml").write_text(yaml.safe_dump({"schemaVersion": 1, "id": "bad"}))
    p = _run("--dry-run", "--scenarios-dir", str(tmp_path))
    assert p.returncode == 2 and "离线检查没通过" in p.stdout


def test_unknown_id_is_an_error():
    p = _run("--dry-run", "--id", "does_not_exist")
    assert p.returncode == 2


def test_list_needs_no_server():
    p = _run("--list", "--smoke")
    assert p.returncode == 0 and "smoke_state_heartbeat" in p.stdout


def test_enumerate_check_passes():
    p = subprocess.run([sys.executable, "-B", str(ROOT / "tools" / "enumerate_scenarios.py"), "--check"],
                       stdout=subprocess.PIPE, universal_newlines=True, timeout=60)
    assert p.returncode == 0, p.stdout
    assert "检查通过" in p.stdout


def test_real_run_path_against_fake_server(tmp_path, monkeypatch):
    """run.py main() end to end, with the fake HostGuard as the transport."""
    import importlib.util
    import json

    from e2e_fakes import FakeHostGuard

    spec = importlib.util.spec_from_file_location("e2e_run_main", str(RUN))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    fake = FakeHostGuard(tmp_path / "srv")
    cfg = fake.config(report_dir=tmp_path / "reports")
    monkeypatch.setattr(mod, "load_config", lambda **kw: cfg)
    monkeypatch.setattr(mod, "make_transport", lambda c: fake)
    code = mod.main(["--id", "advance_day_basic", "--id", "ip_join_bot", "--id", "smoke_ipc_dump_snapshot"])
    assert code == 0
    (out,) = list((tmp_path / "reports").iterdir())
    rep = json.loads((out / "report.json").read_text(encoding="utf-8"))
    assert rep["counts"] == {"PASSED": 2, "FAILED": 0, "ERROR": 0, "SKIPPED": 1}
    assert rep["run"]["backup"] and "/backups/e2e/" in rep["run"]["backup"]
    assert "# e2e 测试报告" in (out / "summary.md").read_text(encoding="utf-8")
    fake.reject["test_sleep_host"] = "not_in_bed"
    assert mod.main(["--id", "advance_day_basic"]) == 1
