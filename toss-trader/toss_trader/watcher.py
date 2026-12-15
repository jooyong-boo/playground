"""가격 감시 루프: 알림 조건(그리고 5단계의 가격 규칙)을 판정한다."""
import asyncio
import logging
from datetime import datetime, timedelta, timezone

import httpx
from decimal import ROUND_DOWN, Decimal, InvalidOperation

from .analysis import is_kr, trading_day, usd_krw
from .orders import OrderIntent
from .toss import IpBlocked, TossError

log = logging.getLogger(__name__)

KST = timezone(timedelta(hours=9))
PRICES_BATCH = 200
US_SESSIONS = ("dayMarket", "preMarket", "regularMarket", "afterMarket")


def _within(session: dict | None, now: datetime) -> bool:
    if not session:
        return False
    return datetime.fromisoformat(session["startTime"]) <= now < datetime.fromisoformat(session["endTime"])


def market_open(market: str, calendars: dict, now: datetime) -> bool:
    """국내는 KRX 정규장만, 미국은 거래 가능한 어느 세션이든. 미국 정규장은 KST 자정을 넘으므로 전 영업일도 본다."""
    cal = calendars.get(market) or {}
    if market == "KR":
        today = cal.get("today") or {}
        return _within((today.get("integrated") or {}).get("regularMarket"), now)
    days = [cal.get("previousBusinessDay") or {}, cal.get("today") or {}]
    return any(_within(day.get(s), now) for day in days for s in US_SESSIONS)


def hit(op: str, price: Decimal, target: Decimal) -> bool:
    return price <= target if op == "<=" else price >= target


def market_of(symbol: str) -> str:
    return "KR" if is_kr(symbol) else "US"


class Watcher:
    def __init__(self, client, store, notifier, orders=None, poll_seconds: int = 30, now=lambda: datetime.now(KST)):
        self.client = client
        self.store = store
        self.notifier = notifier
        self.orders = orders
        self.poll_seconds = poll_seconds
        self.now = now
        self._block_notified = False

    @property
    def paused(self) -> bool:
        return self.client.blocked

    async def tick(self) -> None:
        # 차단은 MCP 도구·주문 경로에서 먼저 일어날 수도 있다. 누가 먼저 받았든 여기서 한 번 알린다.
        if not self.paused:
            self._block_notified = False
            try:
                await self._tick()
            except IpBlocked:
                pass
        if self.paused and not self._block_notified:
            self._block_notified = True
            await self._notify_blocked()

    async def _notify_blocked(self) -> None:
        try:
            ip = await self.client.public_ip()
        except Exception:  # noqa: BLE001 - IP 조회 실패해도 차단 알림은 보낸다
            ip = "알 수 없음"
        await self.notifier.send(
            f"⛔ 토스가 이 맥의 IP 를 거부했습니다. 감시·주문을 멈췄습니다.\n현재 공인 IP: {ip}\n"
            "토스증권 WTS 설정 > Open API > 허용 IP 관리에 등록한 뒤 /resume 을 보내 주세요."
        )

    async def _prices(self, symbols: list[str]) -> dict[str, Decimal]:
        out: dict[str, Decimal] = {}
        for i in range(0, len(symbols), PRICES_BATCH):
            chunk = symbols[i:i + PRICES_BATCH]
            for row in await self.client.get("/api/v1/prices", {"symbols": ",".join(chunk)}) or []:
                try:
                    out[row["symbol"]] = Decimal(str(row["lastPrice"]))
                except (KeyError, InvalidOperation):
                    log.warning("가격 형식 이상: %s", row)
        return out

    async def _tick(self) -> None:
        alerts = self.store.alert_list(active_only=True)
        rules = self.store.rule_list("active")
        symbols = sorted({a["symbol"] for a in alerts} | {r["symbol"] for r in rules})
        if not symbols:
            return
        calendars = {"KR": await self.client.get("/api/v1/market-calendar/KR"),
                     "US": await self.client.get("/api/v1/market-calendar/US")}
        prices = await self._prices(symbols)
        now = self.now()
        is_open = {m: market_open(m, calendars, now) for m in ("KR", "US")}
        for alert in alerts:
            price = prices.get(alert["symbol"])
            if price is None or not is_open[market_of(alert["symbol"])]:
                continue
            if hit(alert["op"], price, Decimal(alert["price"])):
                self.store.alert_deactivate(alert["id"])
                await self.notifier.send(f"🔔 {alert['symbol']} 현재가 {price} (조건 {alert['op']} {alert['price']})")
        await self._evaluate_rules(rules, prices, is_open, now)

    async def _evaluate_rules(self, rules: list[dict], prices: dict, is_open: dict, now: datetime) -> None:
        if self.orders is None:
            return
        for rule in rules:
            price = prices.get(rule["symbol"])
            if price is None or not is_open[market_of(rule["symbol"])] or not hit(rule["op"], price, Decimal(rule["price"])):
                continue
            # 주문 전에 발동 기록부터 남긴다: 응답이 없거나 재시작해도 다시 발동하지 않게.
            claimed = (self.store.rule_mark_fired_today(rule["id"], trading_day(rule["symbol"], now.timestamp())) if rule["repeat"]
                       else self.store.rule_set_state(rule["id"], "fired", from_states=("active",)))
            if not claimed:
                continue
            try:
                intent = await self._rule_intent(rule, price)
                if intent is not None:
                    await self.orders.submit_rule(intent)
            except IpBlocked:
                raise
            except TossError as exc:
                await self.notifier.send(f"⛔ 자동 주문 실패(규칙 #{rule['id']}): {exc.code} {exc.message}")
            except httpx.HTTPError as exc:
                await self.notifier.send(f"⛔ 자동 주문 실패(규칙 #{rule['id']}): 통신 오류 {type(exc).__name__}")

    async def _rule_intent(self, rule: dict, price: Decimal) -> OrderIntent | None:
        """국내는 현재가 지정가, 미국은 시장가. 금액 규칙은 현재가로 주 수를 내림 계산한다.
        ponytail: 미국 금액 규칙도 정수 주만 산다. 1주보다 작은 금액은 건너뛴다(소수점 매수는 정규장 금액 주문만 가능)."""
        kr = is_kr(rule["symbol"])
        if rule["quantity"]:
            quantity = Decimal(rule["quantity"])
        else:
            unit_krw = price if kr else price * await usd_krw(self.client)
            quantity = (Decimal(rule["amount_krw"]) / unit_krw).to_integral_value(rounding=ROUND_DOWN)
        if quantity < 1:
            await self.notifier.send(f"⏭ 규칙 #{rule['id']} 금액이 1주 가격({price})보다 작아 주문하지 않았습니다.")
            return None
        return OrderIntent(symbol=rule["symbol"], side=rule["side"], order_type="LIMIT" if kr else "MARKET",
                           quantity=quantity, price=price if kr else None, source="rule", rule_id=rule["id"])

    async def run(self) -> None:
        while True:
            try:
                await self.tick()
            except Exception:  # noqa: BLE001 - 감시 루프는 한 주기 실패로 멈추지 않는다
                log.exception("감시 주기 실패")
            await asyncio.sleep(self.poll_seconds)
