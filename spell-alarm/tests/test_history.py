"""경고음 끄기와 판정 기록(history.tsv): 기록 줄·반응·1000줄 상한·재평가·README 안내."""

import subprocess
from pathlib import Path

from tests.test_rust_core import BIN, ROOT, _build, _run
from tests.test_watch import WRONG, _model_args

HEADER_COLS = 5  # 시각, 앱, 문장, 틀린말→고친말 목록, 반응


def _watch_with_history(snaps, history: Path) -> subprocess.CompletedProcess:
    _build()
    lines = [f"{ms}\t{key}\t{int(secure)}\t{text}" for ms, key, secure, text in snaps]
    return subprocess.run(
        [str(BIN), "watch", "--stdin", "--history", str(history), *_model_args()],
        input="\n".join(lines) + "\n", capture_output=True, text=True,
    )


def _rows(path: Path) -> list[list[str]]:
    return [line.split("\t") for line in path.read_text(encoding="utf-8").splitlines()]


def test_no_sound_code():
    """[task:spell-alarm-history:T-01] 알림에 경고음을 내지 않는다: macOS·Windows 코드에 소리를 내는 호출이 없다."""
    src = "\n".join(p.read_text(encoding="utf-8") for p in (ROOT / "core" / "src").glob("*.rs"))
    for needle in ("afplay", "MessageBeep", "NSBeep", "beep()", ".aiff"):
        assert needle not in src, needle


def test_alert_sentence_is_recorded_only_when_flagged(tmp_path):
    """[task:spell-alarm-history:T-02] 알림이 난 문장만 기록 파일에 한 줄(시각·앱·문장·고칠 말·빈 반응)로 남기고, 맞은 글·비밀번호 칸 글은 남기지 않는다."""
    h = tmp_path / "history.tsv"
    snaps = [
        (0, "A", 0, "고마워 잘 받았어"), (900, "A", 0, "고마워 잘 받았어"),
        (1000, "P", 1, WRONG), (1900, "P", 1, WRONG),
        (2000, "B", 0, WRONG), (2900, "B", 0, WRONG),
    ]
    out = _watch_with_history(snaps, h)
    assert out.returncode == 0, out.stderr
    rows = _rows(h)
    assert len(rows) == 1
    when, app, sentence, items, reaction = rows[0]
    assert len(rows[0]) == HEADER_COLS and when and app == "B"
    assert sentence == WRONG and items == "됬다고→됐다고" and reaction == ""


def test_reactions_update_the_sentence_row(tmp_path):
    """[task:spell-alarm-history:T-03] [적용]→`적용`, [✕]→`닫음`, [오탐]→`오탐` 을 그 문장 줄의 반응에 적는다. 닫음은 이미 적은 반응을 덮지 않는다."""
    h = tmp_path / "history.tsv"
    h.write_text("t\tA\t문장1\t가→나\t\nt\tA\t문장2\t다→라\t\nt\tA\t문장3\t마→바\t\n", encoding="utf-8")
    for sentence, reaction in [("문장1", "적용"), ("문장2", "오탐"), ("문장1", "닫음"), ("문장3", "닫음")]:
        out = _run(["history", "react", str(h), sentence, reaction])
        assert out.returncode == 0, out.stderr
    assert [r[4] for r in _rows(h)] == ["적용", "오탐", "닫음"]


def test_history_keeps_last_1000_rows(tmp_path):
    """[task:spell-alarm-history:T-04] 기록 파일은 최근 1000줄만 남긴다."""
    h = tmp_path / "history.tsv"
    h.write_text("".join(f"t\tA\t옛 문장 {i}\t가→나\t\n" for i in range(1000)), encoding="utf-8")
    out = _watch_with_history([(0, "B", 0, WRONG), (900, "B", 0, WRONG)], h)
    assert out.returncode == 0, out.stderr
    rows = _rows(h)
    assert len(rows) == 1000
    assert rows[0][2] == "옛 문장 1" and rows[-1][2] == WRONG


def test_history_eval_builds_set_and_rejudges(tmp_path):
    """[task:spell-alarm-history:T-05] history-eval 이 오탐→ok, 적용→wrong 평가 세트를 만들고 지금 엔진으로 다시 판정해 요약한다."""
    h = tmp_path / "history.tsv"
    h.write_text(
        f"t\tA\t고마워 잘 받았어\t가→나\t오탐\nt\tA\t{WRONG}\t됬다고→됐다고\t적용\nt\tA\t그냥 닫은 문장\t가→나\t닫음\n",
        encoding="utf-8",
    )
    out = _run(["history-eval", str(h), *_model_args()])
    assert out.returncode == 0, out.stderr
    assert (tmp_path / "history-eval.tsv").read_text(encoding="utf-8").splitlines() == [
        "label\ttext", "ok\t고마워 잘 받았어", f"wrong\t{WRONG}",
    ]
    assert "오탐 1개 중 지금도 걸림 0개" in out.stdout
    assert "적용 1개 중 지금도 잡음 1개" in out.stdout


def test_readme_explains_history_file():
    """[task:spell-alarm-history:T-06] 배포 README 에 기록 파일 위치·지우는 법·밖으로 보내지 않는다는 안내가 있다."""
    text = (ROOT / "scripts" / "package.sh").read_text(encoding="utf-8")
    for needle in ("history.tsv", "Application Support/spell-alarm", "%LOCALAPPDATA%\\spell-alarm", "지우", "보내지 않"):
        assert needle in text, needle
