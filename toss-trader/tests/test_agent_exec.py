"""2단계 AI 에이전트: 결정 검사·실행·AI 몫 장부·후보 승인."""
import asyncio
import json
import sqlite3
from datetime import datetime, timedelta, timezone
from decimal import Decimal

import httpx
import pytest

from conftest import EXAMPLES, set_limits, stock_info
from toss_trader.agent import Agent
from toss_trader.codex_runner import Candidate, Decision, RoundOutput
from toss_trader.telegram_bot import Menu

KST = timezone(timedelta(hours=9))
KR_OPEN = datetime(2026, 3, 25, 10, 0, tzinfo=KST)  # 국장 정규장 + 미장 주간거래가 함께 열린 시각
POST_ORDERS = "POST /api/v1/orders"
ORDER_DETAIL = "GET /api/v1/orders/{orderId}"
CANCEL = "POST /api/v1/orders/{orderId}/cancel"
PRICES = {"005930": "72000", "000660": "100000", "035420": "200000", "051910": "300000", "035720": "50000", "AAPL": "200"}


def dec(symbol, side, qty, price, reason="판단 이유") -> Decision:
    return Decision(symbol, side, Decimal(qty), Decimal(price), reason)


def out(*decisions, candidates=(), summary="요약") -> RoundOutput:
    return RoundOutput(tuple(decisions), tuple(candidates), summary)


class FakeRunner:
    def __init__(self, *outputs):
        self.outputs = list(outputs) or [out()]
        self.prompts: list[str] = []

    async def __call__(self, prompt: str) -> RoundOutput:
        self.prompts.append(prompt)
        result = self.outputs.pop(0) if len(self.outputs) > 1 else self.outputs[0]
        if isinstance(result, Exception):
            raise result
        return result


def order_detail(status: str, filled: str) -> dict:
    return {"result": {"orderId": "X", "status": status, "execution": {"filledQuantity": filled}}}


@pytest.fixture
def market(fake_toss):
    fake_toss.set("GET /api/v1/prices", {"result": [{"symbol": s, "lastPrice": p} for s, p in PRICES.items()]})
    fake_toss.set("GET /api/v1/stocks", {"result": [stock_info(s) for s in PRICES]})
    fake_toss.set(ORDER_DETAIL, order_detail("PENDING", "0"))
    return fake_toss


@pytest.fixture
def agent(client, store, orders, notifier, tmp_path, market):
    set_limits(store)
    store.setting_set("ai_enabled", "1")
    return Agent(client, store, orders, notifier, runner=FakeRunner(), now=lambda: KR_OPEN, profile_path=tmp_path / "profile.md")


def hold_also(market, symbol, quantity, value) -> None:
    """예시 보유(삼성전자 100주·AAPL 10주)에 한 종목을 더한다(매도 사전 확인용)."""
    items = EXAMPLES["GET /api/v1/holdings"]["result"]["items"]
    extra = {"symbol": symbol, "quantity": quantity, "currency": "KRW", "marketValue": {"amount": value}}
    market.set("GET /api/v1/holdings", {"result": {"items": [*items, extra]}})


def states(results) -> list[str]:
    return [r["state"] for r in results]


def blocked_reason(store, symbol) -> str:
    rows = [o for o in store.orders_since(0, ("blocked",)) if o["symbol"] == symbol]
    return rows[-1]["reason"]


async def test_buy_only_held_or_approved_watchlist(agent, store, market):
    """[task:toss-trader-agent:T-05] 매수는 보유 종목·승인된 관심종목만 통과하고, 승인 대기 후보는 막고 이유를 기록한다."""
    store.watch_upsert("000660", None, None, None)
    store.candidate_add("035720", "AI 후보", 0)
    results = await agent.apply(out(dec("005930", "BUY", "1", "72000"), dec("000660", "BUY", "1", "100000"),
                                    dec("035720", "BUY", "1", "50000")), "KR")
    assert states(results) == ["submitted", "submitted", "blocked"]
    assert len(market.calls_to(POST_ORDERS)) == 2
    assert "매매 범위" in blocked_reason(store, "035720")


async def test_sell_only_ai_share(agent, store, market):
    """[task:toss-trader-agent:T-06] 직접 산 100주가 있어도 AI 몫(5주)까지만 팔고, 미확정 AI 매도분은 AI 몫에서 뺀다."""
    store.ai_add("005930", Decimal(5))
    assert states(await agent.apply(out(dec("005930", "SELL", "6", "72000")), "KR")) == ["blocked"]
    assert "AI 몫" in blocked_reason(store, "005930")
    assert states(await agent.apply(out(dec("005930", "SELL", "5", "72000")), "KR")) == ["submitted"]
    assert states(await agent.apply(out(dec("005930", "SELL", "1", "72000")), "KR")) == ["blocked"]
    assert "AI 몫" in blocked_reason(store, "005930")
    assert len(market.calls_to(POST_ORDERS)) == 1


