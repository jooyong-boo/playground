import asyncio
import json
import re
from decimal import Decimal

import httpx

from conftest import call_tool, set_limits
from toss_trader.mcp_tools import build_server
from toss_trader.orders import OrderIntent
from toss_trader.telegram_bot import handle_callback, handle_command

POST_ORDERS = "POST /api/v1/orders"


def _buy(qty="1", price="72000", symbol="005930") -> OrderIntent:
    return OrderIntent(symbol=symbol, side="BUY", order_type="LIMIT", quantity=Decimal(qty), price=Decimal(price))


def _holdings_with_samsung_value(amount: str) -> dict:
    from conftest import result_of
    holdings = result_of("GET /api/v1/holdings")
    holdings["items"][0]["marketValue"]["amount"] = amount
    return {"result": holdings}


async def test_request_does_not_order(fake_toss, client, store, notifier, orders):
    """[task:toss-trader:T-13] request_order 도구는 주문하지 않고 텔레그램 [확인]/[취소] 만 보낸다."""
    set_limits(store)
    server = build_server(client, store, orders=orders)
    payload = await call_tool(server, "request_order", {"symbol": "005930", "side": "BUY", "order_type": "LIMIT",
                                                        "quantity": "1", "price": "72000"})
    order_id = payload["data"]["order_id"]
    assert payload["data"]["state"] == "awaiting_confirm"
    assert fake_toss.calls_to(POST_ORDERS) == []
    text, buttons = notifier.sent[-1]
    assert "005930" in text and "72,000" in text
    assert buttons == [("✅ 확인", f"ok:{order_id}"), ("❌ 취소", f"no:{order_id}")]


async def test_confirm_places_order(fake_toss, store, notifier, orders):
    """[task:toss-trader:T-13] [확인]을 누르면 그때 주문이 나간다."""
    set_limits(store)
    order_id = (await orders.request(_buy()))["order_id"]
    reply = await handle_callback(f"ok:{order_id}", 777, orders, store)
    assert len(fake_toss.calls_to(POST_ORDERS)) == 1
    assert store.order_get(order_id)["state"] == "submitted"
    assert "접수" in reply


async def test_confirm_rechecks_limits(fake_toss, store, orders):
    """[task:toss-trader:T-13] [확인] 시점에 한도를 다시 검사한다(그사이 보유가 늘면 막는다)."""
    set_limits(store, per_symbol_holding_krw=7_300_000)
    order_id = (await orders.request(_buy()))["order_id"]  # 7,200,000 + 72,000 = 7,272,000 통과
    fake_toss.set("GET /api/v1/holdings", _holdings_with_samsung_value("7250000"))
    assert await orders.confirm(order_id, 777) == "blocked"
    assert fake_toss.calls_to(POST_ORDERS) == []
    assert store.order_get(order_id)["state"] == "blocked"


async def test_double_confirm_and_expiry(fake_toss, store, orders, wall):
    """[task:toss-trader:T-14] [확인] 연타는 한 번만 주문하고, 10분이 지난 확인은 주문하지 않는다."""
    set_limits(store)
    first = (await orders.request(_buy()))["order_id"]
    results = await asyncio.gather(orders.confirm(first, 777), orders.confirm(first, 777))
    assert sorted(results) == ["already-handled", "submitted"]
    assert len(fake_toss.calls_to(POST_ORDERS)) == 1

    second = (await orders.request(_buy()))["order_id"]
    wall.t += 601
    assert await orders.confirm(second, 777) == "expired"
    assert len(fake_toss.calls_to(POST_ORDERS)) == 1
    assert store.order_get(second)["state"] == "expired"


async def test_foreign_chat_ignored(fake_toss, store, orders):
    """[task:toss-trader:T-14] 허용 chat id 가 아닌 곳의 [확인] 콜백은 무시한다."""
    set_limits(store)
    order_id = (await orders.request(_buy()))["order_id"]
    await handle_callback(f"ok:{order_id}", 999, orders, store)
    assert fake_toss.calls_to(POST_ORDERS) == []
    assert store.order_get(order_id)["state"] == "awaiting_confirm"


async def test_cancel_button(fake_toss, store, orders):
    """[task:toss-trader:T-14] [취소]를 누르면 주문하지 않고 그 뒤 [확인]도 먹지 않는다."""
    set_limits(store)
    order_id = (await orders.request(_buy()))["order_id"]
    await handle_callback(f"no:{order_id}", 777, orders, store)
    await handle_callback(f"ok:{order_id}", 777, orders, store)
    assert fake_toss.calls_to(POST_ORDERS) == []
    assert store.order_get(order_id)["state"] == "cancelled"


async def test_unknown_outcome_recorded(fake_toss, store, notifier, orders):
    """[task:toss-trader:T-15] 주문 응답이 없으면 '확인 필요'로 기록하고 다시 보내지 않는다."""
    set_limits(store)
    fake_toss.set(POST_ORDERS, httpx.ReadTimeout("timeout"))
    order_id = (await orders.request(_buy()))["order_id"]
    assert await orders.confirm(order_id, 777) == "unknown"
    assert len(fake_toss.calls_to(POST_ORDERS)) == 1
    assert store.order_get(order_id)["state"] == "unknown"
    assert "확인 필요" in notifier.texts[-1]


