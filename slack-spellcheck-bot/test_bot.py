import json
from types import SimpleNamespace

import anthropic
import httpx2 as httpx

import bot
import cost


class FakeClaude:
    def __init__(self, verdict=None, error=None, raw=None):
        self.calls = []
        self._body = raw if raw is not None else (verdict.model_dump_json() if verdict else "")
        self._error = error
        self.messages = self

    def create(self, **kwargs):
        self.calls.append(kwargs)
        if self._error:
            raise self._error
        return SimpleNamespace(
            content=[SimpleNamespace(type="text", text=self._body)],
            stop_reason="end_turn",
            usage=SimpleNamespace(input_tokens=400, output_tokens=40,
                                  cache_read_input_tokens=0, cache_creation_input_tokens=0),
        )


class FakeSlack:
    def __init__(self):
        self.posts = []

    def chat_postMessage(self, **kwargs):
        self.posts.append(kwargs)


EVENT = {"type": "message", "channel": "C1", "ts": "111.222", "user": "U1", "text": "오늘 회의 됬다 안되요"}
WRONG = bot.Verdict(has_error=True, corrected="오늘 회의 됐다 안 돼요",
                    fixes=[bot.Fix(wrong="됬다", right="됐다", reason="'되었다'의 준말"),
                           bot.Fix(wrong="안되요", right="안 돼요", reason="'되어요'의 준말, 띄어쓰기")])
RIGHT = bot.Verdict(has_error=False, corrected="", fixes=[])


def run(event, verdict=RIGHT, error=None, tmp_path=None, raw=None):
    slack, claude = FakeSlack(), FakeClaude(verdict, error, raw)
    log = tmp_path / "usage.jsonl"
    bot.handle_message(event, slack, claude, "claude-haiku-5-5", log)
    return slack, claude, log


def test_reply_on_error(tmp_path):
    """[task:slack-spellcheck-bot:T-01] 맞춤법 오류가 있는 메시지에 스레드 답글 1건, 틀린 말·고친 말 포함."""
    slack, _, _ = run(EVENT, WRONG, tmp_path=tmp_path)
    assert len(slack.posts) == 1
    post = slack.posts[0]
    assert post["channel"] == "C1" and post["thread_ts"] == "111.222"
    for word in ["됬다", "됐다", "안되요", "안 돼요"]:
        assert word in post["text"]


def test_reply_in_existing_thread(tmp_path):
    """스레드 안 메시지는 같은 스레드에 답한다."""
    slack, _, _ = run({**EVENT, "thread_ts": "100.000"}, WRONG, tmp_path=tmp_path)
    assert slack.posts[0]["thread_ts"] == "100.000"


def test_no_reply_when_correct(tmp_path):
    """[task:slack-spellcheck-bot:T-02] 오류가 없는 메시지에는 답글을 달지 않는다."""
    slack, claude, _ = run(EVENT, RIGHT, tmp_path=tmp_path)
    assert len(claude.calls) == 1
    assert slack.posts == []


def test_no_reply_when_fixes_are_noop(tmp_path):
    """[task:slack-spellcheck-bot:T-02] 모델이 has_error=true 여도 틀린 말과 고친 말이 같으면 답글을 달지 않는다."""
    noop = bot.Verdict(has_error=True, corrected="넵",
                       fixes=[bot.Fix(wrong="다음을 사용하여 보냄", right="다음을 사용하여 보냄", reason="오류 없음")])
    slack, _, _ = run(EVENT, noop, tmp_path=tmp_path)
    assert slack.posts == []


def test_reply_drops_noop_fixes(tmp_path):
    """[task:slack-spellcheck-bot:T-01] 진짜 수정과 같은 말 항목이 섞이면 진짜 수정만 답글에 남긴다."""
    mixed = WRONG.model_copy(update={"fixes": [*WRONG.fixes, bot.Fix(wrong="오늘", right="오늘", reason="오류 없음")]})
    slack, _, _ = run(EVENT, mixed, tmp_path=tmp_path)
    assert len(slack.posts) == 1
    assert "`오늘`" not in slack.posts[0]["text"]


def test_skips_bot_subtype_short(tmp_path):
    """[task:slack-spellcheck-bot:T-03] 봇·subtype·5자 미만 메시지는 Claude 를 호출하지 않는다."""
    for event in [{**EVENT, "bot_id": "B1"},
                  {**EVENT, "subtype": "message_changed"},
                  {**EVENT, "text": "ㅇㅋ 굿 "},
                  {**EVENT, "text": "가나 다라"},
                  {**EVENT, "text": "```code only```"},
                  {**EVENT, "text": "<https://example.com>"}]:
        slack, claude, _ = run(event, WRONG, tmp_path=tmp_path)
        assert claude.calls == [], event
        assert slack.posts == []


def test_five_chars_is_checked(tmp_path):
    """[task:slack-spellcheck-bot:T-03] 공백 제외 5자면 검사한다(경계)."""
    _, claude, _ = run({**EVENT, "text": "가나 다라마"}, RIGHT, tmp_path=tmp_path)
    assert len(claude.calls) == 1


