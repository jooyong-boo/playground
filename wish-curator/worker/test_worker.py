import json
from pathlib import Path

from worker import build_report_payload, post_report


class _FakeResponse:
    def __init__(self, body: dict):
        self._body = json.dumps(body).encode("utf-8")
        self.status = 201

    def read(self) -> bytes:
        return self._body

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False


def test_worker_builds_and_posts_report_payload():
    """[task:wish-curator-phase1:T-05] 리서치 워커(wish-curator/worker)가 카테고리 마스터 리포트를 /api/reports 계약 페이로드로 변환·전송한다."""
    demo_path = Path(__file__).resolve().parent.parent / "prototype/outputs/가습기-카테고리-마스터.json"
    report = json.loads(demo_path.read_text(encoding="utf-8"))

    payload = build_report_payload(
        wish_item_id="wish-humidifier",
        report=report,
        report_markdown="# 가습기",
        diff_summary="최초 분석",
    )
    assert payload["wish_item_id"] == "wish-humidifier"
    assert payload["report"]["category"] == "가습기"
    assert payload["report_markdown"] == "# 가습기"
    assert payload["diff_summary"] == "최초 분석"

    captured = {}

    def fake_opener(req, timeout=30):
        captured["url"] = req.full_url
        captured["auth"] = req.get_header("Authorization")
        captured["body"] = json.loads(req.data.decode("utf-8"))
        return _FakeResponse({"report": {"id": "rep-1", "version": 1}})

    res = post_report("https://curator.example", "secret-token", payload, opener=fake_opener)
    assert captured["url"] == "https://curator.example/api/reports"
    assert captured["auth"] == "Bearer secret-token"
    assert captured["body"]["wish_item_id"] == "wish-humidifier"
    assert res["report"]["version"] == 1