async def test_round_caps_three_dedupes_and_integer_limit(agent, store, market):
    """[task:toss-trader-agent:T-07] 결정은 (종목,방향) 중복을 빼고 앞 3개만, 정수 주 지정가가 아닌 결정은 그것만 버린다."""
    for s in ("000660", "035420", "051910"):
        store.watch_upsert(s, None, None, None)
    results = await agent.apply(out(
        dec("005930", "BUY", "1", "72000"), dec("005930", "BUY", "2", "72000"), dec("000660", "BUY", "1.5", "100000"),
        dec("035420", "BUY", "1", "200000"), dec("051910", "BUY", "1", "300000")), "KR")
    assert states(results) == ["submitted", "skipped", "blocked", "submitted", "skipped"]
    assert len(market.calls_to(POST_ORDERS)) == 2
    assert "소수점" in blocked_reason(store, "000660")


async def test_passed_decision_orders_without_confirm(agent, store, notifier, market):
    """[task:toss-trader-agent:T-08] 통과한 결정은 확인 버튼 없이 주문되고 텔레그램에 종목·수량·가격·이유가 간다. 한도는 그대로 적용된다."""
    results = await agent.apply(out(dec("005930", "BUY", "1", "72000", reason="반등 신호")), "KR")
    assert states(results) == ["submitted"]
    body = json.loads(market.calls_to(POST_ORDERS)[0].content)
    assert body["orderType"] == "LIMIT" and body["quantity"] == "1" and body["price"] == "72000"
    text, buttons = notifier.sent[-1]
    assert "🧠 AI 주문" in text and "005930" in text and "1주" in text and "72,000" in text and "이유: 반등 신호" in text
    assert not buttons
    set_limits(store, per_order_krw=1000)
    store.watch_upsert("000660", None, None, None)
    assert states(await agent.apply(out(dec("000660", "BUY", "1", "100000")), "KR")) == ["blocked"]
    assert len(market.calls_to(POST_ORDERS)) == 1


async def test_ai_share_follows_fills_once_and_cancels_open(agent, store, market):
    """[task:toss-trader-agent:T-09] 체결 수량만큼 AI 몫이 늘고(반복 조회해도 한 번), 라운드 시작 때 그 시장의 끝나지 않은 AI 주문을 취소한다."""
    await agent.apply(out(dec("005930", "BUY", "10", "72000")), "KR")
    market.set(ORDER_DETAIL, order_detail("PARTIAL_FILLED", "3"))
    await agent.settle(None)
    await agent.settle(None)
    assert store.ai_qty("005930") == Decimal(3)
    assert not [c for c in market.calls if c.method == "POST" and c.url.path.endswith("/cancel")]
    market.set(ORDER_DETAIL, [order_detail("PARTIAL_FILLED", "4"), order_detail("CANCELED", "5")])
    await agent.settle("KR")
    assert [c for c in market.calls if c.method == "POST" and c.url.path.endswith("/cancel")]
    assert store.ai_qty("005930") == Decimal(5)
    await agent.settle("KR")
    assert store.ai_qty("005930") == Decimal(5)
    store.ai_add("000660", Decimal(5))
    hold_also(market, "000660", "5", "500000")
    await agent.apply(out(dec("000660", "SELL", "2", "100000")), "KR")
    market.set(ORDER_DETAIL, order_detail("FILLED", "2"))
    await agent.settle(None)
    assert store.ai_qty("000660") == Decimal(3)


async def test_open_or_unknown_ai_order_locks_symbol(agent, store, notifier, market):
    """[task:toss-trader-agent:T-15] 끝나지 않았거나 결과를 모르는 AI 주문이 있는 종목은 새 AI 주문을 내지 않고, 결과 불명은 알린다."""
    await agent.apply(out(dec("005930", "BUY", "1", "72000")), "KR")
    assert states(await agent.apply(out(dec("005930", "BUY", "1", "71000")), "KR")) == ["blocked"]
    assert "미확정" in blocked_reason(store, "005930")
    store.watch_upsert("000660", None, None, None)
    market.set(POST_ORDERS, httpx.Response(500, json={"error": {"code": "internal"}}))
    assert states(await agent.apply(out(dec("000660", "BUY", "1", "100000")), "KR")) == ["unknown"]
    assert any("결과 확인 필요" in t for t in notifier.texts)
    posts = len(market.calls_to(POST_ORDERS))
    assert states(await agent.apply(out(dec("000660", "BUY", "1", "99000")), "KR")) == ["blocked"]
    assert len(market.calls_to(POST_ORDERS)) == posts


