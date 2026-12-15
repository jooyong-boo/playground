# toss-trader 1단계 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 토스증권 Open API 를 감싼 MCP 서버 하나로 ChatGPT·Claude 에서 계좌 조회·분석·관심종목·가격 알림·대화 주문(텔레그램 확인)·가격 규칙 자동 주문을 한다.

**Architecture:** 집 맥에서 상시 도는 Python 프로세스 하나. 이벤트 루프 하나에 uvicorn(MCP streamable HTTP + OAuth), 텔레그램 봇(polling), 가격 감시 루프가 함께 돈다. 토스 토큰은 이 프로세스만 들고, 모든 주문은 `OrderService.execute` 하나를 지나며 한도 검사를 받는다.

**Tech Stack:** Python 3.14, uv(pyproject + uv.lock, `spell-alarm/` 방식), `mcp==2.3.*`(`from mcp.server.mcpserver import MCPServer`, v2 에서 FastMCP 이름이 바뀜), `httpx`, `python-telegram-bot==22.*`, `uvicorn`, 표준 `sqlite3`, 테스트 `pytest`·`pytest-asyncio`·`respx`.

**Spec:** `docs/superpowers/specs/2026-12-15-toss-trader-design.md` · 완료 조건: `.harness/tasks/toss-trader.md` (테스트 docstring 에 `[task:toss-trader:T-xx]`)

## Global Constraints

- 폴더: `toss-trader/`. 패키지 `toss_trader/`, 테스트 `tests/`. 실행 `uv run python -m toss_trader`.
- 설정은 `.env`(git 제외)에서만: `TOSS_CLIENT_ID`, `TOSS_CLIENT_SECRET`, `TOSS_BASE_URL`(기본 `https://openapi.tossinvest.com`), `TOSS_ALLOW_TOKEN_ISSUE`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`, `MCP_STATIC_TOKEN`, `MCP_LOGIN_PASSWORD`, `PUBLIC_HOST`, `DB_PATH`(기본 `data/toss.db`), `POLL_SECONDS`(기본 30).
- 시크릿(토스 키·토큰·텔레그램 토큰·비밀번호)은 로그·MCP 응답·예외 메시지에 넣지 않는다.
- 토스 성공 응답은 `{"result": …}` 봉투. 오류는 `{"error": {"code","message","requestId"}}`.
- 토스 숫자 필드(주문 `quantity`·`price`·`orderAmount`)는 **문자열**로 보낸다. 내부 금액 계산은 `Decimal`.
- 계좌 API 는 `X-Tossinvest-Account: <accountSeq>` 헤더(첫 `/api/v1/accounts` 결과의 첫 계좌).
- 주문 `clientOrderId` 는 `^[a-zA-Z0-9\-_]+$`, 최대 36자, 멱등 10분.
- 한도에 기본값을 두지 않는다. 텔레그램 외 경로로 한도를 바꾸지 않는다.
- 테스트는 실서버를 부르지 않는다(respx 가짜 토스 + 가짜 텔레그램 송신자).

## Review Focus

1. 개발 맥에서 실키로 서버를 켜는 실수 → 실토큰 발급 거부(Task 1, T-02).
2. [확인] 대기 중 또는 규칙 발동 직전에 보유·일일 누적이 바뀜 → 실행 시점 한도 재검사(Task 4·5).
3. 같은 주기에 규칙 여러 개 발동, [확인] 연타 → 직렬화·1회 처리·일일 한도 유지(Task 4 T-14, Task 5 T-20).
4. 주문 POST 타임아웃 → 재시도 없이 "확인 필요", 1회성 규칙은 발동 기록 후 주문이라 재시작해도 재발동 없음(Task 4 T-15, Task 5 T-19).
5. 프롬프트 주입 → MCP 에 한도 변경·규칙 활성화·주문 확정 도구가 없음, 허용 chat id 외 콜백 무시(Task 4 T-14·T-16).

## 설계자 판단 (이 계획에서 정함)

- **산업 집중도:** 토스 종목 정보에 섹터 필드가 없어 사용자가 붙이는 **태그**(`AI`, `전력` 등)로 집계한다. 태그는 관심종목·보유종목 공통 `tags` 테이블. 태그 없는 종목은 `미분류`.
- **환차손익:** 미국 보유 종목의 매수 환율을 거래내역(BUY, `exchangeRate`)의 수량 가중 평균으로 잡는다. `# ponytail: 매도·분할 체결 순서를 무시한 평균, 세무용 정확도가 필요하면 FIFO`.
- **장 시간 밖 규칙:** 국내 규칙은 KRX 정규장에서만, 미국 규칙은 `market-calendar/US` 의 어느 세션이든 열려 있을 때만 판정한다. 닫혀 있으면 판정하지 않고 다음 주기를 기다린다(소멸 없음).
- **시장가 한도 계산가:** 현재가 × 1.02.
- **외부 공개:** Tailscale Funnel(`https://<맥이름>.<tailnet>.ts.net`, 무료, 도메인 불필요). 서버는 `127.0.0.1` 에만 바인딩.
- **커넥터 인증:** ChatGPT 는 OAuth 또는 무인증만 받는다(OpenAI 개발자 문서). 그래서 SDK 의 OAuth 서버(동적 등록 포함)를 단일 사용자 비밀번호 화면으로 구현하고, Claude Code 용으로 고정 bearer 토큰도 받는다.

