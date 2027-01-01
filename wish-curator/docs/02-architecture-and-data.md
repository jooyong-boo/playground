# 추천장인 (Wish Curator) — 시스템 아키텍처 & 데이터 모델

## 1. 시스템 아키텍처 (유지비 0원 · 24/7 클라우드)

무료 티어 제약을 고려해 **가벼운 API/웹(Cloudflare)**과 **무거운 리서치 배치(GitHub Actions)**를 분리한다.

```mermaid
flowchart LR
    A["아이폰 홈 화면\nApple 미리알림 위젯"] -->|"iOS 단축어 자동화\nPOST /api/sync"| B["Cloudflare Workers\nAPI + Web Push"]
    B <--> C[("Cloudflare D1\nSQLite")]
    B -->|"repository_dispatch\n신규/갱신 트리거"| D["GitHub Actions\n리서치 워커 (Python)"]
    D -->|"웹검색·커뮤니티·유튜브·가격\n+ LLM 분석"| E["외부 소스 / Gemini API"]
    D -->|"POST /api/reports\n분석 결과 저장"| B
    B -->|"PWA Web Push\n잠금화면 알림"| F["아이폰 PWA\nCloudflare Pages 모바일 웹"]
    F -->|"피드백 버튼\n조건추가/보류/완료"| B
```

### 역할 분리 이유
- **Cloudflare Workers + D1 + Pages (무료)**:
  - 상시 가동, 초저지연 모바일 웹 서빙, iOS 단축어 동기화 API, PWA Web Push 발송
  - 무료 티어의 짧은 CPU 실행 시간 제한(10ms) 때문에 무거운 크롤링/LLM 파이프라인은 돌리지 않음
- **GitHub Actions (무료 월 2,000분)**:
  - Python 런타임으로 커뮤니티 검색, 유튜브 자막 추출(`youtube-transcript-api` / `yt-dlp`), 가격 조사, 다단계 LLM 분석을 안정적으로 수행
  - Cron(매일/매주 정기 실행) + `repository_dispatch`(신규 품목 즉시 분석) 모두 지원

---

## 2. 데이터 모델 (Cloudflare D1 / SQLite)

```sql
-- 1. 사용자 구매 성향 프로필 (개인용 1행, 확장 가능)
CREATE TABLE user_preferences (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    profile_json TEXT NOT NULL,       -- 예: {"as_priority": "high", "usb_c_only": true, "prefer_value": true}
    updated_at TEXT NOT NULL
);

-- 2. 위시리스트 품목
CREATE TABLE wish_items (
    id TEXT PRIMARY KEY,              -- UUID 또는 external_id 해시
    external_id TEXT UNIQUE,          -- Apple 미리알림 ID (동기화 매칭용)
    raw_text TEXT NOT NULL,           -- 사용자가 적은 원문 (예: "로봇청소기 직배수 100만원 이하")
    normalized_category TEXT,         -- 정규화된 품목명 (예: "로봇청소기")
    constraints_json TEXT,            -- 파싱된 제약 + 피드백 추가 조건 (예: {"max_price": 1000000, "features": ["직배수"]})
    status TEXT NOT NULL DEFAULT 'active', -- active | snoozed | purchased | archived
    last_researched_at TEXT,
    last_reminded_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

-- 3. 리서치 리포트 스냅샷 (시간축 누적)
CREATE TABLE research_reports (
    id TEXT PRIMARY KEY,
    wish_item_id TEXT NOT NULL REFERENCES wish_items(id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    summary_card_json TEXT NOT NULL,  -- Layer 1: 10초 요약 카드 (3픽, 체크포인트, 구매타이밍)
    deep_report_json TEXT NOT NULL,   -- Layer 2: 비교표, 커뮤니티 단점, 유튜브 요약, 가격, 출처
    report_markdown TEXT NOT NULL,    -- 렌더링/보관용 마크다운
    diff_summary TEXT,                -- 직전 버전 대비 변경점 (가격 하락, 신제품 등)
    created_at TEXT NOT NULL
);

-- 4. 가격 추적 스냅샷 (가격 하락 트리거용)
CREATE TABLE price_snapshots (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    wish_item_id TEXT NOT NULL REFERENCES wish_items(id) ON DELETE CASCADE,
    report_id TEXT NOT NULL REFERENCES research_reports(id) ON DELETE CASCADE,
    tier TEXT NOT NULL,               -- budget | balanced | flagship
    product_name TEXT NOT NULL,
    price_krw INTEGER,                -- 원화 최저가 (미확인 시 NULL)
    source_name TEXT,                 -- 다나와 / 네이버쇼핑 / 쿠팡 등
    source_url TEXT,
    captured_at TEXT NOT NULL
);

-- 5. PWA Web Push 구독 정보
CREATE TABLE push_subscriptions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    endpoint TEXT UNIQUE NOT NULL,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    created_at TEXT NOT NULL
);
```

