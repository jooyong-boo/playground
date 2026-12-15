"""모든 주문이 지나는 단 하나의 경로: 한도 검사 → (대화 주문은 텔레그램 확인) → 실행.

- 한도가 하나라도 비어 있으면 아무 주문도 나가지 않는다(기본값을 두지 않는다).
- 실행은 lock 하나로 직렬화하고, 실행 직전에 한도를 다시 검사한다.
- 주문 POST 는 재시도하지 않는다. 응답이 없으면 '확인 필요(unknown)'로 남긴다.
"""
import asyncio
import json
import logging
import time
import uuid

import httpx
from dataclasses import asdict, dataclass, field
from decimal import Decimal
from typing import Callable, Literal

from .analysis import is_kr, trading_day, usd_krw
from .toss import IpBlocked, TossError, UnknownOrderOutcome

log = logging.getLogger(__name__)

LIMIT_NAMES = ("per_order_krw", "daily_total_krw", "per_symbol_holding_krw", "per_symbol_daily_buys", "per_tag_weight_pct")
LIMIT_LABELS = {
    "per_order_krw": "1회 주문 상한(원)",
    "daily_total_krw": "하루 총 매수 상한(원, 국장·미장 각각)",
    "per_symbol_holding_krw": "종목별 보유 상한(원, 앱 매수분 포함)",
    "per_symbol_daily_buys": "종목별 하루 매수 횟수",
    "per_tag_weight_pct": "태그별 비중 경고 기준(%)",
}
CONFIRM_TTL_SECONDS = 600
MARKET_PRICE_BUFFER = Decimal("1.02")
# 한도 합계에 세는 주문: 접수됐거나 접수됐을 수 있는 것. submitting 은 실제로 보낸 행(client_order_id 있음)만 센다.
COUNTED_STATES = ("submitting", "submitted", "unknown")


@dataclass(frozen=True)
class OrderIntent:
    symbol: str
    side: Literal["BUY", "SELL"]
    order_type: Literal["LIMIT", "MARKET"]
    quantity: Decimal | None = None
    price: Decimal | None = None
    amount_usd: Decimal | None = None
    source: Literal["chat", "rule", "ai"] = "chat"
    rule_id: int | None = None
    reason: str = ""

    def to_json(self) -> dict:
        return {k: (str(v) if isinstance(v, Decimal) else v) for k, v in asdict(self).items()}

    @classmethod
    def from_json(cls, data: dict) -> "OrderIntent":
        decimals = {k: Decimal(data[k]) if data.get(k) is not None else None for k in ("quantity", "price", "amount_usd")}
        return cls(**{**data, **decimals})


@dataclass(frozen=True)
class LimitCheck:
    ok: bool
    reasons: list[str] = field(default_factory=list)
    warnings: list[str] = field(default_factory=list)
    est_krw: Decimal = Decimal(0)


def validate(intent: OrderIntent) -> list[str]:
    """토스 주문 형식(명세 OrderCreateRequest)에 맞는지. 맞지 않으면 사유 목록."""
    errors = []
    us = not is_kr(intent.symbol)
    if (intent.quantity is None) == (intent.amount_usd is None):
        errors.append("quantity 와 amount_usd 중 하나만 준다")
    if intent.amount_usd is not None and not (us and intent.order_type == "MARKET" and intent.side == "BUY"):
        errors.append("amount_usd(금액 주문)는 미국 주식 시장가 매수만 된다")
    if intent.order_type == "LIMIT" and intent.price is None:
        errors.append("지정가(LIMIT)는 price 가 필요하다")
    if intent.order_type == "MARKET" and intent.price is not None:
        errors.append("시장가(MARKET)에는 price 를 주지 않는다")
    for name in ("quantity", "price", "amount_usd"):
        value = getattr(intent, name)
        if value is not None and (not value.is_finite() or value <= 0):
            errors.append(f"{name} 는 0보다 커야 한다")
    fractional_ok = us and intent.order_type == "MARKET" and intent.side == "SELL"
    if intent.quantity is not None and intent.quantity != intent.quantity.to_integral_value() and not fractional_ok:
        errors.append("소수점 수량은 미국 주식 시장가 매도만 된다")
    return errors


def order_body(intent: OrderIntent, client_order_id: str) -> dict:
    body = {"clientOrderId": client_order_id, "symbol": intent.symbol, "side": intent.side, "orderType": intent.order_type}
    if intent.amount_usd is not None:
        body["orderAmount"] = str(intent.amount_usd)
    else:
        body["quantity"] = str(intent.quantity)
    if intent.price is not None:
        body["price"] = str(intent.price)
    return body


