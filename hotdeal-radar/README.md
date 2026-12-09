# 핫딜 레이더

개인용 24시간 국내 핫딜 감시 서버. 허용된 피드에서 새 글을 모으고, 같은 제품의 과거 결제액과 비교해 좋은 딜만 텔레그램으로 알린다. 명세는 [docs/spec.md](docs/spec.md), 진행 기준은 `../.harness/tasks/hotdeal-radar-phase1.md`.

현재 1단계: fixture 로 수집부터 알림까지 끝까지 돈다. 허용 확인된 실제 출처는 아직 없다([docs/sources.md](docs/sources.md)).

## 1. 설치

Node.js 24 이상, pnpm.

```sh
cd hotdeal-radar
pnpm install
pnpm db:migrate
pnpm test
```

## 2. 환경변수

```sh
cp .env.example .env
```

토큰은 `.env` 에만 넣는다. 소스 코드에 넣지 않는다. 명령을 실행할 때 `.env` 를 읽으려면 `set -a; source .env; set +a` 를 먼저 하거나 `node --env-file=.env` 를 쓴다.

| 변수 | 기본값 | 뜻 |
|---|---|---|
| `DRY_RUN` | `true` | true 면 알림을 로그로만 남긴다 |
| `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID` | 없음 | 실제 전송에 필요. 없으면 live 전송을 거부한다 |
| `ALERT_MIN_SCORE` / `CANDIDATE_MIN_SCORE` / `DISCOVERY_MIN_SCORE` | 76 / 70 / 85 | 가격형 발송·후보함, 발견형 발송 기준 |
| `OUTBOX_MAX_AGE_MINUTES` | 180 | 만든 지 이만큼 지난 미발송 알림은 보내지 않고 `expired` 로 둔다 |
| `REALERT_DROP_PCT` / `REALERT_DROP_KRW` / `REALERT_MIN_PCT` | 8 / 30000 / 3 | 재알림: 8% 이상, 또는 3만원 이상이면서 3% 이상 하락 |
| `HOST` | `127.0.0.1` | loopback 만 허용 |
| `SOURCE_FIXTURES` | `false` | true 면 fixture 피드로 시험 |

설정이 틀리면 어긴 키 이름을 출력하고 기동하지 않는다.

## 3. 출처 켜기

1. [docs/sources.md](docs/sources.md) 에 출처의 피드/API·약관·robots·허용 주기를 확인해 적는다.
2. 확인된 출처만 `src/registry.ts` 의 `LIVE_SOURCES` 에 `rssAdapter`/`htmlAdapter` 로 넣는다.
3. 첫 수집은 기존 글을 baseline 으로만 등록하고 알리지 않는다.

403·CAPTCHA·로그인 화면을 만나면 그 출처를 자동으로 끄고(`/status` 에 `blocked`), 우회하지 않는다.

## 4. dry-run 확인

```sh
SOURCE_FIXTURES=true pnpm collect:once   # 보내지 않고 로그로만 확인
pnpm dev                                 # 서버 실행
curl -s 127.0.0.1:8787/status            # 출처별 상태, 알림 수
```

`collect:once` 는 `--live` 를 붙이지 않으면 `DRY_RUN` 값과 상관없이 보내지 않는다.

## 5. live 전환

1. BotFather 로 봇을 만들고 봇과 개인 채팅을 시작한다. 토큰과 chat ID 를 `.env` 에 넣는다.
2. `pnpm notify:test` 로 휴대폰에 테스트 메시지가 오는지 확인한다.
3. `.env` 에서 `DRY_RUN=false` 로 바꾸고 다시 시작한다.

## 6. 로그인 시 자동 실행 (macOS)

```sh
pnpm service:install    # 빌드 뒤 ~/Library/LaunchAgents/local.hotdeal-radar.plist 등록·실행
pnpm service:status     # 등록 여부·pid·healthz
pnpm service:uninstall  # 서비스와 plist 만 지운다(DB·.env·로그는 남김)
```

