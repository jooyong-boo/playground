"""
추천장인 (Wish Curator) GitHub Actions 리서치 워커.

Cloudflare Pages API에서 활성 카테고리를 조회해 v2 카테고리 마스터 분석을 수행하고,
결과를 POST /api/reports 로 전송한다.
"""

from __future__ import annotations

import argparse
from datetime import datetime, timedelta, timezone
import json
import os
import sys
import urllib.request
from pathlib import Path
from typing import Any

DEFAULT_COOLDOWN_DAYS = 30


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


def select_items_for_research(
    items: list[dict[str, Any]],
    target_item_ids: list[str] | None = None,
    max_items: int = 2,
    cooldown_days: int = DEFAULT_COOLDOWN_DAYS,
    now: datetime | None = None,
) -> list[dict[str, Any]]:
    """미분석 항목 또는 cooldown_days 이상 지난 항목만 중복 카테고리 없이 선별."""
    if target_item_ids:
        target_set = set(target_item_ids)
        return [it for it in items if it.get("id") in target_set]

    ref_now = now or datetime.now(timezone.utc)
    cutoff = ref_now - timedelta(days=cooldown_days)

    eligible: list[dict[str, Any]] = []
    for it in items:
        last_str = it.get("last_researched_at")
        if not last_str:
            eligible.append(it)
            continue
        try:
            last_dt = datetime.fromisoformat(last_str.replace("Z", "+00:00"))
            if last_dt.tzinfo is None:
                last_dt = last_dt.replace(tzinfo=timezone.utc)
            if last_dt <= cutoff:
                eligible.append(it)
        except ValueError:
            eligible.append(it)

    eligible.sort(key=lambda it: it.get("last_researched_at") or "")
    deduped: list[dict[str, Any]] = []
    seen_cats: set[str] = set()
    for it in eligible:
        cat_key = (it.get("normalized_category") or it.get("raw_text") or "").strip().lower()
        if cat_key and cat_key in seen_cats:
            continue
        if cat_key:
            seen_cats.add(cat_key)
        deduped.append(it)
        if len(deduped) >= max_items:
            break
    return deduped


def run_batch(
    api_base_url: str,
    api_token: str,
    gemini_api_key: str,
    target_item_ids: list[str] | None = None,
    max_items: int = 2,
    cooldown_days: int = DEFAULT_COOLDOWN_DAYS,
) -> int:
    # prototype의 v2 카테고리 마스터 분석 엔진 재사용
    proto_dir = Path(__file__).resolve().parent.parent / "prototype"
    sys.path.insert(0, str(proto_dir))
    from google import genai
    import research as engine  # type: ignore

    items = fetch_active_items(api_base_url, api_token=api_token)
    items = select_items_for_research(
        items,
        target_item_ids=target_item_ids,
        max_items=max_items,
        cooldown_days=cooldown_days,
    )

    if not items:
        print(f"분석 대상이 없습니다 (모든 활성 항목이 최근 {cooldown_days}일 이내 분석 완료).")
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
    parser.add_argument("--cooldown-days", type=int, default=DEFAULT_COOLDOWN_DAYS)
    args = parser.parse_args()

    gemini_key = os.environ.get("GEMINI_API_KEY", "")
    if not args.api_url or not args.api_token or not gemini_key:
        print("ERROR: CURATOR_API_URL, CURATOR_API_TOKEN, GEMINI_API_KEY가 필요합니다.", file=sys.stderr)
        sys.exit(1)

    target_ids = [s.strip() for s in args.item_ids.split(",") if s.strip()] or None
    count = run_batch(
        args.api_url,
        args.api_token,
        gemini_key,
        target_ids,
        args.max_items,
        args.cooldown_days,
    )
    print(f"총 {count}건 처리 완료.")


if __name__ == "__main__":
    main()
