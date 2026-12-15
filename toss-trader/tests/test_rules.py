import json
from datetime import datetime, timedelta, timezone

import httpx
import pytest

from conftest import call_tool, set_limits, stock_info
from toss_trader.mcp_tools import build_server
from toss_trader.telegram_bot import handle_callback
from toss_trader.watcher import Watcher

KST = timezone(timedelta(hours=9))
KR_OPEN = datetime(2026, 3, 25, 10, 0, tzinfo=KST)  # 명세 예시 달력 기준 국내 정규장·미국 데이마켓
POST_ORDERS = "POST /api/v1/orders"


@pytest.fixture
def xyl_market(fake_toss):
    fake_toss.set("GET /api/v1/prices", {"result": [{"symbol": "XYL", "lastPrice": "89", "currency": "USD"}]})
    fake_toss.set("GET /api/v1/stocks", {"result": [stock_info("XYL")]})


def _active_rule(store, **kw) -> int:
    fields = {"symbol": "XYL", "op": "<=", "price": "90", "side": "BUY", "quantity": "1", **kw}
    rule_id = store.rule_add(**fields)
    store.rule_set_state(rule_id, "active")
    return rule_id


async def test_rule_inactive_until_telegram(fake_toss, xyl_market, client, store, notifier, orders):
    """[task:toss-trader:T-18] 대화로 등록한 규칙은 텔레그램 [활성화] 전까지 주문하지 않는다."""
    set_limits(store)
    server = build_server(client, store, orders=orders)
    payload = await call_tool(server, "rule_add", {"symbol": "XYL", "op": "<=", "price": "90", "side": "BUY", "quantity": "1"})
    rule_id = payload["data"]["rule_id"]
    assert store.rule_get(rule_id)["state"] == "pending"
    assert notifier.sent[-1][1] == [("✅ 활성화", f"ra:{rule_id}"), ("❌ 거절", f"rn:{rule_id}")]

    watcher = Watcher(client, store, notifier, orders=orders, now=lambda: KR_OPEN)
    await watcher.tick()
    assert fake_toss.calls_to(POST_ORDERS) == []

    await handle_callback(f"ra:{rule_id}", 999, orders, store)  # 다른 chat 은 무시
    assert store.rule_get(rule_id)["state"] == "pending"
    await handle_callback(f"ra:{rule_id}", 777, orders, store)
    await watcher.tick()
    assert len(fake_toss.calls_to(POST_ORDERS)) == 1


async def test_rule_fires_without_confirm_and_notifies(fake_toss, xyl_market, client, store, notifier, orders):
    """[task:toss-trader:T-19] 활성 규칙이 발동하면 확인 없이 주문하고 결과를 알린다. 한도를 넘으면 주문하지 않고 차단을 알린다."""
    set_limits(store)
    _active_rule(store)
    await Watcher(client, store, notifier, orders=orders, now=lambda: KR_OPEN).tick()
    assert len(fake_toss.calls_to(POST_ORDERS)) == 1
    body = json.loads(fake_toss.calls_to(POST_ORDERS)[0].content)
    assert (body["symbol"], body["side"], body["orderType"], body["quantity"]) == ("XYL", "BUY", "MARKET", "1")
    assert "자동 주문" in notifier.texts[-1] and "접수" in notifier.texts[-1]

    set_limits(store, per_order_krw=1000)
    _active_rule(store)
    await Watcher(client, store, notifier, orders=orders, now=lambda: KR_OPEN).tick()
    assert len(fake_toss.calls_to(POST_ORDERS)) == 1
    assert "차단" in notifier.texts[-1]


async def test_rule_marked_fired_before_post(fake_toss, xyl_market, client, store, notifier, orders):
    """[task:toss-trader:T-19] 주문 전에 '발동됨'을 저장해, 응답이 없거나 재시작해도 다시 발동하지 않는다."""
    set_limits(store)
    rule_id = _active_rule(store)
    fake_toss.set(POST_ORDERS, httpx.ReadTimeout("timeout"))
    await Watcher(client, store, notifier, orders=orders, now=lambda: KR_OPEN).tick()
    assert store.rule_get(rule_id)["state"] == "fired"
    assert [o["state"] for o in store.orders_since(0, ("unknown",))] == ["unknown"]

    await Watcher(client, store, notifier, orders=orders, now=lambda: KR_OPEN).tick()  # 재시작 흉내
    assert len(fake_toss.calls_to(POST_ORDERS)) == 1


async def test_repeat_rule_once_per_day(fake_toss, xyl_market, client, store, notifier, orders):
    """[task:toss-trader:T-19] 반복 규칙은 켜진 채로 남되 하루에 한 번만 발동한다."""
    set_limits(store)
    rule_id = _active_rule(store, repeat=1)
    watcher = Watcher(client, store, notifier, orders=orders, now=lambda: KR_OPEN)
    await watcher.tick()
    await watcher.tick()
    assert len(fake_toss.calls_to(POST_ORDERS)) == 1
    assert store.rule_get(rule_id)["state"] == "active"


async def test_many_rules_respect_daily_total(fake_toss, client, store, notifier, orders):
    """[task:toss-trader:T-20] 한 주기에 규칙 3개가 동시에 발동해도 일일 총액 한도를 넘지 않는다."""
    set_limits(store, daily_total_krw=1_000_000)
    for _ in range(3):
        _active_rule(store, symbol="005930", op="<=", price="80000", quantity=None, amount_krw="600000")
    await Watcher(client, store, notifier, orders=orders, now=lambda: KR_OPEN).tick()
    posted = fake_toss.calls_to(POST_ORDERS)
    assert len(posted) == 1
    body = json.loads(posted[0].content)
    assert (body["orderType"], body["quantity"], body["price"]) == ("LIMIT", "8", "72000")  # 600,000 ÷ 72,000 → 8주
    assert sorted(o["state"] for o in store.orders_since(0, ("submitted", "blocked"))) == ["blocked", "blocked", "submitted"]


async def test_rule_network_error_notifies(fake_toss, xyl_market, client, store, notifier, orders):
    """[task:toss-trader:T-19] 발동한 규칙의 한도 검사 중 네트워크 오류가 나도 주문하지 않고 결과(차단)를 알린다."""
    set_limits(store)
    rule_id = _active_rule(store)
    fake_toss.set("GET /api/v1/holdings", httpx.ReadTimeout("timeout"))
    await Watcher(client, store, notifier, orders=orders, now=lambda: KR_OPEN).tick()
    assert fake_toss.calls_to(POST_ORDERS) == []
    assert store.rule_get(rule_id)["state"] == "fired"
    assert "차단" in notifier.texts[-1]


async def test_blocked_rule_order_keeps_estimate(fake_toss, xyl_market, client, store, notifier, orders):
    """[task:toss-trader:T-30] 한도에 막힌 규칙 주문도 예상 금액(원)이 주문 기록에 남는다."""
    set_limits(store, per_order_krw=1000)
    _active_rule(store)
    await Watcher(client, store, notifier, orders=orders, now=lambda: KR_OPEN).tick()
    blocked = store.orders_since(0, ("blocked",))
    assert len(blocked) == 1 and float(blocked[0]["est_krw"]) > 1000
