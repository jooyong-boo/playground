import json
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


# --- slack-jev-gate: 보조 용언 거름 + Jev 확인 ---
import jev_gate


class FakeJev:
    """Jev 응답을 흉내 낸다. probs: 틀린 말 → 확률, error: 던질 예외, answers: 그대로 돌려줄 answers."""
    def __init__(self, probs=None, error=None, answers=None):
        self.probs, self.error, self.answers, self.calls = probs or {}, error, answers, []

    def __call__(self, body, key, timeout):
        self.calls.append(body)
        if self.error:
            raise self.error
        if self.answers is not None:
            return {"answers": self.answers}
        qs = body["questions"]
        wrong = {qid: next(w for w in self.probs if f"'{w}'" in json.dumps(q, ensure_ascii=False)) for qid, q in qs.items()}
        return {"answers": {qid: {"type": "noul", "noul": self.probs[w]} for qid, w in wrong.items()}}


def gate_with(fake, **env):
    return jev_gate.make_gate({"TYPESAFE_API_KEY": "k", **env}, post=fake)


def test_aux_spacing_rule():
    """[task:slack-jev-gate:T-01] 공백만 다르고 띄운 뒤가 보조 용언이면 빼고, 보조 용언이 아닌 띄어쓰기는 남긴다."""
    for w, f in [("해보세요", "해 보세요"), ("해주시겠어요", "해 주시겠어요"), ("알려줄", "알려 줄"), ("써둘게", "써 둘게"), ("돼버렸다", "돼 버렸다"),
                 ("해봤는데", "해 봤는데"), ("응원해주면", "응원해 주면"), ("먹어버렸어", "먹어 버렸어"), ("찾아보고", "찾아 보고"), ("놓아두세요", "놓아 두세요")]:
        assert jev_gate.aux_spacing(w, f), (w, f)
    for w, f in [("할수있다", "할 수 있다"), ("수 밖에", "수밖에"), ("됬다", "됐다"), ("국어선생님", "국어 선생님"),
                 ("해볼수있다", "해 볼 수 있다"), ("해이거", "해 이거"), ("공부 하는", "공부하는"),
                 ("가보고싶다", "가 보고 싶다"),  # -고 싶다 는 띄어야 하는 자리라 남긴다
                 # 조사·명사 뒤, 보조 용언과 첫 음절이 같은 흔한 말 앞의 띄어쓰기는 진짜 오류라 남긴다
                 ("집에가요", "집에 가요"), ("학교에오세요", "학교에 오세요"), ("회사에있어요", "회사에 있어요"), ("사과가있어요", "사과가 있어요"),
                 ("친구에게주세요", "친구에게 주세요"), ("책상에놓고", "책상에 놓고"), ("집에서보자", "집에서 보자"), ("엄마한테가", "엄마한테 가"),
                 ("너와가고", "너와 가고"), ("여기에두고", "여기에 두고"), ("회사가요", "회사 가요"), ("회사내", "회사 내"),
                 ("그래내가", "그래 내가"), ("이거내일", "이거 내일"), ("그래오늘", "그래 오늘"), ("해가장", "해 가장"), ("그래주말에", "그래 주말에")]:
        assert not jev_gate.aux_spacing(w, f), (w, f)


def test_reply_drops_aux_spacing(engine):
    """[task:slack-jev-gate:T-01] 답글에서 보조 용언 띄어쓰기(`해보세요`)는 빠지고 `할수있다→할 수 있다` 는 남는다."""
    slack = run({**EVENT, "text": "할수있다 해보세요"}, engine)
    text = slack.posts[0]["text"]
    assert "할수있다" in text and "해보세요" not in text


def test_gate_drops_below_threshold(engine, tmp_path):
    """[task:slack-jev-gate:T-02] Jev 확률이 0.7 미만인 지적은 빠지고, 요청에는 jev-latest·가이드·문장·교정안이 실린다. JEV_MIN 으로 기준을 바꾼다."""
    fake = FakeJev({"됬다": 0.9, "몇일": 0.69})
    slack = FakeSlack()
    local_bot.handle_message({**EVENT, "text": "됬다 몇일"}, slack, engine, None, gate_with(fake))
    assert "`됬다` → `됐다`" in slack.posts[0]["text"] and "몇일" not in slack.posts[0]["text"]
    body = json.dumps(fake.calls[0], ensure_ascii=False)
    assert fake.calls[0]["model"] == "jev-latest" and "됬다 몇일" in body and "'몇일'" in body and "'며칠'" in body
    assert "보조 용언" in body  # 가이드가 실린다
    slack2 = FakeSlack()
    local_bot.handle_message({**EVENT, "text": "됬다 몇일"}, slack2, engine, None, gate_with(FakeJev({"됬다": 0.9, "몇일": 0.69}), JEV_MIN="0.5"))
    assert "몇일" in slack2.posts[0]["text"]