---

### Task 1: 프로젝트 뼈대 + 토스 클라이언트 + 가짜 토스

**Files:**
- Create: `toss-trader/pyproject.toml`, `toss-trader/.env.example`, `toss-trader/toss_trader/__init__.py`, `toss-trader/toss_trader/config.py`, `toss-trader/toss_trader/toss.py`
- Test: `toss-trader/tests/conftest.py`(가짜 토스 fixture), `toss-trader/tests/test_toss.py`
- Modify: 루트 `README.md` 표에 `toss-trader` 한 줄

**Interfaces:**
- Produces:
  - `config.Settings`(frozen dataclass, 위 환경변수 필드) / `config.load() -> Settings`
  - `toss.TossClient(settings, http: httpx.AsyncClient | None = None)`
    - `async get(path: str, params: dict | None = None, account: bool = False) -> Any` — 봉투 벗긴 `result`
    - `async post_order(body: dict) -> dict` — 재시도 없음
    - `async post(path: str, body: dict, account: bool = True) -> Any`
    - `async public_ip() -> str` (`https://api.ipify.org`)
  - 예외: `TossError(code, message)`, `IpBlocked(TossError)`, `TokenIssueForbidden`, `UnknownOrderOutcome`(주문 POST 타임아웃·연결 끊김)
  - `tests/conftest.py`: fixture `fake_toss` — respx 라우터에 명세 모양 응답(accounts, holdings, transactions, orders, prices, candles, investor-trading, short-selling, exchange-rate, market-calendar KR/US, stocks, buying-power, oauth2/token)을 깔고, 테스트가 `fake_toss.set(path, json)` 로 덮어쓴다. 토큰 발급 호출 수를 `fake_toss.token_calls` 로 센다.

- [ ] **Step 1: 실패 테스트** `tests/test_toss.py`
  - `test_token_reused_until_expiry` [T-01]: `get` 3회 → `token_calls == 1`. 시계를 `expires_in - 59` 초 뒤로 → 다음 `get` 에서 `token_calls == 2`.
  - `test_401_reissues_once` [T-01]: 첫 응답 401, 재발급 뒤 200 → 결과 반환, `token_calls == 2`.
  - `test_token_issue_forbidden_without_flag` [T-02]: `TOSS_ALLOW_TOKEN_ISSUE` 없음 → `TokenIssueForbidden`, 토큰 엔드포인트 호출 0회.
  - `test_ip_forbidden_raises_ip_blocked` [T-03]: 403 응답 → `IpBlocked`.
  - `test_get_retries_once_on_429` [T-04]: 429(`Retry-After: 0`) 후 200 → 성공, 호출 2회. 429 두 번 → `TossError`.
  - `test_order_post_never_retries` [T-04]: 주문 POST 429 → `TossError`, 호출 1회. 타임아웃 → `UnknownOrderOutcome`, 호출 1회.
  - `test_account_header_sent`: `account=True` 호출에 `X-Tossinvest-Account` 값이 accounts 첫 `accountSeq`.
