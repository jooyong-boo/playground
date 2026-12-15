"""환경변수(.env) 설정. 시크릿은 여기서만 읽고 로그·응답에 넣지 않는다."""
import os
from dataclasses import dataclass
from pathlib import Path

PORT = 8765


@dataclass(frozen=True)
class Settings:
    toss_client_id: str = ""
    toss_client_secret: str = ""
    toss_base_url: str = "https://openapi.tossinvest.com"
    toss_allow_token_issue: bool = False
    telegram_bot_token: str = ""
    telegram_chat_id: int = 0
    mcp_static_token: str = ""
    mcp_login_password: str = ""
    agent_mcp_token: str = ""
    public_host: str = ""
    db_path: str = "data/toss.db"
    poll_seconds: int = 30


def _read_dotenv(path: Path) -> dict[str, str]:
    if not path.exists():
        return {}
    pairs = (line.split("=", 1) for line in path.read_text().splitlines() if "=" in line and not line.lstrip().startswith("#"))
    return {k.strip(): v.strip().strip('"') for k, v in pairs}


def load(dotenv: Path = Path(".env")) -> Settings:
    env = {**_read_dotenv(dotenv), **os.environ}
    get = env.get
    return Settings(
        toss_client_id=get("TOSS_CLIENT_ID", ""),
        toss_client_secret=get("TOSS_CLIENT_SECRET", ""),
        toss_base_url=get("TOSS_BASE_URL", Settings.toss_base_url),
        toss_allow_token_issue=get("TOSS_ALLOW_TOKEN_ISSUE") == "1",
        telegram_bot_token=get("TELEGRAM_BOT_TOKEN", ""),
        telegram_chat_id=int(get("TELEGRAM_CHAT_ID", "0") or 0),
        mcp_static_token=get("MCP_STATIC_TOKEN", ""),
        mcp_login_password=get("MCP_LOGIN_PASSWORD", ""),
        agent_mcp_token=get("AGENT_MCP_TOKEN", ""),
        public_host=get("PUBLIC_HOST", ""),
        db_path=get("DB_PATH", Settings.db_path),
        poll_seconds=int(get("POLL_SECONDS", "30")),
    )


REQUIRED = {
    "TOSS_CLIENT_ID": "toss_client_id", "TOSS_CLIENT_SECRET": "toss_client_secret",
    "TELEGRAM_BOT_TOKEN": "telegram_bot_token", "TELEGRAM_CHAT_ID": "telegram_chat_id",
    "MCP_LOGIN_PASSWORD": "mcp_login_password", "PUBLIC_HOST": "public_host",
}


def missing(settings: Settings) -> list[str]:
    return [env for env, attr in REQUIRED.items() if not getattr(settings, attr)]