def test_gate_one_request_per_message(engine):
    """[task:slack-jev-gate:T-03] 한 메시지의 지적들은 Jev 한 번에 묻고, 지적이 없는 메시지는 Jev 에 보내지 않는다."""
    fake = FakeJev({"됬다": 0.9, "몇일": 0.9})
    local_bot.handle_message({**EVENT, "text": "됬다.\n몇일"}, FakeSlack(), engine, None, gate_with(fake))
    assert len(fake.calls) == 1 and len(fake.calls[0]["questions"]) == 2
    local_bot.handle_message({**EVENT, "text": "오늘 점심 뭐 먹을까요"}, FakeSlack(), engine, None, gate_with(fake))
    local_bot.handle_message({**EVENT, "text": "해보세요"}, FakeSlack(), engine, None, gate_with(fake))  # 보조 용언만 → 물을 지적 없음
    assert len(fake.calls) == 1


def test_gate_all_dropped_no_reply_no_history(engine, tmp_path):
    """[task:slack-jev-gate:T-04] 지적이 모두 빠지면 답글도 기록도 없다."""
    history = tmp_path / "h.tsv"
    slack = FakeSlack()
    local_bot.handle_message({**EVENT, "text": "됬다 몇일"}, slack, engine, history, gate_with(FakeJev({"됬다": 0.1, "몇일": 0.2})))
    assert slack.posts == [] and not history.exists()


@pytest.mark.parametrize("fake", [FakeJev(error=OSError("network")), FakeJev(error=TimeoutError()),
                                  FakeJev(answers={}), FakeJev(answers={"q0": {"noul": "x"}})])
def test_gate_failure_keeps_engine_result(engine, fake, caplog):
    """[task:slack-jev-gate:T-05] Jev 가 실패(네트워크·시간 초과·응답 형식 오류)하면 엔진 결과로 답글을 달고 로그에 남긴다."""
    slack = FakeSlack()
    local_bot.handle_message({**EVENT, "text": "됬다"}, slack, engine, None, gate_with(fake))
    assert "`됬다` → `됐다`" in slack.posts[0]["text"]
    assert any("Jev" in r.getMessage() for r in caplog.records if r.levelname in ("ERROR", "WARNING"))


def test_gate_off_without_key(caplog):
    """[task:slack-jev-gate:T-05] TYPESAFE_API_KEY 가 없으면 Jev 확인을 끄고(엔진 결과 그대로) 로그에 남긴다."""
    assert jev_gate.make_gate({}) is None
    assert any("TYPESAFE_API_KEY" in r.getMessage() for r in caplog.records if r.levelname == "WARNING")


def test_gate_skips_modes_turned_off(engine, monkeypatch):
    """앱 메뉴에서 끈 종류의 지적만 있는 메시지는 Jev 에 보내지 않고, 켠 종류 지적만 묻는다."""
    monkeypatch.setenv("SPELL_MODES", "spelling")
    fake = FakeJev({"됬다": 0.9})
    local_bot.handle_message({**EVENT, "text": "할수있다"}, FakeSlack(), engine, None, gate_with(fake))
    assert fake.calls == []
    local_bot.handle_message({**EVENT, "text": "할수있다 됬다"}, FakeSlack(), engine, None, gate_with(fake))
    assert len(fake.calls) == 1 and len(fake.calls[0]["questions"]) == 1


def test_silent_records_without_reply(engine, tmp_path):
    """[task:slack-quiet-tone:T-01] SPELL_SILENT=1 이면 지적이 있어도 답글을 달지 않고 slack-history.tsv 에만 기록한다."""
    history = tmp_path / "slack-history.tsv"
    slack = FakeSlack()
    local_bot.handle_message(EVENT, slack, engine, history, silent=True)
    assert slack.posts == []
    [row] = rows(history)
    assert row[2] == "오늘 회의 됬다 안되요" and "됬다→됐다" in row[3]
    assert local_bot.is_silent({"SPELL_SILENT": "1"}) and not local_bot.is_silent({"SPELL_SILENT": "0"})


def test_not_silent_by_default(engine, tmp_path):
    """[task:slack-quiet-tone:T-02] SPELL_SILENT 가 없으면 지금처럼 답글도 달고 기록도 남긴다."""
    history = tmp_path / "slack-history.tsv"
    slack = run(EVENT, engine, history)
    assert len(slack.posts) == 1 and len(rows(history)) == 1


