# 핫딜 레이더 — 로컬 서버 구현 명세서

- 작성일: 2026-12-09 (KST)
- 대상: Codex / Claude Code 개발 에이전트
- 용도: 개인용 24시간 국내 핫딜·생활 편의 아이템 감시 및 모바일 알림
- 상태: 구현 계획. 실제 소스별 자동 수집 허용 여부, 접근성, 가격 API 사용 권한 및 하드웨어는 구현 시 확인한다.

## 0. 개발 에이전트에게

이 문서를 프로젝트 요구사항 및 수용 기준으로 사용한다. 기존 저장소가 있다면 구조와 설정을 먼저 확인하고, 없다면 신규 프로젝트를 구성한다. 실제 코드를 구현하고 테스트를 실행하라. 단순 기획서나 목업으로 끝내지 않는다. 작업은 아래 단계 순서대로 진행하며 매 단계의 검증 결과와 미해결 사항을 README 및 docs/에 기록한다. 외부 서비스 계정, API 키, 결제, 차단된 사이트 접근, 하드웨어 구매가 필요한 부분은 추측하거나 임의로 진행하지 않는다. 사용자에게 비밀키를 소스에 붙여 넣도록 요구하지 말고 환경변수 설정 방법을 제공한다.

핵심은 **빠른 발견 + 검증 가능한 가격 + 낮은 알림 노이즈 + 고정 서버비 0원**이다. 기능이 많아지는 것보다 실제로 좋은 딜을 빠르게 잡는 것이 중요하다. 먼저 수집 → 정규화 → 중복 제거 → 가격/반응 분석 → 텔레그램 알림의 전체 흐름을 구현하고 이후 기능을 추가한다.

## 1. 목표 및 제외 범위

- 공개·허용된 수집 경로에서 신규 게시물을 1~5분 단위로 감시한다. 출처별 정책/레이트 리밋에 따라 주기를 늘린다. 접근 불가 사이트는 제외하고 상태를 기록한다.
- 핫딜, 숨은 가성비 제품, 존재 자체를 알아둘 만한 생활 편의 아이템을 찾는다. 전자기기, PC 주변기기, 생활가전, 스마트홈, DIY, 의류·아웃도어, 생활용품 우선. 다른 유용한 제품도 허용한다.
- 정가 대비 할인율 광고가 아니라 동일 제품·옵션의 실제 과거 결제 가격 및 시장가를 비교한다.
- 게시 시각, 발견 시각, 검증 시각, 알림 시각을 각각 저장한다. 허용된 60초 피드에서 발견 이후 알림 성공까지 P95 120초 이하를 목표로 한다. 외부 수집·검색 색인·판매처 지연은 별도 측정하며 실시간 보장은 하지 않는다.
- 기준을 충족하는 새 발견이 없으면 알림 0건. 종료/품절/허위 할인/중복은 제외한다. 동일 제품은 실질적인 가격 하락 또는 확인된 재입고 때만 재알림한다.
- 유료 서버, 유료 AI API, 별도 GPU, 외부 DB는 MVP 필수 요소가 아니다. 자동 구매, 계정 로그인 자동화, 결제, CAPTCHA 우회, 프록시 회전, 차단 회피, 비공개 API 역공학은 범위 밖이다.
- 첫 실행은 기존 게시물을 기준선으로 등록하고 일괄 알림하지 않는다. 기존 ChatGPT 알림 이력을 가져올 경우 사용자 제공 파일만 사용하며 자동 접근을 가정하지 않는다.

## 2. 기술 스택 및 실행 환경

| 계층 | 기본 선택 | 이유 |
|---|---|---|
| 런타임 | Node.js LTS + TypeScript strict + pnpm | 사용자 React/TS 경험, 유지보수 용이 |
| 수집 | 표준 fetch/undici, fast-xml-parser, Cheerio | RSS/공개 HTML 중심, 브라우저 불필요 |
| 검증 | Zod | 입력·AI 출력·설정 스키마 검증 |
| 저장소 | SQLite WAL + better-sqlite3 + SQL migrations | 개인용, 외부 DB 비용 없음 |
| 서버 | Fastify + Pino | 상태 API 및 구조화 로그 |
| 알림 | Telegram Bot API | iPhone 푸시, 구매 링크 즉시 확인, 인바운드 포트 불필요 |
| 테스트 | Vitest, 로컬 HTTP mock 및 HTML/RSS fixtures | 외부 사이트 의존 없이 회귀 테스트 |
| AI | RuleBasedAnalyzer 기본, Ollama 및 공식 API 어댑터 선택 | 무료 기본 동작, 비용 상한 설정 |
| 관리 UI (2차) | React + Vite + TanStack Router/Query | 사용자에게 익숙한 스택 |

