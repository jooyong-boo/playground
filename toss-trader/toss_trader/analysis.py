"""분석 재료 계산. 판단(살지 팔지)은 AI 가 한다. 여기서는 숫자를 정확히 묶기만 한다."""
import re
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo
from decimal import Decimal
from typing import Any

KST = timezone(timedelta(hours=9))
NEW_YORK = ZoneInfo("America/New_York")

UNTAGGED = "미분류"
TX_PAGE_LIMIT = 100
CANDLE_COUNT = 120
FLOW_COUNT = 20
KR_SYMBOL = re.compile(r"[0-9][0-9A-Z]{5}")


def trading_day(symbol: str, ts: float) -> str:
    """한도·규칙의 '하루'. 국장은 한국 날짜, 미장은 뉴욕 04:00(프리마켓 시작)에 바뀌어 정규장 도중 넘어가지 않는다."""
    if is_kr(symbol):
        return datetime.fromtimestamp(ts, KST).date().isoformat()
    return (datetime.fromtimestamp(ts, NEW_YORK) - timedelta(hours=4)).date().isoformat()


def is_kr(symbol: str) -> bool:
    return bool(KR_SYMBOL.fullmatch(symbol))


def _d(value: Any) -> Decimal:
    return Decimal(str(value)) if value not in (None, "") else Decimal(0)


def _pct(part: Decimal, total: Decimal) -> str:
    return str((part / total * 100).quantize(Decimal("0.01"))) if total else "0"


def _group(rows: list[dict], keys_of, total: Decimal) -> dict[str, dict]:
    sums: dict[str, Decimal] = {}
    for row in rows:
        for key in keys_of(row):
            sums[key] = sums.get(key, Decimal(0)) + row["_value"]
    return {k: {"value_krw": str(v), "weight_pct": _pct(v, total)} for k, v in sorted(sums.items(), key=lambda kv: -kv[1])}


def _avg_buy_fx(transactions: list[dict], symbol: str) -> Decimal | None:
    """매수 환율의 수량 가중 평균. ponytail: 매도·분할 순서를 무시한 평균, 세무용 정확도가 필요하면 FIFO."""
    buys = [
        t for t in transactions
        if t.get("symbol") == symbol and t.get("transactionType") == "BUY"
        and not t.get("isCancellation") and t.get("exchangeRate")
    ]
    qty = sum((_d(t["quantity"]) for t in buys), Decimal(0))
    if not qty:
        return None
    return sum((_d(t["quantity"]) * _d(t["exchangeRate"]) for t in buys), Decimal(0)) / qty


def _fx_split(item: dict, transactions: list[dict], usd_krw: Decimal) -> dict | None:
    avg_fx = _avg_buy_fx(transactions, item["symbol"])
    if avg_fx is None:
        return None
    qty, last, avg = _d(item["quantity"]), _d(item["lastPrice"]), _d(item["averagePurchasePrice"])
    return {
        "avg_buy_fx": str(avg_fx),
        "current_fx": str(usd_krw),
        "stock_pl_krw": str(qty * (last - avg) * usd_krw),
        "fx_pl_krw": str(qty * avg * (usd_krw - avg_fx)),
    }


def portfolio_diagnosis(holdings: dict, transactions: list[dict], tags: dict[str, list[str]], usd_krw: Decimal) -> dict:
    rows = []
    for item in holdings.get("items") or []:
        rate = usd_krw if item.get("currency") == "USD" else Decimal(1)
        rows.append({**item, "_value": _d(item["marketValue"]["amount"]) * rate})
    total = sum((r["_value"] for r in rows), Decimal(0))
    rows.sort(key=lambda r: -r["_value"])
    by_symbol = [
        {
            "symbol": r["symbol"], "name": r.get("name"), "country": r.get("marketCountry"), "currency": r.get("currency"),
            "quantity": r.get("quantity"), "average_price": r.get("averagePurchasePrice"), "last_price": r.get("lastPrice"),
            "value_krw": str(r["_value"]), "weight_pct": _pct(r["_value"], total),
            "pl_rate": r["profitLoss"].get("rate"), "pl_native": r["profitLoss"].get("amount"),
            "tags": tags.get(r["symbol"], []),
        }
        for r in rows
    ]
    fx = {r["symbol"]: split for r in rows if r.get("currency") == "USD" and (split := _fx_split(r, transactions, usd_krw))}
    return {
        "usd_krw": str(usd_krw),
        "total_krw": str(total),
        "by_symbol": by_symbol,
        "by_country": _group(rows, lambda r: [r.get("marketCountry") or "?"], total),
        "by_currency": _group(rows, lambda r: [r.get("currency") or "?"], total),
        "by_tag": _group(rows, lambda r: tags.get(r["symbol"]) or [UNTAGGED], total),
        "fx": fx,
        "note": "태그는 사용자가 붙인 분류다. 한 종목에 태그가 여러 개면 태그 비중 합이 100% 를 넘을 수 있다.",
    }


async def fetch_transactions(client, params: dict | None = None, max_items: int = 1000) -> list[dict]:
    query = {**(params or {}), "limit": TX_PAGE_LIMIT}
    items: list[dict] = []
    while len(items) < max_items:
        page = await client.get("/api/v1/transactions", query, account=True)
        items.extend(page["transactions"])
        if not page.get("hasNext") or not page.get("nextCursor"):
            break
        query = {**query, "cursor": page["nextCursor"]}
    return items[:max_items]


async def usd_krw(client) -> Decimal:
    rate = await client.get("/api/v1/exchange-rate", {"baseCurrency": "USD", "quoteCurrency": "KRW"})
    return _d(rate["rate"])


async def build_stock_context(client, store, symbol: str) -> dict:
    holdings = await client.get("/api/v1/holdings", {"symbol": symbol}, account=True)
    position = next((i for i in holdings.get("items") or [] if i["symbol"] == symbol), None)
    trades = [t for t in await fetch_transactions(client) if t.get("symbol") == symbol]
    candles = await client.get("/api/v1/candles", {"symbol": symbol, "interval": "1d", "count": CANDLE_COUNT})
    flows = shorts = None
    if is_kr(symbol):
        flows = (await client.get(f"/api/v1/stocks/{symbol}/investor-trading", {"count": FLOW_COUNT}))["records"]
        shorts = (await client.get(f"/api/v1/stocks/{symbol}/short-selling", {"count": FLOW_COUNT}))["records"]
    watch = store.watch_get(symbol)
    tags = store.tags_all().get(symbol, [])
    return {
        "symbol": symbol,
        "position": position,
        "trades": trades,
        "candles_daily": candles["candles"],
        "investor_trading": flows,
        "short_selling": shorts,
        "watch": {**(watch or {}), "tags": tags} if watch or tags else None,
        "note": "뉴스·실적 전망은 토스 API 에 없다. 필요하면 웹 검색으로 보탠다.",
    }
