# Task: 추천장인 Phase 1 (Cloudflare Pages/Workers/D1 + GitHub Actions + PWA)
- 상태: 확정
- 확정: boo 2026-12-31
- 관련: wish-curator/docs/01-product-spec.md, wish-curator/docs/02-architecture-and-data.md, wish-curator/docs/03-research-pipeline.md

## 완료 조건
- [ ] **T-01** 인증 없는 쓰기 요청은 401을 반환하고, `POST /api/sync`가 신규 카테고리를 등록하며 누락된 항목을 보관(`archived`)한다
- [ ] **T-02** `POST /api/reports`·`GET /api/items`·`GET /api/items/:id`·`PATCH /api/items/:id`·`POST /api/push/subscribe`가 리포트 저장·조회·피드백 반영·구독 등록을 처리한다
- [ ] **T-03** 모바일 웹 홈 화면이 카테고리 목록·상태 배지·빠른 추가 및 연동/알림 시트(PWA 푸시 구독·iOS 단축어 가이드)를 렌더링하고 동작한다
- [ ] **T-04** 카테고리 마스터 리포트 화면이 실제 `가습기-카테고리-마스터.json` 데이터로 4개 섹션 탭·유형 필터 칩·VS 대비 카드·하단 피드백 액션(실행 취소 포함)을 동작한다
- [ ] **T-05** 리서치 워커(`wish-curator/worker`)가 카테고리 마스터 리포트를 `/api/reports` 계약 페이로드로 변환·전송한다
- [ ] **T-06** 아이폰 실기기에서 배포된 PWA를 홈 화면에 추가해 웹 푸시를 수신하고, Apple 미리알림 단축어 자동화 동기화를 확인한다 [수동]

## 단계
1. 프로젝트 셋업 & D1/API 계층 — T-01, T-02
2. 모바일 웹·PWA UI (에디토리얼 매거진 + 다크모드 대응) — T-03, T-04
3. 리서치 워커 & GitHub Actions + 배포 가이드 — T-05, T-06
