"""앱 조립: MCP(streamable HTTP + OAuth) · 텔레그램 봇 · 감시 루프를 이벤트 루프 하나에서 돌린다."""
import asyncio
import contextlib
import logging

from mcp.server.auth.settings import AuthSettings, ClientRegistrationOptions, RevocationOptions
from mcp.server.transport_security import TransportSecuritySettings
from starlette.applications import Starlette

from .auth import SingleUserOAuthProvider
from .config import Settings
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
    app = server.streamable_http_app(transport_security=TransportSecuritySettings(
        allowed_hosts=[settings.public_host, "127.0.0.1", "127.0.0.1:*", "localhost", "localhost:*"],
        allowed_origins=[issuer, *CONNECTOR_ORIGINS],
    ))
    if background:
        watcher = Watcher(client, store, notifier, orders=orders, poll_seconds=settings.poll_seconds)
        _attach_background(app, bot, watcher, orders, store, client, settings)
    return app


def _attach_background(app: Starlette, bot, watcher: Watcher, orders, store, client, settings: Settings) -> None:
    from .telegram_bot import register_handlers

    inner = app.router.lifespan_context

    @contextlib.asynccontextmanager
    async def lifespan(a):
        async with inner(a):
            register_handlers(bot, orders, store, client, settings.telegram_chat_id)
            await bot.initialize()
            await bot.start()
            await bot.updater.start_polling(drop_pending_updates=True)
            task = asyncio.create_task(watcher.run())
            log.info("toss-trader 시작: https://%s/mcp", settings.public_host)
            try:
                yield
            finally:
                task.cancel()
                with contextlib.suppress(asyncio.CancelledError):
                    await task
                await bot.updater.stop()
                await bot.stop()
                await bot.shutdown()

    app.router.lifespan_context = lifespan