- [ ] **Step 2:** `cd toss-trader && uv run pytest tests/test_toss.py -v` → 모듈 없음으로 FAIL
- [ ] **Step 3:** `config.py`, `toss.py` 구현. 시계는 `TossClient` 생성자 인자 `now: Callable[[], float] = time.monotonic` 로 주입. 토큰 발급은 `asyncio.Lock` 으로 감싼다(동시 발급 시 서로 무효화되므로).
- [ ] **Step 4:** 같은 명령 → PASS
- [ ] **Step 5:** 커밋 `feat: toss-trader 토스 클라이언트와 가짜 토스 테스트 환경`

### Task 2: 조회·분석 MCP 도구

**Files:**
- Create: `toss_trader/store.py`(SQLite 스키마 전체를 여기서 만듦), `toss_trader/analysis.py`, `toss_trader/mcp_tools.py`
- Test: `tests/test_mcp_read.py`, `tests/test_analysis.py`

**Interfaces:**
- Consumes: `TossClient`
- Produces:
  - `store.Store(path: str)` — 시작 시 테이블 생성: `watchlist(symbol PK, name, target_price, memo, created_at)`, `tags(symbol, tag, PK(symbol,tag))`, `alerts(id, symbol, op CHECK(op IN ('<=','>=')), price, active, source)`, `rules(id, symbol, op, price, side, amount_krw, quantity, repeat, last_fired_date, state CHECK(state IN ('pending','active','fired','off')), created_at)`, `limits(name PK, value)`, `orders(id, client_order_id UNIQUE, source, symbol, side, body_json, state CHECK(state IN ('awaiting_confirm','submitting','submitted','unknown','blocked','cancelled','expired')), reason, toss_order_id, created_at, updated_at)`, `oauth(kind, key, value_json, expires_at, PK(kind,key))`
  - `analysis.portfolio_diagnosis(holdings: dict, transactions: list[dict], tags: dict[str, list[str]], usd_krw: Decimal) -> dict` — 키: `total_krw`, `by_symbol`, `by_country`, `by_currency`, `by_tag`(비중 %·평가액·손익), `fx`(종목별 `stock_pl_krw`, `fx_pl_krw`)
  - `analysis.stock_context(...) -> dict` 를 만드는 `async build_stock_context(client, store, symbol) -> dict` — 키: `position`, `trades`, `candles_daily`(120개), `investor_trading`(20개, 국내만), `short_selling`(국내만), `watch`(memo·target_price·tags)
  - `mcp_tools.build_server(client, store, orders=None) -> MCPServer` — 도구: `account_summary`, `holdings`, `transactions(from_date?, to_date?, symbol?, types?)`, `orders_list(status)`, `buying_power`, `quote(symbols)`, `candles(symbol, interval, count)`, `investor_trading(symbol)`, `short_selling(symbol)`, `exchange_rate`, `search_stock(symbols)`, `market_status`, `portfolio_diagnosis`, `stock_context(symbol)`, `allocate_cash(amount_krw)`(현재 비중·태그 비중·매수가능금액·관심종목 목표가를 묶어 반환, 배분 판단은 AI)