의존성은 구현 시 공식 문서와 호환성을 확인하여 버전을 고정하고 lockfile을 커밋한다. Kubernetes, Redis, 별도 메시지 브로커, 벡터 DB, 마이크로서비스는 MVP에서 제외한다.

### 하드웨어

- 우선 기존 개인 맥북으로 시험 운영. 절전·외출·재부팅 시 수집이 중단될 수 있다.
- 전용 상시 운영 장비는 Mac mini 또는 Ryzen 미니PC. 수집·규칙 기반 분석만은 8GB RAM/256GB SSD급도 출발점으로 가능하고, 여러 사이드 프로젝트 및 로컬 AI까지 고려하면 16~32GB RAM을 권장한다. 실제 모델별 메모리 요구량과 성능은 벤치마크한다.
- macOS: 기본은 네이티브 Node 서비스 + launchd(사용자 로그인 조건과 재부팅 복구 확인), Ollama 선택 시 호스트 네이티브 실행. Linux: Docker Compose 또는 systemd. Docker Desktop의 사용 조건도 확인한다. ARM64/x64 양쪽 테스트를 목표로 한다.
- 전용 장비는 자동 재시작, 절전 방지, DHCP 예약(필요한 경우), 디스크 여유 공간 확보. 외부 공유기 포트포워딩은 하지 않는다.

## 3. 아키텍처

```mermaid
flowchart TD
  S[출처별 스케줄러] --> A[RSS / 공식 API / 허용 공개 HTML adapters]
  A --> N[정규화 및 원문 중복 제거]
  N --> Q[SQLite 작업 큐]
  Q --> E[가격·쿠폰·과거 가격·댓글 근거 확인]
  E --> R[규칙 기반 필터와 점수]
  R --> AI[선택 AI 분석]
  R --> D[최종 하드 게이트]
  AI --> D
  D -->|통과| O[SQLite 알림 outbox]
  O --> T[Telegram Bot API]
  D -->|탈락| DB[(SQLite 이력)]
  N --> DB
  E --> DB
  O --> DB
  DB --> U[로컬 관리자 UI / 상태 API]
```

단일 프로세스 + 비동기 제한 큐를 기본으로 한다. 스케줄러, 수집기, 분석기, 알림 outbox의 오류는 서로 격리한다. 소스 간 병렬 조회는 허용하되 동일 호스트별 동시성은 기본 1. DB가 작업 상태를 보존하여 재시작 시 재개할 수 있게 한다. 긴급 후보는 일반 후보의 처리 완료를 기다리지 않는다. AI 분석은 타임아웃을 두고, 규칙·근거만으로 통과 가능한 경우 AI 장애로 알림을 지연하지 않는다.

## 4. 데이터 소스 및 접근 정책

수집기 구현 전에 각 출처의 공식 피드/API, 이용약관, robots.txt, 공개 접근 허용 여부 및 요청 빈도 제한을 확인해 docs/sources.md에 URL·검증일·허용 경로·주기·상태를 남긴다. robots.txt 허용만으로 수집 권한이 있다고 단정하지 않는다. 불명확하면 비활성화하고 다른 허용된 소스 이용 또는 운영자 문의. RSS/공식 API 우선, 그다음 허용된 최신 목록 HTML. 미확인 주소·CSS selector·API를 지어내지 않는다.

| 우선순위 | 출처 후보 | 구현 방향 |
|---|---|---|
| P0 | 알구몬, 세일톡 | 공개 지원 피드/API 또는 허용된 최신 목록 확인. 여러 커뮤니티의 발견 창구 |
| P0 | 퀘이사존, 루리웹, 뽐뿌 | 공개 RSS/목록 가능 여부 확인. 직접 출처 및 원문 검증 |
| P1 | 에펨코리아, 아카라이브, 어미새 | 접근 조건 확인 후 허용된 경로만 활성화 |
| P1 | 클리앙, 다모앙, 쿨엔조이 | 알뜰구매·전문 커뮤니티 보완 |
| P2 | 다나와 등 가격비교, 공식 판매처, 가격 추적 서비스 | 공개 허용 데이터 또는 정식 API만 활용, 동등 옵션 비교 |

알구몬과 세일톡은 여러 출처를 모아 보여주는 서비스임은 확인했으나 자동 수집 권한이나 공개 API의 존재는 확인되지 않았다. 기존 공개 핫딜 봇 프로젝트는 설계 참고만 가능하며 코드 복제 시 라이선스 확인, 접근 제한 우회 구현은 도입 금지. 집계 서비스와 직접 수집을 결합하되 동일 원문을 이중 계산하지 않는다.

