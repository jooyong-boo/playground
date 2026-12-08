import sys
from pathlib import Path

import pytest

import local_bot

HERE = Path(__file__).parent
EVENT = {"type": "message", "channel": "C1", "ts": "111.222", "user": "U1", "text": "오늘 회의 됬다 안되요"}


class FakeSlack:
    """보낸 답글을 기억하고, conversations_replies 로 ts 이후 메시지를 돌려준다."""
    def __init__(self):
        self.posts = []

    def chat_postMessage(self, **kwargs):
        ts = f"9{len(self.posts):02d}.000"
        self.posts.append({**kwargs, "ts": ts})
        return {"ts": ts}

    def conversations_replies(self, channel, ts, oldest, inclusive, include_all_metadata, limit, cursor=None):
        assert include_all_metadata and inclusive
        later = [{"ts": p["ts"], "text": p["text"], "metadata": p["metadata"]} for p in self.posts if p["ts"] >= oldest]
        return {"messages": [{"ts": "100.000", "text": "스레드 부모"}] + later}


@pytest.fixture(autouse=True)
def default_modes(tmp_path, monkeypatch):
    """이 맥의 실제 앱 설정(modes.txt)·환경 변수에 테스트가 흔들리지 않게 둘 다 켠 상태로 시작한다."""
    monkeypatch.delenv("SPELL_MODES", raising=False)
    monkeypatch.setattr(local_bot, "MODES_FILE", tmp_path / "no-modes.txt")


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


def run(event, engine, history=None, slack=None):
    slack = slack or FakeSlack()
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
    assert "`됬다` → `됐다`" in post["text"] and "`안되요` → `안돼요`" in post["text"] and "`안돼요` → `안 돼요`" in post["text"]  # 섞인 지적은 두 묶음(slack-reply-sections T-02)
    assert lines_seen(engine) == ["오늘 회의 됬다 안되요"]


def test_no_reply_when_clean(engine):
    """[task:slack-local-spellcheck:T-02] 틀린 말이 없으면 답글을 달지 않는다."""
    slack = run({**EVENT, "text": "오늘 점심 뭐 먹을까요"}, engine)
    assert slack.posts == [] and lines_seen(engine) == ["오늘 점심 뭐 먹을까요"]


def test_skips_without_engine(engine):
    """[task:slack-local-spellcheck:T-03] 봇·subtype·(코드·URL·멘션 빼고) 2자 미만 메시지는 엔진에 넘기지 않고, 4자짜리 짧은 메시지는 판정한다."""
    for event in [{**EVENT, "bot_id": "B1"},
                  {**EVENT, "subtype": "message_changed"},
                  {**EVENT, "text": "ㅇ "},
                  {**EVENT, "text": "<@U123> 됬 `안되요 몇일 됬다`"},
                  {**EVENT, "text": "<https://example.com/됬다>"}]:
        assert run(event, engine).posts == []
    assert lines_seen(engine) == []
    run({**EVENT, "text": "외않됀데"}, engine)
    assert lines_seen(engine) == ["외않됀데"]


def test_multiline_one_reply(engine):
    """[task:slack-local-spellcheck:T-04] 여러 줄은 줄마다 판정해 답글 하나에 모으고, 코드 블록·URL·멘션은 판정에 넣지 않는다."""
    text = "<@U1> 오늘 회의 됬다\n```몇일 안되요```\n\n<https://x.com/a> 내일은 안되요"
    slack = run({**EVENT, "text": text}, engine)
    assert len(slack.posts) == 1
    assert "`됬다` → `됐다`" in slack.posts[0]["text"] and "`안되요` → `안돼요`" in slack.posts[0]["text"]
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
    assert run({**EVENT, "text": "ㅇ" + FOOTER}, engine).posts == []  # 출처 줄을 빼면 2자 미만
    assert run({**EVENT, "text": "오늘 점심 뭐 먹을까요 *다음을 사용하여 보냄*\u00a0<@U1|Claude>"}, engine).posts == []  # 같은 줄·NBSP
    slack = run({**EVENT, "text": "오늘 회의 됬다" + FOOTER}, engine)
    assert len(slack.posts) == 1
    assert lines_seen(engine) == ["오늘 점심 뭐 먹을까요"] * 3 + ["오늘 회의 됬다"]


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
    history, slack = tmp_path / "slack-history.tsv", FakeSlack()
    run({**EVENT, "ts": "100.000"}, engine, history, slack)  # 스레드 부모(답글 900)
    run({**EVENT, "ts": "101.000", "thread_ts": "100.000", "text": "내일 회의 됬다"}, engine, history, slack)  # 스레드 안(답글 901)
    reaction = {"reaction": "x", "item_user": "UBOT", "item": {"type": "message", "channel": "C1", "ts": "901.000"}}
    for other in [{**reaction, "reaction": "thumbsup"}, {**reaction, "item_user": "U1"}]:
        local_bot.handle_reaction(other, slack, history, "UBOT")
    assert [r[4] for r in rows(history)] == ["", ""]
    local_bot.handle_reaction(reaction, slack, history, "UBOT")
    assert [r[4] for r in rows(history)] == ["", "오탐"]  # 스레드 부모가 아니라 그 답글이 지적한 메시지
    local_bot.handle_reaction({**reaction, "item": {**reaction["item"], "ts": "900.000"}}, slack, history, "UBOT")
    assert [r[4] for r in rows(history)] == ["오탐", "오탐"]


