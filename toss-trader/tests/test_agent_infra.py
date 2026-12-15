"""2단계 AI 에이전트: 켜기/끄기·일정·Codex 실행·읽기 전용 MCP·프롬프트·결산."""
import asyncio
import json
import os
from datetime import datetime, timedelta, timezone
from decimal import Decimal
from pathlib import Path

import pytest
from starlette.testclient import TestClient

from conftest import EXAMPLES, FakeNotifier, set_limits, settings
from test_agent_exec import KR_OPEN, FakeRunner, dec, out
from toss_trader.agent import Agent, due_slots
from toss_trader.app import build_app
from toss_trader.codex_runner import CodexFailed, CodexRunner, build_command, codex_env, parse_output
from toss_trader.mcp_tools import build_server
from toss_trader.store import Store
from toss_trader.telegram_bot import Menu
from toss_trader.toss import TossClient

KST = timezone(timedelta(hours=9))
CALENDARS = {"KR": EXAMPLES["GET /api/v1/market-calendar/KR"]["result"], "US": EXAMPLES["GET /api/v1/market-calendar/US"]["result"]}


def at(h, m=0, day=25) -> datetime:
    return datetime(2026, 3, day, h, m, tzinfo=KST)


@pytest.fixture
def agent_off(client, store, orders, notifier, tmp_path, fake_toss):
    set_limits(store)
    return Agent(client, store, orders, notifier, runner=FakeRunner(), now=lambda: KR_OPEN, profile_path=tmp_path / "profile.md")


async def test_toggles_default_off_persist_and_gate_rounds(tmp_path, client, orders, notifier, fake_toss):
    """[task:toss-trader-agent:T-01] AI 매매·단타 모드는 기본 꺼짐, /menu 버튼으로 켜고 끄며(허용 chat 만) 재시작해도 유지되고, 꺼져 있으면 라운드가 돌지 않는다."""
    path = str(tmp_path / "t.db")
    store = Store(path)
    menu = Menu(store, client, 777)
    _, rows = menu.command("/menu", 777)
    labels = {d: l for row in rows for l, d in row}
    assert "꺼짐" in labels["m:ai"] and "꺼짐" in labels["m:day"]
    assert menu.press("m:ai", 999) is None
    assert store.setting_get("ai_enabled") in (None, "0")
    runner = FakeRunner()
    agent = Agent(client, store, orders, notifier, runner=runner, now=lambda: KR_OPEN, profile_path=tmp_path / "p.md")
    await agent.tick()
    assert runner.prompts == []
    assert "켰" in menu.press("m:ai", 777)[0]
    assert "켰" in menu.press("m:day", 777)[0]
    reopened = Store(path)
    assert reopened.setting_get("ai_enabled") == "1" and reopened.setting_get("day_mode") == "1"
    _, rows = Menu(reopened, client, 777).command("/menu", 777)
    assert "켜짐" in {d: l for row in rows for l, d in row}["m:ai"]
    set_limits(store)
    await agent.tick()
    assert runner.prompts
    assert "껐" in menu.press("m:ai", 777)[0]


def test_due_slots_schedule():
    """[task:toss-trader-agent:T-02] 스윙은 열린 동안 매시 + 정규장 시작 30분 뒤 + 마감 1시간 전, 단타는 5분마다, 닫히면 없음."""
    assert due_slots("KR", CALENDARS, at(9, 10), False) == ["swing-2026-03-25T09"]
    assert "open30-2026-03-25" in due_slots("KR", CALENDARS, at(9, 30), False)
    assert "open30-2026-03-25" not in due_slots("KR", CALENDARS, at(9, 29), False)
    assert "close60-2026-03-25" in due_slots("KR", CALENDARS, at(14, 30), False)
    assert "close60-2026-03-25" not in due_slots("KR", CALENDARS, at(14, 29), False)
    assert due_slots("KR", CALENDARS, at(16), False) == []
    us = due_slots("US", CALENDARS, at(23), False)  # 미장 정규장 22:30 시작 → 23:00 이 30분 뒤
    assert "open30-2026-03-25" in us and "swing-2026-03-25T23" in us
    assert "close60-2026-03-25" in due_slots("US", CALENDARS, at(4, 0, day=26), False)  # 05:00 마감 1시간 전
    assert due_slots("KR", CALENDARS, at(10, 7), True) == ["day-2026-03-25T10:05"]
    assert due_slots("KR", CALENDARS, at(16), True) == []


