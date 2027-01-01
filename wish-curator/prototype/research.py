"""
추천장인 (Wish Curator) 리서치 엔진 프로토타입 v2 — 카테고리 마스터 분석.

큰 카테고리(가습기, 공기청정기, 제습기, 멀티탭 등)를 입력하면
세부 유형 분류 -> 상황별 선택 가이드 -> 유형별 대표 인기 모델 비교(총 6~10개) ->
커뮤니티/유튜브 VS 대결 구도 -> 구매 타이밍/체크리스트까지 체계적으로 분석한다.

사용법:
  uv run python research.py "가습기"
  uv run python research.py "공기청정기" --profile profile.example.json
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime
from pathlib import Path
from typing import Any

from google import genai
from google.genai import types
from pydantic import BaseModel, Field

DEFAULT_MODEL = "gemini-3.5-flash"


# ---------------------------------------------------------------------------
# Stage 1 스키마: 카테고리 분류 & 조사 계획
# ---------------------------------------------------------------------------
class CategoryPlan(BaseModel):
    category: str = Field(description="정규화된 큰 카테고리명 (예: 가습기, 공기청정기, 제습기)")
    subtypes: list[str] = Field(
        description="이 카테고리를 나누는 핵심 세부 유형 3~4개 (예: 가열식, 자연기화식, 초음파식, 복합식)"
    )
    comparison_axes: list[str] = Field(
        description="이 카테고리 전체를 비교할 때 핵심 평가 기준 4~5개"
    )
    market_lineup_query: str = Field(
        description="세부 유형별 한국 시장 실제 인기 대표 모델 2~3개씩, 가격대, 핵심 스펙을 찾기 위한 검색 지시"
    )
    community_vs_query: str = Field(
        description="클리앙·뽐뿌·더쿠·디시·레딧 등에서 실제 많이 비교하는 A vs B 대결 구도와 인기 모델별 고질병 검색 지시"
    )
    youtube_review_query: str = Field(
        description="노써치 등 주요 한국 유튜브 비교 리뷰에서 측정한 실측치(소음·성능·유지비)와 선택 기준 검색 지시"
    )


# ---------------------------------------------------------------------------
# Stage 3 스키마: 카테고리 마스터 분석 리포트
# ---------------------------------------------------------------------------
class SubtypeOverview(BaseModel):
    name: str = Field(description="세부 유형명 (예: 가열식)")
    how_it_works: str = Field(description="작동 방식 핵심 1줄")
    pros: str = Field(description="핵심 장점 요약")
    cons: str = Field(description="핵심 단점/주의점 요약")
    maintenance: str = Field(description="세척·유지비(전기세/필터) 수준")
    best_for: str = Field(description="어떤 공간/사람에게 가장 맞는지")


class DecisionRule(BaseModel):
    situation: str = Field(description="사용자 상황/우선순위 (예: 침실 수면용 + 세척 귀찮음)")
    recommended_subtype: str = Field(description="추천 세부 유형")
    representative_models: list[str] = Field(description="해당 상황에서 먼저 볼 대표 모델 1~2개")
    reason: str = Field(description="왜 이 선택이 맞는지 1~2줄")


class SpecEntry(BaseModel):
    axis: str
    value: str


class ModelCard(BaseModel):
    model: str = Field(description="정확한 모델명 (브랜드 + 모델명/세대)")
    position: str = Field(description="이 유형 안에서의 포지션 (예: 국민템, 가성비, 저소음, 프리미엄)")
    price_display: str = Field(description="한국 시장 실구매 시세 (예: 약 15~18만원)")
    price_krw: int | None = Field(default=None, description="대략적인 원화 기준가 숫자 (불확실하면 null)")
    specs: list[SpecEntry] = Field(description="카테고리 핵심 비교 기준별 스펙/평가")
    pros: list[str] = Field(description="실사용 핵심 장점 2~3개")
    cons_and_issues: list[str] = Field(description="커뮤니티에서 지적되는 실사용 단점·고질병 2~3개")


class SubtypeLineup(BaseModel):
    subtype: str = Field(description="세부 유형명")
    one_line_verdict: str = Field(description="이 유형 시장 판도 한 줄 요약")
    models: list[ModelCard] = Field(description="이 유형의 실제 인기 대표 모델 2~3개")


class VsDebate(BaseModel):
    title: str = Field(description="구매 직전 가장 많이 고민하는 대결 구도 (예: 조지루시 vs 스테나)")
    key_difference: str = Field(description="둘의 결정적 차이점 요약")
    community_and_youtube_verdict: str = Field(description="커뮤니티 실사용 여론 및 유튜브 비교 결론")
    choose_a_if: str = Field(description="A를 골라야 하는 경우")
    choose_b_if: str = Field(description="B를 골라야 하는 경우")
    source_title: str = Field(description="참고한 대표 출처 제목/채널명")
    source_url: str = Field(description="검증된 출처 목록 중 일치하는 URL, 없으면 빈 문자열")


class SourceRef(BaseModel):
    title: str
    url: str


class CategoryMasterReport(BaseModel):
    raw_query: str
    category: str
    comparison_axes: list[str]
    executive_summary: str = Field(description="이 카테고리 구매 시 가장 먼저 알아야 할 핵심 요약 2~3문장")
    subtypes: list[SubtypeOverview]
    decision_matrix: list[DecisionRule]
    subtype_lineups: list[SubtypeLineup]
    vs_debates: list[VsDebate]
    must_check_before_buy: list[str]
    market_timing: str = Field(description="현시점 시세·계절성·신제품 동향 요약")
    limitations: list[str]
    sources: list[SourceRef]


# ---------------------------------------------------------------------------
# 유틸리티: 출처 추출 & 리다이렉트 해제
# ---------------------------------------------------------------------------
def resolve_redirect_url(url: str, timeout: float = 3.0) -> str:
    """Google grounding redirect URL을 실제 원문 URL로 해석 (실패 시 원본 반환)."""
    if "vertexaisearch.cloud.google.com/grounding-api-redirect/" not in url:
        return url
    req = urllib.request.Request(url, method="HEAD", headers={"User-Agent": "Mozilla/5.0"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.geturl() or url
    except Exception:
        return url


def extract_grounding_sources(response: Any) -> list[dict[str, str]]:
    """Gemini Search Grounding 메타데이터에서 실제 출처 URL 목록 추출."""
    raw_sources: list[dict[str, str]] = []
    seen: set[str] = set()
    candidates = getattr(response, "candidates", None) or []
    for cand in candidates:
        gm = getattr(cand, "grounding_metadata", None)
        if not gm:
            continue
        chunks = getattr(gm, "grounding_chunks", None) or []
        for chunk in chunks:
            web = getattr(chunk, "web", None)
            if not web:
                continue
            url = getattr(web, "uri", None) or ""
            title = getattr(web, "title", None) or url
            if url and url not in seen:
                seen.add(url)
                raw_sources.append({"title": title, "url": url})
    return raw_sources


def resolve_sources_batch(sources: list[dict[str, str]], limit: int = 25) -> list[dict[str, str]]:
    subset = sources[:limit]
    with ThreadPoolExecutor(max_workers=8) as pool:
        resolved_urls = list(pool.map(resolve_redirect_url, [s["url"] for s in subset]))
    result: list[dict[str, str]] = []
    seen: set[str] = set()
    for src, final_url in zip(subset, resolved_urls):
        if final_url not in seen:
            seen.add(final_url)
            result.append({"title": src["title"], "url": final_url})
    return result


# ---------------------------------------------------------------------------
# 파이프라인 단계
# ---------------------------------------------------------------------------
def stage1_plan(
    client: genai.Client,
    model: str,
    raw_query: str,
    profile: dict[str, Any],
) -> CategoryPlan:
    prompt = f"""
