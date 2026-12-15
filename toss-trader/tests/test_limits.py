from decimal import Decimal

from conftest import set_limits, stock_info
from toss_trader.orders import LIMIT_NAMES, OrderIntent


def _buy(symbol="005930", qty="1", price="72000", order_type="LIMIT", **kw) -> OrderIntent:
    return OrderIntent(symbol=symbol, side="BUY", order_type=order_type, quantity=Decimal(qty),
                       price=Decimal(price) if price else None, **kw)


async def test_empty_limit_blocks_all(fake_toss, store, orders):
    """[task:toss-trader:T-11] 한도가 하나라도 비어 있으면 매수·매도 모두 '한도 미설정'으로 막힌다."""
    for name in LIMIT_NAMES[:-1]:
        store.limit_set(name, "100000000")
    buy = await orders.check(_buy())
    sell = await orders.check(OrderIntent(symbol="005930", side="SELL", order_type="MARKET", quantity=Decimal("1")))
    for result in (buy, sell):
        assert result.ok is False
        assert "한도 미설정: per_tag_weight_pct" in result.reasons


async def test_limits_krw_with_fx(fake_toss, store, orders):
    """[task:toss-trader:T-12] 달러 주문은 현재 환율로 원화 환산하고, 시장가는 현재가×1.02 로 계산한다."""
    set_limits(store, per_order_krw=1_000_000)
    fake_toss.set("GET /api/v1/prices", {"result": [{"symbol": "MSFT", "lastPrice": "400", "currency": "USD"}]})
    fake_toss.set("GET /api/v1/exchange-rate", {"result": {"baseCurrency": "USD", "quoteCurrency": "KRW", "rate": "1300"}})
    fake_toss.set("GET /api/v1/stocks", {"result": [stock_info("MSFT")]})
    result = await orders.check(_buy("MSFT", qty="2", price=None, order_type="MARKET"))
    assert result.est_krw == Decimal("1060800")  # 2 × 400 × 1.02 × 1300
    assert result.ok is False
    assert any("1회 주문" in r for r in result.reasons)


async def test_daily_total_limit(fake_toss, store, orders):
    """[task:toss-trader:T-12] 오늘 이미 낸 주문 금액과 합쳐 일일 총액 상한을 넘으면 막는다."""
    set_limits(store, daily_total_krw=1_000_000)
    store.order_add("chat", "000660", "BUY", {}, "950000", "submitted")
    result = await orders.check(_buy(qty="1", price="72000"))
    assert result.ok is False
    assert any("일일 총액" in r for r in result.reasons)


async def test_per_symbol_holding_includes_app_buys(fake_toss, store, orders):
    """[task:toss-trader:T-12] 종목 보유 상한은 토스 앱에서 산 보유분(holdings)까지 합쳐 검사한다."""
    set_limits(store, per_symbol_holding_krw=8_000_000)  # 005930 보유 평가 7,200,000 원(명세 예시)
    result = await orders.check(_buy(qty="20", price="72000"))  # +1,440,000
    assert result.ok is False
    assert any("보유 상한" in r for r in result.reasons)
    assert (await orders.check(_buy(qty="10", price="72000"))).ok is True  # +720,000 → 7,920,000


async def test_daily_buy_count(fake_toss, store, orders):
    """[task:toss-trader:T-12] 같은 종목 오늘 매수 횟수가 한도에 닿으면 막는다."""
    set_limits(store, per_symbol_daily_buys=1)
    store.order_add("chat", "005930", "BUY", {}, "72000", "submitted")
    result = await orders.check(_buy())
    assert result.ok is False
    assert any("매수 횟수" in r for r in result.reasons)


async def test_tag_weight_warns_not_blocks(fake_toss, store, orders):
    """[task:toss-trader:T-12] 태그 비중 초과는 막지 않고 경고만 한다."""
    set_limits(store, per_tag_weight_pct=50)
    store.tags_set("005930", ["반도체"])
    result = await orders.check(_buy())
    assert result.ok is True
    assert len(result.warnings) == 1 and "반도체" in result.warnings[0]


