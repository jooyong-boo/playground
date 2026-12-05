# Task: 맞춤법 경고 도구 1단계 검증
- 상태: 확정
- 확정: boo 2026-12-04 (T-02 문구 수정도 boo 2026-12-04 승인)
- 관련: docs/superpowers/plans/2026-12-04-spell-alarm.md (1단계 T0~T3)

## 완료 조건
- [ ] **T-01** uv로 고정한 Python 3.12 환경에서 접근성 API 호출, onnxruntime 세션 생성, hunspell 한국어 사전으로 단어 1개 판정이 모두 성공한다
- [ ] **T-02** 입력 칸 판정 함수는 역할 또는 서브롤이 `AXSecureTextField` 이면 `None` 을 돌려주고, 일반 텍스트 칸이면 (앱 bundle id, 역할, 값)을 그대로 돌려준다
- [x] **T-03** Slack 메시지 칸과 Chrome `textarea` 에서 이모지·@멘션·줄바꿈이 섞인 글이 원문 그대로 읽히는지 `spikes/AX_RESULT.md` 에 기록되어 있다 [수동]
- [x] **T-04** Chrome 일반 편집기(GitHub 댓글 등), Safari, 메모, 비밀번호 칸의 읽기 결과와 Chrome 창 애니메이션 체감이 `spikes/AX_RESULT.md` 에 기록되어 있다 [수동]
- [ ] **T-05** `bench/fixtures.tsv` 에 `wrong` 15문장과 `ok` 15문장이 있고, 조사 문서의 4문장(맞춤뻡이 틀렸습니다 / 어의없네 진짜 / 할수있다 / 됬다고 했잖아)이 모두 `wrong` 으로 들어 있다
- [ ] **T-06** `hunspell_check("맞춤뻡이 틀렸습니다")` 는 True, `hunspell_check("오늘 회의는 세 시야")` 는 False 다
- [ ] **T-07** `et5_check("됬다고 했잖아")` 는 True 이고, 문장부호만 다른 교정 결과는 오류로 보지 않는다
- [ ] **T-08** 벤치마크 집계 함수가 판정 결과 목록에서 탐지율·오탐률·p50·p95를 정확히 계산한다
- [x] **T-09** `bench/RESULT.md` 에 엔진별(hunspell, et5)과 조합별(hunspell OR et5 포함) 탐지율·오탐률·첫 로드 시간·p50·p95·상주 메모리 표가 있고, 맨 위에 관문 판정(고른 조합·앱 언어·이유)이 적혀 있다 [수동]

## 단계
1. 실행 환경 — T-01
2. 접근성 읽기 확인 — T-02, T-03, T-04
3. 시험 세트 — T-05
4. 엔진 벤치마크와 관문 — T-06, T-07, T-08, T-09
