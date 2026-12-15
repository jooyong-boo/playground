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
- 주문 상태: 끝나지 않은 것 = `PENDING`, `PARTIAL_FILLED`(예시·실서버 확인). 체결 수량 = `execution.filledQuantity`.

## Review Focus
1. Codex 가 같은 결정을 라운드마다 반복 → 매번 검사·한도로 막혀야 하고, 미체결 취소 뒤 다시 내도 하루 총액에 이중으로 세지 않아야 함(취소된 주문은 체결분만 계산). Task 3 에 테스트.
2. 부분 체결된 AI 매수를 취소 → 체결분만 AI 몫. Task 3.
3. Codex 출력이 스키마 밖(빈 문자열·소수 수량·음수 가격·없는 종목) → 그 결정만 버림. Task 2·3.
4. 라운드 도중 IP 차단 → 라운드 중단, 1단계 차단 알림 경로 그대로. Task 5.
5. AI 꺼짐 전환 직후 진행 중 라운드 → 결과 주문을 내지 않음(실행 직전 상태 재확인). Task 3.

---

### Task 1: 저장소·켜기/끄기·읽기 전용 MCP (A-01, A-04)
**Files:** Modify `toss_trader/store.py`, `toss_trader/telegram_bot.py`, `toss_trader/mcp_tools.py`, `toss_trader/app.py`, `toss_trader/config.py`, `.env.example` · Test `tests/test_agent_store.py`, `tests/test_agent_mcp.py`
**Produces:**
- `Store.setting_get(key) -> str | None`, `Store.setting_set(key, value)` (표 `settings`). 키: `ai_enabled`, `day_mode` ("1"/"0").
- 표 `ai_positions(symbol PRIMARY KEY, quantity TEXT)`, `Store.ai_qty(symbol) -> Decimal`, `Store.ai_add(symbol, delta: Decimal)`.
- `watchlist` 에 `status TEXT DEFAULT 'approved'`(approved/candidate/rejected), `status_at REAL` 열 추가(기존 DB 는 ALTER).
- `orders` 에 `credited_qty TEXT DEFAULT '0'` 열(장부에 반영한 체결 수량).
- `Menu` 에 [🧠 AI 매매: 켜짐/꺼짐], [⚡ 단타 모드: 켜짐/꺼짐] 버튼(`m:ai`, `m:day`), 누르면 뒤집고 새 상태를 답한다.
- `build_server(..., readonly: bool = False)` — True 면 `_register_read_tools` 만. `/agent-mcp` 마운트, `AGENT_MCP_TOKEN` 고정 bearer(없으면 `/agent-mcp` 를 열지 않음).
- 테스트: `test_ai_toggles_default_off_and_persist`(A-01), `test_agent_mcp_readonly_and_separate_token`(A-04: 도구 목록에 request_order·rule_add·watch_add 없음, `/mcp` 토큰으로 401).

### Task 2: Codex 실행과 결정 해석 (A-03, A-11)
**Files:** Create `toss_trader/codex_runner.py`, `toss_trader/agent_schema.json` · Test `tests/test_codex_runner.py`
**Produces:**
- `Decision(symbol, side, quantity: Decimal, price: Decimal, reason)` frozen dataclass, `Candidate(symbol, reason)`, `RoundOutput(decisions, candidates, summary)`.
- `parse_output(raw: str) -> RoundOutput` — JSON 파싱, 항목별 형식이 틀리면 그 항목만 버린다(전체가 JSON 이 아니면 `ValueError`).
- `build_command(schema_path, agent_mcp_url) -> list[str]` = `["codex","exec","--ephemeral","--skip-git-repo-check","--sandbox","read-only","--output-schema",schema_path, "-c", <mcp 설정>, "-"]`.
- `async run_codex(prompt: str, *, runner=asyncio.create_subprocess_exec, timeout=300) -> RoundOutput` — 시간 초과 시 프로세스 kill 후 `TimeoutError`.
- `build_prompt(profile, scope, ai_positions, limits_left, buying_power, recent) -> str` (A-11 재료 전부 포함).
- 테스트: 명령 인자 고정, 시간 초과 kill, 형식 오류 항목만 버림, 프롬프트에 재료 6가지 포함.

### Task 3: 결정 검사·실행·AI 몫 장부 (A-05~A-09)
**Files:** Create `toss_trader/agent.py` · Modify `toss_trader/orders.py` (`submit_agent`) · Test `tests/test_agent_exec.py`
**Produces:**
- `OrderService.submit_agent(intent) -> dict` — `submit_rule` 과 같되 `source="ai"`, 알림 "🧠 AI 주문 … 이유: …".
- `Agent.apply(output: RoundOutput, market: str) -> list[dict]` — 순서: AI 켜짐 재확인 → 정수 주 지정가 → 3개 상한·(종목,방향) 중복 제거 → 범위(BUY: 보유 ∪ watchlist status=approved / SELL: `ai_qty` 이하) → `submit_agent`. 버린 결정은 이유와 함께 orders 에 `blocked` 로 기록.
- `Agent.settle() -> None` — source=ai 이고 끝나지 않은 주문을 조회(`GET /api/v1/orders/{id}`)해 `filledQuantity - credited_qty` 만큼 장부 반영, 끝나지 않았으면 취소 후 한 번 더 조회해 반영.
- 테스트는 Review Focus 1·2·5 포함.

### Task 4: 후보 승인 (A-10)
**Files:** Modify `toss_trader/agent.py`, `toss_trader/telegram_bot.py`, `toss_trader/store.py` · Test `tests/test_agent_candidates.py`
**Produces:** `Agent.propose(candidates)` — 보유·승인 종목·30일 안 거절 종목은 건너뜀, 나머지는 watchlist status=candidate + 텔레그램 [승인] `ca:<symbol>` / [거절] `cr:<symbol>`. `handle_callback` 에 ca/cr 처리(허용 chat 만).

### Task 5: 일정·결산·조립 (A-02, A-12)
**Files:** Modify `toss_trader/agent.py`, `toss_trader/app.py` · Create `data/profile.md` 안내(README) · Test `tests/test_agent_schedule.py`
**Produces:**
- `due_markets(now: datetime, calendars: dict, last_run: dict[str, datetime], day_mode: bool) -> list[str]` 순수 함수 — 스윙: 열림 && (마지막 실행 1시간 경과 || 정규장 시작+30분 지남 && 그 뒤 미실행 || 마감-1시간 지남 && 그 뒤 미실행). 단타: 열림 && 5분 경과.
- `Agent.run()` 루프(30초 주기) — 꺼짐이면 쉼, 라운드는 asyncio.Lock 으로 하나만, 실패 3연속 알림, IpBlocked 는 라운드 중단.
- `Agent.daily_summary()` — 국장 마감 뒤 하루 한 번.
- app lifespan 에 Agent 작업 추가.

### Task 6: 실기 확인 (A-13, A-14) — 서버 재시작, 사용자가 `/menu` 로 켜고 결과 확인.