async def test_round_clamps_ai_share_to_holdings(agent, store, market):
    """[task:toss-trader-agent:T-16] 라운드 시작 때 AI 몫을 실제 보유로 줄인다. 직접 전량 매도 뒤에는 AI 매도가 0건이다."""
    store.ai_add("005930", Decimal(10))
    holdings = {"result": {"items": [{"symbol": "005930", "quantity": "4", "currency": "KRW", "marketValue": {"amount": "288000"}}]}}
    market.set("GET /api/v1/holdings", holdings)
    agent.runner = FakeRunner(out(dec("005930", "SELL", "5", "72000")))
    await agent.round("KR", "swing")
    assert store.ai_qty("005930") == Decimal(4)
    market.set("GET /api/v1/holdings", {"result": {"items": []}})
    await agent.round("KR", "swing")
    assert store.ai_qty("005930") == Decimal(0)
    assert market.calls_to(POST_ORDERS) == []


class FailingDB:
    """체결 반영 도중 orders 갱신에서 쓰기 실패를 낸다."""

    def __init__(self, real):
        self.real = real

    def execute(self, sql, args=()):
        if sql.startswith("UPDATE orders") and "credited_qty" in sql:
            raise sqlite3.OperationalError("disk I/O error")
        return self.real.execute(sql, args)

    def __getattr__(self, name):
        return getattr(self.real, name)


async def test_credit_is_atomic(store):
    """[task:toss-trader-agent:T-17] 체결 반영 중 DB 쓰기가 실패하면 AI 몫도 그대로이고, 다시 반영하면 정확히 한 번만 들어간다."""
    intent = {"symbol": "005930", "side": "BUY", "order_type": "LIMIT", "quantity": "10", "price": "72000", "source": "ai"}
    order_id = store.order_add("ai", "005930", "BUY", intent, "720000", "submitted")
    real = store.db
    store.db = FailingDB(real)
    with pytest.raises(sqlite3.OperationalError):
        store.ai_credit(order_id, Decimal(3), "PARTIAL_FILLED")
    store.db = real
    assert store.ai_qty("005930") == Decimal(0)
    assert store.order_get(order_id)["credited_qty"] == "0"
    store.ai_credit(order_id, Decimal(3), "PARTIAL_FILLED")
    store.ai_credit(order_id, Decimal(3), "PARTIAL_FILLED")
    assert store.ai_qty("005930") == Decimal(3)
    assert store.order_get(order_id)["credited_qty"] == "3"


async def test_cancelled_partial_ai_buy_still_counts_daily(agent, store, orders, market):
    """[task:toss-trader-agent:T-18] 일부 체결 뒤 취소된 AI 매수도 처음 예상금액으로 하루 한도에 남고, 대화 주문과 합산된다."""
    set_limits(store, daily_total_krw=150000)
    assert states(await agent.apply(out(dec("005930", "BUY", "2", "72000")), "KR")) == ["submitted"]
    market.set(ORDER_DETAIL, order_detail("CANCELED", "1"))
    await agent.settle("KR")
    assert store.orders_since(0, ("submitted",))[0]["symbol"] == "005930"
    from toss_trader.orders import OrderIntent
    chat = await orders.request(OrderIntent(symbol="005930", side="BUY", order_type="LIMIT", quantity=Decimal(1), price=Decimal(10000)))
    assert chat["state"] == "blocked" and any("일일 총액" in r for r in chat["reasons"])


async def test_rounds_touch_only_their_market(agent, store, market):
    """[task:toss-trader-agent:T-19] 국장 라운드는 미장 종목을 주문·취소하지 않고, 미장 라운드도 국장 종목을 주문·취소하지 않는다."""
    store.watch_upsert("000660", None, None, None)
    assert states(await agent.apply(out(dec("AAPL", "BUY", "1", "200")), "KR")) == ["blocked"]
    assert states(await agent.apply(out(dec("000660", "BUY", "1", "100000")), "US")) == ["blocked"]
    assert "다른 시장" in blocked_reason(store, "AAPL")
    assert market.calls_to(POST_ORDERS) == []
    fake_buying = {"result": {"currency": "USD", "cashBuyingPower": "100000"}}
    market.set("GET /api/v1/buying-power", fake_buying)
    assert states(await agent.apply(out(dec("AAPL", "BUY", "1", "200")), "US")) == ["submitted"]
    cancels = lambda: [c for c in market.calls if c.method == "POST" and c.url.path.endswith("/cancel")]  # noqa: E731
    await agent.settle("KR")
    assert cancels() == []
    await agent.settle("US")
    assert len(cancels()) == 1


