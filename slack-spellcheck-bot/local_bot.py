"""슬랙 메시지 맞춤법을 이 맥의 spell-alarm 엔진(`spell-core suggest`, kiwi+ET5)으로 판정해 스레드 답글로 알려 주는 봇.
판정은 이 맥에서 하고, TYPESAFE_API_KEY 가 있으면 엔진이 지적한 메시지만 Jev 에 보내 맞는지 확인한다(jev_gate.py). bot.py(Claude 판정)와 같은 슬랙 앱을 쓰므로
둘 중 하나만 켠다(같은 앱 토큰으로 둘 다 켜면 메시지가 둘 중 한쪽에만 간다)."""
import logging
import os
import queue
import re
import subprocess
import threading
from datetime import datetime
from pathlib import Path

from slack_sdk.errors import SlackApiError

from bot import CODE_OR_URL, slack_escape
from jev_gate import aux_spacing, make_gate

log = logging.getLogger("spellcheck-local")

ROOT = Path(__file__).resolve().parent.parent
DEFAULT_SPELL_CORE = ROOT / "spell-alarm" / "core" / "target" / "release" / "spell-core"
DATA_DIR = Path.home() / "Library" / "Application Support" / "spell-alarm"
DEFAULT_MODELS = DATA_DIR / "models"
REPLY_FILE = DATA_DIR / "slack-reply.txt"  # spell-alarm 앱 메뉴의 슬랙 답글 켜기(on)·끄기(off)
MODES_FILE = DATA_DIR / "modes.txt"  # spell-alarm 앱 메뉴의 맞춤법·띄어쓰기 지적 설정(켠 것만, 예: "spelling")
DEFAULT_HISTORY = DATA_DIR / "slack-history.tsv"  # spell-alarm 의 history.tsv 와 같은 형식, 파일만 따로(앱과 동시에 고쳐 쓰지 않게)
MIN_CHARS = 2  # 공백 제외 이보다 짧으면 판정하지 않는다(bot.py 는 5). `외않됀데` 같은 짧은 오타도 잡으려고
ENGINE_TIMEOUT = 20.0  # 첫 줄은 모델을 불러오느라 1~2초 걸린다
HISTORY_ROWS = 1000
HISTORY_COLS = 5  # 시각 · 앱 · 문장 · 틀린말→고친말( / 로 이음) · 반응(오탐|빈칸)
FALSE_ALARM = "오탐"
FALSE_ALARM_EMOJI = "x"
REPLY_EVENT = "spellcheck_reply"
# 앱이 대신 보낸 메시지에 슬랙이 붙이는 출처 줄
# 줄 모양(앞 줄바꿈·공백 종류)은 보내는 앱마다 달라 덩어리만 찾는다
ATTRIBUTION = re.compile(r"[*_]?(?:다음을 사용하여 보냄|Sent using)[*_]?\s*<@[^>]+>")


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
        pairs = (p.split("→", 1) for p in reply.rstrip("\n").split("\t") if "→" in p)
        return [(w, r) for w, r in pairs if w.strip() and r.strip()]  # 지우라는 지적은 버린다

    def stop(self) -> None:
        if self.proc is not None:
            self.proc.kill()
            self.proc.wait()
            self.proc = None


def message_lines(text: str) -> list[str]:
    """코드·URL·멘션을 뺀 판정할 문장들. spell-alarm(watch::sentences)처럼 줄과 . ? ! 에서 끊는다.
    엔진은 한 줄에 문장이 여럿이면 뒤 문장을 지우라고 답하기 때문이다."""
    return [s.strip() for l in CODE_OR_URL.sub("", text).splitlines() for s in re.split(r"[.?!]", l) if s.strip()]


def current_modes() -> set[str]:
    """켠 지적 종류. SPELL_MODES 가 있으면 그것, 없으면 앱 메뉴 설정 파일, 그것도 없으면 둘 다."""
    raw = os.environ.get("SPELL_MODES")
    if raw is None:
        try:
            raw = MODES_FILE.read_text(encoding="utf-8")
        except OSError:
            raw = "spelling,spacing"
    return {m.strip() for m in raw.split(",") if m.strip()}


def _bare(s: str) -> str:
    return "".join(s.split())


def _respace(wrong: str, fixed: str) -> str:
    """고친 말 글자를 틀린 말의 띄어쓰기대로 다시 놓는다(공백 뺀 글자 수가 다르면 그대로)."""
    if len(_bare(wrong)) != len(_bare(fixed)):
        return fixed
    chars = iter(_bare(fixed))
    return "".join(c if c.isspace() else next(chars) for c in wrong)