async def test_rounds_run_once_per_slot_and_markets_separately(client, store, orders, notifier, tmp_path, fake_toss):
    """[task:toss-trader-agent:T-02] 같은 예정 시각은 겹치거나 재시작해도 한 번만, 국장·미장은 따로 돈다."""
    set_limits(store)
    store.setting_set("ai_enabled", "1")
    now = {"t": KR_OPEN}
    runner = FakeRunner()
    make = lambda: Agent(client, store, orders, notifier, runner=runner, now=lambda: now["t"], profile_path=tmp_path / "p.md")  # noqa: E731
    agent = make()
    await asyncio.gather(agent.tick(), agent.tick())
    assert len(runner.prompts) == 2  # 10:00 국장 1 + 미장(주간거래) 1
    assert any("국장" in p for p in runner.prompts) and any("미장" in p for p in runner.prompts)
    await agent.tick()
    await make().tick()  # 재시작
    assert len(runner.prompts) == 2
    now["t"] = KR_OPEN + timedelta(hours=1)
    await agent.tick()
    assert len(runner.prompts) == 4


class FakeProc:
    def __init__(self, write=None, rc=0, err=b"", hang=False):
        self.write, self.returncode, self.err, self.hang = write, rc, err, hang
        self.killed = False
        self.args = self.kwargs = None

    async def communicate(self, data=None):
        if self.hang:
            await asyncio.sleep(3600)
        return b"", self.err

    def kill(self):
        self.killed = True

    async def wait(self):
        return self.returncode


def spawner(proc: FakeProc):
    async def spawn(*args, **kwargs):
        proc.args, proc.kwargs = args, kwargs
        assert os.listdir(kwargs["cwd"]) == []  # 빈 작업 폴더
        if proc.write is not None:
            path = Path(args[args.index("-o") + 1])
            path.write_text(proc.write)
        return proc
    return spawn


GOOD = json.dumps({"decisions": [{"symbol": "005930", "side": "BUY", "quantity": "1", "price": "72000", "reason": "r"},
                                 {"symbol": "000660", "side": "BUY", "quantity": "-1", "price": "1", "reason": "x"},
                                 {"symbol": "035420", "side": "HOLD", "quantity": "1", "price": "1", "reason": "x"}],
                   "candidates": [{"symbol": "035720", "reason": "c"}], "summary": "s"})


async def test_codex_run_failures_skip_round_and_alert_after_three(agent_off, store, notifier, fake_toss):
    """[task:toss-trader-agent:T-03] codex exec 플래그·5분 제한, 실패·시간 초과·형식 오류는 주문 없이 건너뛰고 3번 연속이면 알린다."""
    cmd = build_command("/s/schema.json", "http://127.0.0.1:8765/agent-mcp", "/w/last.txt")
    assert cmd[:2] == ["codex", "exec"] and cmd[-1] == "-"
    for flag in ("--ephemeral", "--skip-git-repo-check", "--ignore-user-config"):
        assert flag in cmd
    assert cmd[cmd.index("--sandbox") + 1] == "read-only" and cmd[cmd.index("--output-schema") + 1] == "/s/schema.json"

    parsed = parse_output(GOOD)
    assert [d.symbol for d in parsed.decisions] == ["005930"] and parsed.decisions[0].quantity == Decimal(1)
    assert [c.symbol for c in parsed.candidates] == ["035720"]
    for bad in ("not json", json.dumps({"candidates": []}), json.dumps({"decisions": "x", "candidates": [], "summary": ""})):
        with pytest.raises(ValueError):
            parse_output(bad)

    ok = CodexRunner("http://x/agent-mcp", "tok", spawn=spawner(FakeProc(write=GOOD)))
    assert (await ok("p")).summary == "s"
    hang = FakeProc(hang=True)
    with pytest.raises(TimeoutError):
        await CodexRunner("http://x/agent-mcp", "tok", spawn=spawner(hang), timeout=0.01)("p")
    assert hang.killed
    assert CodexRunner("u", "t").timeout == 300
    with pytest.raises(CodexFailed) as failed:
        await CodexRunner("http://x", "tok", spawn=spawner(FakeProc(rc=1, err=b"You've hit your usage limit")))("p")
    assert failed.value.kind == "usage-limit"

    store.setting_set("ai_enabled", "1")
    agent_off.runner = FakeRunner(TimeoutError(), ValueError("형식"), CodexFailed("usage-limit"), out())
    for _ in range(3):
        await agent_off.round("KR", "swing")
    assert fake_toss.calls_to("POST /api/v1/orders") == []
    alerts = [t for t in notifier.texts if "3번 연속" in t]
    assert len(alerts) == 1 and "사용량" in alerts[0]
    await agent_off.round("KR", "swing")
    agent_off.runner = FakeRunner(TimeoutError())
    for _ in range(2):
        await agent_off.round("KR", "swing")
    assert len([t for t in notifier.texts if "3번 연속" in t]) == 1