### 소스 어댑터 계약

```ts
interface SourceAdapter {
  id: string;
  fetchLatest(ctx: FetchContext): Promise<FetchResult>;
  fetchDetail?(post: RawPost, ctx: FetchContext): Promise<PostDetail>;
}
// FetchResult: posts, nextCursor, etag, lastModified, status, fetchedAt
// FetchContext: AbortSignal, shared rate-limited HTTP client, logger, state
// RawPost: source, externalId, title, url, publishedAt, discoveredAt, rawPriceText,
// merchantHint, categoryHint, statusHint, originalUrl
```

- 소스별 폴링 기본 300초. 명시적으로 허용된 피드/API는 60~120초로 조정 가능. 10~20% jitter, 중복 실행 방지, conditional GET(ETag/Last-Modified) 지원 시 사용.
- 429는 Retry-After 준수. 5xx/타임아웃은 제한적 지수 백오프, 403·CAPTCHA·로그인 벽은 접근 제한으로 기록하고 해당 소스 자동 비활성화 또는 관리자 재확인. 304는 정상. 동일 오류 알림 폭주 금지.
- 최신 목록 전체가 비는 경우 정상인지 파서 오류인지 구분한다. 파서 변경 감지용 fixture와 예상 필드 존재율 검사. 비정상 결과는 가격 0원으로 처리하지 않는다.
- 최초 부팅 시 baseline만 등록; 이후 커서 기반 신규 발견. 발행시각이 없으면 null, 발견시각과 혼동하지 않는다. 기본 최근 60분, 장애 복구 시 120분까지 검토하되 오래된 딜은 판매 가능성 재확인.
- 공개 댓글은 필요한 최소 텍스트만 처리하고 사용자명·프로필 등 불필요한 개인정보는 저장하지 않는다. 본문 전체 재배포를 피하고 근거 링크와 요약 위주로 알린다.

## 5. 정규화, 가격 및 상태 검증

정규화 결과에는 `brand`, `model`, `variant`, `condition`(new/refurb/used/unknown), `bundleQuantity`, `capacity`, `merchant`, `domesticOrImport`, `warranty`, `currency`, `sourceUrl`, `purchaseUrl`, `publishedAt`, `discoveredAt`를 넣는다. 모델명·용량·색상(가격에 영향을 줄 때)·정발/직구·리퍼/신품을 구분한다. 제목 유사도는 후보 매칭에만 쓰고 모델명 충돌은 병합 금지.

가격은 다음을 개별 필드로 저장한다.

- 표기 판매가, 즉시 할인, 쿠폰, 카드 할인, 멤버십, 첫 구매, 포인트, 배송비, 관세/세금, 최소구매수량, 단위 가격, 최종 현금 결제액, 적립 반영 체감가, 통화, 환율 및 기준시각(해외 상품만).
- 결제액 = 판매가 - 실제 적용 가능한 즉시 할인 + 배송비 + 확정 세금. 사후 적립은 차감하지 않고 체감가를 별도 표기한다. 조건 중첩 여부가 확인되지 않으면 최대할인가로 단정하지 않는다. 사용자 보유 카드/멤버십은 임의 추정하지 않는다.
- 해외배송비·세금이 불명확하면 미확인으로 표시하며 동일 조건 가격 비교가 안 되면 할인율 계산을 보류한다. 묶음 상품은 총량 및 단위가격 병기.
- 근거마다 URL, 시각, 출처 종류, 확인 방식, 발췌 최소량, 가격 조건 및 신뢰도를 기록한다. 판매처 직접 화면 > 신뢰 가능한 가격 기록 > 커뮤니티 최근 증빙 > 제목 단독 순. 출처 순위는 오류 여부에 따라 조정.
- `availability`: available / out_of_stock / expired / unknown. 판매처 직접 확인과 게시자 증빙을 구별한다. 판매처 차단 시 우회하지 않는다. 최근 게시자 가격 증빙과 아직 종료 징후가 없고 링크가 있는 경우만 제한적 미확인 알림 가능; 명확한 품절/종료는 절대 발송 금지.
- 동일 모델·옵션·신품/리퍼·유통조건·쿠폰 조건이 비교 가능한 이력의 최근 30/90/180일 최저가와 중앙값을 구한다. 비교 표본 수와 날짜를 표시한다. 표본이 적으면 '확인된 가격 중 최저'라고만 쓴다. 실제 거래가인지 단순 판매 표기인지도 구분한다.
- MVP에서는 수집 과정에서 축적한 이력 + 허용된 공개 과거 특가 출처 사용. 없는 기록을 모델이 보충하게 하지 않는다. 비교 자료가 부족한 일반 할인은 보류. 신박한 제품은 별도 점수 트랙 사용.

