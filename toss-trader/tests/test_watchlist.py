from conftest import call_tool
from toss_trader.mcp_tools import build_server


async def test_watch_crud_and_target_alert(fake_toss, client, store):
    """[task:toss-trader:T-08] 관심종목 추가·수정·삭제·조회, 관심 매수가는 같은 가격의 '이하' 알림이 된다."""
    server = build_server(client, store)
    await call_tool(server, "watch_add", {"symbol": "XYL", "target_price": "90", "memo": "수처리", "tags": ["수처리"]})

    listed = (await call_tool(server, "watch_list"))["data"]
    assert [(w["symbol"], w["target_price"], w["memo"], w["tags"]) for w in listed] == [("XYL", "90", "수처리", ["수처리"])]
    alerts = (await call_tool(server, "alert_list"))["data"]
    assert [(a["symbol"], a["op"], a["price"], a["active"]) for a in alerts] == [("XYL", "<=", "90", 1)]

    await call_tool(server, "watch_update", {"symbol": "XYL", "target_price": "95", "memo": "추매 대기"})
    alerts = (await call_tool(server, "alert_list"))["data"]
    assert [(a["symbol"], a["op"], a["price"]) for a in alerts] == [("XYL", "<=", "95")]
    assert (await call_tool(server, "watch_list"))["data"][0]["memo"] == "추매 대기"

    await call_tool(server, "watch_remove", {"symbol": "XYL"})
    assert (await call_tool(server, "watch_list"))["data"] == []
    assert (await call_tool(server, "alert_list"))["data"] == []


async def test_watch_rejects_bad_price(fake_toss, client, store):
    """[task:toss-trader:T-08] 관심 매수가가 숫자가 아니거나 0 이하면 저장하지 않는다."""
    server = build_server(client, store)
    payload = await call_tool(server, "watch_add", {"symbol": "XYL", "target_price": "-1"})
    assert payload["error"] == "invalid-price"
    assert (await call_tool(server, "watch_list"))["data"] == []


async def test_manual_alert_crud(fake_toss, client, store):
    """[task:toss-trader:T-08] 이상/이하 가격 알림을 직접 추가·조회·삭제한다."""
    server = build_server(client, store)
    added = await call_tool(server, "alert_add", {"symbol": "MSFT", "op": ">=", "price": "500"})
    alerts = (await call_tool(server, "alert_list"))["data"]
    assert [(a["symbol"], a["op"], a["price"]) for a in alerts] == [("MSFT", ">=", "500")]
    await call_tool(server, "alert_remove", {"alert_id": added["data"]["id"]})
    assert (await call_tool(server, "alert_list"))["data"] == []