async def test_leverage_blocked(fake_toss, store, orders):
    """[task:toss-trader:T-12] leverageFactor 가 1 이 아닌 상품(레버리지·인버스) 매수는 막는다."""
    set_limits(store)
    fake_toss.set("GET /api/v1/prices", {"result": [{"symbol": "SOXS", "lastPrice": "20", "currency": "USD"}]})
    fake_toss.set("GET /api/v1/stocks", {"result": [stock_info("SOXS", leverage="-3")]})
    result = await orders.check(_buy("SOXS", qty="1", price=None, order_type="MARKET"))
    assert result.ok is False
    assert any("레버리지" in r for r in result.reasons)

    fake_toss.set("GET /api/v1/stocks", {"result": [stock_info("SOXS", leverage="1")]})
    assert (await orders.check(_buy("SOXS", qty="1", price=None, order_type="MARKET"))).ok is True


async def test_holding_cap_counts_open_orders(fake_toss, store, orders):
    """[task:toss-trader:T-12] 종목 보유 상한은 오늘 이 서버가 낸 같은 종목 매수(미체결 포함)까지 더해 검사한다."""
    set_limits(store, per_symbol_holding_krw=7_300_000)  # 보유 7,200,000 원
    store.order_add("chat", "005930", "BUY", {}, "72000", "submitted")
    result = await orders.check(_buy(qty="1", price="72000"))  # 7,200,000 + 72,000 + 72,000 > 7,300,000
    assert result.ok is False
    assert any("보유 상한" in r for r in result.reasons)


async def test_daily_total_per_market_day(fake_toss, store, orders):
    """[task:toss-trader:T-12] 일일 총액은 국장·미장을 따로 센다. 미장 하루는 한국 자정이 아니라 미국 프리마켓 시작(뉴욕 04:00)에 바뀌어, 정규장 도중 초기화되지 않는다."""
    from datetime import datetime, timedelta, timezone
    kst = timezone(timedelta(hours=9))
    set_limits(store, daily_total_krw=100_000)
    fake_toss.set("GET /api/v1/exchange-rate", {"result": {"baseCurrency": "USD", "quoteCurrency": "KRW", "rate": "1300"}})
    fake_toss.set("GET /api/v1/stocks", {"result": [stock_info("MSFT")]})

    def placed(symbol, at):
        order_id = store.order_add("chat", symbol, "BUY", {}, "52000" if symbol == "MSFT" else "72000", "submitted")
        store.db.execute("UPDATE orders SET created_at=? WHERE id=?", (at.timestamp(), order_id))

    placed("MSFT", datetime(2026, 12, 15, 23, 40, tzinfo=kst))   # 미국 정규장 중
    placed("005930", datetime(2026, 12, 15, 14, 0, tzinfo=kst))  # 어제 국장
    orders.now.t = datetime(2026, 12, 16, 0, 10, tzinfo=kst).timestamp()  # 같은 미국 정규장, 한국은 새 날

    us = await orders.check(_buy("MSFT", qty="1", price="40"))  # 52,000 + 52,000 > 100,000
    assert us.ok is False and any("일일 총액" in r for r in us.reasons)
    kr = await orders.check(_buy())  # 국장은 새 날이고 미장 지출과 따로 센다
    assert not any("일일 총액" in r for r in kr.reasons)


async def test_us_day_changes_at_premarket(fake_toss, store, orders):
    """[task:toss-trader:T-12] 미장 하루는 뉴욕 04:00(겨울 한국 18:00)에 바뀐다. 주간거래(한국 10:00~18:00) 도중에는 바뀌지 않는다."""
    from datetime import datetime, timedelta, timezone
    kst = timezone(timedelta(hours=9))
    set_limits(store, daily_total_krw=100_000)
    fake_toss.set("GET /api/v1/exchange-rate", {"result": {"baseCurrency": "USD", "quoteCurrency": "KRW", "rate": "1300"}})
    fake_toss.set("GET /api/v1/stocks", {"result": [stock_info("MSFT")]})

    def check_at(placed_at, checked_at):
        store.db.execute("DELETE FROM orders")
        order_id = store.order_add("chat", "MSFT", "BUY", {}, "52000", "submitted")
        store.db.execute("UPDATE orders SET created_at=? WHERE id=?", (placed_at.timestamp(), order_id))
        orders.now.t = checked_at.timestamp()
        return orders.check(_buy("MSFT", qty="1", price="40"))

    day = lambda h, m=0: datetime(2026, 12, 15, h, m, tzinfo=kst)
    same_day_market = await check_at(day(13), day(15))  # 주간거래 중 (뉴욕 자정을 넘음)
    assert any("일일 총액" in r for r in same_day_market.reasons)
    next_day = await check_at(day(17, 30), day(18, 10))  # 주간거래 끝 → 프리마켓
    assert not any("일일 총액" in r for r in next_day.reasons)
