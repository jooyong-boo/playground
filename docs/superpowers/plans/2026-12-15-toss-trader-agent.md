# toss-trader 2단계 AI 에이전트 구현 계획

> **For agentic workers:** 이 세션에서 Native 로 실행한다(harness spec-driven-tests 루프, 완료 조건 `.harness/tasks/toss-trader-agent.md`).

**Goal:** 서버가 일정에 맞춰 Codex 를 실행해 받은 매매 결정을, 범위·AI 몫·한도 검사를 거쳐 확인 없이 주문한다.

**Architecture:** 새 모듈 `agent.py`(일정·라운드·결정 검사·장부)와 `codex_runner.py`(서브프로세스 실행·결과 해석). 주문은 기존 `OrderService`(source="ai")를 통한다. Codex 는 같은 서버의 읽기 전용 MCP(`/agent-mcp`)로 조회한다.

**Tech Stack:** 기존과 같음(Python 3.14, mcp 2.3, python-telegram-bot 22, SQLite, httpx, pytest, respx). 새 의존성 없음.

**Spec:** `docs/superpowers/specs/2026-12-15-toss-trader-ai-agent-design.md`

## Global Constraints
- 비밀값(토큰·비밀번호)은 로그·텔레그램·MCP 응답·예외 메시지에 넣지 않는다. `.env` 는 에이전트가 읽거나 쓰지 않는다.
- AI 주문은 지정가·정수 주만. 라운드당 결정 3개. 미체결 AI 주문은 다음 라운드 시작 때 취소.
- 테스트에서 실제 `codex` 를 부르지 않는다(실행 함수 주입).
- 검토 반영(설계 '검토 반영' 절)이 원 설계보다 우선한다. 지정가 괴리 ±2%(BUY ≤ 현재가×1.02, SELL ≥ 현재가×0.98). 관심종목은 기존·대화 추가분이 approved, AI 후보만 candidate.
- 주문 상태: 끝나지 않은 것 = `PENDING`, `PARTIAL_FILLED`(예시·실서버 확인). 체결 수량 = `execution.filledQuantity`.

## Review Focus
1. 라운드 사이 직접 매도 후 재매수(1시간 안) → T-16 대사가 못 잡음. 알려진 한계로 README 에 적는다.
2. 미장 주간거래와 국장이 동시에 열림 → 두 시장 라운드가 서로 주문·취소를 건드리지 않음(T-19 테스트가 동시 개장 시각으로 고정).
3. Codex 가 이전 라운드 reason 을 그대로 반복 → 최근 결정 20건은 종목·방향·수량·결과만 넣고 reason 원문은 넣지 않는다(T-11 테스트에서 reason 미포함 확인).
4. 서머타임 전환일·한국 자정 → `due_markets` 테스트에 3월 둘째 일요일 뉴욕 시각 포함.
5. 현재가 조회 실패 → 괴리 검사를 건너뛰지 않고 그 결정을 막는다(T-21 테스트).

---

### Task 0: 실제 Codex 무인 MCP 호출 확인 (T-04, T-22)
**Files:** Modify `toss_trader/mcp_tools.py`(`build_server(..., readonly=True)`), `toss_trader/app.py`(`/agent-mcp` 마운트, `AGENT_MCP_TOKEN` 고정 bearer, 토큰 교차 거부), `toss_trader/config.py`, `.env.example` · Create `toss_trader/codex_runner.py` 의 `build_command(schema_path, agent_mcp_url) -> list[str]`, `codex_env(token) -> dict` · Test `tests/test_agent_mcp.py`, `tests/test_codex_runner.py`
- `build_command` = `codex exec --ephemeral --skip-git-repo-check --ignore-user-config --sandbox read-only --output-schema <schema> -c mcp_servers.trader.url="<url>" -c mcp_servers.trader.bearer_token_env_var="AGENT_MCP_TOKEN" -c mcp_servers.trader.default_tools_approval_mode="approve" -` (토큰 값은 인자에 없음). cwd 는 빈 임시 폴더, env 는 `PATH`·`HOME`·`CODEX_HOME`(있으면)·`AGENT_MCP_TOKEN` 만.
- 실기 스파이크(주문 경로 없음): 사용자 동의 뒤 서버에 `/agent-mcp` 붙여 `codex exec` 1회 → 서버 로그에 조회 호출, 무입력 종료 확인. 승인 설정 키가 0.177.4 에서 다르면 여기서 고친다.



### Task 1: 저장소·켜기/끄기·장부 (T-01, T-09, T-16, T-17)
**Files:** Modify `toss_trader/store.py`, `toss_trader/telegram_bot.py`, `toss_trader/mcp_tools.py`, `toss_trader/app.py`, `toss_trader/config.py`, `.env.example` · Test `tests/test_agent_store.py`, `tests/test_agent_mcp.py`
**Produces:**
- `Store.setting_get(key) -> str | None`, `Store.setting_set(key, value)` (표 `settings`). 키: `ai_enabled`, `day_mode` ("1"/"0").
- 표 `ai_positions(symbol PRIMARY KEY, quantity TEXT)`, `Store.ai_qty(symbol) -> Decimal`, `Store.ai_add(symbol, delta: Decimal)`.
- `watchlist` 에 `status TEXT DEFAULT 'approved'`(사용자 결정: 기존·대화 추가분은 approved)(approved/candidate/rejected), `status_at REAL` 열 추가(기존 DB 는 ALTER).
- `orders` 에 `credited_qty TEXT DEFAULT '0'` 열(장부에 반영한 체결 수량).
- `Menu` 에 [🧠 AI 매매: 켜짐/꺼짐], [⚡ 단타 모드: 켜짐/꺼짐] 버튼(`m:ai`, `m:day`), 누르면 뒤집고 새 상태를 답한다.
- `Store.ai_credit(order_id, filled: Decimal)` — 한 트랜잭션(`BEGIN IMMEDIATE`)으로 `filled - credited_qty` 를 AI 몫에 반영하고 `credited_qty` 갱신. 누적 감소·주문량 초과·음수 AI 몫은 `ValueError`.
- `Store.ai_clamp(holdings: dict[str, Decimal])` — AI 몫을 실제 보유 이하로.
- 표 `agent_runs(market, slot TEXT, started_at, result)` UNIQUE(market, slot).
- 테스트: `test_ai_toggles_default_off_and_persist`(T-01), 장부 트랜잭션 중간 실패(T-17), 같은 응답 반복 조회(T-09), 보유 감소 대사(T-16).

