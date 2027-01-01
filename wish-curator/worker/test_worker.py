from datetime import datetime, timezone
import json
from pathlib import Path
from types import SimpleNamespace

from worker import (
    build_report_payload,
    extract_json_object,
    post_report,
    run_subscription_cli,
    select_items_for_research,
)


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


def test_select_items_respects_30_day_cooldown_and_deduplicates():
    now = datetime(2027, 2, 1, 0, 0, tzinfo=timezone.utc)
    items = [
        {"id": "1", "normalized_category": "가습기", "last_researched_at": "2027-01-20T00:00:00Z"},  # 12일 전 -> 스킵
        {"id": "2", "normalized_category": "제습기", "last_researched_at": "2026-12-20T00:00:00Z"},  # 43일 전 -> 대상
        {"id": "3", "normalized_category": "공기청정기", "last_researched_at": None},  # 미분석 -> 최우선
        {"id": "4", "normalized_category": "공기청정기", "last_researched_at": None},  # 중복 카테고리 -> 스킵
    ]
    picked = select_items_for_research(items, max_items=2, cooldown_days=30, now=now)
    assert [p["id"] for p in picked] == ["3", "2"]


def test_extract_json_and_subscription_cli():
    raw = '여기가 결과입니다:\n```json\n{"category": "에어프라이어", "subtypes": []}\n```\n끝.'
    assert extract_json_object(raw)["category"] == "에어프라이어"

    seen_cmd = {}

    def fake_runner(cmd, **kwargs):
        seen_cmd["cmd"] = cmd
        return SimpleNamespace(returncode=0, stdout=raw, stderr="")

    parsed = run_subscription_cli("claude", "에어프라이어 분석", runner=fake_runner)
    assert seen_cmd["cmd"][:2] == ["claude", "-p"]
    assert parsed["category"] == "에어프라이어"


