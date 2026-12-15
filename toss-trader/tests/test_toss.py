import httpx
import pytest

from conftest import Clock, _no_sleep, settings
from toss_trader.toss import IpBlocked, TokenIssueForbidden, TossClient, TossError, UnknownOrderOutcome


async def test_token_reused_until_expiry(fake_toss, client, clock: Clock):
    """[task:toss-trader:T-01] 토큰은 한 번 발급해 재사용하고 만료 60초 전에만 다시 발급한다."""
    for _ in range(3):
        await client.get("/api/v1/prices", {"symbols": "005930"})
    assert fake_toss.token_calls == 1
    clock.t += 86400 - 61
    await client.get("/api/v1/prices", {"symbols": "005930"})
    assert fake_toss.token_calls == 1
    clock.t += 2
    await client.get("/api/v1/prices", {"symbols": "005930"})
    assert fake_toss.token_calls == 2
    assert fake_toss.calls[-1].headers["Authorization"] == "Bearer tok-2"


async def test_401_reissues_once(fake_toss, client):
    """[task:toss-trader:T-01] 401 응답이면 토큰을 다시 받아 한 번만 다시 부른다."""
    ok = {"result": [{"symbol": "005930", "lastPrice": "72000"}]}
    fake_toss.set("GET /api/v1/prices", [httpx.Response(401, json={"error": {"code": "unauthorized"}}), ok])
    result = await client.get("/api/v1/prices", {"symbols": "005930"})
    assert result == ok["result"]
    assert fake_toss.token_calls == 2


async def test_token_issue_forbidden_without_flag(fake_toss, clock):
    """[task:toss-trader:T-02] TOSS_ALLOW_TOKEN_ISSUE 없이는 실서버 토큰을 발급하지 않는다."""
    client = TossClient(settings(toss_allow_token_issue=False), now=clock, sleep=_no_sleep)
    with pytest.raises(TokenIssueForbidden):
        await client.get("/api/v1/prices", {"symbols": "005930"})
    assert fake_toss.token_calls == 0


async def test_ip_forbidden_raises_ip_blocked(fake_toss, client):
    """[task:toss-trader:T-03] 허용 IP 거부(403)는 IpBlocked 로 올라온다."""
    # 명세: 토큰 발급 403 은 OAuth2 형식 {"error": "access_denied", "error_description": "IP address not allowed"}
    fake_toss.set("POST /oauth2/token", httpx.Response(403, json={"error": "access_denied", "error_description": "IP address not allowed"}))
    with pytest.raises(IpBlocked):
        await client.get("/api/v1/prices", {"symbols": "005930"})
    # 차단은 사람이 풀 때까지 유지된다
    assert client.blocked is True
    # 일반 권한 부족 403 은 IP 문제가 아니다
    fake_toss.overrides.pop("POST /oauth2/token")
    client.unblock()
    fake_toss.set("GET /api/v1/stocks", httpx.Response(403, json={"error": {"code": "forbidden", "message": "권한 부족"}}))
    with pytest.raises(TossError) as info:
        await client.get("/api/v1/stocks", {"symbols": "005930"})
    assert not isinstance(info.value, IpBlocked)


async def test_get_retries_once_on_429(fake_toss, clock):
    """[task:toss-trader:T-04] GET 은 429 때 Retry-After 만큼 기다린 뒤 한 번만 재시도한다."""
    slept: list[float] = []

    async def sleep(s: float) -> None:
        slept.append(s)

    client = TossClient(settings(), now=clock, sleep=sleep)
    limited = httpx.Response(429, headers={"Retry-After": "2"}, json={"error": {"code": "rate-limit-exceeded"}})
    ok = {"result": [{"symbol": "005930"}]}
    fake_toss.set("GET /api/v1/prices", [limited, ok])
    assert await client.get("/api/v1/prices", {"symbols": "005930"}) == ok["result"]
    assert slept == [2.0]
    assert len(fake_toss.calls_to("GET /api/v1/prices")) == 2

    fake_toss.set("GET /api/v1/prices", [limited, limited, ok])
    with pytest.raises(TossError):
        await client.get("/api/v1/prices", {"symbols": "005930"})
    assert len(fake_toss.calls_to("GET /api/v1/prices")) == 4


async def test_order_post_never_retries(fake_toss, client):
    """[task:toss-trader:T-04] 주문 POST 는 429 든 타임아웃이든 재시도하지 않는다."""
    fake_toss.set("POST /api/v1/orders", httpx.Response(429, headers={"Retry-After": "0"}, json={"error": {"code": "rate-limit-exceeded"}}))
    with pytest.raises(TossError):
        await client.post_order({"symbol": "005930", "side": "BUY", "orderType": "MARKET", "quantity": "1"})
    assert len(fake_toss.calls_to("POST /api/v1/orders")) == 1

    fake_toss.set("POST /api/v1/orders", httpx.ReadTimeout("timeout"))
    with pytest.raises(UnknownOrderOutcome):
        await client.post_order({"symbol": "005930", "side": "BUY", "orderType": "MARKET", "quantity": "1"})
    assert len(fake_toss.calls_to("POST /api/v1/orders")) == 2


async def test_account_header_sent(fake_toss, client):
    """계좌 API 에는 accounts 첫 계좌의 accountSeq 가 X-Tossinvest-Account 로 붙는다."""
    await client.get("/api/v1/holdings", account=True)
    assert fake_toss.calls_to("GET /api/v1/holdings")[0].headers["X-Tossinvest-Account"] == "1"