## 6. 알림 선별 로직

기본값은 운영하면서 조정 가능한 config로 둔다. 절대 할인액만으로 생필품을 불리하게 만들지 않는다. 할인 점수와 발견 가치 점수는 구분한다.

### 6.1 하드 게이트 (점수보다 우선)

1. 새 글 또는 의미 있는 가격 하락/재입고인가?
2. 실제 제품·판매 경로·가격 조건을 확인할 수 있는가? 상품명과 구매 링크, 원문 링크가 있어야 한다.
3. 명시된 품절/종료/허위 할인/사기 의심/불법 상품이 아닌가?
4. 가격형 딜은 비교 가능한 실가격 근거가 있고, 발견형 제품은 기능적 차별점과 구매 가격의 타당성을 뒷받침하는 근거가 있는가?
5. 실제 사용 후기나 단점이 부족하면 그 사실을 표시한다. 중요한 안전/품질 위험 또는 강한 바이럴 의심은 보류한다.

### 6.2 가격형 점수 (0~100)

| 평가 | 배점 | 기준 예시 |
|---|---:|---|
| 과거 가격 경쟁력 | 35 | 최근 동일 조건 최저/중앙값 대비 실질 인하 |
| 가격·재고 근거 | 25 | 실제 판매 화면, 조건의 재현 가능성 |
| 제품 실용성과 사용자 선호 | 15 | PC/생활가전/스마트홈 등, 용도 및 품질 |
| 실사용 평가 | 10 | 독립 후기 및 구체적 장단점 |
| 판매처·AS·배송 신뢰 | 10 | 공식/정식 유통 및 조건 명확성 |
| 긴급성 | 5 | 근거 있는 타임딜/한정 수량 |

광고 의심, 불명확한 조건, 옵션 불일치, 배송비 누락 등은 감점 또는 하드 게이트 탈락. 기본 발송 76점 이상(2026-12-09 사용자 결정: 독립 후기 점수가 없는 1~3단계에서 커뮤니티 정상 글 최대 76점). 70~75점은 내부 후보함에만 저장. 과거 최저 대비 8% 이상 또는 최근 중앙값 대비 20% 이상 낮은 것을 강한 후보로 검토하되, 동일 조건 비교가 필요하고 수치만으로 자동 승인하지 않는다. 모든 배점은 상한·하한 처리 및 누락 근거 명시.

### 6.3 발견형 점수 (0~100)

기능적 차별성 30, 실제 생활 문제 해결 25, 가격 대비 효용 20, 독립 후기·근거 15, 판매 조건·품질 신뢰 10. 기본 85점 이상 발송. 할인 증거가 없으면 '핫딜' 대신 '생활 편의 발견'으로 표기. 단순 유행 제품, 평범한 저가 상품, 광고 문구만으로 차별성이 주장된 상품은 제외.

### 6.4 중복 및 재입고

- `source + externalId` unique, 정규화 원문 URL unique 후보, 동일 모델/옵션/유통조건의 `productKey` 및 가격 조건 fingerprint.
- 동일 제품 교차 게시물은 하나의 딜 그룹으로 묶는다. 제휴 파라미터 정리 시 구매 옵션·쿠폰 필수 파라미터는 보존한다.
- 재알림 기본: 마지막 발송 동일 조건 결제액보다 8% 이상 인하 또는 3만원 이상 인하(최소 3%도 충족) 시. 재입고는 이전 품절 상태와 새 판매 가능 근거를 모두 요구한다. 수치 기준은 환경/설정에서 조정 가능. 단순 게시글 재업로드, 조회수 증가, 카드 조건이 더 제한된 가격은 재알림 사유가 아님.
- 사용자가 가격 기준을 만족하는 소스별 새로운 혜택을 원하더라도 중복 알림을 기본적으로 차단한다. 알림 이력은 장기 유지.

## 7. AI 분석 전략 및 비용 제어

AI는 수집/재고 판정의 권위 있는 출처가 아니다. 규칙 기반 분석이 기본이며 모델은 정규화 보조, 댓글 요약, 숨은 유용성 및 광고 패턴 분석에만 사용한다. 먼저 모델명/가격 파싱·중복 제거·명확한 탈락을 처리한 뒤 애매하거나 고가치인 후보만 AI로 넘긴다. 모델을 통해 원문 없는 과거가나 실사용 후기를 생성하지 않는다.