def test_usage_logged_even_if_response_unparsable(tmp_path):
    """[task:slack-spellcheck-bot:T-04] 응답 JSON 이 깨져도 과금된 호출은 기록된다."""
    slack, claude = FakeSlack(), FakeClaude(raw='{"has_error": tr')
    log = tmp_path / "usage.jsonl"
    bot.handle_message(EVENT, slack, claude, "claude-haiku-5-5", log)
    assert len(log.read_text().splitlines()) == 1
    assert slack.posts == []


def test_reply_even_if_usage_log_fails(tmp_path):
    """사용량 기록 실패가 답글을 막지 않는다."""
    blocker = tmp_path / "file"
    blocker.write_text("")
    slack = FakeSlack()
    bot.handle_message(EVENT, slack, FakeClaude(WRONG), "claude-haiku-5-5", blocker / "usage.jsonl")
    assert len(slack.posts) == 1


def test_reply_escapes_mentions(tmp_path):
    """원문 멘션·<!channel> 이 답글에서 다시 울리지 않는다."""
    verdict = bot.Verdict(has_error=True, corrected="<!channel> 됐다",
                          fixes=[bot.Fix(wrong="<@U1> 됬다", right="<@U1> 됐다", reason="준말")])
    slack, _, _ = run(EVENT, verdict, tmp_path=tmp_path)
    assert "<" not in slack.posts[0]["text"]


def test_usage_logged(tmp_path):
    """[task:slack-spellcheck-bot:T-04] Claude 호출마다 usage.jsonl 에 model·토큰·ts 1줄 추가."""
    _, _, log = run(EVENT, RIGHT, tmp_path=tmp_path)
    bot.handle_message(EVENT, FakeSlack(), FakeClaude(WRONG), "claude-haiku-5-5", log)
    rows = [json.loads(line) for line in log.read_text().splitlines()]
    assert len(rows) == 2
    for row in rows:
        assert row["model"] == "claude-haiku-5-5"
        assert row["input_tokens"] == 400 and row["output_tokens"] == 40
        assert row["ts"]


def test_cost_summary():
    """[task:slack-spellcheck-bot:T-05] Haiku 5.5·Sonnet 5.5 각각 USD 합계를 정확히 계산한다."""
    rows = [
        {"model": "claude-haiku-5-5", "input_tokens": 1_000_000, "output_tokens": 1_000_000, "ts": "2026-12-05T10:00:00"},
        {"model": "claude-haiku-5-5", "input_tokens": 400, "output_tokens": 40, "ts": "2026-12-06T10:00:00"},
        {"model": "claude-sonnet-5-5", "input_tokens": 500_000, "output_tokens": 100_000, "ts": "2026-12-05T11:00:00"},
    ]
    s = cost.summarize(rows)
    assert abs(s["by_model"]["claude-haiku-5-5"]["usd"] - (0.10 + 0.50 + 0.00004 + 0.00002)) < 1e-9
    assert abs(s["by_model"]["claude-sonnet-5-5"]["usd"] - (1.0 + 1.0)) < 1e-9
    assert s["by_model"]["claude-haiku-5-5"]["calls"] == 2
    assert abs(s["total_usd"] - 2.60006) < 1e-9
    assert set(s["by_day"]) == {"2026-12-05", "2026-12-06"}


def test_cost_skips_unknown_model():
    """가격표에 없는 모델은 리포트를 죽이지 않고 따로 센다."""
    s = cost.summarize([{"model": "claude-x", "input_tokens": 1, "output_tokens": 1, "ts": "2026-12-05T00:00:00"}])
    assert s["unknown_models"] == {"claude-x": 1} and s["total_usd"] == 0


def test_api_error_swallowed(tmp_path):
    """[task:slack-spellcheck-bot:T-06] Claude API 오류가 나도 예외 없이 답글을 생략한다."""
    req = httpx.Request("POST", "https://api.anthropic.com/v1/messages")
    errors = [
        anthropic.RateLimitError("rate", response=httpx.Response(429, request=req), body=None),
        anthropic.InternalServerError("boom", response=httpx.Response(500, request=req), body=None),
        anthropic.APIConnectionError(request=req),
        anthropic.APIResponseValidationError(response=httpx.Response(200, request=req), body=None),
    ]
    for err in errors:
        slack, _, _ = run(EVENT, error=err, tmp_path=tmp_path)
        assert slack.posts == []
    slack, _, _ = run(EVENT, raw="not json", tmp_path=tmp_path)  # 형식이 다른 응답
    assert slack.posts == []


def test_thinking_config_per_model():
    """Sonnet 5.5 는 disabled 가 400 이라 between_tools 를 쓴다."""
    assert bot.thinking_config("claude-haiku-5-5") == {"type": "disabled"}
    assert bot.thinking_config("claude-sonnet-5-5") == {"type": "between_tools"}