def test_codex_isolated_env_and_no_token_in_args():
    """[task:toss-trader-agent:T-22] Codex 는 사용자 설정·다른 MCP 를 물려받지 않고(최소 환경변수), 토큰 값은 명령 인자에 없다."""
    cmd = build_command("/s/schema.json", "http://127.0.0.1:8765/agent-mcp", "/w/last.txt")
    assert "--ignore-user-config" in cmd
    overrides = [cmd[i + 1] for i, a in enumerate(cmd) if a == "-c"]
    assert overrides and all(o.startswith("mcp_servers.trader.") for o in overrides)
    assert any("bearer_token_env_var" in o and "AGENT_MCP_TOKEN" in o for o in overrides)
    env = codex_env("agent-secret-123", {"PATH": "/bin", "HOME": "/h", "CODEX_HOME": "/c",
                                         "TOSS_CLIENT_SECRET": "s", "TELEGRAM_BOT_TOKEN": "t", "MCP_STATIC_TOKEN": "m"})
    assert env == {"PATH": "/bin", "HOME": "/h", "CODEX_HOME": "/c", "AGENT_MCP_TOKEN": "agent-secret-123"}
    proc = FakeProc(write=GOOD)
    asyncio.run(CodexRunner("http://x/agent-mcp", "agent-secret-123", spawn=spawner(proc))("p"))
    assert not any("agent-secret-123" in a for a in proc.args)
    assert proc.kwargs["env"]["AGENT_MCP_TOKEN"] == "agent-secret-123" and "TOSS_CLIENT_SECRET" not in proc.kwargs["env"]
    assert not str(proc.kwargs["cwd"]).startswith(str(Path.cwd()))


PUBLIC_HOST = "toss-mac.tail1234.ts.net"
STATIC = "static-token-for-claude-code"
AGENT = "agent-token-for-codex"
INIT = {"jsonrpc": "2.0", "id": 1, "method": "initialize",
        "params": {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "t", "version": "1"}}}
HEADERS = {"Accept": "application/json, text/event-stream", "Content-Type": "application/json", "Host": "127.0.0.1:8765"}


async def test_agent_mcp_readonly_with_own_token(fake_toss, client, store):
    """[task:toss-trader-agent:T-04] /agent-mcp 는 AGENT_MCP_TOKEN 으로만 열리고 조회 도구만 있다. 두 토큰은 서로의 경로를 열지 못한다."""
    names = {t.name for t in await build_server(client, store, readonly=True).list_tools()}
    assert {"holdings", "portfolio_diagnosis", "stock_context"} <= names
    assert not names & {"request_order", "cancel_order", "order_status", "rule_add", "rule_off", "watch_add",
                        "watch_remove", "watch_update", "alert_add", "alert_remove", "tags_set"}
    cfg = settings(public_host=PUBLIC_HOST, mcp_static_token=STATIC, mcp_login_password="pw", agent_mcp_token=AGENT)
    app = build_app(cfg, client=TossClient(cfg), store=Store(":memory:"), notifier=FakeNotifier(), background=False)
    with TestClient(app, base_url="http://127.0.0.1:8765") as http:
        post = lambda path, tok=None: http.post(path, json=INIT, headers={**HEADERS, **({"Authorization": f"Bearer {tok}"} if tok else {})})  # noqa: E731
        assert post("/agent-mcp", AGENT).status_code == 200
        assert post("/agent-mcp").status_code == 401
        assert post("/agent-mcp", STATIC).status_code == 401
        assert post("/mcp", AGENT).status_code == 401
        assert post("/mcp", STATIC).status_code == 200


