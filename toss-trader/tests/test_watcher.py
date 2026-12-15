from datetime import datetime, timedelta, timezone

import httpx
import pytest

from toss_trader.toss import IpBlocked
from toss_trader.watcher import Watcher, market_open
from conftest import result_of

KST = timezone(timedelta(hours=9))
# 명세 예시 달력은 2026-03-25 기준. 10:00 은 국내 정규장·미국 데이마켓, 16:00 은 국내 정규장 마감 뒤.
KR_OPEN = datetime(2026, 3, 25, 10, 0, tzinfo=KST)
KR_CLOSED = datetime(2026, 3, 25, 16, 0, tzinfo=KST)


def _prices(**symbol_price):
    return {"result": [{"symbol": s, "lastPrice": p, "currency": "USD"} for s, p in symbol_price.items()]}


def _toss_calls(fake_toss):
    return [c for c in fake_toss.calls if c.url.host == "toss.test"]


async def test_alert_fires_once(fake_toss, client, store, notifier):
    """[task:toss-trader:T-09] 조건이 맞으면 알림이 한 번 가고 그 알림은 꺼진다."""
    store.alert_add("XYL", "<=", "90")
    fake_toss.set("GET /api/v1/prices", _prices(XYL="89"))
    watcher = Watcher(client, store, notifier, now=lambda: KR_OPEN)
    await watcher.tick()
    await watcher.tick()
    assert len(notifier.sent) == 1
    assert "XYL" in notifier.texts[0] and "89" in notifier.texts[0]
    assert store.alert_list()[0]["active"] == 0


async def test_alert_not_fired_when_condition_false(fake_toss, client, store, notifier):
    """[task:toss-trader:T-09] 조건이 안 맞으면 알림이 가지 않고 알림은 켜진 채로 남는다."""
    store.alert_add("XYL", "<=", "90")
    fake_toss.set("GET /api/v1/prices", _prices(XYL="91"))
    await Watcher(client, store, notifier, now=lambda: KR_OPEN).tick()
    assert notifier.sent == []
    assert store.alert_list()[0]["active"] == 1


async def test_single_prices_call_per_200(fake_toss, client, store, notifier):
    """[task:toss-trader:T-10] 감시 종목 250개는 prices 를 200+50 두 번으로 조회한다."""
    for i in range(250):
        store.alert_add(f"T{i:03d}", ">=", "999999")
    fake_toss.set("GET /api/v1/prices", _prices())
    await Watcher(client, store, notifier, now=lambda: KR_OPEN).tick()
    calls = fake_toss.calls_to("GET /api/v1/prices")
    assert [len(c.url.params["symbols"].split(",")) for c in calls] == [200, 50]


async def test_closed_market_not_evaluated(fake_toss, client, store, notifier):
    """[task:toss-trader:T-10] 국내 정규장이 닫혀 있으면 국내 종목 조건을 판정하지 않는다."""
    store.alert_add("005930", "<=", "80000")
    store.alert_add("XYL", "<=", "90")
    fake_toss.set("GET /api/v1/prices", {"result": [
        {"symbol": "005930", "lastPrice": "72000", "currency": "KRW"},
        {"symbol": "XYL", "lastPrice": "89", "currency": "USD"},
    ]})
    await Watcher(client, store, notifier, now=lambda: KR_CLOSED).tick()
    assert len(notifier.sent) == 1 and "XYL" in notifier.texts[0]
    assert [a["active"] for a in store.alert_list()] == [1, 0]


def test_market_open_sessions():
    """[task:toss-trader:T-10] 국내는 정규장만, 미국은 데이·프리·정규·애프터 어느 세션이든 열려 있으면 연다."""
    cal = {"KR": result_of("GET /api/v1/market-calendar/KR"), "US": result_of("GET /api/v1/market-calendar/US")}
    assert market_open("KR", cal, KR_OPEN) is True
    assert market_open("KR", cal, KR_CLOSED) is False
    assert market_open("KR", cal, datetime(2026, 3, 25, 8, 30, tzinfo=KST)) is False  # 장전 시간외
    assert market_open("US", cal, datetime(2026, 3, 25, 23, 0, tzinfo=KST)) is True   # 정규장
    assert market_open("US", cal, datetime(2026, 3, 25, 16, 55, tzinfo=KST)) is False  # 데이마켓~프리마켓 사이
    assert market_open("US", cal, datetime(2026, 3, 25, 6, 0, tzinfo=KST)) is True    # 전 영업일 애프터마켓
    assert market_open("KR", {"KR": {"today": None}}, KR_OPEN) is False                 # 휴장일


async def test_ip_blocked_pauses_and_notifies(fake_toss, client, store, notifier):
    """[task:toss-trader:T-03] IP 가 막히면 공인 IP 를 텔레그램으로 알리고 감시·주문을 멈춘다."""
    store.alert_add("XYL", "<=", "90")
    fake_toss.set("POST /oauth2/token", httpx.Response(403, json={"error": "access_denied", "error_description": "IP address not allowed"}))
    watcher = Watcher(client, store, notifier, now=lambda: KR_OPEN)
    await watcher.tick()
    assert len(notifier.sent) == 1 and "203.0.113.7" in notifier.texts[0]
    assert watcher.paused is True

    before = len(_toss_calls(fake_toss))
    await watcher.tick()
    with pytest.raises(IpBlocked):
        await client.post_order({"symbol": "XYL", "side": "BUY", "orderType": "MARKET", "quantity": "1"})
    assert len(_toss_calls(fake_toss)) == before
    assert len(notifier.sent) == 1  # 같은 차단은 한 번만 알린다


async def test_block_found_elsewhere_still_notified(fake_toss, client, store, notifier):
    """[task:toss-trader:T-03] IP 거부를 감시 루프가 아닌 곳(MCP 도구·주문)에서 먼저 받아도 감시 루프가 공인 IP 를 한 번 알린다."""
    fake_toss.set("POST /oauth2/token", httpx.Response(403, json={"error": "access_denied", "error_description": "IP address not allowed"}))
    with pytest.raises(IpBlocked):
        await client.get("/api/v1/holdings", account=True)
    watcher = Watcher(client, store, notifier, now=lambda: KR_OPEN)  # 감시 대상 없음
    await watcher.tick()
    await watcher.tick()
    assert len(notifier.sent) == 1 and "203.0.113.7" in notifier.texts[0]