너는 노써치(Nosearch) 수준의 깐깐한 가전·소비재 카테고리 분석 플래너다.
사용자가 입력한 큰 카테고리를 체계적으로 해부하기 위한 분류와 조사 계획을 JSON으로 작성하라.

[사용자 입력]
{raw_query}

[개인 구매 성향 참고]
{json.dumps(profile, ensure_ascii=False, indent=2)}

규칙:
- 특정 모델 3개만 고르는 게 아니라, 이 카테고리 시장 전체를 나누는 핵심 세부 유형 3~4개(subtypes)를 먼저 정의하라.
- 만약 사용자가 특정 세부 조건을 안 적었다면, 개인 성향 때문에 한쪽 유형으로만 편향되지 말고 한국 소비자가 실제로 가장 많이 사는 메인스트림 유형을 빠짐없이 포함하라.
- comparison_axes는 이 카테고리에서 구매 만족도를 가르는 핵심 비교 기준 4~5개로 작성하라.
- 검색 지시는 한국 시장(2025~2026년 기준) 실제 인기 모델(다나와·쿠팡·클리앙·뽐뿌·노써치 등)을 찾도록 구체적으로 작성하라.
""".strip()

    resp = client.models.generate_content(
        model=model,
        contents=prompt,
        config=types.GenerateContentConfig(
            response_mime_type="application/json",
            response_schema=CategoryPlan,
            temperature=0.2,
        ),
    )
    return CategoryPlan.model_validate_json(resp.text)


def run_grounded_search(
    client: genai.Client,
    model: str,
    lane_name: str,
    instruction: str,
    plan: CategoryPlan,
) -> dict[str, Any]:
    prompt = f"""
