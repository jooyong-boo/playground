"""가격 감시 루프: 알림 조건(그리고 5단계의 가격 규칙)을 판정한다."""
import asyncio
import logging
from datetime import datetime, timedelta, timezone
from decimal import Decimal, InvalidOperation

from .analysis import is_kr
from .toss import IpBlocked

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

    @property
    def paused(self) -> bool:
        return self.client.blocked

    async def tick(self) -> None:
        if self.paused:
            return
        try:
            await self._tick()
        except IpBlocked:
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
        """5단계에서 채운다."""

    async def run(self) -> None:
        while True:
            try:
                await self.tick()
            except Exception:  # noqa: BLE001 - 감시 루프는 한 주기 실패로 멈추지 않는다
                log.exception("감시 주기 실패")
            await asyncio.sleep(self.poll_seconds)