@pytest.mark.parametrize("sentence,wrong,fixed", [
    ("또 까먹으신거 아녀", "까먹으신거 아녀", "까먹으신 거 아냐"),
    ("AI 더 발전하면 내가언제그랬슴", "내가언제그랬슴", "내가언제 그랬음"),
    ("그거 내가 할게염 ㅋㅋ", "할게염", "할게요"),
    ("그거 내가 할게염 :smile:", "할게염", "할게요"),
    ("그거 내가 할게염 😊", "할게염", "할게요"),
])
def test_tone_ending_dropped(sentence, wrong, fixed):
    """[task:slack-quiet-tone:T-03] 고친 곳이 메시지 마지막 글자 하나이고 원래 글자가 구어체 끝 글자면 그 지적을 뺀다."""
    assert local_bot.tone_ending(sentence, wrong, fixed)


@pytest.mark.parametrize("sentence,wrong,fixed", [
    ("제가 쓸려고 하는편이긴합니다", "쓸려고", "쓰려고"),
    ("어제 회의 끝났다고 들었는데 정리 됬나요", "정리 됬나요", "정리 됐나요"),
    ("너랑 나랑 생각이 틀려서", "틀려서", "달라서"),
    ("내일은 안되요", "안되요", "안 돼요"),
    ("그건 제가 할께", "할께", "할게"),
    ("아녀 그건 아니고 내일 해요", "아녀", "아냐"),  # 메시지 끝이 아니면 남긴다
])
def test_spelling_fix_kept(sentence, wrong, fixed):
    """[task:slack-quiet-tone:T-04] 어미가 아닌 철자 지적은 남긴다."""
    assert not local_bot.tone_ending(sentence, wrong, fixed)


def test_reply_drops_tone_ending(engine, monkeypatch):
    """[task:slack-quiet-tone:T-03] 말투 끝 글자만 고친 지적은 답글에서 빠지고, 같은 메시지의 다른 지적은 남는다."""
    monkeypatch.setattr(engine, "suggest", lambda line: [("됬다", "됐다"), ("그랬슴", "그랬음")])
    slack = run({**EVENT, "text": "회의 됬다 내가 언제 그랬슴"}, engine)
    assert "됬다" in slack.posts[0]["text"] and "그랬슴" not in slack.posts[0]["text"]


def test_drop_not_in_sentence():
    """[task:slack-tone-pairs:T-01] 틀린 말이 판정 문장에 그대로 없으면 뺀다."""
    assert local_bot.drop_reason("시간적 여유나 휴식(겨를)을 준다는 뜻", "휴식겨를을", "휴식 겨를을") == "원문에 없음"
    assert local_bot.drop_reason("계정 중에서  라는 거", "중에서 라는", "중에서라는") == "원문에 없음"
    assert local_bot.drop_reason("그거 됬는데,그래서", "됬는데그래서", "됐는데 그래서") == ""  # 철자 지적은 남긴다


@pytest.mark.parametrize("sentence,wrong,fixed", [
    ("성경님", "성경님", "성경 님"),
    ("주용님 오늘 배포하실거 있나요", "주용님", "주용 님"),
])
def test_drop_name_nim(sentence, wrong, fixed):
    """[task:slack-tone-pairs:T-02] 이름 뒤 님만 띄운 지적은 뺀다."""
    assert local_bot.drop_reason(sentence, wrong, fixed) == "이름 뒤 님"


@pytest.mark.parametrize("sentence,wrong,fixed", [
    ("무즈가 머지", "머지", "뭐지"),
    ("와 10마넌으로 머하지", "머하지", "뭐하지"),
    ("진심으로 스트레스 받구요", "받구요", "받고요"),
    ("그래도 내일 뭐 잘드시겠져", "잘드시겠져", "잘드시겠죠"),
    ("알거등요", "알거등요", "알거든요"),
    ("별로 안땡기네요", "안땡기네요", "안당기네요"),
    ("뭐고 영상 재생이 왜 안돼", "뭐고", "뭐야"),
])
def test_drop_tone_pairs(sentence, wrong, fixed):
    """[task:slack-tone-pairs:T-03] 구어체 짝 한 글자만 바꾼 지적은 위치와 상관없이 뺀다."""
    assert local_bot.drop_reason(sentence, wrong, fixed) == "구어체 짝"


