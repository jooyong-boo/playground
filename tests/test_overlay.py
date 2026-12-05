"""말풍선 규칙: 고칠 말 계산(suggest)·표시 위치(place)·내용(bubble)·수명(watch 의 숨김)·자기 앱 제외(own-app)."""

import os
import subprocess

from tests.test_rust_core import _run
from tests.test_watch import _model_args


def test_suggest_wrong_word_and_fix():
    """[task:spell-alarm-overlay:T-01] et5 교정과 어절 단위로 비교해 틀린 어절→고친 말을 내고, et5 가 그대로면 Kiwi 가 고친 형태를 쓴다."""
    cases = {
        "됬다고 했잖아": "됬다고→됐다고",  # et5
        "구지 그럴 필요 없어": "구지→굳이",
        "할수있어": "할수있어→할 수 있어",  # 띄어쓰기는 한 덩어리로
        "부장님께 결제 올렸어요": "결제→결재",  # et5 는 그대로, Kiwi
        "넥타이를 메고 출근했어": "메고→매고",
        "앱 계발 일정 공유해 줘": "계발→개발",
        "고마워 잘 받았어": "",
    }
    out = _run(["suggest", *_model_args()], "\n".join(cases) + "\n")
    assert out.returncode == 0, out.stderr
    assert out.stdout.split("\n")[: len(cases)] == list(cases.values())


def _place(word: str, field: str) -> str:
    out = _run(["place", word, field, "0,0,1440,900", "300", "60"])
    assert out.returncode == 0, out.stderr
    return out.stdout.strip()


def test_place_below_word_then_field_then_border():
    """[task:spell-alarm-overlay:T-02] 어절 좌표가 있으면 그 아래, 없으면 입력 칸 아래, 둘 다 없으면 화면 테두리. 화면 밖으로 나가지 않는다."""
    assert _place("100,200,50,20", "10,150,800,100") == "bubble 100 224"
    assert _place("-", "10,300,500,100") == "bubble 10 404"
    assert _place("-", "-") == "border"
    assert _place("1400,200,30,20", "-") == "bubble 1140 224"  # 오른쪽 끝 → 안쪽으로
    assert _place("-", "10,780,500,100") == "bubble 10 716"  # 아래가 모자라면 칸 위로


def test_bubble_text_shows_three_items():
    """[task:spell-alarm-overlay:T-03] `틀린 말 → 고친 말` 최대 3개 + `외 N개`. (숨김 규칙은 spell-alarm-bubble-actions T-01 로 바뀜)"""
    two = _run(["bubble"], "됬다고\t됐다고\n구지\t굳이\n")
    assert two.stdout.strip().split("\n") == ["됬다고 → 됐다고", "구지 → 굳이"]
    five = _run(["bubble"], "".join(f"틀림{i}\t고침{i}\n" for i in range(5)))
    assert five.stdout.strip().split("\n") == ["틀림0 → 고침0", "틀림1 → 고침1", "틀림2 → 고침2", "외 2개"]


def test_own_app_is_the_launching_app():
    """[task:spell-alarm-overlay:T-07] spell-alarm 을 띄운 조상 프로세스(터미널·VS Code 메인 앱 등)의 칸이면 판정하지 않고, 상관없는 앱은 판정한다."""
    other = subprocess.Popen(["sleep", "30"], start_new_session=True)  # 형제 프로세스: 조상이 아님
    try:
        out = _run(["is-own", str(os.getpid()), str(os.getppid()), str(other.pid)])
    finally:
        other.kill()
    assert out.returncode == 0, out.stderr
    assert out.stdout.split() == ["1", "1", "0"]
