"""
추천장인 (Wish Curator) 리서치 워커.

지원 엔진:
  - api    : Gemini API (GEMINI_API_KEY 필요)
  - claude : Claude Code 구독 CLI (`claude -p`) — API 비용 $0
  - agy    : Gemini Antigravity 구독 CLI (`agy -p`) — API 비용 $0
  - codex  : Codex 구독 CLI (`codex exec`) — API 비용 $0

Cloudflare Pages API에서 미분석 또는 30일 이상 지난 활성 카테고리를 조회해
카테고리 마스터 분석을 수행하고 결과를 POST /api/reports 로 전송한다.
"""

from __future__ import annotations

import argparse
from datetime import datetime, timedelta, timezone
import json
import os
import re
import subprocess
import sys
import urllib.request
from pathlib import Path
from typing import Any

DEFAULT_COOLDOWN_DAYS = 30
SUBSCRIPTION_ENGINES = ("claude", "agy", "codex")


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
            "User-Agent": "wish-curator-worker/0.2",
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
    headers = {"User-Agent": "wish-curator-worker/0.2"}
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


def extract_json_object(raw_text: str) -> dict[str, Any]:
    """구독 CLI 응답 텍스트(코드 펜스·설명 포함 가능)에서 최외곽 JSON 객체를 추출."""
    fence = re.search(r"```(?:json)?\s*(\{[\s\S]*?\})\s*```", raw_text)
    if fence:
        return json.loads(fence.group(1))
    start = raw_text.find("{")
    end = raw_text.rfind("}")
    if start != -1 and end > start:
        return json.loads(raw_text[start : end + 1])
    raise ValueError("응답에서 유효한 JSON 객체를 찾을 수 없습니다.")


def build_subscription_prompt(query: str, schema_json: str) -> str:
    return f"""
너는 한국 소비자를 위한 '추천장인' 카테고리 마스터 애널리스트다.
웹 검색으로 최신 한국 시장 정보(인기 모델, 커뮤니티 실사용 고질병, 유튜브 비교 결론, 시세)를 조사한 뒤,
아래 JSON 스키마에 정확히 맞는 JSON 객체만 출력하라. (설명 문장 없이 JSON 코드 블록만 출력)

[분석 대상 카테고리]
{query}

[규칙]
1. 세부 유형(subtypes) 3~4개, 상황별 선택 가이드(decision_matrix) 4개 내외, 유형별 대표 인기 모델 2~3개씩(총 6~10개), 커뮤니티/유튜브 VS 대결 구도(vs_debates) 3건을 채워라.
2. 실제 한국에서 많이 사는 현실적인 국민템·가성비·대표 모델 위주로 선정하고, 협찬성 찬양은 배제하라.
3. 확인된 실제 출처 URL만 sources/source_url에 넣고, 불확실한 URL은 빈 문자열로 두라.
4. 자연스러운 한국어로 작성하라.

[JSON 스키마]
{schema_json}
""".strip()


def run_subscription_cli(
    engine_name: str,
    prompt: str,
    runner: Any | None = None,
) -> dict[str, Any]:
    if engine_name == "claude":
        cmd = ["claude", "-p", prompt]
    elif engine_name == "agy":
        cmd = ["agy", "-p", prompt]
    elif engine_name == "codex":
        cmd = ["codex", "exec", prompt]
    else:
        raise ValueError(f"지원하지 않는 구독 엔진: {engine_name}")

    run_fn = runner or subprocess.run
    proc = run_fn(cmd, capture_output=True, text=True, timeout=300)
    if proc.returncode != 0:
        raise RuntimeError(f"{engine_name} CLI 실행 실패 (exit {proc.returncode}): {proc.stderr[:300]}")
    return extract_json_object(proc.stdout)


def run_batch(
    api_base_url: str,
    api_token: str,
    engine_mode: str = "api",
    gemini_api_key: str = "",
    target_item_ids: list[str] | None = None,
    max_items: int = 2,
    cooldown_days: int = DEFAULT_COOLDOWN_DAYS,
) -> int:
    proto_dir = Path(__file__).resolve().parent.parent / "prototype"
    sys.path.insert(0, str(proto_dir))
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
    client = None
    if engine_mode == "api":
        from google import genai

        client = genai.Client(api_key=gemini_api_key)

    schema_json = json.dumps(engine.CategoryMasterReport.model_json_schema(), ensure_ascii=False)
    processed = 0

    for item in items:
        query = item["raw_text"]
        constraints = item.get("constraints") or []
        if constraints:
            query = f"{query} ({', '.join(constraints)})"
        print(f"[{engine_mode}] 리서치 시작: {item['id']} — {query}")

        if engine_mode == "api":
            plan = engine.stage1_plan(client, engine.DEFAULT_MODEL, query, profile)
            gathered, sources = engine.stage2_gather(client, engine.DEFAULT_MODEL, plan)
            report = engine.stage3_synthesize(client, engine.DEFAULT_MODEL, query, plan, gathered, sources)
        else:
            prompt = build_subscription_prompt(query, schema_json)
            raw_obj = run_subscription_cli(engine_mode, prompt)
            raw_obj.setdefault("raw_query", query)
            report = engine.CategoryMasterReport.model_validate(raw_obj)

        md = engine.render_markdown(report)
        payload = build_report_payload(
            wish_item_id=item["id"],
            report=report.model_dump(),
            report_markdown=md,
            diff_summary=f"{engine_mode} 정기 카테고리 마스터 업데이트",
        )
        post_report(api_base_url, api_token, payload)
        processed += 1
        print(f"리포트 전송 완료: {item['id']}")

    return processed


def main() -> None:
    parser = argparse.ArgumentParser(description="추천장인 리서치 워커")
    parser.add_argument("--api-url", default=os.environ.get("CURATOR_API_URL", "https://wish-curator.pages.dev"))
    parser.add_argument("--api-token", default=os.environ.get("CURATOR_API_TOKEN", ""))
    parser.add_argument(
        "--engine",
        choices=("api", *SUBSCRIPTION_ENGINES),
        default="api",
        help="리서치 엔진 (api=Gemini API, claude/agy/codex=로컬 구독 CLI)",
    )
    parser.add_argument("--item-ids", default="", help="쉼표로 구분된 대상 item id 목록")
    parser.add_argument("--max-items", type=int, default=2)
    parser.add_argument("--cooldown-days", type=int, default=DEFAULT_COOLDOWN_DAYS)
    args = parser.parse_args()

    gemini_key = os.environ.get("GEMINI_API_KEY", "")
    if not args.api_url or not args.api_token:
        print("ERROR: CURATOR_API_URL, CURATOR_API_TOKEN이 필요합니다.", file=sys.stderr)
        sys.exit(1)
    if args.engine == "api" and not gemini_key:
        print("ERROR: --engine api 모드에서는 GEMINI_API_KEY가 필요합니다.", file=sys.stderr)
        sys.exit(1)

    target_ids = [s.strip() for s in args.item_ids.split(",") if s.strip()] or None
    count = run_batch(
        api_base_url=args.api_url,
        api_token=args.api_token,
        engine_mode=args.engine,
        gemini_api_key=gemini_key,
        target_item_ids=target_ids,
        max_items=args.max_items,
        cooldown_days=args.cooldown_days,
    )
    print(f"총 {count}건 처리 완료.")


if __name__ == "__main__":
    main()