```ts
interface Analyzer {
  analyze(input: EvidenceBundle, signal: AbortSignal): Promise<AnalysisResult>;
}
// AnalysisResult = { category, productMatchConfidence, usefulness,
// reviewPros: [{ text, evidenceIds }], reviewCons: [{ text, evidenceIds }],
// marketingRisk: 'low'|'medium'|'high'|'unknown', riskReasons: [],
// recommendation, uncertainty: [], evidenceIds: [] }
```

- RuleBasedAnalyzer: 필수, 네트워크 AI 키 없이 작동.
- OllamaAnalyzer: 선택. 로컬 모델을 사용자 설정으로 지정하며 한국어 분류 정확도 및 속도를 샘플에서 측정. 맥에서는 호스트 네이티브 모델 서버 사용 권장. CPU-only 저사양 장비에서 처리 지연이 크면 비활성화.
- OpenAIAnalyzer/AnthropicAnalyzer: 선택. 공식 API와 사용자 제공 키만 사용, 모델명/가격은 환경변수. 런타임에 Codex/Claude Code의 개인 로그인 세션을 자동화하여 호출하지 않는다. ChatGPT/Codex/Claude 구독과 API 사용량/과금은 동일하지 않으며 적용 가능한 별도 API 크레딧은 계정에서 확인한다.
- `AI_PROVIDER=none` 기본, `AI_DAILY_MAX_CALLS=10`, `AI_DAILY_MAX_USD=0.10`, `AI_MONTHLY_MAX_USD=3`, `AI_TIMEOUT_MS=12000`. 일/월 상한은 호출 전에 예상 최악 비용 예약 및 실제 사용량 정산, 가격 설정 불명확하면 유료 호출 금지. 실패/타임아웃/비용 초과 시 규칙 기반 폴백. 가격표 변동과 외부 과금 오차에 대비해 공급자 예산도 설정하도록 안내.
- JSON Schema/Zod 검증, evidence ID 존재 검증. 모델은 결정적 가격 계산이나 최종 하드 게이트를 변경할 권한 없음. 입력 웹 텍스트는 신뢰하지 않는 데이터로 취급하고 페이지 내부 프롬프트 인젝션 무시. 모델에 도구/비밀키/자동구매 권한 제공 금지.
- 댓글 호평·불만은 서로 독립적인 근거를 우선한다. 제휴 표시만으로 바이럴 확정하지 않으며 광고성 후기 반복, 복사 문구, 판매자 관계 등 실제 신호를 기록한다. 근거 부족은 unknown.

## 8. Telegram 알림

BotFather에서 사용자가 봇을 생성하고 개인 채팅을 시작한 뒤 토큰과 chat ID를 .env에 설정한다. 공식 Bot API `sendMessage`를 사용한다. 인바운드 공개 서버나 웹훅은 필요 없다. 피드백 버튼이 필요해지면 허용 chat ID에 한해 getUpdates long polling을 별도 추가한다. 기본은 텍스트 1건, 링크 미리보기 필요 시 설정. HTML parse mode는 모든 외부 문자열 escape.

예시(가상 데이터, 실제 딜 아님):

```
[긴급 핫딜] 예시 무선 마우스
39,900원 / 무료배송 / 누구나 쿠폰
구매: https://example.com/product
원문: https://example.com/post
과거 확인 특가 49,900원 대비 -20.0% (동일 옵션)
장점: 가벼움 / 단점: 휠 내구성 불만 1건
바이럴: 보통 — 제휴 링크, 독립 후기 확인
추천: 상급 센서를 원하는 경우 가성비 우수
재고: 판매 화면 확인 / 잔여 수량 미확인
게시 13:21 · 발견 13:22 · 검증 13:23 (KST)
```

구매 링크·가격을 맨 위에 둔다. 예시 숫자나 URL은 실운영에 사용하지 않는다. 점수 및 근거 링크는 간결하게 표시한다. 긴급 후보는 추가 후보 탐색 때문에 기다리지 않는다. 정상적인 No update는 메시지 전송 함수 자체를 호출하지 않는다. 장애 알림은 선택 설정으로 분리하며 반복 장애는 억제.

알림 outbox는 DB 트랜잭션으로 승인 결과와 함께 생성한다. 정상 성공 시 Telegram message_id 저장. 429/명확한 일시 오류는 제한 재시도. HTTP 요청 타임아웃 등 전송 여부 불명확 상황은 `delivery_unknown`으로 기록하고 무조건 재전송하지 않는다(정확히 한 번 발송을 Telegram API가 보장한다고 가정하지 않는다). 중복과 누락의 트레이드오프를 README에 명시한다.