- [ ] **Step 1: 실패 테스트**
  - `test_read_tools_unwrap_result` [T-05]: `build_server(...).call_tool(name, args)` 로 위 조회 도구 12개 각각 호출 → 가짜 응답의 `result` 내용과 같다.
  - `test_transactions_follows_cursor`: `hasNext` 2페이지 → 합쳐 반환, 최대 1000건에서 멈춤.
  - `test_portfolio_weights_and_tags` [T-06]: MSFT(USD 6,000,000원 상당)·005930(4,000,000원), 태그 MSFT=`AI` → `by_country` US 60%·KR 40%, `by_tag` AI 60%·미분류 40%.
  - `test_fx_pl_split` [T-06]: MSFT 2주 평단 $400, 매수 환율 1,300, 현재가 $410·환율 1,400 → `stock_pl_krw == 2*10*1400 = 28000`, `fx_pl_krw == 2*400*100 = 80000`.
  - `test_stock_context_bundle` [T-07]: 결과에 6개 키가 모두 있고 `trades` 는 그 종목만, 미국 종목은 `investor_trading is None`.
- [ ] **Step 2:** `uv run pytest tests/test_mcp_read.py tests/test_analysis.py -v` → FAIL
- [ ] **Step 3:** 구현. 토스 오류는 도구 결과에 `{"error": code, "message": message}` 로 돌려준다(예외로 세션을 끊지 않음).
- [ ] **Step 4:** PASS 확인. 그리고 수동 점검: `uv run python -m toss_trader.mcp_tools --stdio` 로 띄워 `claude mcp add` 로컬 연결이 도구 목록을 보이는지(실키 없이 목록만).
- [ ] **Step 5:** 커밋 `feat: toss-trader 조회·분석 MCP 도구`

### Task 3: 관심종목 · 가격 알림 · 텔레그램 · 감시 루프

**Files:**
- Create: `toss_trader/telegram_bot.py`, `toss_trader/watcher.py`
- Modify: `toss_trader/mcp_tools.py`(관심종목·태그·알림 도구), `toss_trader/store.py`(메서드)
- Test: `tests/test_watchlist.py`, `tests/test_watcher.py`

**Interfaces:**
- Produces:
  - `telegram_bot.Notifier` 프로토콜: `async send(text: str, buttons: list[tuple[str, str]] | None = None) -> None` (버튼은 `(라벨, callback_data)`). 실구현 `TelegramNotifier(bot, chat_id)`, 테스트용 `FakeNotifier`(보낸 것을 `sent` 리스트에 저장).
  - MCP 도구: `watch_add(symbol, target_price?, memo?, tags?)`, `watch_update(symbol, ...)`, `watch_remove(symbol)`, `watch_list()`, `tag_set(symbol, tags)`, `alert_add(symbol, op, price)`, `alert_remove(id)`, `alert_list()`
  - `watcher.Watcher(client, store, notifier, orders=None, poll_seconds)` — `async tick() -> None`(한 주기), `async run()`(무한 루프, 예외는 로그 후 계속. 단 `IpBlocked` 는 알림 후 `paused=True`)
  - `watcher.market_open(market: str, calendars: dict) -> bool`

- [ ] **Step 1: 실패 테스트**
  - `test_watch_crud_and_target_alert` [T-08]: `watch_add("XYL", target_price=90)` → `alert_list` 에 `XYL <= 90` 1건. `watch_update` 로 95 → 알림도 95. `watch_remove` → 알림도 삭제.
  - `test_alert_fires_once` [T-09]: XYL 가격 89 → `tick()` 두 번 → `FakeNotifier.sent` 1건, 알림 `active == 0`.
  - `test_single_prices_call` [T-10]: 감시 종목 250개 → `tick()` 한 번에 `prices` 호출 2회(200+50).
  - `test_closed_market_not_evaluated` [T-10]: KR 정규장 닫힘 + 005930 조건 충족 → 알림 0건.
  - `test_ip_blocked_pauses_and_notifies` [T-03]: prices 403 → 알림에 공인 IP 문자열 포함, `paused is True`, 다음 `tick()` 은 토스 호출 0회.
- [ ] **Step 2:** `uv run pytest tests/test_watchlist.py tests/test_watcher.py -v` → FAIL
- [ ] **Step 3:** 구현.
- [ ] **Step 4:** PASS
- [ ] **Step 5:** 커밋 `feat: toss-trader 관심종목·가격 알림·텔레그램`