### Task 2: Codex 실행과 결정 해석 (T-03, T-11)
**Files:** Create `toss_trader/codex_runner.py`, `toss_trader/agent_schema.json` · Test `tests/test_codex_runner.py`
**Produces:**
- `Decision(symbol, side, quantity: Decimal, price: Decimal, reason)` frozen dataclass, `Candidate(symbol, reason)`, `RoundOutput(decisions, candidates, summary)`.
- `parse_output(raw: str) -> RoundOutput` — JSON·최상위 키가 틀리면 `ValueError`(라운드 폐기), 항목별 형식 오류는 그 항목만 버린다.
- `async run_codex(prompt: str, *, runner=asyncio.create_subprocess_exec, timeout=300) -> RoundOutput` — stdout/stderr 분리, 시간 초과 시 kill 후 wait, `TimeoutError`. stderr 원문은 텔레그램에 보내지 않는다.
- `build_prompt(profile, market, mode, scope, ai_positions, limits_left, buying_power, recent) -> str` (T-11 재료. recent 는 종목·방향·수량·결과만, reason 제외).
- 테스트: 명령 인자 고정, 시간 초과 kill, 형식 오류 항목만 버림, 프롬프트에 재료 6가지 포함.

### Task 3: 결정 검사·실행 (T-05~T-08, T-15, T-18~T-21)
**Files:** Create `toss_trader/agent.py` · Modify `toss_trader/orders.py` (`submit_agent`) · Test `tests/test_agent_exec.py`
**Produces:**
- `OrderIntent` 에 `source="ai"`, `reason: str = ""`, `run_id: int | None` 추가. `submit_rule` 과 내부 실행을 공유하고 `submit_agent(intent, guard: Callable[[], str | None])` — 주문 잠금 안에서 POST 직전 `guard()`(AI 꺼짐·IP 차단·종목 잠금)가 사유를 돌려주면 막는다. 알림 "🧠 AI 주문 … 이유: …".
- `Agent.apply(output: RoundOutput, market: str, run_id: int) -> list[dict]` — 순서: 시장 일치 → 정수 주 지정가 → 3개 상한·(종목,방향) 중복 제거 → 범위(BUY: 보유 ∪ watchlist approved / SELL: `ai_qty - 미확정 AI 매도` 이하) → 종목 잠금(T-15) → 괴리 ±2%(현재가 조회 실패면 막음) → `submit_agent`. 버린 결정은 이유와 함께 `blocked` 로 기록.
- `Agent.settle(market: str | None) -> None` — 모든 AI 주문 체결을 `Store.ai_credit` 로 반영(시장 무관). `market` 이 주어지면 그 시장의 끝나지 않은 AI 주문만 취소. 로컬 상태는 `submitted` 유지(한도 계산 T-18). 상태 불명은 알림만.
- 테스트: 동시 개장 시각 국장 라운드가 미장 주문을 건드리지 않음(T-19), 잠금 대기 중 꺼짐(T-20).

### Task 4: 후보 승인 (T-10)
**Files:** Modify `toss_trader/agent.py`, `toss_trader/telegram_bot.py`, `toss_trader/store.py` · Test `tests/test_agent_candidates.py`
**Produces:** `Agent.propose(candidates)` — 보유·관심종목·30일 안 거절 종목은 건너뜀, 나머지는 표 `candidates(id, symbol, reason, status, decided_at)` + watchlist status=candidate, 텔레그램 [승인] `ca:<id>` / [거절] `cr:<id>`. `Menu` 의 prefix 처리에 추가(문자열 id, 허용 chat 만, `status='candidate'` 조건부 UPDATE 로 한 번만).

### Task 5: 일정·결산·조립 (T-02, T-12)
**Files:** Modify `toss_trader/agent.py`, `toss_trader/app.py` · Create `data/profile.md` 안내(README) · Test `tests/test_agent_schedule.py`
**Produces:**
- `due_markets(now: datetime, calendars: dict, last_run: dict[str, datetime], day_mode: bool) -> list[str]` 순수 함수 — 스윙: 열림 && (마지막 실행 1시간 경과 || 정규장 시작+30분 지남 && 그 뒤 미실행 || 마감-1시간 지남 && 그 뒤 미실행). 단타: 열림 && 5분 경과.
- `Agent.run()` 루프(30초 주기, 순차 await 라 별도 라운드 잠금 없음) — 꺼져도 `settle(None)` 은 돌림, `agent_runs` UNIQUE 로 같은 슬롯 재실행 방지, 실패 3연속 알림, `client.blocked` 면 라운드 중단.
- `Agent.daily_summary()` — 국장 마감 뒤 하루 한 번, 손익 없이 주문·체결·AI 몫.
- app lifespan 에 Agent 작업 추가.

### Task 6: 실기 확인 (T-13, T-14) — 서버 재시작, 사용자가 `/menu` 로 켜고 결과 확인.
