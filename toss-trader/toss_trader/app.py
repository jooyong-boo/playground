"""앱 조립: MCP(streamable HTTP + OAuth) · 텔레그램 봇 · 감시 루프를 이벤트 루프 하나에서 돌린다."""
import asyncio
import contextlib
import hmac
import logging

from mcp.server.auth.settings import AuthSettings, ClientRegistrationOptions, RevocationOptions
from mcp.server.transport_security import TransportSecuritySettings
from starlette.applications import Starlette
from starlette.responses import JSONResponse
from starlette.routing import Route

from .auth import SingleUserOAuthProvider
from .config import PORT, Settings
from .mcp_tools import build_server
from .orders import OrderService
from .store import Store
from .toss import TossClient
from .watcher import Watcher

log = logging.getLogger(__name__)

CONNECTOR_ORIGINS = ["https://chatgpt.com", "https://claude.ai"]


def build_app(settings: Settings, client=None, store=None, notifier=None, background: bool = True) -> Starlette:
    if not settings.public_host:
        raise ValueError("PUBLIC_HOST 가 필요하다(Tailscale Funnel 주소 등)")
    client = client or TossClient(settings)
    store = store or Store(settings.db_path)
    bot = None
    if notifier is None:
        from telegram.ext import Application

        from .telegram_bot import TelegramNotifier

        bot = Application.builder().token(settings.telegram_bot_token).build()
        notifier = TelegramNotifier(bot.bot, settings.telegram_chat_id)
    orders = OrderService(client, store, notifier, allowed_chat_id=settings.telegram_chat_id)
    issuer = f"https://{settings.public_host}"
    provider = SingleUserOAuthProvider(store, settings.mcp_login_password, settings.mcp_static_token, issuer)
    server = build_server(
        client, store, orders=orders,
        auth_server_provider=provider,
        auth=AuthSettings(
            issuer_url=issuer, resource_server_url=f"{issuer}/mcp",
            client_registration_options=ClientRegistrationOptions(enabled=True),
            revocation_options=RevocationOptions(enabled=True),
        ),
    )
    server.custom_route("/login", methods=["GET", "POST"])(provider.login)
    security = TransportSecuritySettings(
        allowed_hosts=[settings.public_host, "127.0.0.1", "127.0.0.1:*", "localhost", "localhost:*"],
        allowed_origins=[issuer, *CONNECTOR_ORIGINS],
    )
    app = server.streamable_http_app(transport_security=security)
    if settings.agent_mcp_token:
        _mount_agent_mcp(app, build_server(client, store, readonly=True), settings, security)
    if background:
        watcher = Watcher(client, store, notifier, orders=orders, poll_seconds=settings.poll_seconds)
        agent = None
        if settings.agent_mcp_token:
            from .agent import Agent
            from .codex_runner import CodexRunner

            agent = Agent(client, store, orders, notifier,
                          runner=CodexRunner(f"http://127.0.0.1:{PORT}/agent-mcp", settings.agent_mcp_token))
        _attach_background(app, bot, watcher, orders, store, client, settings, agent)
    return app


class _AgentBearer:
    """/agent-mcp 전용 고정 토큰 검사. 기존 /mcp 의 OAuth·고정 토큰과 서로 섞이지 않는다."""

    def __init__(self, inner, token: str):
        self.inner = inner
        self.expected = f"Bearer {token}".encode()

    async def __call__(self, scope, receive, send) -> None:
        given = dict(scope.get("headers") or []).get(b"authorization", b"")
        if not hmac.compare_digest(given, self.expected):
            await JSONResponse({"error": "unauthorized"}, status_code=401)(scope, receive, send)
            return
        await self.inner(scope, receive, send)


def _mount_agent_mcp(app: Starlette, agent_server, settings: Settings, security) -> None:
    """Codex 판단용 읽기 전용 MCP 를 같은 앱의 /agent-mcp 에 단다(세션 관리자는 앱 lifespan 에서 같이 돈다)."""
    if settings.agent_mcp_token == settings.mcp_static_token:
        raise ValueError("AGENT_MCP_TOKEN 은 MCP_STATIC_TOKEN 과 달라야 한다")
    agent_app = agent_server.streamable_http_app(streamable_http_path="/agent-mcp", transport_security=security)
    endpoint = next(r.endpoint for r in agent_app.routes if getattr(r, "path", None) == "/agent-mcp")
    app.router.routes.insert(0, Route("/agent-mcp", endpoint=_AgentBearer(endpoint, settings.agent_mcp_token)))
    inner = app.router.lifespan_context

    @contextlib.asynccontextmanager
    async def lifespan(a):
        async with inner(a), agent_server.session_manager.run():
            yield

    app.router.lifespan_context = lifespan


def _attach_background(app: Starlette, bot, watcher: Watcher, orders, store, client, settings: Settings, agent=None) -> None:
    from .telegram_bot import register_handlers

    inner = app.router.lifespan_context

    @contextlib.asynccontextmanager
    async def lifespan(a):
        async with inner(a):
            register_handlers(bot, orders, store, client, settings.telegram_chat_id)
            await bot.initialize()
            await bot.start()
            await bot.updater.start_polling(drop_pending_updates=True)
            tasks = [asyncio.create_task(watcher.run())]
            if agent is not None:
                tasks.append(asyncio.create_task(agent.run()))
            else:
                log.info("AGENT_MCP_TOKEN 이 없어 AI 매매 에이전트는 끔")
            log.info("toss-trader 시작: https://%s/mcp", settings.public_host)
            try:
                yield
            finally:
                for task in tasks:
                    task.cancel()
                    with contextlib.suppress(asyncio.CancelledError):
                        await task
                await bot.updater.stop()
                await bot.stop()
                await bot.shutdown()

    app.router.lifespan_context = lifespan