### Task 4: 한도 · 대화 주문(텔레그램 확인)

**Files:**
- Create: `toss_trader/orders.py`
- Modify: `toss_trader/telegram_bot.py`(콜백·`/limits`·`/setlimit`), `toss_trader/mcp_tools.py`(주문 도구)
- Test: `tests/test_limits.py`, `tests/test_orders.py`, `tests/test_tool_surface.py`

**Interfaces:**
- Consumes: `TossClient.post_order`, `Store`, `Notifier`
- Produces:
  - `orders.LIMIT_NAMES = ("per_order_krw", "daily_total_krw", "per_symbol_holding_krw", "per_symbol_daily_buys", "per_tag_weight_pct")`
  - `orders.OrderIntent`(frozen dataclass): `symbol, side: Literal["BUY","SELL"], order_type: Literal["LIMIT","MARKET"], quantity: Decimal | None, price: Decimal | None, amount_usd: Decimal | None, source: Literal["chat","rule"], rule_id: int | None = None`
  - `orders.LimitCheck`(frozen): `ok: bool, reasons: list[str], warnings: list[str], est_krw: Decimal`
  - `OrderService(client, store, notifier, now=time.time)`
    - `async check(intent) -> LimitCheck` — 매도는 금액·보유 상한·횟수 검사 제외, 레버리지·한도 미설정 검사만
    - `async request(intent) -> dict` — 검사 통과 시 `orders` 에 `awaiting_confirm` 저장 + 텔레그램 `[확인]`(`ok:<id>`)·`[취소]`(`no:<id>`) 전송. 반환 `{"order_id", "state", "summary", "warnings"}` 또는 `{"state":"blocked","reasons"}`
    - `async confirm(order_id: int, chat_id: int) -> str` — 허용 chat id·`awaiting_confirm`·10분 이내일 때만 `execute`
    - `async execute(intent, order_row_id) -> dict` — 클래스 단일 `asyncio.Lock` 안에서 재검사 → `submitting` 저장 → `post_order`(`clientOrderId = f"tt-{order_row_id}-{uuid4().hex[:8]}"`) → `submitted`/`unknown`/`blocked`. 결과를 텔레그램으로 알림
  - MCP 도구: `request_order(symbol, side, order_type, quantity?, price?, amount_usd?)`, `order_status(order_id)`, `cancel_order(toss_order_id)`, `modify_order(toss_order_id, quantity?, price?)`(정정·취소는 즉시 실행, 새 위험을 만들지 않으므로), `limits_view()`
  - 텔레그램 명령: `/limits`, `/setlimit <LIMIT_NAMES 중 하나> <양수>`

