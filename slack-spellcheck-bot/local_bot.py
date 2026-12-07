"""슬랙 메시지 맞춤법을 이 맥의 spell-alarm 엔진(`spell-core suggest`, kiwi+ET5)으로 판정해 스레드 답글로 알려 주는 봇.
외부 모델을 부르지 않아 메시지 글이 슬랙 밖으로 나가지 않는다. bot.py(Claude 판정)와 같은 슬랙 앱을 쓰므로
둘 중 하나만 켠다(같은 앱 토큰으로 둘 다 켜면 메시지가 둘 중 한쪽에만 간다)."""
import logging
import os
import queue
import subprocess
import threading
from pathlib import Path

from bot import CODE_OR_URL, should_check, slack_escape

log = logging.getLogger("spellcheck-local")

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_SPELL_CORE = ROOT / "spell-alarm" / "core" / "target" / "release" / "spell-core"
DEFAULT_MODELS = Path.home() / "Library" / "Application Support" / "spell-alarm" / "models"
ENGINE_TIMEOUT = 20.0  # 첫 줄은 모델을 불러오느라 1~2초 걸린다


class EngineError(Exception):
    pass


class Engine:
    """`spell-core suggest` 를 한 번 띄워 두고 줄마다 [(틀린 말, 고친 말)] 을 받는다. 죽거나 멈추면 다음 줄에서 다시 띄운다."""

    def __init__(self, cmd: list[str], timeout: float = ENGINE_TIMEOUT):
        self.cmd, self.timeout = cmd, timeout
        self.proc: subprocess.Popen | None = None
        self.out: queue.Queue = queue.Queue()
        self.lock = threading.Lock()  # 슬랙 이벤트는 여러 스레드에서 온다. 한 줄 보내고 받는 동안 다른 줄이 끼지 않게

    def _start(self) -> None:
        self.proc = subprocess.Popen(self.cmd, stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, encoding="utf-8")
        out = self.out = queue.Queue()
        stdout = self.proc.stdout

        def read():
            for line in stdout:
                out.put(line)
            out.put(None)  # 엔진이 끝났다

        threading.Thread(target=read, daemon=True).start()

    def suggest(self, line: str) -> list[tuple[str, str]]:
        with self.lock:
            return self._suggest(line)

    def _suggest(self, line: str) -> list[tuple[str, str]]:
        try:
            if self.proc is None or self.proc.poll() is not None:
                self._start()  # 실행 파일이 없거나(빌드 중) 권한이 없으면 OSError
            self.proc.stdin.write(line + "\n")
            self.proc.stdin.flush()
            reply = self.out.get(timeout=self.timeout)
        except (OSError, queue.Empty) as e:
            self.stop()
            raise EngineError(f"엔진 응답 없음: {e!r}") from e
        if reply is None:
            self.stop()
            raise EngineError("엔진이 끝남")
        return [tuple(p.split("→", 1)) for p in reply.rstrip("\n").split("\t") if "→" in p]

    def stop(self) -> None:
        if self.proc is not None:
            self.proc.kill()
            self.proc.wait()
            self.proc = None


def message_lines(text: str) -> list[str]:
    """코드·URL·멘션을 뺀 판정할 줄들."""
    return [s for s in (l.strip() for l in CODE_OR_URL.sub("", text).splitlines()) if s]


def format_reply(fixes: list[tuple[str, str]]) -> str:
    e = slack_escape
    return "✏️ 맞춤법 확인\n" + "\n".join(f"• `{e(w)}` → `{e(r)}`" for w, r in fixes)


def handle_message(event: dict, slack, engine: Engine) -> None:
    if not should_check(event):
        return
    try:
        found = [fix for line in message_lines(event["text"]) for fix in engine.suggest(line)]
    except EngineError:
        log.exception("맞춤법 엔진 실패, 이 메시지는 건너뜀")
        return
    fixes = list(dict.fromkeys(found))  # 같은 지적은 한 번만
    if not fixes:
        return
    slack.chat_postMessage(
        channel=event["channel"],
        thread_ts=event.get("thread_ts") or event["ts"],
        text=format_reply(fixes),
    )


def main() -> None:
    from slack_bolt import App
    from slack_bolt.adapter.socket_mode import SocketModeHandler

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    spell_core = Path(os.environ.get("SPELL_CORE", DEFAULT_SPELL_CORE))
    models = Path(os.environ.get("SPELL_MODELS", DEFAULT_MODELS))
    if not spell_core.is_file():
        raise SystemExit(f"spell-core 가 없음: {spell_core} (spell-alarm/core 에서 cargo build --release, 또는 SPELL_CORE 지정)")
    if not (models / "et5").is_dir() or not (models / "kiwi").is_dir():
        raise SystemExit(f"모델 폴더가 없음: {models} (spell-alarm 앱을 한 번 실행해 내려받거나 SPELL_MODELS 지정)")
    engine = Engine([str(spell_core), "suggest", "--et5", str(models / "et5"), "--kiwi", str(models / "kiwi")])
    app = App(token=os.environ["SLACK_BOT_TOKEN"])

    @app.event("message")
    def on_message(event, client):
        handle_message(event, client, engine)

    log.info("시작(로컬 엔진): %s", spell_core)
    try:
        SocketModeHandler(app, os.environ["SLACK_APP_TOKEN"]).start()
    finally:
        engine.stop()


if __name__ == "__main__":
    main()
