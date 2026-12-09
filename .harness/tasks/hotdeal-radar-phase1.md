# Task: 핫딜 레이더 1단계 — fixture 로 끝까지 도는 로컬 서버
- 상태: 확정
- 확정: boo 2026-12-09
- 관련: hotdeal-radar/docs/spec.md (§12 1단계 전부, §13 중 fixture 로 증명되는 것, 3단계 중 재시작·백업·SIGTERM)

## 완료 조건
- [ ] **T-01** 설정이 Zod 스키마를 어기면 어긴 키 이름을 출력하고 기동에 실패한다. `DRY_RUN` 기본값은 true 이고, `AI_PROVIDER` 기본값은 none 이다
- [ ] **T-02** `DRY_RUN=false` 인데 `TELEGRAM_BOT_TOKEN`·`TELEGRAM_CHAT_ID` 가 비어 있으면 live 전송을 거부하고 이유를 출력한다. `collect:once` 는 `--live` 없이 실행하면 dry-run 으로 돈다
- [ ] **T-03** 빈 DB 에 migrate 하면 §9 테이블(sources·posts·products·deals·evidence·price_observations·evaluations·jobs·notification_outbox·ai_usage)과 유니크 인덱스(posts(source_id, external_id)·products(product_key)·outbox(idempotency_key))가 생긴다. 다시 실행하면 아무것도 바뀌지 않는다
- [ ] **T-04** fixture RSS 와 fixture HTML 어댑터가 RawPost(source·externalId·title·url·publishedAt·discoveredAt·rawPriceText 등)를 채운다. 원문에 게시 시각이 없으면 `publishedAt` 은 null 이고 발견 시각으로 채우지 않는다
- [ ] **T-05** 어댑터 결과가 빈 목록이거나 필수 필드 존재율이 기준 아래로 떨어지면 소스 상태를 parser drift 로 기록하고, 그 글을 가격 0원 딜로 만들지 않는다
- [ ] **T-06** HTTP 클라이언트: 429 는 Retry-After 만큼 기다리고, 403·CAPTCHA·로그인 벽 응답은 해당 소스를 비활성화하며, 304 는 정상으로 처리하고, 5xx·타임아웃은 상한이 있는 지수 백오프로 재시도한다. 같은 호스트에는 동시에 1개 요청만 보낸다
- [ ] **T-07** 외부 URL 요청은 http/https 외 스킴과, 사설·loopback·link-local·메타데이터 주소로 풀리는 호스트를 거부한다. 리다이렉트마다 다시 검사하고, 응답 크기 상한과 timeout 을 넘으면 중단한다
- [ ] **T-08** 첫 기동은 기존 글을 baseline 으로만 등록하고 알림 0건이다
- [ ] **T-09** fixture 시나리오 end-to-end(수집 → 정규화 → 중복 제거 → 가격 분석 → 게이트 → outbox → dry-run 알림)에서 알림 후보가 정확히 1건 생기고, 같은 입력으로 다시 실행하면 0건이다
- [ ] **T-10** 100개 fixture 를 다시 수집해도 새 알림 중복이 0건이고, 다른 소스에 교차 게시된 같은 제품은 딜 그룹 하나로 묶여 1건만 알린다
- [ ] **T-11** 이름이 같아도 용량·리퍼/신품·정발/직구가 다르면 다른 productKey 가 되어 병합되지 않는다
- [ ] **T-12** 가격 계산: 결제액 = 판매가 − 적용 가능한 즉시 할인 + 배송비 + 확정 세금이다. 적립은 차감하지 않고 체감가로 따로 낸다. 묶음 상품은 총량과 단위가격을 함께 낸다. KRW 는 정수로 반올림한다
- [ ] **T-13** 배송비·세금이 미확인이거나 같은 조건 비교 이력이 없으면 할인율을 계산하지 않고 "미확인"으로 표시한다. 표본이 적으면 "확인된 가격 중 최저"로만 표기한다
- [ ] **T-14** 하드 게이트: 품절·종료·허위 할인·근거 없는 특가·구매 링크나 원문 링크가 없는 글은 점수와 관계없이 발송 0건이다
- [ ] **T-15** 가격형은 80점 이상만 발송하고 70~79점은 후보함에만 저장한다. 발견형은 85점 이상만 발송하고 '생활 편의 발견'으로 표기한다. 임계값은 설정으로 바꿀 수 있다
- [ ] **T-16** 재알림: 마지막 발송 결제액보다 8% 이상, 또는 3만원 이상이면서 3% 이상 내려갔을 때만 1건 다시 보낸다. 재입고는 이전 품절 기록과 새 판매 가능 근거가 둘 다 있을 때만 1건이다. 같은 글 재업로드는 0건이다
- [ ] **T-17** 기준을 충족하는 딜이 없는 실행에서는 notifier 의 전송 함수가 한 번도 호출되지 않는다
- [ ] **T-18** Telegram 메시지는 외부 문자열을 HTML escape 하고, 구매 링크·가격이 맨 위에 오며, 게시·발견·검증 시각을 KST 로 보여 준다(DB 에는 UTC 로 저장)
- [ ] **T-19** outbox: 승인과 outbox 생성이 한 트랜잭션이다. 전송 성공 시 `telegram_message_id` 를 저장하고, 429 는 제한 횟수만 재시도하며, 타임아웃처럼 전송 여부가 불명확하면 `delivery_unknown` 으로 남기고 다시 보내지 않는다. 같은 `idempotency_key` 로는 두 번 보내지 않는다
- [ ] **T-20** lease 가 만료된 작업은 다른 워커가 다시 가져가 처리하고, 프로세스를 다시 띄워도 DB 의 작업·이력이 유지된다
- [ ] **T-21** SIGTERM 을 받으면 새 작업을 받지 않고 진행 중 작업을 마친 뒤(또는 lease 를 돌려 놓고) 종료 코드 0 으로 끝난다
- [ ] **T-22** `pnpm backup` 은 SQLite backup API 로 백업을 만들고, 그 백업으로 복원한 DB 의 딜·알림 이력이 원본과 같다
- [ ] **T-23** `/healthz` 와 `/status` 는 127.0.0.1 에서만 열리고, `/status` 는 DB 상태와 소스별 상태(정상·parser drift·403·429·마지막 성공·다음 실행)를 돌려준다. 딜이 없는 상태는 실패가 아니다
- [ ] **T-24** 로그에 토큰·API 키·URL 의 토큰 파라미터가 마스킹되어 나온다
- [ ] **T-25** `hotdeal-radar/README.md`(설치 → 환경변수 → 출처 활성화 → dry-run 확인 → live 전환 순서, outbox 중복·누락 트레이드오프), `docs/decisions.md`, `docs/sources.md`(1단계는 fixture 만, 실제 출처는 전부 enabled=false), `AGENTS.md`, `.env.example`(실키 없음)이 있고, playground 루트 README 표에 행이 추가되어 있다 [수동]
- [ ] **T-26** 사용자가 BotFather 토큰과 chat ID 를 `.env` 에 넣고 `pnpm notify:test` 를 실행했을 때 iPhone Telegram 에 샘플 메시지 1건이 온다 [수동]

