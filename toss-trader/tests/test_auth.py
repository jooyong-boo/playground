import base64
import hashlib
from urllib.parse import parse_qs, urlparse

import pytest
from starlette.testclient import TestClient

from conftest import FakeNotifier, settings
from toss_trader.app import build_app
from toss_trader.store import Store
from toss_trader.toss import TossClient

PUBLIC_HOST = "toss-mac.tail1234.ts.net"
STATIC = "static-token-for-claude-code"
PASSWORD = "correct horse battery staple"
REDIRECT = "https://chatgpt.com/connector_platform_oauth_redirect"
INIT = {"jsonrpc": "2.0", "id": 1, "method": "initialize",
        "params": {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "t", "version": "1"}}}
MCP_HEADERS = {"Accept": "application/json, text/event-stream", "Content-Type": "application/json"}


@pytest.fixture
def http(fake_toss):
    cfg = settings(public_host=PUBLIC_HOST, mcp_static_token=STATIC, mcp_login_password=PASSWORD)
    app = build_app(cfg, client=TossClient(cfg), store=Store(":memory:"), notifier=FakeNotifier(), background=False)
    with TestClient(app, base_url=f"https://{PUBLIC_HOST}") as c:
        yield c


def _mcp(http, token: str | None = None, host: str = PUBLIC_HOST):
    headers = {**MCP_HEADERS, "Host": host}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    return http.post("/mcp", json=INIT, headers=headers)


def _pkce() -> tuple[str, str]:
    verifier = "v" * 64
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()
    return verifier, challenge


def _start_authorize(http) -> tuple[str, str, str]:
    client_id = http.post("/register", json={
        "redirect_uris": [REDIRECT], "token_endpoint_auth_method": "none",
        "grant_types": ["authorization_code", "refresh_token"], "response_types": ["code"], "client_name": "chatgpt",
    }).json()["client_id"]
    verifier, challenge = _pkce()
    resp = http.get("/authorize", params={
        "response_type": "code", "client_id": client_id, "redirect_uri": REDIRECT,
        "code_challenge": challenge, "code_challenge_method": "S256", "state": "xyz",
    }, follow_redirects=False)
    assert resp.status_code == 302
    login_url = resp.headers["location"]
    assert urlparse(login_url).path == "/login"
    return client_id, verifier, parse_qs(urlparse(login_url).query)["pending"][0]


def test_mcp_requires_auth(http):
    """[task:toss-trader:T-21] MCP 엔드포인트는 인증 없거나 틀린 토큰이면 401, 고정 토큰이면 통과한다."""
    assert _mcp(http).status_code == 401
    assert _mcp(http, "wrong-token").status_code == 401
    assert _mcp(http, STATIC).status_code == 200


def test_oauth_flow_with_password(http):
    """[task:toss-trader:T-21] OAuth(동적 등록 → 로그인 → 토큰 교환)로 받은 토큰이면 MCP 를 쓸 수 있다."""
    client_id, verifier, pending = _start_authorize(http)
    resp = http.post("/login", data={"pending": pending, "password": PASSWORD}, follow_redirects=False)
    assert resp.status_code == 302
    redirect = urlparse(resp.headers["location"])
    query = parse_qs(redirect.query)
    assert f"{redirect.scheme}://{redirect.netloc}{redirect.path}" == REDIRECT and query["state"] == ["xyz"]
    token = http.post("/token", data={
        "grant_type": "authorization_code", "code": query["code"][0], "redirect_uri": REDIRECT,
        "client_id": client_id, "code_verifier": verifier,
    }).json()["access_token"]
    assert _mcp(http, token).status_code == 200


def test_login_requires_password(http):
    """[task:toss-trader:T-22] 비밀번호가 틀리면 코드를 발급하지 않고, 연속 실패가 쌓이면 맞는 비밀번호도 잠시 막는다."""
    _, _, pending = _start_authorize(http)
    wrong = http.post("/login", data={"pending": pending, "password": "nope"}, follow_redirects=False)
    assert wrong.status_code == 401 and "location" not in wrong.headers
    for _ in range(4):
        http.post("/login", data={"pending": pending, "password": "nope"}, follow_redirects=False)
    locked = http.post("/login", data={"pending": pending, "password": PASSWORD}, follow_redirects=False)
    assert locked.status_code == 429 and "location" not in locked.headers


def test_login_rejects_unknown_pending(http):
    """[task:toss-trader:T-22] 모르는 로그인 요청 번호로는 비밀번호가 맞아도 코드를 받을 수 없다."""
    resp = http.post("/login", data={"pending": "forged", "password": PASSWORD}, follow_redirects=False)
    assert resp.status_code == 400 and "location" not in resp.headers


def test_public_host_allowed(http):
    """[task:toss-trader:T-23] 공개 호스트 Host 헤더는 DNS rebinding 보호에 막히지 않고, 모르는 호스트는 막힌다."""
    assert _mcp(http, STATIC, host=PUBLIC_HOST).status_code == 200
    assert _mcp(http, STATIC, host="evil.example").status_code == 421


def test_register_rejects_foreign_redirect(http):
    """[task:toss-trader:T-22] ChatGPT·Claude·localhost 가 아닌 redirect 로는 등록할 수 없다(비밀번호를 가로채 토큰을 받는 피싱 방지)."""
    resp = http.post("/register", json={
        "redirect_uris": ["https://evil.example/cb"], "token_endpoint_auth_method": "none",
        "grant_types": ["authorization_code"], "response_types": ["code"],
    })
    assert resp.status_code == 400
    ok = http.post("/register", json={
        "redirect_uris": ["http://localhost:33418/callback"], "token_endpoint_auth_method": "none",
        "grant_types": ["authorization_code"], "response_types": ["code"],
    })
    assert ok.status_code == 201


def test_login_page_shows_redirect_host(http):
    """[task:toss-trader:T-22] 로그인 화면에 승인 뒤 돌아갈 곳(redirect 호스트)을 보여 준다."""
    _, _, pending = _start_authorize(http)
    assert "chatgpt.com" in http.get("/login", params={"pending": pending}).text
