"""슬랙 메시지의 맞춤법 오류를 Claude 로 판정해 스레드 답글로 알려 주는 봇 (Socket Mode)."""
import json
import logging
import os
import re
from datetime import datetime, timezone
from pathlib import Path

import anthropic
from pydantic import BaseModel, ValidationError

log = logging.getLogger("spellcheck-bot")

DEFAULT_MODEL = "claude-haiku-5-5"
MIN_CHARS = 5  # 공백 제외 이보다 짧으면 검사하지 않는다
MAX_TOKENS = 1024

SYSTEM_PROMPT = """너는 한국어 맞춤법 검사기다. 사용자가 슬랙에 올린 메시지 한 개를 받는다.
표준 맞춤법·띄어쓰기에 명백히 어긋난 부분만 찾는다. 예: 됬다→됐다, 안되요→안 돼요, 몇일→며칠, 어의없다→어이없다.

지적하지 않는 것:
- 은어·줄임말·이모지·ㅋㅋ/ㅎㅎ 같은 의도적인 구어체, 문장 끝 '~함', '~임'
- 영어·코드·URL·고유명사·사람 이름·제품명
- 문체·어순·표현 개선 같은 취향 문제
- 맞는지 애매한 경우

오류가 없거나 애매하면 has_error=false, corrected 는 빈 문자열, fixes 는 빈 배열로 답한다.
오류가 있으면 has_error=true, corrected 에 고친 전체 문장, fixes 에 틀린 말·고친 말·짧은 이유를 적는다."""

CODE_OR_URL = re.compile(r"```.*?```|`[^`]*`|<[^>]+>", re.DOTALL)


class Fix(BaseModel):
    wrong: str
    right: str
    reason: str


class Verdict(BaseModel):
    has_error: bool
    corrected: str
    fixes: list[Fix]


VERDICT_FORMAT = {"type": "json_schema", "schema": anthropic.transform_schema(Verdict)}


def thinking_config(model: str) -> dict:
    # Haiku 5.5 는 effort high 이하에서 disabled 허용, Sonnet 5.5 는 disabled 가 400 이라 between_tools.
    return {"type": "between_tools"} if model.startswith("claude-sonnet-5-5") else {"type": "disabled"}


def should_check(event: dict) -> bool:
    if event.get("bot_id") or event.get("subtype"):
        return False
    plain = CODE_OR_URL.sub("", event.get("text") or "")
    return len(re.sub(r"\s", "", plain)) >= MIN_CHARS


def log_usage(usage_log: Path, model: str, channel: str, usage) -> None:
    """기록 실패(디스크·권한)가 답글을 막지 않도록 OSError 는 로그만 남긴다."""
    row = {
        "ts": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "model": model,
        "channel": channel,
        "input_tokens": usage.input_tokens,
        "output_tokens": usage.output_tokens,
        "cache_read_input_tokens": getattr(usage, "cache_read_input_tokens", 0) or 0,
        "cache_creation_input_tokens": getattr(usage, "cache_creation_input_tokens", 0) or 0,
    }
    try:
        usage_log.parent.mkdir(parents=True, exist_ok=True)
        with usage_log.open("a", encoding="utf-8") as f:
            f.write(json.dumps(row, ensure_ascii=False) + "\n")
    except OSError:
        log.exception("사용량 기록 실패: %s", usage_log)


def check_spelling(claude, model: str, text: str, channel: str, usage_log: Path) -> Verdict | None:
    # messages.parse 는 응답 파싱 실패 시 usage 를 돌려주지 않으므로 create 로 받고 직접 검증한다.
    response = claude.messages.create(
        model=model,
        max_tokens=MAX_TOKENS,
        thinking=thinking_config(model),
        output_config={"effort": "low", "format": VERDICT_FORMAT},
        system=SYSTEM_PROMPT,
        messages=[{"role": "user", "content": text}],
    )
    log_usage(usage_log, model, channel, response.usage)
    if response.stop_reason != "end_turn":  # refusal·max_tokens 등은 판정 없이 넘긴다
        log.warning("판정 생략: stop_reason=%s", response.stop_reason)
        return None
    body = next((b.text for b in response.content if b.type == "text"), "")
    return Verdict.model_validate_json(body)


def slack_escape(text: str) -> str:
    """원문의 <@U..>·<!channel> 이 답글에서 다시 알림을 보내지 않게 한다."""
    return text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def format_reply(verdict: Verdict) -> str:
    e = slack_escape
    lines = [f"• `{e(f.wrong)}` → `{e(f.right)}` ({e(f.reason)})" for f in verdict.fixes]
    return "✏️ 맞춤법 확인\n" + "\n".join(lines) + f"\n> {e(verdict.corrected)}"


def handle_message(event: dict, slack, claude, model: str, usage_log: Path) -> None:
    if not should_check(event):
        return
    try:
        verdict = check_spelling(claude, model, event["text"], event.get("channel", ""), usage_log)
    except anthropic.APIConnectionError:
        log.exception("Claude 연결 실패")
        return
    except anthropic.RateLimitError:
        log.warning("Claude 요청 한도 초과, 이 메시지는 건너뜀")
        return
    except anthropic.APIStatusError as e:
        log.error("Claude API 오류 %s: %s", e.status_code, e.message)
        return
    except anthropic.APIError:
        log.exception("Claude 응답 처리 실패")
        return
    except ValidationError:
        log.exception("Claude 응답이 판정 형식과 다름")
        return
    if verdict is None or not verdict.has_error:
        return
    # 모델이 has_error=true 와 함께 틀린 말 == 고친 말("오류 없음") 항목을 내는 경우가 실측에서 나왔다.
    fixes = [f for f in verdict.fixes if f.wrong.strip() != f.right.strip()]
    if not fixes:
        return
    verdict = verdict.model_copy(update={"fixes": fixes})
    slack.chat_postMessage(
        channel=event["channel"],
        thread_ts=event.get("thread_ts") or event["ts"],
        text=format_reply(verdict),
    )


def main() -> None:
    from slack_bolt import App
    from slack_bolt.adapter.socket_mode import SocketModeHandler

    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    model = os.environ.get("MODEL", DEFAULT_MODEL)
    usage_log = Path(os.environ.get("USAGE_LOG", "usage.jsonl"))
    claude = anthropic.Anthropic()
    app = App(token=os.environ["SLACK_BOT_TOKEN"])

    @app.event("message")
    def on_message(event, client):
        handle_message(event, client, claude, model, usage_log)

    log.info("시작: model=%s usage_log=%s", model, usage_log)
    SocketModeHandler(app, os.environ["SLACK_APP_TOKEN"]).start()


if __name__ == "__main__":
    main()
