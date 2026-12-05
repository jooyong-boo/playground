"""공부 노트와 일일 점수: 날짜별 판정 수(숫자만)·점수·틀린 말 모음·study.html."""

import datetime
import re

from tests.test_history import _rows, _watch_with_history
from tests.test_rust_core import _run
from tests.test_watch import WRONG, WRONG2


def test_daily_counts_are_numbers_only(tmp_path):
    """[task:spell-alarm-study:T-01] 날짜별 판정한 문장 수·틀린 문장 수만 stats.tsv 에 숫자로 남기고 글은 남기지 않는다."""
    h = tmp_path / "history.tsv"
    snaps = [(0, "A", 0, "고마워 잘 받았어"), (900, "A", 0, "고마워 잘 받았어"), (1000, "B", 0, WRONG), (1900, "B", 0, WRONG)]
    out = _watch_with_history(snaps, h)
    assert out.returncode == 0, out.stderr
    today = datetime.date.today().isoformat()
    assert _rows(tmp_path / "stats.tsv") == [[today, "2", "1"]]
    assert "고마워" not in (tmp_path / "stats.tsv").read_text(encoding="utf-8")


def _write(tmp_path, stats: str, history: str):
    (tmp_path / "stats.tsv").write_text(stats, encoding="utf-8")
    (tmp_path / "history.tsv").write_text(history, encoding="utf-8")


def test_daily_score_excludes_false_alarms(tmp_path):
    """[task:spell-alarm-study:T-02] 점수 = 100×(1−틀린 수÷판정 수) 반올림, 오탐 표시는 틀린 수에서 빼고, 판정 없는 날은 점수 없음."""
    _write(
        tmp_path,
        "2026-12-01\t40\t3\n2026-12-02\t10\t4\n2026-12-03\t0\t0\n",
        "2026-12-02 10:00:00\tA\t문장\t가→나\t오탐\n2026-12-02 11:00:00\tA\t문장2\t가→나\t적용\n",
    )
    scores = [_run(["score", str(tmp_path), d]).stdout.strip() for d in ("2026-12-01", "2026-12-02", "2026-12-03", "2026-12-09")]
    assert scores == ["93", "70", "-", "-"]


HISTORY = (
    f"2026-12-01 09:00:00\tSlack\t{WRONG}\t됬다고→됐다고\t적용\n"
    f"2026-12-02 09:00:00\tSlack\t또 됬다고 했어\t됬다고→됐다고\t닫음\n"
    f"2026-12-02 10:00:00\tSlack\t{WRONG2}\t금새→금세\t적용\n"
    f"2026-12-02 11:00:00\tSlack\t구지 그럴 필요 없어\t구지→굳이\t\n"
    f"2026-12-03 09:00:00\tSlack\t고마워 잘 받았어\t받았어→받았어요\t오탐\n"
)


def test_study_notes_group_pairs(tmp_path):
    """[task:spell-alarm-study:T-03] 틀린 말→고친 말 짝을 많이 틀린 순(같으면 적용이 많은 순)으로 횟수·마지막 날짜·예문 1개와 함께 보이고 오탐 짝은 뺀다."""
    _write(tmp_path, "", HISTORY)
    out = _run(["notes", str(tmp_path)])
    assert out.returncode == 0, out.stderr
    assert out.stdout.splitlines() == [
        "됬다고→됐다고\t2\t2026-12-02\t또 됬다고 했어",
        "금새→금세\t1\t2026-12-02\t금새 끝났어",
        "구지→굳이\t1\t2026-12-02\t구지 그럴 필요 없어",
    ]


def test_study_html_is_single_local_file(tmp_path):
    """[task:spell-alarm-study:T-04] study 가 같은 폴더에 study.html 하나를 만들고, 최근 14일 점수와 틀린 말 목록이 들어가며 외부 파일·네트워크 요청이 없다."""
    _write(tmp_path, "2026-12-01\t40\t3\n2026-12-02\t10\t4\n", HISTORY)
    out = _run(["study", str(tmp_path), "--today", "2026-12-03"])
    assert out.returncode == 0, out.stderr
    html = (tmp_path / "study.html").read_text(encoding="utf-8")
    assert "93" in html and "됬다고" in html and "됐다고" in html and "금세" in html
    assert "받았어요" not in html  # 오탐 짝
    assert html.count('class="day"') == 14
    assert not re.search(r"(src|href)\s*=\s*[\"']?(https?:|//)", html) and "@import" not in html and "fetch(" not in html
