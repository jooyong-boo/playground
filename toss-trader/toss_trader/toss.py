"""토스증권 Open API 클라이언트. 토큰은 이 객체 하나만 발급·보관한다.

토스는 client 당 유효 토큰이 1개라 재발급하면 이전 토큰이 바로 끊긴다(명세 /oauth2/token).
그래서 발급은 lock 으로 한 번에 하나만, 그리고 TOSS_ALLOW_TOKEN_ISSUE=1 인 곳(집 맥)에서만 한다.
"""
import asyncio
import logging
import time
from typing import Any, Awaitable, Callable

import httpx

from .config import Settings

log = logging.getLogger(__name__)

REFRESH_MARGIN_SECONDS = 60
HTTP_TIMEOUT_SECONDS = 10.0
PUBLIC_IP_URL = "https://api.ipify.org"


class TossError(Exception):
    def __init__(self, code: str, message: str = "", status: int = 0):
        super().__init__(f"{code}: {message}")
        self.code = code
        self.message = message
        self.status = status


class IpBlocked(TossError):
    """허용 IP 목록에 없는 곳에서 호출함(403). WTS 설정 > Open API > 허용 IP 관리."""


class TokenIssueForbidden(Exception):
    """이 프로세스는 토큰 발급이 허용되지 않음(TOSS_ALLOW_TOKEN_ISSUE 미설정)."""


class UnknownOrderOutcome(Exception):
    """주문 요청이 나갔는지 알 수 없음(타임아웃·연결 끊김). 재시도하지 말고 주문 목록으로 대사한다."""


def _error_of(resp: httpx.Response) -> TossError:
    try:
        body = resp.json()
    except ValueError:
        body = {}
    err = body.get("error")
    if isinstance(err, str):
        # OAuth2 형식(/oauth2/token). 허용 IP 거부는 403 access_denied 로 온다(명세).
        cls = IpBlocked if resp.status_code == 403 and err == "access_denied" else TossError
        return cls(err, body.get("error_description", ""), resp.status_code)
    err = err or {}
    return TossError(err.get("code") or f"http-{resp.status_code}", err.get("message", ""), resp.status_code)


class TossClient:
    def __init__(
        self,
        settings: Settings,
        http: httpx.AsyncClient | None = None,
        now: Callable[[], float] = time.monotonic,
        sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
    ):
        self.settings = settings
        self._http = http or httpx.AsyncClient(base_url=settings.toss_base_url, timeout=HTTP_TIMEOUT_SECONDS)
        self._now = now
        self._sleep = sleep
        self._token: str | None = None
        self._expires_at = 0.0
        self._token_lock = asyncio.Lock()
        self._account_seq: str | None = None
        # 허용 IP 거부를 한 번 받으면 사람이 /resume 할 때까지 모든 호출(감시·주문)을 멈춘다.
        self.blocked = False

    def unblock(self) -> None:
        self.blocked = False

    async def _issue_token(self) -> None:
        if not self.settings.toss_allow_token_issue:
            raise TokenIssueForbidden("TOSS_ALLOW_TOKEN_ISSUE=1 인 상시 실행 맥에서만 토큰을 발급합니다")
        resp = await self._http.post(
            "/oauth2/token",
            data={
                "grant_type": "client_credentials",
                "client_id": self.settings.toss_client_id,
                "client_secret": self.settings.toss_client_secret,
            },
        )
        if resp.status_code != 200:
            raise _error_of(resp)
        body = resp.json()
        self._token = body["access_token"]
        self._expires_at = self._now() + int(body.get("expires_in", 0))

    async def _bearer(self, stale: str | None = None) -> str:
        async with self._token_lock:
            expired = self._now() >= self._expires_at - REFRESH_MARGIN_SECONDS
            # stale: 401 을 받은 토큰. 다른 요청이 이미 갈아 끼웠으면 다시 발급하지 않는다.
            if self._token is None or expired or (stale is not None and self._token == stale):
                await self._issue_token()
            return self._token  # type: ignore[return-value]

    async def _headers(self, token: str, account: bool) -> dict[str, str]:
        headers = {"Authorization": f"Bearer {token}"}
        if account:
            headers["X-Tossinvest-Account"] = await self._account()
        return headers

    async def _account(self) -> str:
        if self._account_seq is None:
            accounts = await self.get("/api/v1/accounts")
            self._account_seq = str(accounts[0]["accountSeq"])
        return self._account_seq

    async def _send(self, method: str, path: str, account: bool, **kw) -> httpx.Response:
        if self.blocked:
            raise IpBlocked("ip-blocked", "허용 IP 거부 뒤 멈춘 상태")
        try:
            return await self._send_once(method, path, account, **kw)
        except IpBlocked:
            self.blocked = True
            raise

    async def _send_once(self, method: str, path: str, account: bool, **kw) -> httpx.Response:
        token = await self._bearer()
        resp = await self._http.request(method, path, headers=await self._headers(token, account), **kw)
        if resp.status_code == 401:
            token = await self._bearer(stale=token)
            resp = await self._http.request(method, path, headers=await self._headers(token, account), **kw)
        return resp

    @staticmethod
    def _unwrap(resp: httpx.Response) -> Any:
        if resp.status_code >= 400:
            raise _error_of(resp)
        return resp.json().get("result")

    async def get(self, path: str, params: dict | None = None, account: bool = False) -> Any:
        resp = await self._send("GET", path, account, params=params)
        if resp.status_code == 429:
            await self._sleep(float(resp.headers.get("Retry-After", "1")))
            resp = await self._send("GET", path, account, params=params)
        return self._unwrap(resp)

    async def post(self, path: str, body: dict, account: bool = True) -> Any:
        """재시도 없는 POST(정정·취소 등)."""
        return self._unwrap(await self._send("POST", path, account, json=body))

    async def post_order(self, body: dict) -> dict:
        """재시도 없음. 접수됐는지 모르는 경우(끊김·타임아웃·5xx·깨진 응답)는 UnknownOrderOutcome."""
        try:
            resp = await self._send("POST", "/api/v1/orders", True, json=body)
        except httpx.TransportError as exc:
            raise UnknownOrderOutcome(type(exc).__name__) from exc
        if resp.status_code >= 500:
            raise UnknownOrderOutcome(f"http-{resp.status_code}")
        try:
            return self._unwrap(resp)
        except ValueError as exc:
            raise UnknownOrderOutcome("응답 본문을 읽지 못함") from exc

    async def public_ip(self) -> str:
        async with httpx.AsyncClient(timeout=HTTP_TIMEOUT_SECONDS) as http:
            return (await http.get(PUBLIC_IP_URL)).text.strip()
