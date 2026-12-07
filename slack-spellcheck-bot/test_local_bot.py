import sys
from pathlib import Path

import pytest

import local_bot

HERE = Path(__file__).parent
EVENT = {"type": "message", "channel": "C1", "ts": "111.222", "user": "U1", "text": "오늘 회의 됬다 안되요"}


class FakeSlack:
    def __init__(self, thread=None):
        self.posts = []
        self.thread = thread or []

    def chat_postMessage(self, **kwargs):
        self.posts.append(kwargs)
        return {"ts": "999.000"}

    def conversations_replies(self, **kwargs):
        return {"messages": self.thread}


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


def run(event, engine, history=None):
    slack = FakeSlack()
    local_bot.handle_message(event, slack, engine, history)
    return slack


def rows(history):
    return [l.split("\t") for l in history.read_text(encoding="utf-8").splitlines()]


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
    monkeypatch.delenv("ANTHROPIC_API_KEY", raising=False)
    assert len(run(EVENT, engine).posts) == 1
    assert "anthropic" not in (HERE / "local_bot.py").read_text(encoding="utf-8")
    # bot.py·test_bot.py 가 그대로인지는 PR diff 로 본다(레포 상태에 묶인 검사는 다른 브랜치에서 잘못 실패한다)


def test_engine_missing_binary_skips(tmp_path):
    """엔진 실행 파일을 띄우지 못해도(없음·빌드 중) 예외 없이 건너뛰고, 다음 메시지 때 다시 시도한다."""
    e = local_bot.Engine([str(tmp_path / "없음")], timeout=1.0)
    assert run(EVENT, e).posts == []
    assert run(EVENT, e).posts == []


FOOTER = "\n*다음을 사용하여 보냄* <@U0AUA47U5GF|Claude>"


def test_attribution_line_not_judged(engine):
    """[task:slack-local-spellcheck:T-08] 슬랙이 붙이는 출처 줄(다음을 사용하여 보냄 @앱, Sent using @앱)은 판정하지 않고, 그 줄만 빼면 맞는 메시지엔 답글이 없다."""
    assert run({**EVENT, "text": "오늘 점심 뭐 먹을까요" + FOOTER}, engine).posts == []
    assert run({**EVENT, "text": "오늘 점심 뭐 먹을까요\n*Sent using* <@U1|Claude>"}, engine).posts == []
    assert run({**EVENT, "text": "ㅇㅋ" + FOOTER}, engine).posts == []  # 출처 줄을 빼면 5자 미만
    slack = run({**EVENT, "text": "오늘 회의 됬다" + FOOTER}, engine)
    assert len(slack.posts) == 1
    assert lines_seen(engine) == ["오늘 점심 뭐 먹을까요", "오늘 점심 뭐 먹을까요", "오늘 회의 됬다"]


def test_reply_recorded_in_history(engine, tmp_path):
    """[task:slack-local-spellcheck:T-09] 답글을 단 메시지는 slack-history.tsv 에 history.tsv 와 같은 5칸(앱 slack)으로 남고, 기록 실패가 답글을 막지 않는다."""
    history = tmp_path / "data" / "slack-history.tsv"
    run({**EVENT, "text": "오늘 점심 뭐 먹을까요"}, engine, history)
    assert not history.exists()  # 답글이 없으면 기록도 없다
    run({**EVENT, "text": "오늘 회의 됬다\n내일은 안되요"}, engine, history)
    [row] = rows(history)
    assert len(row) == 5 and row[0][:4].isdigit() and row[1] == "slack"
    assert row[2] == "오늘 회의 됬다 내일은 안되요" and row[3] == "됬다→됐다 / 안되요→안 돼요" and row[4] == ""
    history.write_text("x\tslack\ta\tb\t\n" * 1100, encoding="utf-8")
    run(EVENT, engine, history)
    assert len(rows(history)) == 1000
    blocked = tmp_path / "file"
    blocked.write_text("")
    assert len(run(EVENT, engine, blocked / "slack-history.tsv").posts) == 1  # 폴더 자리에 파일이 있어 기록 실패


def test_x_reaction_marks_false_alarm(engine, tmp_path):
    """[task:slack-local-spellcheck:T-10] 봇 답글에 ❌(:x:) 반응이 달리면 그 메시지 기록 줄 반응 칸이 오탐이 된다."""
    history = tmp_path / "slack-history.tsv"
    run(EVENT, engine, history)
    run({**EVENT, "ts": "333.000", "text": "내일 회의 됬다"}, engine, history)
    thread = [{"ts": "111.222", "text": EVENT["text"]}, {"ts": "999.000", "text": "✏️ 맞춤법 확인", "user": "UBOT"}]
    reaction = {"reaction": "x", "item_user": "UBOT", "item": {"type": "message", "channel": "C1", "ts": "999.000"}}
    for other in [{**reaction, "reaction": "thumbsup"}, {**reaction, "item_user": "U1"}]:
        local_bot.handle_reaction(other, FakeSlack(thread), history, "UBOT")
    assert [r[4] for r in rows(history)] == ["", ""]
    local_bot.handle_reaction(reaction, FakeSlack(thread), history, "UBOT")
    assert [r[4] for r in rows(history)] == ["오탐", ""]


def test_false_alarm_pairs_suppressed(engine, tmp_path):
    """[task:slack-local-spellcheck:T-11] 오탐으로 기록된 틀린 말→고친 말 짝은 다른 메시지에서도 답글에서 빠지고, 남는 게 없으면 답글이 없다."""
    history = tmp_path / "slack-history.tsv"
    history.write_text("2026-12-07 10:00:00\tslack\t예전 문장\t됬다→됐다\t오탐\n"
                       "2026-12-07 10:00:01\tslack\t다른 문장\t몇일→며칠\t\n", encoding="utf-8")
    slack = run({**EVENT, "text": "어제 회의 됬다 안되요 몇일"}, engine, history)
    assert len(slack.posts) == 1
    text = slack.posts[0]["text"]
    assert "됬다" not in text and "`안되요` → `안 돼요`" in text and "`몇일` → `며칠`" in text
    assert run({**EVENT, "text": "어제 회의는 됬다"}, engine, history).posts == []