async def test_client_order_id_and_string_numbers(fake_toss, store, orders):
    """[task:toss-trader:T-15] 주문마다 고유 clientOrderId 를 달고 숫자 필드는 문자열로 보낸다."""
    set_limits(store)
    ids = [(await orders.request(_buy()))["order_id"] for _ in range(2)]
    for order_id in ids:
        await orders.confirm(order_id, 777)
    bodies = [json.loads(c.content) for c in fake_toss.calls_to(POST_ORDERS)]
    coids = [b["clientOrderId"] for b in bodies]
    assert all(re.fullmatch(r"tt-\d+-[0-9a-f]{8}", c) for c in coids) and len(set(coids)) == 2
    assert bodies[0]["quantity"] == "1" and bodies[0]["price"] == "72000"
    assert store.order_get(ids[0])["client_order_id"] == coids[0]


async def test_orders_serialized_under_daily_limit(fake_toss, store, orders):
    """[task:toss-trader:T-15] 동시에 확인된 주문도 lock 으로 하나씩 실행돼 일일 총액을 넘지 않는다."""
    set_limits(store, daily_total_krw=100_000)
    a = (await orders.request(_buy()))["order_id"]
    b = (await orders.request(_buy()))["order_id"]
    results = await asyncio.gather(orders.confirm(a, 777), orders.confirm(b, 777))
    assert sorted(results) == ["blocked", "submitted"]
    assert len(fake_toss.calls_to(POST_ORDERS)) == 1


async def test_no_dangerous_tools(fake_toss, client, store, orders):
    """[task:toss-trader:T-16] MCP 에는 한도 변경·규칙 활성화·주문 확정 도구가 없다."""
    names = {t.name for t in await build_server(client, store, orders=orders).list_tools()}
    assert "request_order" in names and "limits_view" in names
    forbidden = {n for n in names if re.search(r"set_?limit|limit_set|activate|confirm|place_order|approve", n)}
    assert forbidden == set()


async def test_limits_view_is_read_only(fake_toss, client, store, orders):
    """[task:toss-trader:T-16] limits_view 는 한도를 보여만 주고 인자로 바꿀 수 없다."""
    set_limits(store, per_order_krw=500000)
    server = build_server(client, store, orders=orders)
    tool = next(t for t in await server.list_tools() if t.name == "limits_view")
    assert tool.input_schema.get("properties", {}) == {}
    data = (await call_tool(server, "limits_view"))["data"]
    assert data["limits"]["per_order_krw"] == "500000" and data["missing"] == []


async def test_setlimit_command(fake_toss, client, store):
    """[task:toss-trader:T-17] 텔레그램 /limits 로 보고 /setlimit 로 바꾼다(허용 chat 만)."""
    reply = await handle_command("/setlimit per_order_krw 500000", 777, store, client, 777)
    assert store.limits()["per_order_krw"] == "500000" and "500000" in reply
    assert "per_order_krw" in await handle_command("/limits", 777, store, client, 777)

    await handle_command("/setlimit per_order_krw 1", 999, store, client, 777)
    assert store.limits()["per_order_krw"] == "500000"

    assert "모르는" in await handle_command("/setlimit nope 1", 777, store, client, 777)
    assert "양수" in await handle_command("/setlimit per_order_krw -5", 777, store, client, 777)
    assert store.limits()["per_order_krw"] == "500000"


async def test_disconnect_and_5xx_are_unknown_and_counted(fake_toss, store, notifier, orders):
    """[task:toss-trader:T-15] 응답 없이 끊기거나 5xx 면 '확인 필요'로 남기고, 그 주문도 일일 총액에 센다."""
    set_limits(store, daily_total_krw=100_000)
    fake_toss.set(POST_ORDERS, httpx.RemoteProtocolError("Server disconnected without sending a response"))
    first = (await orders.request(_buy()))["order_id"]
    assert await orders.confirm(first, 777) == "unknown"
    assert "확인 필요" in notifier.texts[-1]

    fake_toss.overrides.pop(POST_ORDERS)
    second = (await orders.request(_buy()))
    assert second["state"] == "blocked"  # 72,000 + 72,000 > 100,000
    assert len(fake_toss.calls_to(POST_ORDERS)) == 1

    set_limits(store)
    fake_toss.set(POST_ORDERS, httpx.Response(500, json={"error": {"code": "internal-error", "message": "일시적 오류"}}))
    third = (await orders.request(_buy()))["order_id"]
    assert await orders.confirm(third, 777) == "unknown"
    assert store.order_get(third)["state"] == "unknown"


async def test_check_network_error_blocks_and_notifies(fake_toss, store, notifier, orders):
    """[task:toss-trader:T-15] [확인] 뒤 한도 재검사 중 네트워크 오류가 나면 주문하지 않고 차단을 알린다."""
    set_limits(store)
    order_id = (await orders.request(_buy()))["order_id"]
    fake_toss.set("GET /api/v1/holdings", httpx.ReadTimeout("timeout"))
    assert await orders.confirm(order_id, 777) == "blocked"
    assert fake_toss.calls_to(POST_ORDERS) == []
    assert "차단" in notifier.texts[-1]


async def test_setlimit_normalizes_exponent(fake_toss, client, store):
    """[task:toss-trader:T-17] `/setlimit` 에 1e6 같은 지수 표기를 보내도 일반 숫자(1000000)로 저장한다."""
    await handle_command("/setlimit per_order_krw 1e6", 777, store, client, 777)
    assert store.limits()["per_order_krw"] == "1000000"
