# Task: Kiwi·et5 빔 탐색 추가 평가
- 상태: 확정
- 확정: boo 2026-12-04
- 관련: .harness/tasks/spell-alarm-ai-eval.md (관문 기준 동일), docs/CANDIDATES.md (조사 보고서), bench/RESULT_v2.md
- 원칙: 시험 세트(bench/fixtures_v2.tsv)에서 놓친 표현을 Kiwi 규칙·설정에 넣지 않는다(시험 세트 맞춤 방지). Kiwi 설정은 기본 오타 후보표 `typos="basic"` 만 쓴다.

## 완료 조건
- [ ] **T-01** Kiwi 판정 함수는 거른 글(prefilter)을 `typos="basic"` 으로 분석해 오타 교정 비용이 있는 형태소가 하나라도 있으면 오류로 본다: `넥타이를 메고 출근했어` 는 오류, `부장님께 결재 올렸어요`·`https://github.com 여기 들어가 봐`·`고마워 🙏` 은 오류가 아니다
- [ ] **T-02** et5 빔 탐색 판정 함수(빔 5)는 거른 글로 판정한다: `됬다고 했잖아` 는 오류, `https://github.com 여기 들어가 봐`·`고마워 🙏` 은 오류가 아니다
- [ ] **T-03** `bench/RESULT_v3.md` 에 Kiwi, et5(그리디), et5 빔5, et5 OR Kiwi, et5 빔5 OR Kiwi 의 문맥 오류 탐지율·전체 탐지율·오탐률·CPU p50·p95·상주 메모리 표가 있고, 조합 메모리는 두 엔진을 한 프로세스에 함께 올려 잰 값이다 [수동]
- [ ] **T-04** `bench/RESULT_v3.md` 맨 위에 관문 판정(고른 조합 또는 중단·기준 재상의)과 이유가 있다 [수동]

## 단계
1. 판정 함수 — T-01, T-02
2. 측정과 관문 — T-03, T-04