def test_false_alarm_pairs_suppressed(engine, tmp_path):
    """[task:slack-local-spellcheck:T-11] 오탐으로 기록된 틀린 말→고친 말 짝은 다른 메시지에서도 답글에서 빠지고, 남는 게 없으면 답글이 없다."""
    history = tmp_path / "slack-history.tsv"
    history.write_text("2026-12-07 10:00:00\tslack\t예전 문장\t됬다→됐다\t오탐\n"
                       "2026-12-07 10:00:01\tslack\t다른 문장\t몇일→며칠\t\n", encoding="utf-8")
    slack = run({**EVENT, "text": "어제 회의 됬다 안되요 몇일"}, engine, history)
    assert len(slack.posts) == 1
    text = slack.posts[0]["text"]
    assert "됬다" not in text and "`안되요` → `안돼요`" in text and "`몇일` → `며칠`" in text
    assert run({**EVENT, "text": "어제 회의는 됬다"}, engine, history).posts == []


def test_sentences_split_and_deletions_dropped(engine):
    """한 줄의 여러 문장은 spell-alarm 처럼 . ? ! 에서 끊어 따로 판정하고, 고친 말이 빈 지적은 버린다."""
    slack = run({**EVENT, "text": "확인입니다. 오늘 회의 됬다? 지울말 있음"}, engine)
    assert lines_seen(engine) == ["확인입니다", "오늘 회의 됬다", "지울말 있음"]
    assert len(slack.posts) == 1 and "지울말" not in slack.posts[0]["text"]
    assert run({**EVENT, "text": "지울말 하나만 있음"}, engine).posts == []


def test_engine_cmd_passes_modes():
    """[task:spell-modes:T-05] SPELL_MODES 가 있으면 엔진에 --modes 로 넘기고, 없으면 넘기지 않는다(둘 다 켬)."""
    from pathlib import Path

    from local_bot import engine_cmd

    base = engine_cmd(Path("/sc"), Path("/m"), {})
    assert base == ["/sc", "suggest", "--et5", "/m/et5", "--kiwi", "/m/kiwi"]
    assert engine_cmd(Path("/sc"), Path("/m"), {"SPELL_MODES": "spelling"}) == base + ["--modes", "spelling"]


def test_reply_split_spelling_and_spacing():
    """[task:slack-reply-sections:T-01] 답글이 맞춤법·띄어쓰기 묶음으로 나뉘고 빈 묶음은 안 보인다."""
    both = local_bot.format_reply([("됬다", "됐다"), ("보내드리겠습니다", "보내 드리겠습니다")])
    assert both.index("✏️ 맞춤법") < both.index("됬다") < both.index("␣ 띄어쓰기") < both.index("보내드리겠습니다")
    only = local_bot.format_reply([("됬다", "됐다")])
    assert "✏️ 맞춤법" in only and "띄어쓰기" not in only


def test_mixed_fix_goes_to_both_sections():
    """[task:slack-reply-sections:T-02] 오타와 띄어쓰기가 섞인 지적은 두 묶음에 나눠 보인다."""
    assert local_bot.sections([("됬을거야", "됐을 거야")]) == ([("됬을거야", "됐을거야")], [("됐을거야", "됐을 거야")])


def test_false_alarm_and_history_unchanged(engine, tmp_path, monkeypatch):
    """[task:slack-reply-sections:T-03] 기록은 엔진 지적 그대로 남고, ❌ 오탐 짝은 다음부터 빠진다."""
    monkeypatch.delenv("SPELL_MODES", raising=False)
    monkeypatch.setattr(local_bot, "MODES_FILE", tmp_path / "none.txt")
    history = tmp_path / "h.tsv"
    run(EVENT, engine, history)
    assert rows(history)[-1][3] == "됬다→됐다 / 안되요→안 돼요"
    local_bot.mark_false_alarm(history, rows(history)[-1][2])
    slack = run({**EVENT, "ts": "111.333", "text": "몇일 됬다"}, engine, history)
    assert "몇일" in slack.posts[0]["text"] and "됬다" not in slack.posts[0]["text"]


def test_bot_follows_app_modes(engine, tmp_path, monkeypatch):
    """[task:slack-reply-sections:T-05] 앱 메뉴 설정(modes.txt)을 메시지마다 따르고, SPELL_MODES 가 우선한다."""
    monkeypatch.delenv("SPELL_MODES", raising=False)
    modes = tmp_path / "modes.txt"
    monkeypatch.setattr(local_bot, "MODES_FILE", modes)
    modes.write_text("spelling\n", encoding="utf-8")
    text = run(EVENT, engine).posts[0]["text"]
    assert "됐다" in text and "띄어쓰기" not in text and "안 돼요" not in text  # 안되요→안 돼요 의 띄어쓰기 몫은 빠지고 안돼요만
    modes.write_text("spacing\n", encoding="utf-8")
    assert run({**EVENT, "text": "됬다"}, engine).posts == []  # 꺼진 묶음만 있으면 답글 없음
    monkeypatch.setenv("SPELL_MODES", "spelling")
    assert run({**EVENT, "text": "됬다"}, engine).posts != []
