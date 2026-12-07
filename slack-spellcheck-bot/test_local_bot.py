import subprocess
import sys
from pathlib import Path

import pytest

import local_bot

HERE = Path(__file__).parent
EVENT = {"type": "message", "channel": "C1", "ts": "111.222", "user": "U1", "text": "오늘 회의 됬다 안되요"}


class FakeSlack:
    def __init__(self):
        self.posts = []

    def chat_postMessage(self, **kwargs):
        self.posts.append(kwargs)


@pytest.fixture
def engine(tmp_path, request):
    mode = getattr(request, "param", "ok")
    seen = tmp_path / "seen.txt"
    e = local_bot.Engine([sys.executable, str(HERE / "fake_suggest.py"), str(seen), mode], timeout=2.0)
    e.seen = seen
    yield e
    e.stop()


def lines_seen(engine):
    return engine.seen.read_text(encoding="utf-8").splitlines() if engine.seen.exists() else []


def run(event, engine):
    slack = FakeSlack()
    local_bot.handle_message(event, slack, engine)
    return slack


def test_reply_on_typo(engine):
    """[task:slack-local-spellcheck:T-01] 로컬 엔진이 찾은 틀린 말이 있으면 스레드 답글 1건, 틀린 말 → 고친 말 포함."""
    slack = run(EVENT, engine)
    assert len(slack.posts) == 1
    post = slack.posts[0]
    assert post["channel"] == "C1" and post["thread_ts"] == "111.222"
    assert "`됬다` → `됐다`" in post["text"] and "`안되요` → `안 돼요`" in post["text"]
    assert lines_seen(engine) == ["오늘 회의 됬다 안되요"]


def test_no_reply_when_clean(engine):
    """[task:slack-local-spellcheck:T-02] 틀린 말이 없으면 답글을 달지 않는다."""
    slack = run({**EVENT, "text": "오늘 점심 뭐 먹을까요"}, engine)
    assert slack.posts == [] and lines_seen(engine) == ["오늘 점심 뭐 먹을까요"]


def test_skips_without_engine(engine):
    """[task:slack-local-spellcheck:T-03] 봇·subtype·(코드·URL·멘션 빼고) 5자 미만 메시지는 엔진에 넘기지 않는다."""
    for event in [{**EVENT, "bot_id": "B1"},
                  {**EVENT, "subtype": "message_changed"},
                  {**EVENT, "text": "ㅇㅋ 굿 "},
                  {**EVENT, "text": "<@U123> 됬다 `안되요 몇일 됬다`"},
                  {**EVENT, "text": "<https://example.com/됬다>"}]:
        assert run(event, engine).posts == []
    assert lines_seen(engine) == []


def test_multiline_one_reply(engine):
    """[task:slack-local-spellcheck:T-04] 여러 줄은 줄마다 판정해 답글 하나에 모으고, 코드 블록·URL·멘션은 판정에 넣지 않는다."""
    text = "<@U1> 오늘 회의 됬다\n```몇일 안되요```\n\n<https://x.com/a> 내일은 안되요"
    slack = run({**EVENT, "text": text}, engine)
    assert len(slack.posts) == 1
    assert "`됬다` → `됐다`" in slack.posts[0]["text"] and "`안되요` → `안 돼요`" in slack.posts[0]["text"]
    assert "몇일" not in slack.posts[0]["text"]
    assert lines_seen(engine) == ["오늘 회의 됬다", "내일은 안되요"]


@pytest.mark.parametrize("engine", ["die", "hang"], indirect=True)
def test_engine_failure_skips_and_restarts(engine):
    """[task:slack-local-spellcheck:T-05] 엔진이 죽거나 시간 안에 답하지 않으면 답글 없이 넘기고(예외 없음), 다음 메시지 때 다시 켠다."""
    assert run(EVENT, engine).posts == []
    assert run(EVENT, engine).posts == []
    assert lines_seen(engine) == ["오늘 회의 됬다 안되요"] * 2  # 두 번째 메시지도 새 엔진이 받았다


def test_no_external_model_and_bot_untouched(engine, monkeypatch):
    """[task:slack-local-spellcheck:T-06] 로컬 모드는 외부 모델 클라이언트를 만들지 않고 API 키 없이 돈다. 기존 bot.py·test_bot.py 는 그대로다."""
    import anthropic

    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    monkeypatch.setattr(anthropic, "Anthropic", lambda *a, **k: pytest.fail("Claude 클라이언트를 만들면 안 됨"))
    assert len(run(EVENT, engine).posts) == 1
    assert "anthropic" not in (HERE / "local_bot.py").read_text(encoding="utf-8")
    changed = subprocess.run(["git", "diff", "--name-only", "origin/main", "--", "bot.py", "test_bot.py"],
                             cwd=HERE, capture_output=True, text=True, check=True).stdout
    assert changed == ""