로그는 `data/service.log`. 비정상 종료하면 launchd 가 30초 간격으로 다시 띄운다. 설치한 node 경로를 plist 에 고정하므로 nvm 으로 node 버전을 바꾸면 `service:install` 을 다시 실행한다.

## 7. 메뉴바 앱 (macOS, Tauri)

```sh
pnpm app:build   # tray/target/release/bundle/macos/Hotdeal Radar.app
```

빌드한 `.app` 을 열면 메뉴바에 아이콘이 뜬다(Dock 아이콘 없음). 메뉴는 30초마다 `node dist/service-cli.js tray` 결과로 다시 그린다.

- 상태(정상 / 오류 출처 n개 / 꺼짐 / 설치 안 됨), 최근 알림 10건(누르면 구매 링크), 켜기·끄기, `/status` 열기, 앱 종료
- 수집은 6절의 launchd 서비스가 한다. 앱을 꺼도 수집은 계속된다. 끄기는 다음 로그인 전까지 서비스를 내린다.
- 빌드 때 이 폴더와 node 경로를 앱에 넣는다. 폴더를 옮기거나 nvm 으로 node 를 바꾸면 다시 빌드한다.
- 직접 빌드한 앱은 서명 없이도 이 Mac 에서는 경고 없이 열린다. 다른 Mac 으로 옮기면 시스템 설정 → 개인정보 보호 및 보안 → "그래도 열기" 가 필요하다.

## 명령

| 명령 | 하는 일 |
|---|---|
| `pnpm dev` / `pnpm build` / `pnpm start` | 개발 실행 / 빌드 / 빌드 결과 실행 |
| `pnpm test` / `pnpm lint` / `pnpm typecheck` | 테스트 / lint / 타입 검사 |
| `pnpm db:migrate` | DB 테이블 만들기(기동 때도 자동 적용) |
| `pnpm collect:once [--live]` | 켜진 출처를 한 번 수집·평가·알림 |
| `pnpm notify:test` | 텔레그램 테스트 메시지 1건 |
| `pnpm service:install` / `service:status` / `service:uninstall` | launchd 자동 실행 설치 / 상태 / 제거 |
| `pnpm app:build` | 메뉴바 앱(.app) 빌드 |
| `pnpm backup` | SQLite backup API 로 `BACKUP_DIR` 에 백업 |

백업 복원: 서버를 멈추고 백업 파일을 `DATABASE_PATH` 로 복사한다. 실행 중인 DB 파일을 그냥 복사하지 않는다(WAL 이 빠진다).

## 알림 중복과 누락

알림은 승인과 같은 트랜잭션에서 outbox 에 쌓이고 `idempotency_key` 로 한 번만 만든다. 텔레그램 응답을 받지 못한 경우(타임아웃 등)는 실제로 갔는지 알 수 없어 `delivery_unknown` 으로 두고 다시 보내지 않는다. **중복 알림보다 드문 누락을 택했다.** 429 는 `retry_after` 를 지켜 최대 3번까지 다시 보낸다.

## 구조

| 파일 | 역할 |
|---|---|
| `src/config.ts` | 환경변수 검증(Zod), dry-run/live 판정 |
| `src/http.ts` | 호스트별 동시성 1, 429/403/304/5xx 처리, SSRF 차단, 크기·시간 제한 |
| `src/sources.ts` | RSS/HTML 어댑터, parser drift 검사 |
| `src/normalize.ts` | 제목 → productKey(용량·리퍼·직구 구분), 상태 힌트 |
| `src/price.ts` | 결제액·체감가·단위가, 과거가 비교 |
| `src/scoring.ts` | 하드 게이트, 가격형·발견형 점수, 재알림 판단 |
| `src/pipeline.ts` | 수집 → 저장 → 평가 → outbox → 전송 |
| `src/jobs.ts` | SQLite 작업 큐(lease) |
| `src/telegram.ts` | 메시지 형식, Bot API 전송 |
| `src/app.ts` / `src/index.ts` / `src/cli.ts` | 주기 실행·상태 API·종료 / 서버 진입점 / CLI |

결정과 이유는 [docs/decisions.md](docs/decisions.md).
