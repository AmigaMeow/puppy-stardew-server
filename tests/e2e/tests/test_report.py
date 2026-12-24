import json

from e2elib.report import build_report, new_report_dir, render_summary, write_report


def _r(sid, status, category="smoke", **kw):
    d = {"id": sid, "title": "标题", "category": category, "tier": "T1", "status": status, "reason": "",
         "skipCode": "", "seconds": 1.0, "confidence": "high", "fixture": "current", "verdict": None,
         "actions": [], "startDate": None, "endDate": None, "versions": None, "artifacts": []}
    d.update(kw)
    return d


def test_report_files_and_chinese_summary(tmp_path):
    out = new_report_dir(tmp_path)
    assert new_report_dir(tmp_path) != out  # same second -> suffix
    results = [
        _r("festival_day_spring13", "PASSED", "festival"),
        _r("b", "FAILED", verdict={"passed": False, "signature": "fp:abc", "warnings": [],
                                   "checks": [{"name": "day_advanced", "passed": False, "detail": "x|y"}]}),
        _r("c", "SKIPPED", skipCode="SKIPPED_NO_BOT", reason="没有客户端"),
        _r("d", "ERROR", reason="备份失败"),
    ]
    baseline = tmp_path / "baseline.json"
    baseline.write_text(json.dumps({"results": [{"id": "b", "status": "PASSED"}]}))
    write_report(out, results, {"id": out.name, "config": {"transport": "docker"}}, baseline)
    rep = json.loads((out / "report.json").read_text(encoding="utf-8"))
    assert rep["counts"] == {"PASSED": 1, "FAILED": 1, "ERROR": 1, "SKIPPED": 1}
    assert rep["failureGroups"] == [{"signature": "fp:abc", "scenarios": ["b"]}]
    assert {"id": "b", "before": "PASSED", "now": "FAILED"} in rep["baselineDiff"]
    assert rep["festivalCoverage"]["spring13"]["passed"] == ["festival_day_spring13"]
    md = (out / "summary.md").read_text(encoding="utf-8")
    for text in ("# e2e 测试报告", "| 通过 | 失败 | 出错 | 跳过 |", "没有测试客户端（T2）", "失败按指纹归类",
                 "和基线比较", "彩蛋节", "x\\|y"):
        assert text in md


def test_summary_without_baseline():
    md = render_summary(build_report([_r("a", "PASSED")], {"id": "r"}))
    assert "没有基线文件" in md and "没有失败" in md