async def test_off_or_ip_block_while_waiting_lock_sends_nothing(agent, store, orders, client, market):
    """[task:toss-trader-agent:T-20] 주문 잠금을 기다리는 동안 AI 를 끄거나 IP 차단이 걸리면 그 뒤 주문 POST 가 0건이다."""
    for flip in (lambda: store.setting_set("ai_enabled", "0"), lambda: setattr(client, "blocked", True)):
        await orders._lock.acquire()
        task = asyncio.create_task(agent.apply(out(dec("005930", "BUY", "1", "72000")), "KR"))
        for _ in range(50):
            await asyncio.sleep(0)
        flip()
        orders._lock.release()
        assert states(await task) == ["blocked"]
        store.setting_set("ai_enabled", "1")
        client.blocked = False
    assert market.calls_to(POST_ORDERS) == []


async def test_limit_price_band(agent, store, market):
    """[task:toss-trader-agent:T-21] 매수 지정가 > 현재가×1.02, 매도 지정가 < 현재가×0.98 이면 막고, 현재가를 못 구해도 막는다."""
    store.ai_add("000660", Decimal(5))
    hold_also(market, "000660", "5", "500000")
    store.watch_upsert("123456", None, None, None)
    results = await agent.apply(out(dec("005930", "BUY", "1", "73441"), dec("000660", "SELL", "1", "97999"),
                                    dec("123456", "BUY", "1", "1000")), "KR")
    assert states(results) == ["blocked", "blocked", "blocked"]
    assert "현재가" in blocked_reason(store, "005930") and "현재가" in blocked_reason(store, "123456")
    assert market.calls_to(POST_ORDERS) == []
    results = await agent.apply(out(dec("005930", "BUY", "1", "73440"), dec("000660", "SELL", "1", "98000")), "KR")
    assert states(results) == ["submitted", "submitted"]


async def test_candidates_need_telegram_approval(agent, store, notifier, client, market):
    """[task:toss-trader-agent:T-10] AI 후보는 승인 대기로 들어가 [승인]/[거절]이 가고, 승인 전엔 매수 범위 밖, 처리된 버튼은 다시 안 바뀌고, 거절은 30일 동안 다시 안 올린다."""
    now = {"t": KR_OPEN}
    agent.now = lambda: now["t"]
    menu = Menu(store, client, 777, now=lambda: now["t"].timestamp())
    await agent.propose((Candidate("035720", "실적 개선"), Candidate("005930", "이미 보유")))
    assert store.watch_get("035720")["status"] == "candidate" and store.watch_get("005930") is None
    text, buttons = notifier.sent[-1]
    assert "035720" in text and "실적 개선" in text
    approve = next(d for _, d in buttons if d.startswith("ca:"))
    assert len([t for t in notifier.texts if "후보" in t]) == 1
    assert states(await agent.apply(out(dec("035720", "BUY", "1", "50000")), "KR")) == ["blocked"]
    assert menu.press(approve, 999) is None
    assert "승인" in menu.press(approve, 777)[0]
    assert "이미" in menu.press(approve, 777)[0]
    assert store.watch_get("035720")["status"] == "approved"
    assert states(await agent.apply(out(dec("035720", "BUY", "1", "50000")), "KR")) == ["submitted"]

    await agent.propose((Candidate("051910", "테마"),))
    reject = next(d for _, d in notifier.sent[-1][1] if d.startswith("cr:"))
    assert "거절" in menu.press(reject, 777)[0]
    assert "이미" in menu.press(reject, 777)[0]
    assert store.watch_get("051910") is None
    sent = len(notifier.sent)
    await agent.propose((Candidate("051910", "다시"),))
    assert len(notifier.sent) == sent
    now["t"] = KR_OPEN + timedelta(days=31)
    await agent.propose((Candidate("051910", "다시"),))
    assert len(notifier.sent) == sent + 1


async def test_unlisted_status_keeps_lock_and_bad_fill_skips_only_that_order(agent, store, notifier, market):
    """[task:toss-trader-agent:T-15] 열린 상태 목록에 없는 상태는 끝난 것으로 보고, 체결 수량이 이상한 주문은 그 주문만 건너뛰고 알린다(잠금 유지)."""
    store.watch_upsert("000660", None, None, None)
    await agent.apply(out(dec("005930", "BUY", "1", "72000")), "KR")
    await agent.apply(out(dec("000660", "BUY", "1", "100000")), "KR")
    market.set(ORDER_DETAIL, [order_detail("PARTIAL_FILLED", "5"), order_detail("EXPIRED", "0")])
    await agent.settle(None)
    assert any("체결 수량" in t for t in notifier.texts)
    # 최신 주문(#2 000660)부터 반영: #2 는 주문 1주에 체결 5주라 건너뛰고 잠금 유지, #1 은 목록에 없는 상태라 끝남
    assert states(await agent.apply(out(dec("000660", "BUY", "1", "100000")), "KR")) == ["blocked"]
    assert "미확정" in blocked_reason(store, "000660")
    assert store.order_get(1)["broker_state"] == "EXPIRED"
    assert states(await agent.apply(out(dec("005930", "BUY", "1", "72000")), "KR")) == ["submitted"]