- [ ] **Step 1: 실패 테스트**
  - `test_empty_limit_blocks_all` [T-11]: 한도 4개만 설정 → `check` 의 `reasons` 에 `한도 미설정: per_tag_weight_pct`.
  - `test_limits_krw_with_fx` [T-12]: `per_order_krw=1_000_000`, MSFT 시장가 2주, 현재가 $400, 환율 1,300 → `est_krw == 2*400*1.02*1300 = 1_060_800` → 차단.
  - `test_per_symbol_holding_includes_app_buys` [T-12]: 보유 평가 900만 원(앱에서 산 것), 상한 1,000만 원, 주문 200만 원 → 차단.
  - `test_daily_buy_count` [T-12]: `per_symbol_daily_buys=1`, 오늘 같은 종목 `submitted` 1건 → 차단.
  - `test_tag_weight_warns_not_blocks` [T-12]: 태그 비중 초과 → `ok True`, `warnings` 1건.
  - `test_leverage_blocked` [T-12]: `stocks` 응답 `leverageFactor: "-3"` → 차단.
  - `test_request_does_not_order` [T-13]: `request` 후 주문 POST 호출 0회, `FakeNotifier` 버튼 `ok:<id>`·`no:<id>`.
  - `test_confirm_rechecks_limits` [T-13]: 요청 뒤 보유가 늘어 상한 초과 → `confirm` 결과 `blocked`, POST 0회.
  - `test_double_confirm_and_expiry` [T-14]: `confirm` 두 번 → POST 1회. 10분 1초 뒤 `confirm` → `expired`, POST 0회.
  - `test_foreign_chat_ignored` [T-14]: 다른 chat id → POST 0회, 상태 그대로.
  - `test_unknown_outcome_recorded` [T-15]: POST 타임아웃 → 상태 `unknown`, POST 1회, 알림에 "확인 필요".
  - `test_client_order_id_format` [T-15]: 보낸 본문 `clientOrderId` 가 정규식 `^tt-\d+-[0-9a-f]{8}$`, 숫자 필드는 `str`.
  - `test_no_dangerous_tools` [T-16]: `list_tools()` 이름 집합과 `{"set_limit","activate_rule","confirm_order","place_order"}` 교집합이 비어 있다.
  - `test_setlimit_command` [T-17]: 허용 chat `/setlimit per_order_krw 500000` → `limits_view` 반영. 다른 chat → 변경 없음. 모르는 이름·음수 → 거절 메시지.
- [ ] **Step 2:** `uv run pytest tests/test_limits.py tests/test_orders.py tests/test_tool_surface.py -v` → FAIL
- [ ] **Step 3:** 구현.
- [ ] **Step 4:** PASS
- [ ] **Step 5:** 커밋 `feat: toss-trader 한도 검사와 텔레그램 확인 주문`

### Task 5: 가격 규칙 자동 주문

**Files:**
- Modify: `toss_trader/watcher.py`, `toss_trader/mcp_tools.py`, `toss_trader/telegram_bot.py`
- Test: `tests/test_rules.py`

**Interfaces:**
- Consumes: `OrderService.execute`, `Watcher.tick`
- Produces:
  - MCP 도구: `rule_add(symbol, op, price, side, amount_krw?, quantity?, repeat=False)` → `state='pending'` 저장 + 텔레그램 `[활성화]`(`ra:<id>`)·`[거절]`(`rn:<id>`). `rule_list()`, `rule_off(id)`
  - 텔레그램: `ra:`/`rn:` 콜백, `/rules`, `/ruleoff <id>`
  - `Watcher.tick` 이 활성 규칙을 판정: 충족 시 **먼저** `state='fired'`(repeat 면 `active` 유지하고 `last_fired_date` 를 오늘로 저장, 같은 날 재발동 금지) 저장 → `OrderService.execute(intent(source="rule"))` → 결과 알림. 국내 매수 `amount_krw` 는 `floor(amount_krw / 현재가)` 주 지정가(현재가), 미국 매수 `amount_krw` 는 환율로 바꿔 `amount_usd` 시장가 금액 주문.

- [ ] **Step 1: 실패 테스트**
  - `test_rule_inactive_until_telegram` [T-18]: `rule_add` 후 조건 충족 `tick()` → POST 0회. `ra:<id>` 콜백 → 다음 `tick()` POST 1회.
  - `test_rule_fires_without_confirm_and_notifies` [T-19]: 활성 규칙 충족 → POST 1회, 알림에 "자동 주문" 포함. 한도 초과면 POST 0회, 알림에 "차단".
  - `test_rule_marked_fired_before_post` [T-19]: POST 가 타임아웃 → 규칙 `fired`, 주문 `unknown`. 새 `Watcher` 로 `tick()` → POST 추가 0회.
  - `test_many_rules_respect_daily_total` [T-20]: `daily_total_krw=1_000_000`, 각 60만 원 규칙 3개 동시 충족 → POST 1회, 나머지 2건 `blocked`.
- [ ] **Step 2:** `uv run pytest tests/test_rules.py -v` → FAIL
- [ ] **Step 3:** 구현.
- [ ] **Step 4:** PASS
- [ ] **Step 5:** 커밋 `feat: toss-trader 가격 규칙 자동 주문`