def sections(fixes: list[tuple[str, str]]) -> tuple[list[tuple[str, str]], list[tuple[str, str]]]:
    """(맞춤법, 띄어쓰기). 공백만 다르면 띄어쓰기, 섞이면 오타 몫(원래 띄어쓰기)과 띄어쓰기 몫으로 나눈다."""
    spelling, spacing = [], []
    for w, f in fixes:
        if _bare(w) == _bare(f):
            spacing.append((w, f))
            continue
        r = _respace(w, f)
        spelling.append((w, r))
        if r != f:
            spacing.append((r, f))
    return spelling, spacing


TONE_ENDINGS = set("녀여슴셈염연욤쟈당엉")  # 일부러 쓰는 구어체 끝 글자(아녀·그랬슴·할게염)
TRAILING = re.compile(r"(:[a-z0-9_+'-]+:|[^가-힣A-Za-z0-9])+$")  # 끝 문장부호·ㅋㅋ·이모지·:smile: 는 떼고 본다


def tone_ending(sentence: str, wrong: str, fixed: str) -> bool:
    """메시지 마지막 글자 하나만 바꾼 지적이고 원래 글자가 구어체 끝 글자인가(말투를 건드리는 지적).
    공백 차이는 따지지 않아 띄어쓰기를 함께 고친 지적도 통째로 빠진다."""
    w, f = wrong.replace(" ", ""), fixed.replace(" ", "")
    at_end = TRAILING.sub("", sentence).endswith(wrong)
    return at_end and len(w) == len(f) and w[:-1] == f[:-1] and w[-1] != f[-1] and w[-1] in TONE_ENDINGS


TONE_PAIRS = {("머", "뭐"), ("구", "고"), ("져", "죠"), ("등", "든"), ("땡", "당")}  # 일부러 쓰는 구어체 글자 → 표준어
# 앞말에 붙여 쓰는 뒷말의 첫 글자: 하다·되다·시키다·이다 활용형, 자주 띄워 쓰는 조사·어미·의존 명사
JOIN_STARTS = (
    "하", "해", "했", "한", "할", "함", "합", "되", "돼", "됐", "된", "될", "됨", "됩", "시키", "시켜", "시켰",
    "이", "입", "였", "인", "일", "임", "라",
    "에", "도", "지", "게", "밖", "은", "는", "을", "를", "가", "로", "으", "의", "만", "까", "부터", "처럼", "보다", "께",
)
LATIN = re.compile(r"[A-Za-z0-9]+")


def _space_at(s: str) -> set[int]:
    """공백 뒤 글자의 위치(공백을 뺀 글자 기준)."""
    out, i = set(), 0
    for c in s:
        if c.isspace():
            out.add(i)
        else:
            i += 1
    return out


def _middle(w: str, f: str) -> tuple[str, str, str]:
    """공백 뺀 두 말의 (같은 앞부분, 다른 가운데 w, 다른 가운데 f)."""
    i = 0
    while i < min(len(w), len(f)) and w[i] == f[i]:
        i += 1
    j = 0
    while j < min(len(w), len(f)) - i and w[-1 - j] == f[-1 - j]:
        j += 1
    return w[:i], w[i:len(w) - j], f[i:len(f) - j]


def drop_reason(sentence: str, wrong: str, fixed: str) -> str:
    """말투·오탐으로 보고 뺄 지적이면 그 이유, 아니면 빈 문자열."""
    if LATIN.findall(wrong) != LATIN.findall(fixed):
        return "영문·숫자 바뀜"
    w, f = _bare(wrong), _bare(fixed)
    if w == f:
        if wrong not in sentence:
            return "원문에 없음"  # 엔진이 괄호·코드 자리를 지우고 띄어쓰기를 고친 것(철자 지적은 문장부호 차이로 다를 수 있어 남긴다)
        if fixed.replace(" 님", "님") == wrong:
            return "이름 뒤 님"
        if any(not w[i:].startswith(JOIN_STARTS) for i in _space_at(wrong) - _space_at(fixed)):
            return "붙여 쓸 말이 아님"
        return ""
    pre, a, b = _middle(w, f)
    if (a, b) in TONE_PAIRS or ((a, b) == ("고", "야") and pre.endswith("뭐")):
        return "구어체 짝"
    return ""


def is_silent(env, reply_file: Path = REPLY_FILE) -> bool:
    """답글 없이 기록만 할지. SPELL_SILENT 가 있으면 그것(1 이면 기록만), 없으면 앱 메뉴 파일이 on 일 때만 답글."""
    if "SPELL_SILENT" in env:
        return env["SPELL_SILENT"] == "1"
    try:
        return reply_file.read_text(encoding="utf-8").strip() != "on"
    except (OSError, ValueError):  # 없거나 깨진 파일은 기록만
        return True


