"""말풍선 닫기·적용: 숨김 규칙(watch 의 숨김)과 [적용] 으로 바꿀 자리·글(apply)."""

from tests.test_rust_core import _run
from tests.test_watch import WRONG, _watch


def _hides(snaps):
    events, out = _watch(snaps)
    assert out.returncode == 0, out.stderr
    assert ("알림", 900) in events
    return [e[1] for e in events if e[0] == "숨김"]


def test_bubble_stays_until_wrong_word_gone_or_field_changes():
    """[task:spell-alarm-bubble-actions:T-01] 시간이 지나도, 뒤에 글을 더 쳐도 틀린 말이 남아 있으면 그대로 두고, 틀린 말이 없어지거나 다른 칸·다른 앱으로 옮기면 숨긴다."""
    base = [(0, "A", 0, WRONG), (900, "A", 0, WRONG)]
    assert _hides(base + [(6000, "A", 0, WRONG), (60000, "A", 0, WRONG + " 응 알겠어")]) == []
    assert _hides(base + [(1200, "A", 0, "됐다고 했잖아")]) == [1200]
    assert _hides(base + [(1200, "B", 0, "다른 칸")]) == [1200]
    assert _hides(base + [(1200, "", 0, "")]) == [1200]  # 칸 없음(다른 앱)
    comma = "그거 됬고, 안됬어"  # 고칠 말은 문장부호를 뺀 어절이라 원래 글과 그대로 겹치지 않는다
    assert _hides([(0, "A", 0, comma), (900, "A", 0, comma), (1100, "A", 0, comma), (5000, "A", 0, comma)]) == []


def test_no_second_alarm_after_fixing_one_of_several():
    """틀린 말이 여럿인 문장에서 하나를 고쳐도(같은 칸, 남은 틀린 말은 이미 보이는 것) 다시 알리지 않는다 (T-04 의 판정 부분)."""
    before, after = "됬다고 했잖아 그리고 할수있어", "됐다고 했잖아 그리고 할수있어"
    events, out = _watch([(0, "A", 0, before), (900, "A", 0, before), (1200, "A", 0, after), (2100, "A", 0, after)])
    assert out.returncode == 0, out.stderr
    assert [e for e in events if e[0] in ("알림", "숨김")] == [("알림", 900)]


def test_apply_replaces_nearest_wrong_word_before_cursor():
    """[task:spell-alarm-bubble-actions:T-02] [적용] 은 커서 앞쪽에서 가장 가까운 틀린 말을 고친 말로 바꾼 글과 그 자리(UTF-16)를 내고, 틀린 말이 없으면 바꾸지 않는다."""
    two = "됬다고 했고 또 됬다고 했어"
    cases = [
        (7, "됬다고 했잖아", "됬다고", "됐다고", "0\t3\t됐다고 했잖아"),
        (len(two), two, "됬다고", "됐다고", "9\t3\t됬다고 했고 또 됐다고 했어"),
        (5, two, "됬다고", "됐다고", "0\t3\t됐다고 했고 또 됬다고 했어"),
        (6, "😀 됬다고", "됬다고", "됐다고", "3\t3\t😀 됐다고"),  # 이모지는 UTF-16 두 칸
        (4, "할수있어", "할수있어", "할 수 있어", "0\t4\t할 수 있어"),
        (9, "고마워 잘 받았어", "됬다고", "됐다고", "-"),
    ]
    stdin = "".join(f"{c}\t{t}\t{w}\t{f}\n" for c, t, w, f, _ in cases)
    out = _run(["apply"], stdin)
    assert out.returncode == 0, out.stderr
    assert out.stdout.split("\n")[: len(cases)] == [e for *_, e in cases]
