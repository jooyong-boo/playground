"""가짜 토스 서버. 공식 명세(openapi.json v1.2.32)의 응답 예시를 기본값으로 쓴다."""
import copy
import json
import re
from pathlib import Path

import httpx
import pytest
import respx

from toss_trader.config import Settings
from toss_trader.store import Store
from toss_trader.toss import TossClient

BASE = "https://toss.test"
EXAMPLES = json.loads((Path(__file__).parent / "fixtures" / "toss_examples.json").read_text())
# 명세 예시는 다음 페이지가 있다고 하지만 가짜 서버는 같은 페이지만 돌려주므로 기본은 한 페이지로 둔다.
EXAMPLES["GET /api/v1/transactions"]["result"].update(hasNext=False, nextCursor=None)


def _template_key(method: str, path: str) -> str | None:
    """실제 경로를 명세의 템플릿 키로 바꾼다. /api/v1/stocks/005930/short-selling → /api/v1/stocks/{symbol}/short-selling"""
    for key in EXAMPLES:
        m, tpl = key.split(" ", 1)
        if m != method:
            continue
        pattern = "^" + re.sub(r"\{[^/]+\}", "[^/]+", tpl) + "$"
        if re.match(pattern, path):
            return key
    return None


class FakeToss:
    def __init__(self):
        self.overrides: dict[str, object] = {}
        self.calls: list[httpx.Request] = []
        self.token_calls = 0
        self.token_seq = 0

    def set(self, key: str, response) -> None:
        """key 예: 'GET /api/v1/holdings'. response 는 JSON 본문, httpx.Response, 예외, 또는 그것들의 리스트(차례대로)."""
        self.overrides[key] = response

    def calls_to(self, key: str) -> list[httpx.Request]:
        method, path = key.split(" ", 1)
        return [c for c in self.calls if c.method == method and c.url.path == path]

    def handle(self, request: httpx.Request) -> httpx.Response:
        self.calls.append(request)
        method, path = request.method, request.url.path
        key = f"{method} {path}"
        tpl = _template_key(method, path)
        if path == "/oauth2/token":
            self.token_calls += 1
        response = self.overrides.get(key, self.overrides.get(tpl))
        if isinstance(response, list):
            response = response.pop(0) if len(response) > 1 else response[0]
        if isinstance(response, Exception):
            raise response
        if isinstance(response, httpx.Response):
            return response
        if response is None:
            if path == "/oauth2/token":
                self.token_seq += 1
                return httpx.Response(200, json={"access_token": f"tok-{self.token_seq}", "token_type": "Bearer", "expires_in": 86400})
            if tpl is None or EXAMPLES[tpl] is None:
                return httpx.Response(200, json={"result": None})
            response = copy.deepcopy(EXAMPLES[tpl])
        return httpx.Response(200, json=response)


def settings(**kw) -> Settings:
    base = dict(toss_client_id="cid", toss_client_secret="secret", toss_base_url=BASE, toss_allow_token_issue=True, telegram_chat_id=777)
    return Settings(**{**base, **kw})


class Clock:
    def __init__(self, t: float = 1_000_000.0):
        self.t = t

    def __call__(self) -> float:
        return self.t


@pytest.fixture
def fake_toss():
    fake = FakeToss()
    with respx.mock(assert_all_called=False) as router:
        router.route(host="toss.test").mock(side_effect=fake.handle)
        router.get("https://api.ipify.org").mock(return_value=httpx.Response(200, text="203.0.113.7"))
        yield fake


@pytest.fixture
def clock():
    return Clock()


async def _no_sleep(_seconds: float) -> None:
    return None


@pytest.fixture
def client(fake_toss, clock):
    return TossClient(settings(), now=clock, sleep=_no_sleep)


@pytest.fixture
def store():
    return Store(":memory:")


async def call_tool(server, name: str, args: dict | None = None) -> dict:
    result = await server.call_tool(name, args or {})
    assert not result.is_error, result.content
    return json.loads(result.content[0].text)


def result_of(key: str):
    return copy.deepcopy(EXAMPLES[key]["result"])


class FakeNotifier:
    def __init__(self):
        self.sent: list[tuple[str, list[tuple[str, str]] | None]] = []

    async def send(self, text: str, buttons=None) -> None:
        self.sent.append((text, buttons))

    @property
    def texts(self) -> list[str]:
        return [t for t, _ in self.sent]


@pytest.fixture
def notifier():
    return FakeNotifier()


GENEROUS_LIMITS = {
    "per_order_krw": "100000000", "daily_total_krw": "100000000", "per_symbol_holding_krw": "100000000",
    "per_symbol_daily_buys": "100", "per_tag_weight_pct": "100",
}


def set_limits(store, **overrides) -> None:
    for name, value in {**GENEROUS_LIMITS, **{k: str(v) for k, v in overrides.items()}}.items():
        store.limit_set(name, value)


def stock_info(symbol: str, leverage=None, currency: str | None = None) -> dict:
    cur = currency or ("KRW" if symbol[0].isdigit() else "USD")
    return {"symbol": symbol, "name": symbol, "market": "NASDAQ", "currency": cur, "leverageFactor": leverage}


@pytest.fixture
def wall():
    import time
    return Clock(time.time())


@pytest.fixture
def orders(client, store, notifier, wall):
    from toss_trader.orders import OrderService
    return OrderService(client, store, notifier, allowed_chat_id=777, now=wall)