def wanted(fix: tuple[str, str], modes: set[str]) -> bool:
    """켠 종류(맞춤법·띄어쓰기) 몫이 있는 지적인가."""
    spelling, spacing = sections([fix])
    return bool(("spelling" in modes and spelling) or ("spacing" in modes and spacing))


def format_reply(fixes: list[tuple[str, str]], modes: set[str] = frozenset({"spelling", "spacing"})) -> str:
    """켠 묶음만, 지적이 있는 묶음만. 보일 게 없으면 빈 글."""
    e = slack_escape
    spelling, spacing = sections(fixes)
    parts = [(title, items) for title, items, mode in [("✏️ 맞춤법", spelling, "spelling"), ("␣ 띄어쓰기", spacing, "spacing")]
             if items and mode in modes]
    return "\n".join(title + "\n" + "\n".join(f"• `{e(w)}` → `{e(r)}`" for w, r in items) for title, items in parts)


# --- 기록(slack-history.tsv): 답글을 단(조용한 모드면 달았을) 메시지만, 이 맥 안에만 남긴다 ---
history_lock = threading.Lock()  # 슬랙 이벤트는 여러 스레드에서 온다


def _clean(s: str) -> str:
    return re.sub(r"[\t\n\r]", " ", s)


def read_history(path: Path) -> list[list[str]]:
    try:
        lines = path.read_text(encoding="utf-8", errors="replace").splitlines()
    except OSError:
        return []
    return [(l.split("\t") + [""] * HISTORY_COLS)[:HISTORY_COLS] for l in lines]