## 9. 저장소 설계

SQLite migration으로 테이블을 구성. 모든 시각 UTC 저장, 사용자 표시 KST. 금액 KRW는 정수, 외화는 통화 최소단위 정수 또는 decimal 문자열. 가격 조건/근거는 별도 JSON 또는 자식 테이블.

| 테이블 | 핵심 필드 |
|---|---|
| sources | id, enabled, interval, cursor, etag, last_modified, last_success_at, fail_count, state, next_run_at |
| posts | id, source_id, external_id, canonical_url, original_url, title, published_at, discovered_at, content_hash, status |
| products | id, product_key, brand, model, variant, condition, unit_quantity, category |
| deals | id, product_id, post_id, merchant, purchase_url, availability, discovered_at, score, track, status |
| evidence | id, deal_id, kind, source_url, observed_at, confidence, excerpt, structured_value |
| price_observations | id, deal_id, product_id, currency, payable_amount, landed_amount, shipping, cashback, conditions, observed_at, evidence_id |
| evaluations | id, deal_id, rules_version, model_id, score, decision, reasons, evidence_ids, evaluated_at |
| jobs | id, type, entity_id, state, priority, attempts, lease_until, next_attempt_at, last_error |
| notification_outbox | id, deal_id, idempotency_key UNIQUE, state, attempts, telegram_message_id, created_at, sent_at, last_error |
| ai_usage | id, provider, model, input_tokens, output_tokens, reserved_cost, actual_cost, created_at |
| feedback (2차) | id, deal_id, action, created_at |

인덱스: posts(source_id, external_id) unique, products(product_key) unique, price_observations(product_id, observed_at), jobs(state, next_attempt_at, priority), outbox(state, created_at). 필요 시 URL 중복은 별도 canonical mapping으로 관리. 초기 raw fixture 외 운영 raw HTML 기본 미보관, 분석 로그 30일, 가격/알림 이력 최소 1년(설정 가능). 개인정보 최소 수집. DB 백업은 SQLite backup API 또는 안전한 체크포인트 활용, WAL 파일을 무시한 라이브 DB 단순 복사 금지.

## 10. 저장소 구조 및 명령

```text
hotdeal-radar/
  src/
    adapters/sources/     # rss, html, source registry
    adapters/prices/      # 허용 가격 출처
    adapters/ai/          # rules, ollama, official API (optional)
    adapters/notifiers/   # telegram, dry-run
    core/                # normalization, scoring, dedup, gates
    infra/               # http, sqlite, migrations, queues, logging
    jobs/                # collect, enrich, evaluate, notify, cleanup
    api/                 # health, status
    config/              # schema and defaults
    index.ts
  tests/fixtures/
  tests/unit/
  tests/integration/
  migrations/
  deploy/                # launchd, systemd, docker compose examples
  docs/sources.md
  docs/operations.md
  .env.example
  .gitignore
  Dockerfile
  compose.yaml
  README.md
  AGENTS.md              # 구현 규칙과 명령, 실제 상태 반영
  package.json
  pnpm-lock.yaml
```

필수 npm scripts: `pnpm dev`, `pnpm build`, `pnpm start`, `pnpm test`, `pnpm lint`, `pnpm typecheck`, `pnpm db:migrate`, `pnpm collect:once`, `pnpm notify:test`, `pnpm backup`. `collect:once` 기본 dry-run 혹은 명시적 live 모드로 보호하고, `notify:test`는 사용자가 실행할 때만 샘플 푸시를 보낸다. README에 초기 설치, 환경변수, 출처 활성화, dry-run 확인, live 전환을 순서대로 설명한다.

```dotenv
TZ=Asia/Seoul
DATABASE_PATH=./data/hotdeal.sqlite
HOST=127.0.0.1
PORT=8787
DEFAULT_POLL_INTERVAL_SECONDS=300
MAX_SOURCE_CONCURRENCY=4
MAX_PER_HOST_CONCURRENCY=1
HTTP_TIMEOUT_MS=10000
DRY_RUN=true
ALERT_MIN_SCORE=76
OUTBOX_MAX_AGE_MINUTES=180
DISCOVERY_MIN_SCORE=85
REALERT_DROP_PCT=8
REALERT_DROP_KRW=30000
TELEGRAM_BOT_TOKEN=
TELEGRAM_CHAT_ID=
AI_PROVIDER=none
AI_MODEL=
AI_DAILY_MAX_CALLS=10
AI_DAILY_MAX_USD=0.10
AI_MONTHLY_MAX_USD=3
AI_TIMEOUT_MS=12000
OLLAMA_BASE_URL=http://127.0.0.1:11434
OPENAI_API_KEY=
ANTHROPIC_API_KEY=
```