너는 '{lane_name}' 전문 리서처다. 반드시 Google 검색을 사용해 최신(2025~2026년) 한국 시장 기준의 실제 사실만 조사하라.

[카테고리]
{plan.category}

[세부 유형]
{", ".join(plan.subtypes)}

[핵심 비교 기준]
{", ".join(plan.comparison_axes)}

[조사 지시]
{instruction}

규칙:
- 네이버 블로그 체험단·협찬성 찬양 글은 배제하라.
- 각 세부 유형별로 한국 소비자가 실제로 많이 사는 인기 모델(국민템, 가성비, 대표 모델)의 정확한 모델명, 실구매 가격대, 핵심 스펙, 커뮤니티 실사용 고질병을 빠짐없이 수집하라.
- 너무 고가(100만원 이상 하이엔드)만 치우치지 말고, 실제 판매량이 높은 현실적인 가격대 모델들을 중심으로 조사하라.
- 유튜브 비교 리뷰가 있다면 채널명/영상 핵심 결론과 실측 수치(소음 dB, 전력 W, 용량 등)를 함께 정리하라.
""".strip()

    resp = client.models.generate_content(
        model=model,
        contents=prompt,
        config=types.GenerateContentConfig(
            tools=[types.Tool(google_search=types.GoogleSearch())],
            temperature=0.2,
        ),
    )
    return {
        "lane": lane_name,
        "notes": resp.text or "",
        "sources": extract_grounding_sources(resp),
    }


def stage2_gather(
    client: genai.Client,
    model: str,
    plan: CategoryPlan,
) -> tuple[list[dict[str, Any]], list[dict[str, str]]]:
    lanes = [
        ("유형별 인기 라인업·스펙·시세", plan.market_lineup_query),
        ("커뮤니티 실사용 여론·VS 대결·고질병", plan.community_vs_query),
        ("유튜브 비교 리뷰·실측 데이터", plan.youtube_review_query),
    ]
    with ThreadPoolExecutor(max_workers=3) as pool:
        futures = [
            pool.submit(run_grounded_search, client, model, name, q, plan)
            for name, q in lanes
        ]
        gathered = [f.result() for f in futures]

    merged_sources: list[dict[str, str]] = []
    seen: set[str] = set()
    for g in gathered:
        for s in g["sources"]:
            if s["url"] not in seen:
                seen.add(s["url"])
                merged_sources.append(s)

    resolved = resolve_sources_batch(merged_sources, limit=25)
    return gathered, resolved


def stage3_synthesize(
    client: genai.Client,
    model: str,
    raw_query: str,
    plan: CategoryPlan,
    gathered: list[dict[str, Any]],
    resolved_sources: list[dict[str, str]],
) -> CategoryMasterReport:
    evidence_blocks = [f"### [{g['lane']}]\n{g['notes']}\n" for g in gathered]

    prompt = f"""
너는 한국 소비자를 위한 '추천장인' 카테고리 마스터 애널리스트다.
아래 수집된 멀티 소스 근거를 바탕으로, 사용자가 '{plan.category}' 카테고리 전체 구조를 이해하고
자기 기준에 맞는 제품을 바로 고를 수 있도록 체계적인 마스터 분석 리포트를 JSON으로 작성하라.

[사용자 원문]
{raw_query}

[카테고리 / 세부 유형]
{plan.category} / {", ".join(plan.subtypes)}

[핵심 비교 기준]
{json.dumps(plan.comparison_axes, ensure_ascii=False)}

[수집된 근거]
{chr(10).join(evidence_blocks)}

[검증된 출처 목록 (URL은 반드시 이 목록 안에서만 인용할 것)]
{json.dumps(resolved_sources, ensure_ascii=False, indent=2)}

