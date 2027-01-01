"""
추천장인 (Wish Curator) GitHub Actions 리서치 워커.

Cloudflare Pages API에서 활성 카테고리를 조회해 v2 카테고리 마스터 분석을 수행하고,
결과를 POST /api/reports 로 전송한다.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.request
from pathlib import Path
from typing import Any


def build_report_payload(
    wish_item_id: str,
    report: dict[str, Any],
    report_markdown: str,
    diff_summary: str | None = None,
) -> dict[str, Any]:
    return {
        "wish_item_id": wish_item_id,
        "report": report,
        "report_markdown": report_markdown,
        "diff_summary": diff_summary,
    }


def post_report(
    api_base_url: str,
    api_token: str,
    payload: dict[str, Any],
    opener: Any | None = None,
) -> dict[str, Any]:
    url = f"{api_base_url.rstrip('/')}/api/reports"
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=data,
        method="POST",
        headers={
            "Authorization": f"Bearer {api_token}",
            "Content-Type": "application/json; charset=utf-8",
            "User-Agent": "wish-curator-worker/0.1",
        },
    )
    open_fn = opener or urllib.request.urlopen
    with open_fn(req, timeout=30) as resp:
        raw = resp.read().decode("utf-8")
        return json.loads(raw) if raw else {}


def fetch_active_items(
    api_base_url: str,
    api_token: str = "",
    opener: Any | None = None,
) -> list[dict[str, Any]]:
    url = f"{api_base_url.rstrip('/')}/api/items?status=active&all=1"
    headers = {"User-Agent": "wish-curator-worker/0.1"}
    if api_token:
        headers["Authorization"] = f"Bearer {api_token}"
    req = urllib.request.Request(url, method="GET", headers=headers)
    open_fn = opener or urllib.request.urlopen
    with open_fn(req, timeout=30) as resp:
        body = json.loads(resp.read().decode("utf-8"))
        return body.get("items", [])


def run_batch(
    api_base_url: str,
    api_token: str,
    gemini_api_key: str,
    target_item_ids: list[str] | None = None,
    max_items: int = 2,
) -> int:
    # prototype의 v2 카테고리 마스터 분석 엔진 재사용
    proto_dir = Path(__file__).resolve().parent.parent / "prototype"
    sys.path.insert(0, str(proto_dir))
    from google import genai
    import research as engine  # type: ignore

    items = fetch_active_items(api_base_url, api_token=api_token)
    if target_item_ids:
        target_set = set(target_item_ids)
        items = [it for it in items if it.get("id") in target_set]
    else:
        # 미분석 항목 우선, 그다음 가장 오래전에 분석된 항목 순으로 max_items개 로테이션
        items.sort(key=lambda it: it.get("last_researched_at") or "")
        items = items[:max_items]

    if not items:
        print("분석할 활성 카테고리가 없습니다.")
        return 0

    profile_path = proto_dir / "profile.example.json"
    profile = json.loads(profile_path.read_text(encoding="utf-8")) if profile_path.exists() else {}
    client = genai.Client(api_key=gemini_api_key)

    processed = 0
    for item in items:
        query = item["raw_text"]
        constraints = item.get("constraints") or []
        if constraints:
            query = f"{query} ({', '.join(constraints)})"
        print(f"리서치 시작: {item['id']} — {query}")
        plan = engine.stage1_plan(client, engine.DEFAULT_MODEL, query, profile)
        gathered, sources = engine.stage2_gather(client, engine.DEFAULT_MODEL, plan)
        report = engine.stage3_synthesize(client, engine.DEFAULT_MODEL, query, plan, gathered, sources)
        md = engine.render_markdown(report)
        payload = build_report_payload(
            wish_item_id=item["id"],
            report=report.model_dump(),
            report_markdown=md,
            diff_summary="정기 카테고리 마스터 업데이트",
        )
        post_report(api_base_url, api_token, payload)
        processed += 1
        print(f"리포트 전송 완료: {item['id']}")

    return processed


def main() -> None:
    parser = argparse.ArgumentParser(description="추천장인 리서치 워커")
    parser.add_argument("--api-url", default=os.environ.get("CURATOR_API_URL", ""))
    parser.add_argument("--api-token", default=os.environ.get("CURATOR_API_TOKEN", ""))
    parser.add_argument("--item-ids", default="", help="쉼표로 구분된 대상 item id 목록")
    parser.add_argument("--max-items", type=int, default=2)
    args = parser.parse_args()

    gemini_key = os.environ.get("GEMINI_API_KEY", "")
    if not args.api_url or not args.api_token or not gemini_key:
        print("ERROR: CURATOR_API_URL, CURATOR_API_TOKEN, GEMINI_API_KEY가 필요합니다.", file=sys.stderr)
        sys.exit(1)

    target_ids = [s.strip() for s in args.item_ids.split(",") if s.strip()] or None
    count = run_batch(args.api_url, args.api_token, gemini_key, target_ids, args.max_items)
    print(f"총 {count}건 처리 완료.")


if __name__ == "__main__":
    main()
