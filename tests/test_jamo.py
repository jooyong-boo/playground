"""입력기 조합 중 낱자 오탐 막기: 낱자 어절 거르기, 낱자 섞인 문장 판정 안 함, 바뀐 게 없는 항목 빼기."""

from bench.prefilter import prefilter
from tests.test_rust_core import _run
from tests.test_watch import _model_args, _watch

COMPOSING = "ㅇㅇ 커밋해 남은 수ㅗㅇ동 ㅎ확인 항목도 ㅊ처리하고"


def test_jamo_only_words_are_removed_same_in_rust_and_python():
    """[task:spell-alarm-jamo:T-01] 낱자로만 된 어절(ㅇㅇ·ㅋㅋㅋ·ㅠㅠ)은 지우고, Rust 와 Python 거르기가 같은 결과를 낸다."""
    cases = {
        "ㅇㅇ 커밋해": "커밋해",
        "ㅋㅋㅋ 고마워 ㅠㅠ": "고마워",
        "ㄱㄱ": "",
        "됬다고 했잖아": "됬다고 했잖아",
    }
    assert [prefilter(s) for s in cases] == list(cases.values())
    out = _run(["prefilter"], "\n".join(cases) + "\n")
    assert out.returncode == 0, out.stderr
    assert out.stdout.splitlines() == list(cases.values())


def test_sentence_with_composing_jamo_is_not_judged():
    """[task:spell-alarm-jamo:T-02] 낱자와 완성 글자가 한 어절에 섞인 문장은 판정하지 않고(고칠 말 없음·알림 없음), 보통 틀린 문장은 그대로 잡는다."""
    out = _run(["suggest", *_model_args()], f"{COMPOSING}\nㅊ처리하고 됬다고 했잖아\n됬다고 했잖아\n")
    assert out.returncode == 0, out.stderr
    assert out.stdout.split("\n")[:3] == ["", "", "됬다고→됐다고"]
    events, w = _watch([(0, "A", 0, COMPOSING), (900, "A", 0, COMPOSING)])
    assert w.returncode == 0, w.stderr
    assert [e for e in events if e[0] == "알림"] == []


def test_unchanged_items_are_dropped():
    """[task:spell-alarm-jamo:T-03] 고칠 말이 틀린 말과 같거나 낱자끼리만 바뀐 항목은 빼고, 그런 항목만 있으면 없음(-)."""
    out = _run(["diff"], "ㅇㅇ 됬다고\tᄋᄋ 됐다고\n고마워\t고마워.\nㅋㅋ 좋아\tᄏᄏ 좋아\n")
    assert out.returncode == 0, out.stderr
    assert out.stdout.splitlines() == ["됬다고→됐다고", "-", "-"]