@pytest.mark.parametrize("sentence,wrong,fixed", [
    ("회의 정리 됬나요", "정리 됬나요", "정리됐나요"),
    ("로컬이였어요", "로컬이였어요", "로컬이었어요"),
    ("며칠전애", "며칠전애", "며칠 전에"),
    ("하던가", "하던가", "하든가"),
    ("이런것도 적히면 웃기겟다", "웃기겟다", "웃기겠다"),
    ("뭐고 영상 재생이 왜 안돼", "안돼", "안 돼"),
    ("두분 다 생일 축하드립니다", "두분", "두 분"),
    ("근데 오늘 일 제대로 안해서", "안해서", "안 해서"),
    ("100만원도 안되긴하네요", "100만원도 안되긴하네요", "100만 원도 안 되긴 하네요"),
    ("답장 하겠냐고", "답장 하겠냐고", "답장하겠냐고"),
    ("계획대로 라길래", "계획대로 라길래", "계획대로라길래"),
])
def test_keep_real_fixes(sentence, wrong, fixed):
    """[task:slack-tone-pairs:T-04] 철자·띄어쓰기 지적은 남는다."""
    assert local_bot.drop_reason(sentence, wrong, fixed) == ""


def test_drop_latin_changed():
    """[task:slack-tone-pairs:T-06] 영문·숫자가 바뀌는 지적은 뺀다."""
    s = "오늘 prod 배포하기전에 포함시킬거"
    assert local_bot.drop_reason(s, "prod 배포하기전에 포함시킬거", "pd 배포하기 전에 포함시킬 거") == "영문·숫자 바뀜"
    assert local_bot.drop_reason("80만원", "80만원", "80만 원") == ""


@pytest.mark.parametrize("sentence,wrong,fixed", [
    ("그냥 와서", "그냥 와서", "그냥와서"),
    ("제가 내일 집에 오는데 굳이", "집에 오는데", "집에오는데"),
    ("이 시대 최고의 연프 나는솔로", "연프 나는솔로", "연프나는 솔로"),
])
def test_drop_wrong_join(sentence, wrong, fixed):
    """[task:slack-tone-pairs:T-07] 공백을 없앤 뒷말이 하다·되다·이다 활용형이나 조사·어미가 아니면 뺀다."""
    assert local_bot.drop_reason(sentence, wrong, fixed) == "붙여 쓸 말이 아님"


@pytest.mark.parametrize("wrong,fixed", [
    ("답장 하겠냐고", "답장하겠냐고"),
    ("계획대로 라길래", "계획대로라길래"),
    ("정리 했어요", "정리했어요"),
    ("공부 됐다", "공부됐다"),
    ("학생 입니다", "학생입니다"),
    ("완료 시켰어요", "완료시켰어요"),
    ("학교 에서", "학교에서"),
    ("나 도", "나도"),
    ("할 지", "할지"),
    ("갈 게요", "갈게요"),
    ("수 밖에", "수밖에"),
])
def test_keep_right_join(wrong, fixed):
    """[task:slack-tone-pairs:T-07] 활용형·조사·어미를 붙이는 지적은 남긴다."""
    assert local_bot.drop_reason(f"그건 {wrong} 뭐", wrong, fixed) == ""


def test_reply_drops_noise(engine, monkeypatch):
    """[task:slack-tone-pairs:T-02] 님 띄우기 지적은 답글에서 빠지고 같은 메시지의 다른 지적은 남는다."""
    monkeypatch.setattr(engine, "suggest", lambda line: [("주용님", "주용 님"), ("배포하실거", "배포하실 거")])
    slack = run({**EVENT, "text": "주용님 오늘 배포하실거 있나요"}, engine)
    assert "배포하실거" in slack.posts[0]["text"] and "주용님" not in slack.posts[0]["text"]


def test_reply_follows_app_menu_file(tmp_path):
    """[task:spell-alarm-menu-fixes:T-02] SPELL_SILENT 가 없으면 부를 때마다 slack-reply.txt 를 읽어 on 이면 답글, off·없음이면 기록만. SPELL_SILENT 가 있으면 그것을 따른다."""
    f = tmp_path / "slack-reply.txt"
    assert local_bot.is_silent({}, f)  # 파일 없음 → 기록만
    f.write_text("on\n", encoding="utf-8")
    assert not local_bot.is_silent({}, f)
    f.write_text("off\n", encoding="utf-8")
    assert local_bot.is_silent({}, f)
    assert not local_bot.is_silent({"SPELL_SILENT": "0"}, f) and local_bot.is_silent({"SPELL_SILENT": "1"}, tmp_path / "x")
