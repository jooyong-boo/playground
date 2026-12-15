from decimal import Decimal

from conftest import set_limits, stock_info
from toss_trader.orders import OrderIntent
from toss_trader.watcher import Watcher

POST_ORDERS = "POST /api/v1/orders"
BUYING_POWER = "GET /api/v1/buying-power"


def _intent(symbol, side, qty, price) -> OrderIntent:
    return OrderIntent(symbol=symbol, side=side, order_type="LIMIT", quantity=Decimal(qty), price=Decimal(price))


async def test_sell_more_than_held_blocked_before_telegram(fake_toss, store, notifier, orders):
    """[task:toss-trader:T-31] 보유(삼성전자 100주)보다 많이 팔거나 없는 종목을 팔면 '보유 수량 부족'으로 막고 [확인] 메시지를 보내지 않는다."""
    set_limits(store)
    over = await orders.request(_intent("005930", "SELL", "101", "90000"))
    assert over["state"] == "blocked" and any("보유 수량 부족" in r for r in over["reasons"])
    none = await orders.request(_intent("MSFT", "SELL", "1", "700"))
    assert none["state"] == "blocked" and any("보유 수량 부족" in r for r in none["reasons"])
    assert notifier.sent == []
    ok = await orders.request(_intent("005930", "SELL", "100", "90000"))
    assert ok["state"] == "awaiting_confirm"


async def test_rule_sell_more_than_held_blocked(fake_toss, client, store, notifier, orders):
    """[task:toss-trader:T-31] 규칙 매도도 보유 수량보다 많으면 주문하지 않고 '보유 수량 부족'으로 알린다."""
    from datetime import datetime, timedelta, timezone
    set_limits(store)
    fake_toss.set("GET /api/v1/prices", {"result": [{"symbol": "005930", "lastPrice": "72000", "currency": "KRW"}]})
    rule_id = store.rule_add(symbol="005930", op=">=", price="70000", side="SELL", quantity="101")
    store.rule_set_state(rule_id, "active")
    kr_open = datetime(2026, 3, 25, 10, 0, tzinfo=timezone(timedelta(hours=9)))
    await Watcher(client, store, notifier, orders=orders, now=lambda: kr_open).tick()
    assert fake_toss.calls_to(POST_ORDERS) == []
    assert "보유 수량 부족" in notifier.texts[-1]


async def test_buy_over_buying_power_blocked(fake_toss, store, notifier, orders):
    """[task:toss-trader:T-32] 국장 매수는 원화, 미장 매수는 달러 매수가능금액보다 크면 '매수가능금액 부족'으로 막는다."""
    set_limits(store)
    fake_toss.set(BUYING_POWER, {"result": {"currency": "KRW", "cashBuyingPower": "100000"}})
    kr = await orders.request(_intent("005930", "BUY", "2", "72000"))  # 144,000원 > 100,000원
    assert kr["state"] == "blocked" and any("매수가능금액 부족" in r for r in kr["reasons"])
    assert (await orders.request(_intent("005930", "BUY", "1", "72000")))["state"] == "awaiting_confirm"

    fake_toss.set("GET /api/v1/exchange-rate", {"result": {"baseCurrency": "USD", "quoteCurrency": "KRW", "rate": "1300"}})
    fake_toss.set("GET /api/v1/stocks", {"result": [stock_info("MSFT")]})
    fake_toss.set(BUYING_POWER, {"result": {"currency": "USD", "cashBuyingPower": "0"}})
    fake_toss.calls.clear()
    us = await orders.request(_intent("MSFT", "BUY", "1", "100"))  # 원화가 많아도 달러가 0 이면 막힌다
    assert us["state"] == "blocked" and any("매수가능금액 부족" in r for r in us["reasons"])
    assert fake_toss.calls_to(BUYING_POWER)[-1].url.params["currency"] == "USD"
    fake_toss.set(BUYING_POWER, {"result": {"currency": "USD", "cashBuyingPower": "150"}})
    assert (await orders.request(_intent("MSFT", "BUY", "1", "100")))["state"] == "awaiting_confirm"


async def test_sell_blocked_when_already_listed(fake_toss, store, notifier, orders):
    """[task:toss-trader:T-31] 보유는 100주라도 이미 매도 주문을 걸어 둬 매도 가능 수량이 0이면 '보유 수량 부족'으로 막는다."""
    set_limits(store)
    fake_toss.set("GET /api/v1/sellable-quantity", {"result": {"sellableQuantity": "0"}})
    again = await orders.request(_intent("005930", "SELL", "100", "99000"))
    assert again["state"] == "blocked" and any("보유 수량 부족" in r for r in again["reasons"])
    assert fake_toss.calls_to("GET /api/v1/sellable-quantity")[-1].url.params["symbol"] == "005930"


async def test_buy_power_includes_commission(fake_toss, store, notifier, orders):
    """[task:toss-trader:T-32] 매수가능금액 비교에 계좌 수수료율(/commissions)을 더한다. 72,000원 × (1+0.00015) = 72,010.8원."""
    set_limits(store)
    fake_toss.set(BUYING_POWER, {"result": {"currency": "KRW", "cashBuyingPower": "72010"}})
    short = await orders.request(_intent("005930", "BUY", "1", "72000"))
    assert short["state"] == "blocked" and any("매수가능금액 부족" in r for r in short["reasons"])
    fake_toss.set(BUYING_POWER, {"result": {"currency": "KRW", "cashBuyingPower": "72011"}})
    assert (await orders.request(_intent("005930", "BUY", "1", "72000")))["state"] == "awaiting_confirm"