## 단계
1. 골격·설정·DB — T-01, T-02, T-03
2. 수집 어댑터·HTTP 안전 — T-04, T-05, T-06, T-07
3. 정규화·가격·중복 — T-11, T-12, T-13
4. 선별·재알림 — T-14, T-15, T-16, T-17
5. 끝까지 흐름 — T-08, T-09, T-10
6. 알림·outbox — T-18, T-19, T-26
7. 운영 안전 — T-20, T-21, T-22, T-23, T-24
8. 문서 — T-25

## 이후 작업 파일 (이번 범위 밖)
- `hotdeal-radar-sources` (2단계): 출처별 공식 피드/API·약관·robots·빈도 조사 → docs/sources.md. 허용 확인된 실제 소스 2개 이상(못 채우면 미달 보고, 우회 없음). 정상/품절/조건부 쿠폰/직구/재입고/타임딜 실제 파싱, 출처 간 중복 제거. 조사 전에는 URL·selector 를 T 항목에 넣지 않는다.
- `hotdeal-radar-ops` (3단계 나머지): launchd plist·재부팅 복구, 24시간 시험 운영 수치(발견→발송 P50/P95·실패율), 소스 차단 시 다른 소스 계속 동작, DRY_RUN=false 전환, 정밀도 85% 수동 평가.
- `hotdeal-radar-ai` (4단계): Ollama·공식 API 어댑터, 일/월 비용 상한·예약/정산, AI timeout·JSON 오류 폴백, 프롬프트 인젝션 무시, evidence ID 검증, 50개 라벨 샘플 비교. 관리 UI·피드백.