### Task 6: 인증 · 앱 조립 · 외부 공개 · 상시 실행

**Files:**
- Create: `toss_trader/auth.py`, `toss_trader/app.py`, `toss_trader/__main__.py`, `toss-trader/deploy/com.boo.toss-trader.plist`, `toss-trader/README.md`
- Test: `tests/test_auth.py`, `tests/test_app.py`

**Interfaces:**
- Produces:
  - `auth.SingleUserOAuthProvider(store, password: str, static_token: str | None)` — SDK `OAuthAuthorizationServerProvider` 구현. `authorize` 는 `/login?state=…` 으로 보내고, `/login` POST 가 비밀번호 일치 시 코드 발급 후 원래 redirect_uri 로 돌려보냄. 클라이언트·코드·토큰은 `oauth` 테이블. 액세스 토큰 30일. `load_access_token` 은 `static_token` 과 `hmac.compare_digest` 로도 비교.
  - `app.build_app(settings) -> Starlette` — `MCPServer(auth_server_provider=…, auth=AuthSettings(issuer_url=f"https://{PUBLIC_HOST}", resource_server_url=f"https://{PUBLIC_HOST}/mcp", client_registration_options=ClientRegistrationOptions(enabled=True)))`, `streamable_http_app(transport_security=TransportSecuritySettings(allowed_hosts=[PUBLIC_HOST, "127.0.0.1:*", "localhost:*"], allowed_origins=[…]))` + `/login` 라우트. lifespan 에서 텔레그램 봇 `initialize`/`start`/`updater.start_polling`, `Watcher.run` 태스크 시작, 종료 때 역순 정리.
  - `__main__`: `uvicorn.run(build_app(load()), host="127.0.0.1", port=8765)`

- [ ] **Step 1: 실패 테스트** (`httpx.ASGITransport` 로 앱 직접 호출)
  - `test_mcp_requires_auth` [T-21]: 헤더 없이 `POST /mcp` → 401. `Authorization: Bearer <MCP_STATIC_TOKEN>` → 401 아님. 틀린 토큰 → 401.
  - `test_oauth_flow_with_password` [T-21][T-22]: 동적 등록 → authorize → `/login` 틀린 비밀번호 → 코드 없음(401). 맞은 비밀번호 → redirect 에 `code` → token 교환 → 그 토큰으로 `/mcp` 통과.
  - `test_public_host_allowed` [T-23]: `Host: <PUBLIC_HOST>` 인증된 요청 → 421/403 이 아님.
- [ ] **Step 2:** `uv run pytest tests/test_auth.py tests/test_app.py -v` → FAIL
- [ ] **Step 3:** 구현. `deploy/com.boo.toss-trader.plist`: `RunAtLoad`·`KeepAlive` true, `WorkingDirectory` 는 설치 경로, 로그 `~/Library/Logs/toss-trader.log`. README 에 집 맥 설치 절차: `.env` 작성 → 토스 WTS 허용 IP 에 집 공인 IP 등록 → `sudo pmset -c sleep 0` → `tailscale funnel --bg 8765` → `launchctl bootstrap gui/$UID deploy/…plist` → ChatGPT(설정 > 앱/커넥터 > 사용자 지정 MCP, OAuth) · Claude Code(`claude mcp add --transport http toss https://<host>/mcp --header "Authorization: Bearer …"`) 연결.
- [ ] **Step 4:** 전체 `uv run pytest -v` PASS. `spec-trace` 로 T-01~T-23 태그 누락 없는지 확인.
- [ ] **Step 5:** 커밋 `feat: toss-trader 인증·앱 조립·상시 실행 설정`
- [ ] **Step 6 [수동]:** T-24(집 맥 launchd·재부팅·잠자기), T-25(ChatGPT·Claude 실연결), T-26(소액 실주문 — 사용자 동의 뒤) 결과를 `.harness/tasks/toss-trader.md` 에 기록.