def write_history(path: Path, rows: list[list[str]]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(path.name + ".tmp")  # 다 쓴 뒤 바꿔치기: 읽는 쪽이 반쯤 쓴 파일을 보지 않게
    tmp.write_text("".join("\t".join(r) + "\n" for r in rows[-HISTORY_ROWS:]), encoding="utf-8")
    os.replace(tmp, path)


def record(path: Path, sentence: str, fixes: list[tuple[str, str]]) -> None:
    """기록 실패(디스크·권한)가 답글을 막지 않도록 OSError 는 로그만 남긴다."""
    when = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    row = [when, "slack", _clean(sentence), _clean(" / ".join(f"{w}→{r}" for w, r in fixes)), ""]
    try:
        with history_lock:
            write_history(path, read_history(path) + [row])
    except OSError:
        log.exception("기록 실패: %s", path)


def false_alarms(path: Path) -> set[tuple[str, str]]:
    """오탐으로 표시된 (틀린 말, 고친 말) 짝."""
    with history_lock:
        rows = read_history(path)
    return {tuple(p.split("→", 1)) for r in rows if r[4] == FALSE_ALARM for p in r[3].split(" / ") if "→" in p}


def mark_false_alarm(path: Path, sentence: str) -> None:
    """그 문장의 마지막 기록 줄을 오탐으로."""
    sentence = _clean(sentence)
    try:
        with history_lock:
            rows = read_history(path)
            row = next((r for r in reversed(rows) if r[2] == sentence), None)
            if row is None:
                log.warning("오탐 표시할 기록이 없음")
                return
            row[4] = FALSE_ALARM
            write_history(path, rows)
    except OSError:
        log.exception("오탐 기록 실패: %s", path)


def should_check(event: dict) -> bool:
    if event.get("bot_id") or event.get("subtype"):
        return False
    return len(re.sub(r"\s", "", CODE_OR_URL.sub("", event.get("text") or ""))) >= MIN_CHARS


def without_attribution(text: str) -> str:
    return ATTRIBUTION.sub("", text or "")


def handle_message(event: dict, slack, engine: Engine, history: Path | None = None, gate=None, silent: bool = False) -> None:
    event = {**event, "text": without_attribution(event.get("text"))}
    if not should_check(event):
        return
    lines = message_lines(event["text"])
    try:
        found = [fix for line in lines for fix in engine.suggest(line)]
    except EngineError:
        log.exception("맞춤법 엔진 실패, 이 메시지는 건너뜀")
        return
    hidden = false_alarms(history) if history else set()
    fixes = [f for f in dict.fromkeys(found) if f not in hidden and not aux_spacing(*f)]  # 같은 지적은 한 번만, 오탐 짝·붙여 써도 되는 보조 용언은 빼고
    modes = current_modes()  # 앱 메뉴에서 끈 묶음은 메시지마다 다시 읽어 뺀다
    fixes = [f for f in fixes if wanted(f, modes)]  # 끈 종류만 있는 지적은 Jev 에도 보내지 않게 먼저 뺀다
    sentence = " ".join(lines)
    reasons = {f: "말투 끝 글자" if tone_ending(sentence, *f) else drop_reason(sentence, *f) for f in fixes}
    dropped = {f: r for f, r in reasons.items() if r}
    if dropped:
        log.info("말투·오탐 규칙으로 뺀 지적: %s", " / ".join(f"{w}→{x}({r})" for (w, x), r in dropped.items()))
    fixes = [f for f in fixes if f not in dropped]  # 말투·오탐 규칙에 걸린 지적은 빼고
    if gate:
        fixes = gate(sentence, fixes)  # Jev 가 맞다고 본 지적만
    text = format_reply(fixes, modes)
    if not text:
        return
    if not silent:  # 조용한 모드는 답글 없이 기록만
        slack.chat_postMessage(
            channel=event["channel"],
            thread_ts=event.get("thread_ts") or event["ts"],
            text=text,
            # ❌ 반응 때 어느 기록 줄인지 찾으려고 판정한 문장을 답글에 실어 둔다(원래 메시지가 스레드 안이거나 편집돼도 맞게)
            metadata={"event_type": REPLY_EVENT, "event_payload": {"sentence": sentence}},
        )
    if history:
        record(history, sentence, fixes)


def find_message(slack, channel: str, ts: str) -> dict | None:
    """스레드 안 메시지(봇 답글)를 메타데이터와 함께 읽는다."""
    cursor = None
    while True:
        page = slack.conversations_replies(channel=channel, ts=ts, oldest=ts, inclusive=True,
                                          include_all_metadata=True, limit=100, cursor=cursor)
        found = next((m for m in page["messages"] if m.get("ts") == ts), None)
        cursor = (page.get("response_metadata") or {}).get("next_cursor")
        if found or not cursor:
            return found


def handle_reaction(event: dict, slack, history: Path, bot_user: str) -> None:
    """봇 답글에 ❌ 가 달리면 그 답글이 지적한 문장의 기록 줄을 오탐으로."""
    item = event.get("item") or {}
    if event.get("reaction") != FALSE_ALARM_EMOJI or event.get("item_user") != bot_user or item.get("type") != "message":
        return
    try:
        reply = find_message(slack, item["channel"], item["ts"])
    except SlackApiError:
        log.exception("오탐 표시: 봇 답글을 못 읽음")
        return
    meta = (reply or {}).get("metadata") or {}
    sentence = (meta.get("event_payload") or {}).get("sentence") if meta.get("event_type") == REPLY_EVENT else None
    if sentence is None:
        log.warning("오탐 표시: 판정 문장이 실린 봇 답글이 아님")
        return
    mark_false_alarm(history, sentence)


def engine_cmd(spell_core: Path, models: Path, env) -> list[str]:
    """SPELL_MODES(예: spelling 또는 spacing, 기본 둘 다)로 맞춤법·띄어쓰기 지적을 따로 켠다."""
    cmd = [str(spell_core), "suggest", "--et5", str(models / "et5"), "--kiwi", str(models / "kiwi")]
    return cmd + ["--modes", env["SPELL_MODES"]] if env.get("SPELL_MODES") else cmd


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
    history = Path(os.environ.get("SPELL_HISTORY", DEFAULT_HISTORY))
    engine = Engine(engine_cmd(spell_core, models, os.environ))
    if "SPELL_SILENT" in os.environ:
        log.info("SPELL_SILENT=%s 로 고정: 앱 메뉴의 슬랙 답글 설정은 따르지 않는다", os.environ["SPELL_SILENT"])
    gate = make_gate(os.environ)  # 지적한 메시지만 Jev 에 보내 맞는지 확인(TYPESAFE_API_KEY 없으면 끔)
    app = App(token=os.environ["SLACK_BOT_TOKEN"])

    bot_user = app.client.auth_test()["user_id"]

    @app.event("message")
    def on_message(event, client):
        handle_message(event, client, engine, history, gate, is_silent(os.environ))  # 메뉴를 바꾸면 다음 메시지부터

    @app.event("reaction_added")
    def on_reaction(event, client):
        handle_reaction(event, client, history, bot_user)

    log.info("시작(로컬 엔진): %s, 기록 %s", spell_core, history)
    try:
        SocketModeHandler(app, os.environ["SLACK_APP_TOKEN"]).start()
    finally:
        engine.stop()


if __name__ == "__main__":
    main()
