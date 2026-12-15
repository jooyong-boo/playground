"""MCP 커넥터 인증.

- ChatGPT 는 OAuth 또는 무인증만 받는다 → SDK 의 OAuth 서버(동적 등록 포함)를 단일 사용자 비밀번호 화면으로 구현한다.
- Claude Code 는 헤더를 직접 넣을 수 있어 고정 bearer 토큰(MCP_STATIC_TOKEN)도 받는다.
"""
import hmac
import html
import secrets
import time

from urllib.parse import urlparse

from mcp.server.auth.provider import (
    AccessToken,
    AuthorizationCode,
    AuthorizationParams,
    RegistrationError,
    RefreshToken,
    TokenError,
    construct_redirect_uri,
)
from mcp.shared.auth import OAuthClientInformationFull, OAuthToken
from starlette.requests import Request
from starlette.responses import HTMLResponse, RedirectResponse, Response

ACCESS_TTL_SECONDS = 30 * 24 * 3600
REFRESH_TTL_SECONDS = 90 * 24 * 3600
CODE_TTL_SECONDS = 300
PENDING_TTL_SECONDS = 600
MAX_LOGIN_FAILURES = 5
# 동적 등록은 누구나 할 수 있다. 남의 redirect 로 비밀번호 화면을 띄워 토큰을 가로채지 못하게 돌아갈 곳을 제한한다.
ALLOWED_REDIRECT_HOSTS = {"chatgpt.com", "claude.ai", "claude.com"}
LOCAL_HOSTS = {"localhost", "127.0.0.1"}
LOCKOUT_SECONDS = 900

LOGIN_PAGE = """<!doctype html><html lang="ko"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><title>toss-trader 로그인</title>
<body style="font-family:system-ui;max-width:22rem;margin:4rem auto;padding:0 1rem">
<h1 style="font-size:1.25rem">toss-trader 연결 승인</h1>
<p>승인하면 <strong style="font-size:1.2em">{host}</strong> 로 돌아가 내 토스증권 계좌 도구에 접근합니다.</p>
<p>내가 방금 연결을 시작한 앱이 아니면 승인하지 마세요.</p>{error}
<form method="post" action="/login">
<input type="hidden" name="pending" value="{pending}">
<label for="pw">비밀번호</label><br>
<input id="pw" name="password" type="password" autocomplete="current-password" required style="width:100%;padding:.5rem">
<button type="submit" style="margin-top:1rem;padding:.5rem 1rem">승인</button>
</form></body></html>"""


