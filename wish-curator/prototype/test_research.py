from research import (
    CategoryMasterReport,
    DecisionRule,
    ModelCard,
    SourceRef,
    SpecEntry,
    SubtypeLineup,
    SubtypeOverview,
    VsDebate,
    render_markdown,
    slugify,
)


def test_slugify():
    assert slugify("가습기") == "가습기"
    assert slugify("  /?? ") == "report"


def test_render_category_master_markdown():
    report = CategoryMasterReport(
        raw_query="가습기",
        category="가습기",
        comparison_axes=["위생", "유지비"],
        executive_summary="가습기는 가열식·기화식·초음파식 중 공간과 관리 습관에 맞는 방식을 고르는 것이 핵심입니다.",
        subtypes=[
            SubtypeOverview(
                name="가열식",
                how_it_works="물을 100℃로 끓여 증기 분사",
                pros="살균 위생 최상",
                cons="전기세 부담, 물 끓는 소음",
                maintenance="주 1회 구연산 세척",
                best_for="침실·아이 있는 집",
            )
        ],
        decision_matrix=[
            DecisionRule(
                situation="세척 귀찮음 + 위생 최우선",
                recommended_subtype="가열식",
                representative_models=["조지루시 EE-DVH35K"],
                reason="구연산 자동 세척으로 관리가 단순함",
            )
        ],
        subtype_lineups=[
            SubtypeLineup(
                subtype="가열식",
                one_line_verdict="불소코팅(조지루시) vs 풀스텐(스테나/르젠) 구도",
                models=[
                    ModelCard(
                        model="조지루시 EE-DVH35K",
                        position="국민템",
                        price_display="약 28~34만원",
                        price_krw=300000,
                        specs=[SpecEntry(axis="위생", value="100℃ 끓임"), SpecEntry(axis="유지비", value="월 2만원대")],
                        pros=["세척 간편"],
                        cons_and_issues=["수조 일체형 물 비우기 불편"],
                    )
                ],
            )
        ],
        vs_debates=[
            VsDebate(
                title="조지루시 vs 스테나",
                key_difference="불소코팅 일체형 vs 스테인리스 분리형",
                community_and_youtube_verdict="세척 편의는 조지루시, 코팅 걱정이 싫으면 스테나",
                choose_a_if="설거지 최소화 원할 때",
                choose_b_if="풀스텐 내솥과 분리 세척을 원할 때",
                source_title="클리앙 비교글",
                source_url="https://example.com/vs",
            )
        ],
        must_check_before_buy=["평형대 확인"],
        market_timing="겨울 성수기 재고 변동 주의",
        limitations=["실시간 최저가 변동 가능"],
        sources=[SourceRef(title="클리앙 비교글", url="https://example.com/vs")],
    )
    md = render_markdown(report)
    assert "카테고리 마스터 분석 리포트" in md
    assert "1. 세부 유형 한눈에 비교" in md
    assert "2. 내 상황별 선택 가이드" in md
    assert "3. 유형별 대표 인기 모델 비교" in md
    assert "4. 커뮤니티 · 유튜브 핵심 쟁점 (VS 비교)" in md
    assert "조지루시 vs 스테나" in md
    assert "https://example.com/vs" in md
