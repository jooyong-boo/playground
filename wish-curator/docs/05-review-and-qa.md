# 추천장인 (Wish Curator) — Phase 1 리뷰 & 브라우저 QA 기록

- **기록 일시**: 2026-12-31
- **대상 작업**: `.harness/tasks/wish-curator-phase1.md`

---

## 1. 완료 조건 & 자동 테스트 검증 결과

| 조건 | 상태 | 근거 |
|---|---|---|
| **T-01** 인증 401 & `POST /api/sync` 신규 등록·누락 보관 | ✅ 통과 | `wish-curator/web/src/server/router.test.ts` |
| **T-02** 리포트 저장·조회·피드백 반영·푸시 구독 API | ✅ 통과 | `wish-curator/web/src/server/router.test.ts` |
| **T-03** 모바일 웹 홈·상태 배지·빠른 추가·연동/알림 시트 | ✅ 통과 | `wish-curator/web/src/App.test.tsx` |
| **T-04** `가습기` 실제 데이터 4개 탭·유형 필터·VS 카드·실행 취소 | ✅ 통과 | `wish-curator/web/src/App.test.tsx` |
| **T-05** 리서치 워커 `/api/reports` 계약 변환·전송 | ✅ 통과 | `wish-curator/worker/test_worker.py` |
| **T-06** 아이폰 실기기 PWA 푸시 수신 & 단축어 자동화 | 🖐️ 수동 | Cloudflare 배포 후 실기기 확인 필요 |

- **프로덕션 빌드**: `tsc --noEmit && vite build` 통과 (`dist/assets/index-*.js` 82.80 kB gzip)
- **추가 회귀 테스트**: `wish-curator/prototype/test_research.py` (`test_slugify`, `test_render_category_master_markdown`) 2건 통과

---

## 2. 코드 리뷰 요약

### 반영한 중대한 지적
1. **푸시 딥링크 & 실서버 초기 로드 (`web/src/App.tsx`)**: 서비스 워커가 푸시 클릭 시 이동하는 `/?item=<id>` 쿼리 파라미터 파싱과 `GET /api/items` 초기 로드 추가 (`initialItems` 미전달 시).
2. **외부 출처 URL 프로토콜 검증 (`web/src/components/ReportView.tsx`)**: 출처 링크(`source_url`, `src.url`)에 `http:` / `https:`만 허용하는 `safeHttpUrl()` 적용.

### 추후 보강 예정 (사소한 지적)
- `functions/api/[[route]].ts`: `VAPID_PRIVATE_KEY` 기반 실제 Web Push JWT 서명·발송 연결
- 웹 UI 쓰기 액션(빠른 추가·보류·구매 완료·조건 추가)의 실서버 API 동기화(개인 토큰 저장 연동)
- `isAuthorized`의 상수 시간 문자열 비교(`crypto.subtle.timingSafeEqual`) 보강
- `ReportView.tsx` 요약·유형 탭 카드 우측 배지(현재 `how_it_works` 앞 18자 중복 노출) 정리

---

## 3. ego-browser 모바일 QA 결과 (390 × 844)

실제 Vite 개발 서버(`http://127.0.0.1:5173`)를 띄워 `ego-browser` 모바일 에뮬레이션 환경에서 아래 시나리오를 조작·검증했습니다.