class SingleUserOAuthProvider:
    def __init__(self, store, password: str, static_token: str | None, issuer_url: str, now=time.time):
        self.store = store
        self.password = password
        self.static_token = static_token or None
        self.issuer_url = issuer_url.rstrip("/")
        self.now = now
        self._failures: list[float] = []

    # 클라이언트 등록
    async def get_client(self, client_id: str) -> OAuthClientInformationFull | None:
        data = self.store.oauth_get("client", client_id)
        return OAuthClientInformationFull.model_validate(data) if data else None

    async def register_client(self, client_info: OAuthClientInformationFull) -> None:
        for uri in client_info.redirect_uris or []:
            parsed = urlparse(str(uri))
            allowed = (parsed.scheme == "https" and parsed.hostname in ALLOWED_REDIRECT_HOSTS) or parsed.hostname in LOCAL_HOSTS
            if not allowed:
                raise RegistrationError("invalid_redirect_uri", f"허용하지 않는 redirect: {parsed.hostname}")
        self.store.oauth_put("client", client_info.client_id, client_info.model_dump(mode="json"))

    # 인가: 우리 로그인 화면으로 보낸다
    async def authorize(self, client: OAuthClientInformationFull, params: AuthorizationParams) -> str:
        pending = secrets.token_urlsafe(24)
        self.store.oauth_put("pending", pending, {"client_id": client.client_id, "params": params.model_dump(mode="json")},
                             self.now() + PENDING_TTL_SECONDS)
        return f"{self.issuer_url}/login?pending={pending}"

    def _locked(self) -> bool:
        cutoff = self.now() - LOCKOUT_SECONDS
        self._failures = [t for t in self._failures if t > cutoff]
        return len(self._failures) >= MAX_LOGIN_FAILURES

    def _page(self, pending: str, error: str = "", status: int = 200) -> HTMLResponse:
        data = self.store.oauth_get("pending", pending) or {}
        host = urlparse(str((data.get("params") or {}).get("redirect_uri", ""))).hostname or "알 수 없는 곳"
        message = f'<p style="color:#b00">{html.escape(error)}</p>' if error else ""
        return HTMLResponse(LOGIN_PAGE.format(host=html.escape(host), error=message, pending=html.escape(pending)), status_code=status)

    async def login(self, request: Request) -> Response:
        if request.method == "GET":
            return self._page(request.query_params.get("pending", ""))
        form = await request.form()
        pending, password = str(form.get("pending", "")), str(form.get("password", ""))
        if self._locked():
            return self._page(pending, "실패가 많아 15분 동안 잠겼습니다.", 429)
        data = self.store.oauth_get("pending", pending)
        if data is None:
            return HTMLResponse("로그인 요청이 없거나 만료됐습니다. 앱에서 다시 연결해 주세요.", status_code=400)
        if not self.password or not hmac.compare_digest(password.encode(), self.password.encode()):
            self._failures.append(self.now())
            return self._page(pending, "비밀번호가 틀렸습니다.", 401)
        self.store.oauth_delete("pending", pending)
        params = AuthorizationParams.model_validate(data["params"])
        code = AuthorizationCode(
            code=secrets.token_urlsafe(32), scopes=params.scopes or [], expires_at=self.now() + CODE_TTL_SECONDS,
            client_id=data["client_id"], code_challenge=params.code_challenge, redirect_uri=params.redirect_uri,
            redirect_uri_provided_explicitly=params.redirect_uri_provided_explicitly, resource=params.resource, subject="owner",
        )
        self.store.oauth_put("code", code.code, code.model_dump(mode="json"), code.expires_at)
        return RedirectResponse(construct_redirect_uri(str(params.redirect_uri), code=code.code, state=params.state), status_code=302)

    # 토큰
    async def load_authorization_code(self, client: OAuthClientInformationFull, authorization_code: str) -> AuthorizationCode | None:
        data = self.store.oauth_get("code", authorization_code)
        code = AuthorizationCode.model_validate(data) if data else None
        return code if code and code.client_id == client.client_id else None

    def _issue(self, client_id: str, scopes: list[str], resource: str | None) -> OAuthToken:
        now = int(self.now())
        access = AccessToken(token=secrets.token_urlsafe(32), client_id=client_id, scopes=scopes,
                             expires_at=now + ACCESS_TTL_SECONDS, resource=resource, subject="owner")
        refresh = RefreshToken(token=secrets.token_urlsafe(32), client_id=client_id, scopes=scopes,
                               expires_at=now + REFRESH_TTL_SECONDS, resource=resource, subject="owner")
        self.store.oauth_put("access", access.token, access.model_dump(mode="json"), access.expires_at)
        self.store.oauth_put("refresh", refresh.token, refresh.model_dump(mode="json"), refresh.expires_at)
        return OAuthToken(access_token=access.token, token_type="Bearer", expires_in=ACCESS_TTL_SECONDS,
                          refresh_token=refresh.token, scope=" ".join(scopes) or None)

    async def exchange_authorization_code(self, client: OAuthClientInformationFull, authorization_code: AuthorizationCode) -> OAuthToken:
        if self.store.oauth_get("code", authorization_code.code) is None:
            raise TokenError("invalid_grant", "authorization code 가 이미 쓰였거나 만료됐다")
        self.store.oauth_delete("code", authorization_code.code)
        return self._issue(client.client_id, authorization_code.scopes, authorization_code.resource)

    async def load_refresh_token(self, client: OAuthClientInformationFull, refresh_token: str) -> RefreshToken | None:
        data = self.store.oauth_get("refresh", refresh_token)
        token = RefreshToken.model_validate(data) if data else None
        return token if token and token.client_id == client.client_id else None

    async def exchange_refresh_token(self, client: OAuthClientInformationFull, refresh_token: RefreshToken, scopes: list[str]) -> OAuthToken:
        self.store.oauth_delete("refresh", refresh_token.token)
        return self._issue(client.client_id, scopes or refresh_token.scopes, refresh_token.resource)

    async def load_access_token(self, token: str) -> AccessToken | None:
        if self.static_token and hmac.compare_digest(token.encode(), self.static_token.encode()):
            return AccessToken(token=token, client_id="static", scopes=[], subject="owner")
        data = self.store.oauth_get("access", token)
        return AccessToken.model_validate(data) if data else None

    async def revoke_token(self, token: AccessToken | RefreshToken) -> None:
        self.store.oauth_delete("access", token.token)
        self.store.oauth_delete("refresh", token.token)