def describe(intent: OrderIntent, est_krw: Decimal) -> str:
    side = "매수" if intent.side == "BUY" else "매도"
    size = f"${intent.amount_usd:,}어치" if intent.amount_usd is not None else f"{intent.quantity:,}주"
    how = f"지정가 {intent.price:,}" if intent.order_type == "LIMIT" else "시장가"
    return f"{side} {intent.symbol} {size} {how} · 예상 약 {est_krw:,.0f}원"


class OrderService:
    def __init__(self, client, store, notifier, allowed_chat_id: int, now=time.time):
        self.client = client
        self.store = store
        self.notifier = notifier
        self.allowed_chat_id = allowed_chat_id
        self.now = now
        self._lock = asyncio.Lock()


    async def _last_price(self, symbol: str) -> Decimal:
        rows = await self.client.get("/api/v1/prices", {"symbols": symbol}) or []
        row = next((r for r in rows if r["symbol"] == symbol), None)
        if row is None:
            raise TossError("price-not-found", f"현재가를 찾지 못했다: {symbol}")
        return Decimal(str(row["lastPrice"]))

    async def _estimate(self, intent: OrderIntent, fx: Decimal) -> Decimal:
        rate = Decimal(1) if is_kr(intent.symbol) else fx
        if intent.amount_usd is not None:
            return intent.amount_usd * rate
        price = intent.price if intent.price is not None else await self._last_price(intent.symbol) * MARKET_PRICE_BUFFER
        return intent.quantity * price * rate

    async def _leverage_reason(self, symbol: str) -> str | None:
        infos = await self.client.get("/api/v1/stocks", {"symbols": symbol}) or []
        info = next((i for i in infos if i["symbol"] == symbol), None)
        if info is None:
            return f"종목 정보를 찾지 못해 막음: {symbol}"
        factor = info.get("leverageFactor")
        if factor is not None and Decimal(str(factor)) != 1:
            return f"레버리지·인버스 상품은 막혀 있음(배수 {factor})"
        return None

    async def check(self, intent: OrderIntent, exclude_order_id: int | None = None) -> LimitCheck:
        limits = self.store.limits()
        missing = [n for n in LIMIT_NAMES if not limits.get(n)]
        if missing:
            return LimitCheck(False, [f"한도 미설정: {n}" for n in missing])
        fx = await usd_krw(self.client)
        est = await self._estimate(intent, fx)
        if intent.side == "SELL":
            # 매도는 금액 한도가 없다. 보유 수량만 미리 본다(토스 거절 insufficient-sellable-quantity 를 [확인] 전에).
            # 매도 가능 수량은 이미 걸어 둔 매도 주문을 뺀 값. 보유 목록과 둘 중 작은 쪽을 쓴다.
            holdings = await self.client.get("/api/v1/holdings", account=True)
            held = next((Decimal(i["quantity"]) for i in holdings.get("items") or [] if i["symbol"] == intent.symbol), Decimal(0))
            if held > 0:
                sellable = await self.client.get("/api/v1/sellable-quantity", {"symbol": intent.symbol}, account=True)
                held = min(held, Decimal(sellable["sellableQuantity"]))
            if intent.quantity is not None and intent.quantity > held:
                return LimitCheck(False, [f"보유 수량 부족: 보유 {held:,}주 < 매도 {intent.quantity:,}주"], est_krw=est)
            return LimitCheck(True, est_krw=est)

        lim = {k: Decimal(v) for k, v in limits.items() if k in LIMIT_NAMES}
        reasons: list[str] = []
        if (lev := await self._leverage_reason(intent.symbol)) is not None:
            reasons.append(lev)
        if est > lim["per_order_krw"]:
            reasons.append(f"1회 주문 상한 초과: 예상 {est:,.0f}원 > {lim['per_order_krw']:,.0f}원")

        kr = is_kr(intent.symbol)
        today = self.today_orders(intent.symbol, exclude_order_id)
        spent = self.spent_today(intent.symbol, exclude_order_id)
        if spent + est > lim["daily_total_krw"]:
            reasons.append(f"일일 총액 상한 초과: 오늘 {spent:,.0f}원 + 이번 {est:,.0f}원 > {lim['daily_total_krw']:,.0f}원")
        buys = sum(1 for o in today if o["side"] == "BUY" and o["symbol"] == intent.symbol)
        if buys >= lim["per_symbol_daily_buys"]:
            reasons.append(f"오늘 이 종목 매수 횟수 한도({lim['per_symbol_daily_buys']:,.0f}회)에 닿음")

        holdings = await self.client.get("/api/v1/holdings", account=True)
        values = {i["symbol"]: Decimal(i["marketValue"]["amount"]) * (fx if i.get("currency") == "USD" else 1)
                  for i in holdings.get("items") or []}
        # 오늘 낸 같은 종목 매수(미체결일 수 있음)도 더한다. 이미 체결된 것은 보유에도 잡혀 이중으로 세지만 보수적인 쪽이다.
        pending = sum((Decimal(o["est_krw"] or 0) for o in today if o["side"] == "BUY" and o["symbol"] == intent.symbol), Decimal(0))
        held = values.get(intent.symbol, Decimal(0)) + pending
        if held + est > lim["per_symbol_holding_krw"]:
            reasons.append(f"종목 보유 상한 초과: 보유 {held:,.0f}원 + 이번 {est:,.0f}원 > {lim['per_symbol_holding_krw']:,.0f}원")

        # 토스 API 에는 원화 자동환전이 없다. 미장은 달러 잔고로만 산다.
        currency = "KRW" if kr else "USD"
        power = Decimal((await self.client.get("/api/v1/buying-power", {"currency": currency}, account=True))["cashBuyingPower"])
        rate = Decimal(1) if kr else fx
        fees = await self.client.get("/api/v1/commissions", account=True) or []
        fee = next((Decimal(f["commissionRate"]) for f in fees if f.get("marketCountry") == ("KR" if kr else "US")), Decimal(0))
        if est * (1 + fee) > power * rate:
            reasons.append(f"매수가능금액 부족: 필요 약 {est / rate:,.2f} {currency} > 가능 {power:,.2f} {currency}"
                           + ("" if kr else " (토스 앱에서 달러로 환전해 두어야 함)"))

        warnings = self._tag_warnings(intent.symbol, values, est, lim["per_tag_weight_pct"])
        return LimitCheck(not reasons, reasons, warnings, est)

    def today_orders(self, symbol: str, exclude_order_id: int | None = None) -> list[dict]:
        """symbol 과 같은 시장·같은 하루(trading_day)에 한도로 세는 주문. 이틀 전부터 읽어 거른다."""
        now = self.now()
        day, kr = trading_day(symbol, now), is_kr(symbol)
        return [o for o in self.store.orders_since(now - 2 * 86400, COUNTED_STATES)
                if o["id"] != exclude_order_id and (o["state"] != "submitting" or o["client_order_id"])
                and is_kr(o["symbol"]) == kr and trading_day(o["symbol"], o["created_at"]) == day]

    def spent_today(self, symbol: str, exclude_order_id: int | None = None) -> Decimal:
        return sum((Decimal(o["est_krw"] or 0) for o in self.today_orders(symbol, exclude_order_id) if o["side"] == "BUY"), Decimal(0))

    def _tag_warnings(self, symbol: str, values: dict[str, Decimal], est: Decimal, limit_pct: Decimal) -> list[str]:
        tags = self.store.tags_all()
        total = sum(values.values(), Decimal(0)) + est
        warnings = []
        for tag in tags.get(symbol, []):
            tagged = sum((v for s, v in values.items() if tag in tags.get(s, [])), Decimal(0)) + est
            pct = tagged / total * 100 if total else Decimal(0)
            if pct > limit_pct:
                warnings.append(f"'{tag}' 비중이 주문 뒤 {pct:.1f}% 로 기준 {limit_pct}% 를 넘음")
        return warnings

    async def request(self, intent: OrderIntent) -> dict:
        errors = validate(intent)
        if errors:
            return {"state": "invalid", "reasons": errors}
        result = await self.check(intent)
        if not result.ok:
            self.store.order_add(intent.source, intent.symbol, intent.side, intent.to_json(), str(result.est_krw), "blocked", "; ".join(result.reasons))
            return {"state": "blocked", "reasons": result.reasons}
        order_id = self.store.order_add(intent.source, intent.symbol, intent.side, intent.to_json(), str(result.est_krw), "awaiting_confirm")
        summary = describe(intent, result.est_krw)
        lines = [f"🧾 주문 확인 요청 #{order_id}", summary, *[f"⚠️ {w}" for w in result.warnings], "10분 안에 눌러 주세요."]
        await self.notifier.send("\n".join(lines), [("✅ 확인", f"ok:{order_id}"), ("❌ 취소", f"no:{order_id}")])
        return {"order_id": order_id, "state": "awaiting_confirm", "summary": summary, "warnings": result.warnings,
                "note": "사용자가 텔레그램에서 [확인]을 눌러야 주문이 나간다."}

    async def confirm(self, order_id: int, chat_id: int) -> str:
        if chat_id != self.allowed_chat_id:
            log.warning("허용되지 않은 chat 의 확인 시도: %s", chat_id)
            return "ignored"
        row = self.store.order_get(order_id)
        if row is None:
            return "not-found"
        if row["state"] != "awaiting_confirm":
            return "already-handled"
        if self.now() - row["created_at"] > CONFIRM_TTL_SECONDS:
            self.store.order_update(order_id, from_states=("awaiting_confirm",), state="expired")
            return "expired"
        # 확인 연타 대비: awaiting_confirm → submitting 전환에 성공한 쪽만 실행한다.
        if not self.store.order_update(order_id, from_states=("awaiting_confirm",), state="submitting"):
            return "already-handled"
        return (await self.execute(OrderIntent.from_json(json.loads(row["intent_json"])), order_id))["state"]

    async def cancel_request(self, order_id: int, chat_id: int) -> str:
        if chat_id != self.allowed_chat_id:
            return "ignored"
        changed = self.store.order_update(order_id, from_states=("awaiting_confirm",), state="cancelled")
        return "cancelled" if changed else "already-handled"

    async def submit_rule(self, intent: OrderIntent) -> dict:
        """가격 규칙 자동 주문: 확인 없이 바로 실행(한도 검사는 그대로)."""
        errors = validate(intent)
        if errors:
            await self.notifier.send(f"⛔ 자동 주문 형식 오류(규칙 #{intent.rule_id}): {'; '.join(errors)}")
            return {"state": "invalid", "reasons": errors}
        order_id = self.store.order_add(intent.source, intent.symbol, intent.side, intent.to_json(), "0", "submitting")
        return await self.execute(intent, order_id)

    async def submit_agent(self, intent: OrderIntent, guard: Callable[[], str | None]) -> dict:
        """AI 결정 주문: 확인 없이 실행. guard 는 주문 잠금 안에서 POST 직전에 다시 부른다(AI 꺼짐·IP 차단)."""
        errors = validate(intent)
        if errors:
            self.store.order_add(intent.source, intent.symbol, intent.side, intent.to_json(), "0", "blocked", "; ".join(errors))
            return {"state": "blocked", "reasons": errors}
        order_id = self.store.order_add(intent.source, intent.symbol, intent.side, intent.to_json(), "0", "submitting")
        return await self.execute(intent, order_id, guard)

    async def execute(self, intent: OrderIntent, order_id: int, guard: Callable[[], str | None] | None = None) -> dict:
        label = {"rule": "🤖 자동 주문", "ai": "🧠 AI 주문"}.get(intent.source, "주문")
        async with self._lock:
            try:
                result = await self.check(intent, exclude_order_id=order_id)
            except TossError as exc:
                result = LimitCheck(False, [f"한도 검사 중 토스 오류: {exc.code}"])
            except httpx.HTTPError as exc:
                result = LimitCheck(False, [f"한도 검사 중 통신 오류: {type(exc).__name__}"])
            if result.ok and guard is not None and (stop := guard()):
                result = LimitCheck(False, [stop], est_krw=result.est_krw)
            if not result.ok:
                # 검사가 금액 계산 전에 끝났으면(est 0) 요청 때 기록한 예상 금액을 덮지 않는다.
                estimate = {"est_krw": str(result.est_krw)} if result.est_krw > 0 else {}
                self.store.order_update(order_id, state="blocked", reason="; ".join(result.reasons), **estimate)
                await self.notifier.send(f"⛔ {label} 차단 #{order_id}\n" + "\n".join(result.reasons))
                return {"state": "blocked", "reasons": result.reasons}
            client_order_id = f"tt-{order_id}-{uuid.uuid4().hex[:8]}"
            self.store.order_update(order_id, client_order_id=client_order_id, est_krw=str(result.est_krw))
            summary = describe(intent, result.est_krw) + (f"\n이유: {intent.reason}" if intent.reason else "")
            try:
                placed = await self.client.post_order(order_body(intent, client_order_id))
            except UnknownOrderOutcome:
                self.store.order_update(order_id, state="unknown", reason="응답 없음")
                await self.notifier.send(f"⚠️ {label} 결과 확인 필요 #{order_id}\n{summary}\n응답이 없어 다시 보내지 않았습니다. 토스 앱 주문 내역을 확인해 주세요.")
                return {"state": "unknown"}
            except TossError as exc:
                state = "blocked" if isinstance(exc, IpBlocked) else "rejected"
                self.store.order_update(order_id, state=state, reason=exc.code)
                await self.notifier.send(f"⛔ {label} 거절 #{order_id} ({exc.code})\n{summary}\n{exc.message}")
                return {"state": state, "reasons": [exc.code]}
            self.store.order_update(order_id, state="submitted", toss_order_id=placed.get("orderId"))
            await self.notifier.send(f"✅ {label} 접수 #{order_id}\n{summary}")
            return {"state": "submitted", "toss_order_id": placed.get("orderId")}
