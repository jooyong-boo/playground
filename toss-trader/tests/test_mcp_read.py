import pytest

from conftest import call_tool, result_of
from toss_trader.mcp_tools import build_server

PASS_THROUGH = [
    ("holdings", {}, "GET /api/v1/holdings"),
    ("transactions", {}, "GET /api/v1/transactions"),
    ("orders_list", {"status": "OPEN"}, "GET /api/v1/orders"),
    ("buying_power", {"currency": "KRW"}, "GET /api/v1/buying-power"),
    ("quote", {"symbols": ["005930"]}, "GET /api/v1/prices"),
    ("candles", {"symbol": "005930", "interval": "1d", "count": 5}, "GET /api/v1/candles"),
    ("investor_trading", {"symbol": "005930"}, "GET /api/v1/stocks/{symbol}/investor-trading"),
    ("short_selling", {"symbol": "005930"}, "GET /api/v1/stocks/{symbol}/short-selling"),
    ("exchange_rate", {}, "GET /api/v1/exchange-rate"),
    ("search_stock", {"symbols": ["005930", "AAPL"]}, "GET /api/v1/stocks"),
]


def _expected(key: str):
    result = result_of(key)
    if key == "GET /api/v1/transactions":
        return result["transactions"]
    if key == "GET /api/v1/orders":
        return result["orders"]
    return result


@pytest.mark.parametrize("tool,args,key", PASS_THROUGH, ids=[p[0] for p in PASS_THROUGH])
async def test_read_tools_unwrap_result(fake_toss, client, store, tool, args, key):
    """[task:toss-trader:T-05] 조회 도구는 토스 응답의 result 봉투를 벗겨 data 로 돌려준다."""
    server = build_server(client, store)
    payload = await call_tool(server, tool, args)
    assert payload["data"] == _expected(key)


async def test_account_summary_and_market_status(fake_toss, client, store):
    """[task:toss-trader:T-05] 계좌 요약·장 운영 도구도 토스 응답 내용을 그대로 담는다."""
    server = build_server(client, store)
    summary = (await call_tool(server, "account_summary"))["data"]
    holdings = result_of("GET /api/v1/holdings")
    assert summary["marketValue"] == holdings["marketValue"]
    assert summary["profitLoss"] == holdings["profitLoss"]
    assert summary["accounts"] == result_of("GET /api/v1/accounts")
    assert "items" not in summary

    status = (await call_tool(server, "market_status"))["data"]
    assert status["KR"] == result_of("GET /api/v1/market-calendar/KR")
    assert status["US"] == result_of("GET /api/v1/market-calendar/US")


async def test_transactions_follows_cursor(fake_toss, client, store):
    """거래내역은 nextCursor 를 따라 모든 페이지를 합치고, 종목 필터를 적용한다."""
    page = result_of("GET /api/v1/transactions")
    first = {"result": {**page, "hasNext": True, "nextCursor": "c2"}}
    second = {"result": {**page, "hasNext": False, "nextCursor": None}}
    fake_toss.set("GET /api/v1/transactions", [first, second])
    server = build_server(client, store)
    data = (await call_tool(server, "transactions", {"symbol": "005930"}))["data"]
    calls = fake_toss.calls_to("GET /api/v1/transactions")
    assert len(calls) == 2
    assert calls[1].url.params["cursor"] == "c2"
    assert data and all(t["symbol"] == "005930" for t in data)
    assert len(data) == 2 * sum(1 for t in page["transactions"] if t["symbol"] == "005930")


async def test_toss_error_returned_not_raised(fake_toss, client, store):
    """토스 오류는 도구 결과의 error 로 돌려주고 세션을 끊지 않는다."""
    import httpx

    fake_toss.set("GET /api/v1/prices", httpx.Response(400, json={"error": {"code": "unsupported-symbol", "message": "모르는 종목"}}))
    payload = await call_tool(build_server(client, store), "quote", {"symbols": ["ZZZZ"]})
    assert payload["error"] == "unsupported-symbol"


async def test_path_ids_validated(fake_toss, client, store):
    """경로에 들어가는 종목 코드에 '../' 같은 값이 오면 토스를 부르지 않고 거절한다."""
    payload = await call_tool(build_server(client, store), "short_selling", {"symbol": "../orders?x"})
    assert payload["error"] == "invalid-id"
    assert not [c for c in fake_toss.calls if "short-selling" in c.url.path or c.url.path.endswith("/orders")]
