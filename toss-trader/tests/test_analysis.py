from decimal import Decimal

from conftest import call_tool, result_of
from toss_trader.analysis import portfolio_diagnosis
from toss_trader.mcp_tools import build_server


def _item(symbol, country, currency, qty, last, avg, amount, pl="0"):
    return {
        "symbol": symbol, "name": symbol, "marketCountry": country, "currency": currency,
        "quantity": qty, "lastPrice": last, "averagePurchasePrice": avg,
        "marketValue": {"purchaseAmount": "0", "amount": amount, "amountAfterCost": amount},
        "profitLoss": {"amount": pl, "amountAfterCost": pl, "rate": "0", "rateAfterCost": "0"},
    }


def _buy(symbol, qty, price, fx):
    return {"transactionType": "BUY", "symbol": symbol, "assetClass": "STOCK", "quantity": qty,
            "filledPrice": price, "exchangeRate": fx, "isCancellation": False, "currency": "USD"}


def test_portfolio_weights_and_tags():
    """[task:toss-trader:T-06] 종목·국가·통화·태그별 비중을 원화 기준으로 계산한다."""
    holdings = {"items": [
        _item("MSFT", "US", "USD", "10", "600", "500", "6000"),
        _item("005930", "KR", "KRW", "50", "80000", "70000", "4000000"),
    ]}
    result = portfolio_diagnosis(holdings, [], {"MSFT": ["AI"]}, Decimal("1000"))
    assert Decimal(result["total_krw"]) == Decimal("10000000")
    assert Decimal(result["by_country"]["US"]["weight_pct"]) == Decimal("60")
    assert Decimal(result["by_country"]["KR"]["weight_pct"]) == Decimal("40")
    assert Decimal(result["by_currency"]["USD"]["weight_pct"]) == Decimal("60")
    assert Decimal(result["by_tag"]["AI"]["weight_pct"]) == Decimal("60")
    assert Decimal(result["by_tag"]["미분류"]["weight_pct"]) == Decimal("40")
    assert [s["symbol"] for s in result["by_symbol"]] == ["MSFT", "005930"]


def test_fx_pl_split():
    """[task:toss-trader:T-06] 미국 종목은 주가 손익과 환차손익을 나눠 보인다."""
    holdings = {"items": [_item("MSFT", "US", "USD", "2", "410", "400", "820")]}
    txs = [_buy("MSFT", "1", "390", "1250"), _buy("MSFT", "1", "410", "1350")]  # 매수 환율 수량가중 평균 1300
    result = portfolio_diagnosis(holdings, txs, {}, Decimal("1400"))
    fx = result["fx"]["MSFT"]
    assert Decimal(fx["avg_buy_fx"]) == Decimal("1300")
    assert Decimal(fx["stock_pl_krw"]) == Decimal("28000")   # 2주 × $10 × 1400
    assert Decimal(fx["fx_pl_krw"]) == Decimal("80000")      # 2주 × $400 × (1400-1300)


async def test_portfolio_tool_uses_live_data(fake_toss, client, store):
    """[task:toss-trader:T-06] portfolio_diagnosis 도구는 보유·거래내역·환율·태그를 모아 계산한다."""
    store.tags_set("AAPL", ["AI"])
    data = (await call_tool(build_server(client, store), "portfolio_diagnosis"))["data"]
    rate = Decimal(result_of("GET /api/v1/exchange-rate")["rate"])
    assert Decimal(data["usd_krw"]) == rate
    assert Decimal(data["total_krw"]) == Decimal("7200000") + Decimal("1785") * rate
    assert "AAPL" in data["fx"]


async def test_stock_context_bundle(fake_toss, client, store):
    """[task:toss-trader:T-07] 한 종목의 평단·손익·매매 이력·캔들·수급·관심종목 메모를 한 번에 돌려준다."""
    store.watch_upsert("005930", "삼성전자", "60000", "HBM 회복 기대")
    store.tags_set("005930", ["반도체"])
    server = build_server(client, store)
    kr = (await call_tool(server, "stock_context", {"symbol": "005930"}))["data"]
    assert set(kr) >= {"position", "trades", "candles_daily", "investor_trading", "short_selling", "watch"}
    assert kr["position"]["averagePurchasePrice"] == "65000"
    assert kr["trades"] and all(t["symbol"] == "005930" for t in kr["trades"])
    assert kr["candles_daily"] == result_of("GET /api/v1/candles")["candles"]
    assert kr["investor_trading"] == result_of("GET /api/v1/stocks/{symbol}/investor-trading")["records"]
    assert kr["watch"]["memo"] == "HBM 회복 기대" and kr["watch"]["tags"] == ["반도체"]
    candle_call = fake_toss.calls_to("GET /api/v1/candles")[0]
    assert candle_call.url.params["interval"] == "1d" and candle_call.url.params["count"] == "120"

    us = (await call_tool(server, "stock_context", {"symbol": "AAPL"}))["data"]
    assert us["investor_trading"] is None and us["short_selling"] is None
    assert us["position"]["symbol"] == "AAPL"