엄격한 규칙:
1. subtypes에는 {plan.subtypes} 각 유형의 원리·장단점·유지비/세척·추천 상황을 한눈에 비교 가능하게 정리하라.
2. decision_matrix에는 실제 소비자가 자주 마주치는 상황 4~5개(예: 원룸/침실, 거실 대용량, 세척 귀찮음, 전기세/예산 민감 등)를 제시하고, 각 상황별 추천 유형과 대표 모델 1~2개를 매칭하라.
3. subtype_lineups에는 각 세부 유형별로 한국 시장에서 실제로 많이 팔리는 현실적인 대표 모델 2~3개씩(전체 총 6~10개)을 비교하라.
   - 각 모델의 specs에는 핵심 비교 기준({", ".join(plan.comparison_axes)})을 빠짐없이 채워라.
   - cons_and_issues에는 스펙표에 없는 커뮤니티 실사용 단점·고질병을 구체적으로 적어라.
4. vs_debates에는 구매 직전 커뮤니티·유튜브에서 실제로 가장 많이 고민하는 대결 구도 3~4개(예: 'A 모델 vs B 모델', '유형 X vs 유형 Y')를 정리하라.
5. source_url과 sources에는 반드시 [검증된 출처 목록]에 있는 URL만 사용하라. 없는 URL을 지어내지 마라.
6. 불필요한 영단어 혼용(예: periodic, Pick 등)을 피하고 자연스럽고 명확한 한국어로 작성하라.
""".strip()

    resp = client.models.generate_content(
        model=model,
        contents=prompt,
        config=types.GenerateContentConfig(
            response_mime_type="application/json",
            response_schema=CategoryMasterReport,
            temperature=0.2,
        ),
    )
    report = CategoryMasterReport.model_validate_json(resp.text)

    valid_urls = {s["url"] for s in resolved_sources}
    report.sources = [s for s in report.sources if s.url in valid_urls]
    if not report.sources:
        report.sources = [SourceRef(**s) for s in resolved_sources[:12]]
    return report


def naver_shopping_url(model_name: str) -> str:
    return f"https://search.shopping.naver.com/search/all?query={urllib.parse.quote(model_name)}"


def danawa_url(model_name: str) -> str:
    return f"https://search.danawa.com/dsearch.php?k1={urllib.parse.quote(model_name)}"


def render_markdown(report: CategoryMasterReport) -> str:
    now_str = datetime.now().strftime("%Y-%m-%d %H:%M")
    axes = report.comparison_axes
    total_models = sum(len(s.models) for s in report.subtype_lineups)

    lines: list[str] = [
        f"# 🧭 {report.category} 카테고리 마스터 분석 리포트",
        "",
        f"- **원문 메모**: `{report.raw_query}`",
        f"- **분석 범위**: 세부 유형 {len(report.subtypes)}개 · 대표 인기 모델 {total_models}개 · 핵심 VS 쟁점 {len(report.vs_debates)}건",
        f"- **생성 시각**: {now_str}",
        "",
        f"> **핵심 요약**: {report.executive_summary}",
        "",
        "---",
        "",
        "## 1. 세부 유형 한눈에 비교",
        "",
        "| 유형 | 작동 방식 | 핵심 장점 | 핵심 단점 | 세척·유지비 | 추천 대상 |",
        "|---|---|---|---|---|---|",
    ]
    for st in report.subtypes:
        lines.append(
            f"| **{st.name}** | {st.how_it_works} | {st.pros} | {st.cons} | {st.maintenance} | {st.best_for} |"
        )

    lines += [
        "",
        "---",
        "",
        "## 2. 내 상황별 선택 가이드 (의사결정 매트릭스)",
        "",
        "| 내 상황 / 우선순위 | 추천 유형 | 먼저 볼 대표 모델 | 이유 |",
        "|---|---|---|---|",
    ]
    for rule in report.decision_matrix:
        models_str = ", ".join(rule.representative_models)
        lines.append(
            f"| **{rule.situation}** | {rule.recommended_subtype} | {models_str} | {rule.reason} |"
        )

    lines += [
        "",
        "---",
        "",
        "## 3. 유형별 대표 인기 모델 비교",
        "",
    ]
    for lineup in report.subtype_lineups:
        lines += [
            f"### 3-{report.subtype_lineups.index(lineup) + 1}. {lineup.subtype}",
            f"> {lineup.one_line_verdict}",
            "",
            "| 모델명 (포지션) | 시세 | " + " | ".join(axes) + " | 최저가 |",
            "|---|---|" + "|".join(["---"] * len(axes)) + "|---|",
        ]
        for m in lineup.models:
            spec_map = {s.axis: s.value for s in m.specs}
            row_vals = [spec_map.get(ax, "-") for ax in axes]
            links = f"[네이버]({naver_shopping_url(m.model)}) · [다나와]({danawa_url(m.model)})"
            lines.append(
                f"| **{m.model}** ({m.position}) | {m.price_display} | "
                + " | ".join(row_vals)
                + f" | {links} |"
            )

        lines.append("")
        for m in lineup.models:
            lines.append(f"- **{m.model}** ({m.price_display})")
            lines.append(f"  - 장점: {' / '.join(m.pros)}")
            lines.append(f"  - 실사용 단점·고질병: {' / '.join(m.cons_and_issues)}")
        lines.append("")

    lines += [
        "---",
        "",
        "## 4. 커뮤니티 · 유튜브 핵심 쟁점 (VS 비교)",
        "",
    ]
    for debate in report.vs_debates:
        src = (
            f" ([{debate.source_title}]({debate.source_url}))"
            if debate.source_url
            else f" ({debate.source_title})"
        )
        lines += [
            f"### {debate.title}",
            f"- **결정적 차이**: {debate.key_difference}",
            f"- **커뮤니티·유튜브 결론**: {debate.community_and_youtube_verdict}{src}",
            f"- **A 추천**: {debate.choose_a_if}",
            f"- **B 추천**: {debate.choose_b_if}",
            "",
        ]

    lines += [
        "---",
        "",
        "## 5. 구매 전 체크리스트 & 시세 동향",
        "",
        "### 구매 전 필수 확인",
    ]
    for chk in report.must_check_before_buy:
        lines.append(f"- {chk}")

    lines += [
        "",
        "### 현시점 시세 · 구매 타이밍",
        f"> {report.market_timing}",
        "",
        "### 리서치 한계 및 직접 확인 필요",
    ]
    for lim in report.limitations:
        lines.append(f"- {lim}")

    lines += ["", "---", "", "## 🔗 참고 출처", ""]
    for idx, src in enumerate(report.sources, 1):
        lines.append(f"{idx}. [{src.title}]({src.url})")

    return "\n".join(lines) + "\n"


def slugify(text: str) -> str:
    cleaned = re.sub(r"[^\w가-힣-]+", "-", text.strip()).strip("-")
    return cleaned[:40] or "report"


def main() -> None:
    parser = argparse.ArgumentParser(description="추천장인 카테고리 마스터 분석 프로토타입 v2")
    parser.add_argument("query", help="분석할 카테고리 (예: '가습기', '공기청정기', '제습기')")
    parser.add_argument(
        "--profile",
        default=str(Path(__file__).parent / "profile.example.json"),
        help="개인 구매 성향 JSON 경로",
    )
    parser.add_argument("--model", default=DEFAULT_MODEL, help=f"Gemini 모델명 (기본: {DEFAULT_MODEL})")
    parser.add_argument(
        "--out-dir",
        default=str(Path(__file__).parent / "outputs"),
        help="결과 저장 폴더",
    )
    args = parser.parse_args()

    api_key = os.environ.get("GEMINI_API_KEY")
    if not api_key:
        print("ERROR: GEMINI_API_KEY 환경 변수가 설정되어 있지 않습니다.", file=sys.stderr)
        sys.exit(1)

    profile_path = Path(args.profile)
    profile = json.loads(profile_path.read_text(encoding="utf-8")) if profile_path.exists() else {}

    client = genai.Client(api_key=api_key)

    print(f"[1/4] 카테고리 분류 및 조사 계획 수립 중: {args.query}")
    plan = stage1_plan(client, args.model, args.query, profile)
    print(f"  - 카테고리: {plan.category}")
    print(f"  - 세부 유형: {', '.join(plan.subtypes)}")
    print(f"  - 비교 기준: {', '.join(plan.comparison_axes)}")

    print("[2/4] 멀티 소스(라인업·커뮤니티 VS·유튜브 실측) 병렬 검색 및 출처 해석 중...")
    gathered, resolved_sources = stage2_gather(client, args.model, plan)
    print(f"  - 수집 완료 (검증 출처 {len(resolved_sources)}건)")

    print("[3/4] 카테고리 마스터 분석 리포트 구조화 중...")
    report = stage3_synthesize(client, args.model, args.query, plan, gathered, resolved_sources)

    print("[4/4] Markdown & JSON 저장 중...")
    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    slug = f"{slugify(args.query)}-카테고리-마스터"
    json_path = out_dir / f"{slug}.json"
    md_path = out_dir / f"{slug}.md"

    json_path.write_text(
        json.dumps(report.model_dump(), ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    md_path.write_text(render_markdown(report), encoding="utf-8")

    print("\n완료!")
    print(f"  - Markdown: {md_path}")
    print(f"  - JSON:     {json_path}")


if __name__ == "__main__":
    main()