async def test_prompt_has_all_inputs_but_not_old_reasons(agent_off, store, fake_toss, tmp_path):
    """[task:toss-trader-agent:T-11] 프롬프트에 투자 성향·시장·모드·범위·AI 몫·남은 한도·매수가능금액·최근 AI 결정 20건이 들어가고, 이전 이유 원문은 넣지 않는다."""
    (tmp_path / "profile.md").write_text("성향: 배당 성장 장기 보유")
    set_limits(store, daily_total_krw=150000)
    store.watch_upsert("000660", None, None, None)
    store.ai_add("005930", Decimal(3))
    for n in range(1, 26):
        intent = {"symbol": f"RX{n:02d}", "side": "BUY", "reason": "SECRET-REASON"}
        store.order_add("ai", f"RX{n:02d}", "BUY", intent, "0", "blocked", "범위 밖")
    runner = FakeRunner()
    agent_off.runner = runner
    await agent_off.round("KR", "swing")
    prompt = runner.prompts[0]
    for expected in ("성향: 배당 성장 장기 보유", "국장", "스윙", "005930", "000660", "AI 몫", "150000", "5000000", "RX25", "RX06"):
        assert expected in prompt, expected
    assert "RX05" not in prompt and "SECRET-REASON" not in prompt
    agent_off.runner = runner
    await agent_off.round("US", "day")
    assert "미장" in runner.prompts[1] and "단타" in runner.prompts[1]


async def test_daily_summary_once_after_kr_close(client, store, orders, notifier, tmp_path, fake_toss):
    """[task:toss-trader-agent:T-12] 국장 마감 뒤 하루 한 번 AI 결산(주문·체결·AI 몫)을 보낸다."""
    set_limits(store)
    store.setting_set("ai_enabled", "1")
    store.ai_add("005930", Decimal(2))
    intent = {"symbol": "005930", "side": "BUY", "order_type": "LIMIT", "quantity": "2", "price": "72000", "source": "ai"}
    oid = store.order_add("ai", "005930", "BUY", intent, "144000", "submitted")
    store.order_update(oid, credited_qty="2", broker_state="FILLED", created_at=at(10).timestamp())
    now = {"t": at(15, 0)}
    agent = Agent(client, store, orders, notifier, runner=FakeRunner(), now=lambda: now["t"], profile_path=tmp_path / "p.md")
    await agent.tick()
    assert not [t for t in notifier.texts if "AI 결산" in t]
    now["t"] = at(15, 40)
    await agent.tick()
    await agent.tick()
    summaries = [t for t in notifier.texts if "AI 결산" in t]
    assert len(summaries) == 1
    assert "주문 1건" in summaries[0] and "체결" in summaries[0] and "005930 2" in summaries[0]


def test_codex_private_home_has_only_login(tmp_path):
    """[task:toss-trader-agent:T-22] Codex 는 사용자 ~/.codex(AGENTS.md·hooks·플러그인)를 물려받지 않고, 로그인 파일만 둔 전용 CODEX_HOME 으로 돈다."""
    user = tmp_path / "user-codex"
    user.mkdir()
    (user / "auth.json").write_text("{}")
    (user / "AGENTS.md").write_text("개발 지시")
    seen = {}

    async def spawn(*args, **kwargs):
        home = Path(kwargs["env"]["CODEX_HOME"])
        seen["home"], seen["files"] = home, sorted(os.listdir(home))
        seen["auth"] = (home / "auth.json").resolve()
        Path(args[args.index("-o") + 1]).write_text(GOOD)
        return FakeProc()

    asyncio.run(CodexRunner("http://x/agent-mcp", "tok", spawn=spawn, user_codex_home=user)("p"))
    assert seen["home"] != user and seen["files"] == ["auth.json"]
    assert seen["auth"] == (user / "auth.json").resolve()


async def test_codex_spawn_and_missing_output_count_as_failures(agent_off, notifier, fake_toss):
    """[task:toss-trader-agent:T-03] codex 실행 파일을 못 찾거나 결과 파일이 없어도 주문 없이 건너뛰고 3번 연속이면 알린다."""
    async def missing(*args, **kwargs):
        raise FileNotFoundError("codex")

    with pytest.raises(CodexFailed) as failed:
        await CodexRunner("http://x", "t", spawn=missing)("p")
    assert failed.value.kind == "spawn"
    with pytest.raises(CodexFailed) as failed:
        await CodexRunner("http://x", "t", spawn=spawner(FakeProc()))("p")
    assert failed.value.kind == "no-output"
    agent_off.runner = CodexRunner("http://x", "t", spawn=missing)
    for _ in range(3):
        await agent_off.round("KR", "swing")
    assert len([t for t in notifier.texts if "3번 연속" in t]) == 1
    assert fake_toss.calls_to("POST /api/v1/orders") == []