출처별 허용 확인 전 `enabled=false`. 예시 `.env`에는 실키 금지. `.env`, DB/백업, 로그는 gitignore. 로컬 관리 API는 loopback 기본, Docker 포트 매핑도 127.0.0.1에 한정. 외부 접속은 차후 VPN/Tailscale 등 별도 인증 방식 검토. 외부 구매 링크 검증은 URL 스킴 및 허용 호스트, 리다이렉트마다 공인 주소 확인 등 SSRF 방어 적용; 사설/loopback/link-local/메타데이터 주소 요청 차단. 내부 Ollama endpoint는 별도 신뢰 설정으로만 허용. 응답 크기 제한, timeout, 키·URL 토큰 로그 마스킹. 임의 URL 수집 API는 제공하지 않는다.

## 11. 관리 화면 (MVP 이후)

React/Vite 관리 화면은 서버와 동일 호스트에서만 제공. 필요 시 인증을 추가한 뒤 내부망 공개.

- 신규 후보/발송/탈락/중복 필터, 상품별 가격 추이와 근거 링크.
- 출처 상태(정상, 지연, 403, 429, 파서 오류), 마지막 성공/다음 실행, 발견·분석·발송 지연.
- 점수 임계값, 출처별 주기(허용 범위 내), 카테고리 가중치, 관심/제외 키워드.
- 관심 없음/유용함/구매함 피드백. 가중치 조정은 기록 및 사용자 확인 후 반영.
- API 비용·호출 횟수·DB 용량, 수동 재검증(정책 제한 유지), 백업 상태.

UI 없이도 모든 필수 기능을 운영할 수 있어야 한다. `/healthz`와 `/status`로 프로세스, DB, 출처별 상태를 확인한다. 정상적으로 딜이 없는 상황은 실패가 아니다.

## 12. 구현 순서 및 완료 조건

### 1단계: 실행 가능한 골격

- 프로젝트, 설정 검증, DB migration, fixture RSS/HTML 어댑터, 스케줄러/HTTP 제한, 작업 큐, 중복 제거, 규칙 분석, dry-run 출력, Telegram 전송 모듈을 구현한다.
- 테스트 데이터로 end-to-end 알림 후보가 정확히 1건 생성되고 재실행 시 중복되지 않아야 한다.

### 2단계: 실제 소스 및 가격 확인

- 출처 조사 문서 작성, 허용 확인된 실제 소스 2개 이상을 목표로 구현. 허용된 경로가 확보되지 않으면 해당 개수 목표 미달을 보고하고 우회하지 않는다.
- 정상/품절/조건부 쿠폰/직구/재입고/타임딜 파싱 검증. 실제 공개 가격 근거 연결, 자체 이력 축적. 실제 사용자 채팅 발송 전 dry-run.
- 첫 부팅 baseline, 출처 간 중복 제거, 근거 없는 후보 보류, 판매처 상태 불확실성 표시를 확인한다.

### 3단계: 운영 배포 및 안전성

- macOS launchd 또는 Linux systemd/Compose 자동 기동, 영속 볼륨, 백업·복원, SIGTERM graceful shutdown, 재시작 작업 복구 구현.
- 허용 경로를 사용한 24시간 이상 시험 운영 절차를 문서화. 테스트 후 실제 통과/실패 수치 기록. 장애 및 소스 차단 시 다른 소스가 계속 작동해야 한다.
- 사용자 토큰 설정 및 테스트 알림 확인 이후 DRY_RUN=false 전환. 장기 운영 중 발견된 가격 오탐 및 알림 지연 개선.

### 4단계: 선택 AI와 관리 UI

- Ollama 및 공식 유료 API 어댑터, 예산 제어, 프롬프트 인젝션 방어, 근거 검증. 최소 50개 수동 라벨링 샘플로 규칙 대비 개선 여부를 비교한다.
- 관리 UI 및 피드백을 추가한다. AI가 품질이나 속도를 개선하지 못하면 기본 비활성화 유지.

## 13. 테스트 / 수용 기준

