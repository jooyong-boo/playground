"""Codex CLI(구독) 실행과 결정 해석.

Codex 는 판단만 한다. 조회는 읽기 전용 /agent-mcp 로만 하고, 결과는 정해진 JSON 으로 돌려준다.
사용자 설정·다른 MCP·서버 비밀값을 물려받지 않게 빈 폴더·최소 환경변수로 띄운다.
"""
import asyncio
import json
import os
import re
import shutil
import tempfile
from dataclasses import dataclass
from decimal import Decimal, InvalidOperation
from pathlib import Path

SCHEMA_PATH = Path(__file__).with_name("agent_schema.json")
TIMEOUT_SECONDS = 300
ENV_KEYS = ("PATH", "HOME", "CODEX_HOME")
AUTH_FILE = "auth.json"
SYMBOL = re.compile(r"[A-Z0-9.]{1,12}")
USAGE_LIMIT_HINTS = ("usage limit", "rate limit", "quota")


@dataclass(frozen=True)
class Decision:
    symbol: str
    side: str
    quantity: Decimal
    price: Decimal
    reason: str


@dataclass(frozen=True)
class Candidate:
    symbol: str
    reason: str


@dataclass(frozen=True)
class RoundOutput:
    decisions: tuple
    candidates: tuple
    summary: str


class CodexFailed(Exception):
    """kind: usage-limit 또는 exit-<코드>. stderr 원문은 담지 않는다(텔레그램으로 나갈 수 있어서)."""

    def __init__(self, kind: str):
        super().__init__(kind)
        self.kind = kind


def build_command(schema_path: str, agent_mcp_url: str, last_message_path: str, codex: str = "codex") -> list[str]:
    server = "mcp_servers.trader"
    return [
        codex, "exec", "--ephemeral", "--skip-git-repo-check", "--ignore-user-config",
        "--sandbox", "read-only", "--output-schema", schema_path, "-o", last_message_path,
        "-c", f'{server}.url="{agent_mcp_url}"',
        "-c", f'{server}.bearer_token_env_var="AGENT_MCP_TOKEN"',
        "-c", f'{server}.default_tools_approval_mode="approve"',
        "-",
    ]


def codex_env(token: str, base: dict | None = None, codex_home: str | None = None) -> dict:
    base = os.environ if base is None else base
    env = {**{k: base[k] for k in ENV_KEYS if base.get(k)}, "AGENT_MCP_TOKEN": token}
    return {**env, "CODEX_HOME": codex_home} if codex_home else env


def _private_home(user_codex_home: Path) -> Path:
    """로그인 파일(auth.json)만 링크한 빈 CODEX_HOME. --ignore-user-config 는 config.toml 만 막고
    AGENTS.md·hooks·플러그인은 CODEX_HOME 에서 그대로 읽으므로 홈 자체를 바꾼다."""
    home = Path(tempfile.mkdtemp(prefix="toss-agent-home-"))
    (home / AUTH_FILE).symlink_to(user_codex_home / AUTH_FILE)
    return home


def _decimal(value) -> Decimal | None:
    try:
        number = Decimal(str(value))
    except InvalidOperation:
        return None
    return number if number.is_finite() and number > 0 else None


def _decision(item) -> Decision | None:
    if not isinstance(item, dict):
        return None
    symbol, side = str(item.get("symbol", "")), item.get("side")
    quantity, price = _decimal(item.get("quantity")), _decimal(item.get("price"))
    if not SYMBOL.fullmatch(symbol) or side not in ("BUY", "SELL") or quantity is None or price is None:
        return None
    return Decision(symbol, side, quantity, price, str(item.get("reason", ""))[:500])


def parse_output(raw: str) -> RoundOutput:
    """JSON·최상위 형식이 틀리면 ValueError(라운드 폐기). 항목 하나가 틀리면 그 항목만 버린다."""
    data = json.loads(raw)
    if not isinstance(data, dict) or not isinstance(data.get("decisions"), list) or not isinstance(data.get("candidates"), list):
        raise ValueError("Codex 응답 최상위 형식이 다르다")
    decisions = tuple(d for d in map(_decision, data["decisions"]) if d)
    candidates = tuple(Candidate(str(c["symbol"]), str(c.get("reason", ""))[:500]) for c in data["candidates"]
                       if isinstance(c, dict) and SYMBOL.fullmatch(str(c.get("symbol", ""))))
    return RoundOutput(decisions, candidates, str(data.get("summary", ""))[:1000])


class CodexRunner:
    """Agent 가 부르는 판단 함수: prompt → RoundOutput."""

    def __init__(self, agent_mcp_url: str, token: str, spawn=None, timeout: float = TIMEOUT_SECONDS,
                 codex: str = "codex", user_codex_home: Path | None = None):
        self.agent_mcp_url = agent_mcp_url
        self.token = token
        self.spawn = spawn or asyncio.create_subprocess_exec
        self.timeout = timeout
        self.codex = codex
        self.user_codex_home = user_codex_home or Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex")

    async def __call__(self, prompt: str) -> RoundOutput:
        workdir = Path(tempfile.mkdtemp(prefix="toss-agent-"))
        last = Path(tempfile.mkdtemp(prefix="toss-agent-out-")) / "last.json"
        home = _private_home(self.user_codex_home)
        try:
            try:
                proc = await self.spawn(*build_command(str(SCHEMA_PATH), self.agent_mcp_url, str(last), self.codex),
                                        stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.DEVNULL,
                                        stderr=asyncio.subprocess.PIPE, cwd=str(workdir),
                                        env=codex_env(self.token, codex_home=str(home)))
            except OSError as exc:
                raise CodexFailed("spawn") from exc
            try:
                _, err = await asyncio.wait_for(proc.communicate(prompt.encode()), self.timeout)
            except TimeoutError:
                proc.kill()
                await proc.wait()
                raise
            if proc.returncode != 0:
                text = (err or b"").decode(errors="replace").lower()
                raise CodexFailed("usage-limit" if any(h in text for h in USAGE_LIMIT_HINTS) else f"exit-{proc.returncode}")
            if not last.exists():
                raise CodexFailed("no-output")
            return parse_output(last.read_text())
        finally:
            shutil.rmtree(home, ignore_errors=True)
            shutil.rmtree(workdir, ignore_errors=True)
            shutil.rmtree(last.parent, ignore_errors=True)
