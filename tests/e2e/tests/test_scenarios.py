import copy

import pytest
import yaml

from e2elib import catalog
from e2elib.config import SCENARIOS_DIR
from e2elib.scenarios import load_dir, select, validate_scenario

import enumerate_scenarios


@pytest.fixture(scope="module")
def loaded():
    return load_dir(SCENARIOS_DIR)


def test_all_repo_scenarios_are_valid(loaded):
    scenarios, errors = loaded
    assert errors == []
    assert len(scenarios) >= 50


def test_generated_files_are_up_to_date():
    assert enumerate_scenarios.generated_problems(SCENARIOS_DIR) == []


def test_every_coverage_topic_has_a_scenario(loaded):
    scenarios, _ = loaded
    missing = [label for _k, label, ids in catalog.coverage(scenarios) if not ids]
    assert missing == []


def test_required_topics_present(loaded):
    ids = {s.id for s in loaded[0]}
    for sid in ("wedding_day", "night_ship_menu", "night_levelup_menu", "mail_letter_menu", "stuck_menu_recovery",
                "restart_l5", "restart_limit_halted", "backup_after_save", "chat_event", "chat_unstick",
                "chat_restart_vote", "ip_join_listen", "ip_join_bot", "festival_day_spring13", "year_end"):
        assert sid in ids


def test_festival_scenarios_never_set_festival_day_directly(loaded):
    for s in loaded[0]:
        if s.category in ("festival", "passive_festival") or s.id.startswith("restart_on_festival"):
            assert s.fixture == "current" or s.fixture.startswith("day_before_"), s.id
            if s.fixture.startswith("day_before_"):
                assert any(a["action"] == "advance_day" for a in s.actions), s.id


def test_smoke_selection(loaded):
    smoke = select(loaded[0], smoke=True)
    assert 4 <= len(smoke) <= 8
    assert all(s.tier == "T1" and "destructive" not in s.markers for s in smoke)


def test_requirements(loaded):
    by_id = {s.id: s for s in loaded[0]}
    assert by_id["smoke_state_heartbeat"].requirements == []
    assert "testmode" in by_id["festival_day_spring13"].requirements
    assert set(by_id["restart_l5"].requirements) >= {"destructive", "docker"}
    assert "bot" in by_id["ip_join_bot"].requirements
    assert "writes_save" in by_id["save_now_idle"].requirements


GOOD = {
    "schemaVersion": 1, "id": "x", "title": "t", "category": "smoke", "tier": "T1", "fixture": "current",
    "actions": [{"action": "sleep", "seconds": 1}], "expect": {"final_state": "ACTIVE"}, "timeout_seconds": 10,
}


def _bad(**changes):
    d = copy.deepcopy(GOOD)
    d.update(changes)
    return validate_scenario(d, "x")


def test_validator_accepts_minimal():
    assert validate_scenario(copy.deepcopy(GOOD), "x") == []


@pytest.mark.parametrize("changes,needle", [
    ({"id": "y"}, "file name"),
    ({"tier": "T3"}, "tier"),
    ({"fixture": "date_spring_30"}, "fixture"),
    ({"actions": [{"action": "explode"}]}, "unknown action"),
    ({"actions": [{"action": "wait_state", "states": ["DANCING"]}]}, "known states"),
    ({"actions": [{"action": "hostguard_command", "type": "test_console"}]}, "console"),
    ({"actions": [{"action": "console", "name": "debug"}]}, "whitelisted"),
    ({"actions": [{"action": "bot", "do": "join"}]}, "T2"),
    ({"actions": [{"action": "kill_game"}]}, "destructive"),
    ({"actions": [{"action": "hostguard_command", "type": "force_level", "args": {"level": "L5"}}]}, "destructive"),
    ({"actions": [{"action": "sleep"}]}, "needs 'seconds'"),
    ({"setup": ["rm -rf /"]}, "whitelist"),
    ({"expect": {"required_events": ["party"]}}, "unknown event type"),
    ({"expect": {"no_log_patterns": ["("]}}, "regex"),
    ({"expect": {"pid_changed": True}}, "wait_restart"),
    ({"expect": {"final_date": {"day": 30}}}, "1..28"),
    ({"markers": ["smoke", "destructive"]}, "smoke"),
    ({"preconditions": ["magic"]}, "precondition"),
    ({"surprise": 1}, "unknown key"),
])
def test_validator_rejects(changes, needle):
    errors = _bad(**changes)
    assert errors and any(needle in e for e in errors), errors


def test_bad_file_reported_by_load_dir(tmp_path):
    (tmp_path / "x.yaml").write_text(yaml.safe_dump(GOOD))
    (tmp_path / "broken.yaml").write_text("id: [unclosed\n")
    scs, errs = load_dir(tmp_path)
    assert [s.id for s in scs] == ["x"] and len(errs) == 1 and "broken.yaml" in errs[0]