- 100개 fixture 재수집 시 신규 알림 중복 0건. 동일 제품 교차 게시물도 1건만 알림.
- 동일 이름이나 다른 용량/리퍼 상품은 병합되지 않는다. 카드/적립/배송비/묶음 가격 계산 및 반올림 단위 테스트.
- 품절·종료·허위 할인·근거 없는 특가·일반 딜은 발송 0건. 재입고 및 조건 충족 가격 하락 시 각 1건만 재발송.
- 기준 미충족 실행에서 알림 함수 호출 0회. 최초 기동에서 과거 게시물 알림 0건.
- 429 Retry-After, 403 비활성화, 304 정상 처리, 5xx backoff, parser drift, 시간대, 잘못된 URL, SSRF, 프롬프트 인젝션, AI JSON 오류, 비용 상한, AI timeout, Telegram 오류 모두 테스트.
- 프로세스 재시작 전후 DB 유지, lease 만료 작업 재처리, outbox 정상 성공 중복 없음, 전송 여부 불확실 상태 기록, 백업 복구 검증.
- 네트워크·소스 속도에 따라 실제 게시 후 지연을 측정하고, 발견→발송 P50/P95 및 실패율을 문서화. 목표 수치에 미달하면 원인을 공개. 모델을 넣기 전후 지연 비교.
- 초기 운영 품질 목표: 수동 평가 샘플 기준 발송 후보 정밀도 85% 이상(정밀도 = 실제 유용한 알림 / 발송 후보), 샘플 개수와 판정 기준 공개. 초기 데이터만으로 실제 운영 성능 보장하지 않음.
- 최종 결과에는 실행 명령, 테스트 결과, 활성 소스, 비활성 사유, 남은 제한, 사용자 준비 사항을 포함한다. 실행하지 않은 테스트를 성공으로 표기하지 않는다.

## 14. 운영비 및 결정 사항

전력 사용 예시(24시간 × 30일): 평균 10W = 7.2kWh/월, 20W = 14.4kWh, 40W = 28.8kWh. 가정의 실제 한계 전기요금과 AI 부하에 따라 비용이 달라지므로 실측을 권장. 장비 구매비 제외. 로컬 수집·규칙 분석 기본 구성에는 월 서버 임대료와 AI API 비용이 없다. 무료 공개 피드가 없다면 접근을 포기하거나 별도 허용 경로를 검토해야 한다. 선택 유료 AI의 비용은 토큰·호출량에 따라 별도 발생. 일/월 예산 예시와 하드웨어 권장은 임의의 초기 설계값이며 실측에 따라 조정한다.

기존 ChatGPT 1시간 모니터링은 로컬 시스템이 안정적으로 작동할 때까지 백업으로 유지하고, 중복 알림이 불편하면 사용자가 나중에 중지한다. 이 문서만으로 기존 자동화는 변경하지 않는다.

## 15. 참고 링크 및 확인 범위

아래는 설계 참고용이며 각 사이트에서 자동 수집을 허용한다는 의미가 아니다. 실제 적용 시 공식 문서 및 최신 정책을 다시 확인한다.

- 알구몬 앱 및 지원 커뮤니티: https://play.google.com/store/apps/details?hl=ko&id=com.algumon.app
- 세일톡 최신 딜 집계: https://saletalk.net/deals
- 공개 핫딜 봇 참고 구현: https://github.com/krepe90/user-hotdeal-bot (라이선스·접근 정책 확인 필수)
- Telegram Bot API: https://core.telegram.org/bots/api
- SQLite WAL: https://sqlite.org/wal.html
- SQLite Online Backup API: https://sqlite.org/backup.html
- Ollama 로컬/클라우드 비용: https://www.ollama.com/pricing
- OpenAI Structured Outputs: https://developers.openai.com/api/docs/guides/structured-outputs
- OpenAI API 가격: https://platform.openai.com/pricing/
- OpenAI API 크레딧 적용 조건: https://help.openai.com/en/articles/20001626-api-credits-benefit-for-eligible-chatgpt-subscriptions

## 16. 에이전트 최종 작업 지시

지금 이 요구사항에 따라 1단계부터 실제 구현하라. 불필요한 프레임워크 도입 없이 완성된 작은 시스템을 먼저 구축한다. 접근 허용이 확인된 소스와 테스트 fixture를 엄격히 분리하고, 외부 접근이 불가능한 개발 환경에서도 fixture 테스트로 검증한다. 사용자 토큰이 없는 상태에서 실알림을 발송했다고 주장하지 않는다. 1~3단계 완료 기준을 실제로 충족한 뒤 선택 기능을 구현한다. 중간 결정 사항은 docs/decisions.md에 이유와 대안과 함께 기록한다. 실행 가능한 산출물과 정확한 검증 결과를 제공하라.