| 검증 시나리오 | 결과 | 확인 내용 |
|---|---|---|
| 홈 화면 렌더링 & 다크모드 자동 대응 | ✅ 통과 | `가습기` 카테고리 카드, `분석 완료` 배지, 유형/모델/VS 메타 표시 |
| 빠른 추가 폼 | ✅ 통과 | `공기청정기` 입력 → `추가` 클릭 → 목록 최상단 즉시 반영 |
| 연동 · 알림 시트 | ✅ 통과 | `연동 · 알림` 클릭 → 다이얼로그 오픈, PWA 푸시 버튼 및 iOS 단축어 POST URL/복사 버튼 확인 |
| 카테고리 마스터 리포트 4개 탭 | ✅ 통과 | `요약·유형` → `상황별 선택` → `모델 비교` → `VS 쟁점` 전환 정상 |
| 모델 비교 유형 필터 칩 | ✅ 통과 | `자연기화식` 선택 시 `제로웰 ZWH-500W` 노출, `조지루시 EE-DVH35K` 숨김 확인 |
| 하단 피드백 액션 & 실행 취소 | ✅ 통과 | `보류` 클릭 → `보류로 옮겼어요` 토스트 노출 → `실행 취소` 클릭 → 복원 확인 |
| 모바일 가로 넘침 검사 | ✅ 통과 | `scrollWidth (390) === innerWidth (390)`, `overflowX: false` |

---

## 4. Cloudflare 프로덕션 배포 & 아이폰 실기기 확인 (phone-harness)

- **프로덕션 URL**: `https://wish-curator.pages.dev`
- **Cloudflare D1**: `wish-curator-db` (`0525da71-dc54-4514-922e-a31805d3eb8f`, APAC 리전, `0001_init.sql` 적용)
- **API 시크릿**: `API_TOKEN` 등록 완료 (로컬 `.env.local` 보관, `.gitignore` 제외)
- **실서버 시드 데이터**: `가습기`(마스터 리포트 v1), `공기청정기`(분석 대기), `제습기`(분석 대기) — `GET /api/items` 200 OK 확인

| 항목 | 수행한 단계 | 관찰 결과 | 스크린샷 경로 | 막힌 곳 |
|---|---|---|---|---|
| **T-06 (실기기 접속·리포트 탐색)** | iPhone Mirroring 연결 → Safari 실행 → `https://wish-curator.pages.dev` 접속 → `가습기` 카드 탭 → 스크롤 → `모델 비교` 탭 → `VS 쟁점` 탭 | D1 실데이터(`가습기`, `제습기`, `공기청정기`) 표시, `가습기` 마스터 리포트의 4개 탭·필터 칩(`전체/가열식/자연기화식/초음파식/복합식`)·`조지루시 EE-DVH35K` 비교 카드·`VS 쟁점` A/B 대비 카드·하단 액션 바 정상 렌더링 | `/tmp/harness-device/wish-curator/05-wish-curator-home.png`, `06-report-overview.png`, `08-report-models.png`, `09-report-vs.png` | 홈 화면 PWA 추가·VAPID 웹 푸시 수신 및 Apple 미리알림 단축어 자동화는 실기기 설정 후 사용자 확인 필요 |

---

## 5. Phase 2 — 친화적 앱 설치 온보딩 & 지인 소규모 공유 배포 결과

- **친화적 PWA 온보딩**: 기술 용어 제거, 홈 화면 설치 배너, 안드로이드/Chromium 원탭 설치(`beforeinstallprompt`) + iOS Safari 3단계 시각 가이드, `iOS 단축어 자동 연동 (고급)` 기본 접힘 처리
- **D1 `0002_multiuser_shared_cache.sql` 원격 마이그레이션**: `users`, `wish_items.user_id`, `category_reports` 적용 및 기존 `가습기` 리포트 공용 캐시 백필 완료
- **실서버 E2E 검증 (`https://wish-curator.pages.dev`)**:
  - 잘못된 초대코드 `POST /api/auth/join` → `403 Forbidden`
  - 정상 초대코드 입장 → `201 Created` (개인 세션 토큰 발급)
  - 지인이 `가습기` 추가(`POST /api/items`) → `201 Created`, `cache_hit: true` (재분석 없이 공용 캐시 리포트 즉시 반환)
  - 지인 목록 조회(`GET /api/items`) → 본인 항목만 격리 조회 확인
- **자동 테스트**: `vitest` 9 passed (Phase 1 T-01~T-04 + Phase 2 T-01~T-05), `worker` pytest 1 passed, `tsc --noEmit && vite build` 성공