---

## 3. API 명세 (Cloudflare Workers)

모든 쓰기 API는 개인용 Bearer 토큰(`Authorization: Bearer <API_TOKEN>`)으로 보호한다.

| Method | Path | 호출 주체 | 설명 |
|---|---|---|---|
| `POST` | `/api/sync` | iOS 단축어 | Apple 미리알림 활성 항목 목록 전송 → 신규 등록, 사라진 항목 `archived` 처리, 신규 품목이면 GitHub Actions 트리거 |
| `GET` | `/api/items` | 모바일 웹 / 워커 | 상태별 위시리스트 및 최신 요약 카드 조회 |
| `GET` | `/api/items/:id` | 모바일 웹 | 특정 품목의 최신 심층 리포트 + 이전 스냅샷 히스토리 조회 |
| `PATCH` | `/api/items/:id` | 모바일 웹 | 피드백 반영 (`constraints_json` 추가, `status` 변경, 재분석 요청) |
| `POST` | `/api/reports` | GitHub Actions | 리서치 워커가 생성한 리포트·가격 스냅샷 저장 + 조건 충족 시 PWA Web Push 발송 |
| `POST` | `/api/push/subscribe` | 모바일 웹 (PWA) | iOS Safari Web Push 구독 정보 저장 |

---

## 4. iOS 단축어(Shortcuts) 자동화 설계

별도 앱 개발 없이 아이폰 기본 기능만으로 **“위젯에 적으면 서버에 자동 반영”**을 구현한다.

1. 아이폰 `미리알림` 앱에 **`사고싶은것`** 리스트 생성 후 홈 화면 위젯으로 배치
2. 아이폰 `단축어` 앱 → **자동화** → `특정 시간(매일 22:00)` 또는 `충전기 연결 시` + **즉시 실행(묻지 않고 실행)** 설정
3. 단축어 액션 구성 (4단계):
   - `미리알림 찾기`: 목록이 `사고싶은것`이고 `완료되지 않음`인 항목 전부 조회
   - `텍스트/사전 구성`: 각 항목의 `제목 + 메모`를 JSON 배열로 변환
   - `URL 내용 가져오기`: `POST https://<worker-domain>/api/sync` (헤더에 `Authorization: Bearer <TOKEN>`)
   - (선택) 에러 시에만 아이폰 로컬 알림 표시

---

## 5. 알림 전송 (PWA Web Push on iOS)

- 아이폰 Safari에서 Cloudflare Pages 웹앱 접속 → **공유 → 홈 화면에 추가**
- 추가된 홈 화면 앱 실행 → 알림 허용 1회 클릭 → `/api/push/subscribe` 등록
- Cloudflare Workers에서 VAPID 서명 기반 Web Push 전송 → 아이폰 잠금화면 배너 노출 → 탭 시 해당 품목 리포트 URL(`/items/:id`)로 바로 이동
