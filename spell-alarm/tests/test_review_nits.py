"""메뉴 막대·트레이 앱 리뷰 사소 지적: 켜기/끄기 상태 글, 남은 내려받기 조각 정리, 기록 실패 안내, 머리 주석."""

import hashlib
import subprocess

from tests.test_rust_core import BIN, _build, _run
from tests.test_watch import ROOT, WRONG, _model_args

SRC = ROOT / "core" / "src"


def _first_two(tmp_path, *extra):
    out = _run(["menu", str(tmp_path), "2026-12-02", *extra])
    assert out.returncode == 0, out.stderr
    return out.stdout.splitlines()[:2]


def test_toggle_during_start_shows_paused_after_start(tmp_path):
    """[task:spell-alarm-review-nits:T-01] 시작 중에 감시를 끄면 시작이 끝난 뒤 첫 줄이 감시 꺼짐, 켜 둔 채면 감시 중."""
    for start in ("loading", "downloading:1/3/et5", "permission"):
        # 시작 중에 누르면 상태 글은 그대로, 메뉴 항목만 바뀐다
        assert _first_two(tmp_path, "--status", start, "--events", "toggle")[1] == "감시 켜기"
        assert _first_two(tmp_path, "--status", start, "--events", "toggle,ready") == ["감시 꺼짐", "감시 켜기"]
        assert _first_two(tmp_path, "--status", start, "--events", "ready") == ["감시 중", "감시 끄기"]


def test_toggle_clears_error_but_not_start_failure(tmp_path):
    """[task:spell-alarm-review-nits:T-02] 감시 중 오류·[적용] 실패 글은 켜기/끄기로 지워지고, 시작 실패 오류는 남는다."""
    assert _first_two(tmp_path, "--status", "error:판정 오류", "--events", "toggle") == ["감시 꺼짐", "감시 켜기"]
    assert _first_two(tmp_path, "--status", "error:판정 오류", "--events", "toggle,toggle")[0] == "감시 중"
    assert _first_two(tmp_path, "--status", "apply-failed", "--events", "toggle")[0] == "감시 꺼짐"
    failed = _first_two(tmp_path, "--status", "error:모델 없음", "--start-failed", "--events", "toggle")
    assert failed[0] == "오류: 모델 없음"


def test_fetch_removes_leftover_parts(tmp_path):
    """[task:spell-alarm-review-nits:T-03] 지난 실행에서 남은 *.part 파일·*.unpack 폴더는 다음 내려받기 확인 때 지워진다."""
    models = tmp_path / "models"
    models.mkdir()
    (models / "a.bin").write_bytes(b"ok")
    sha = hashlib.sha256(b"ok").hexdigest()
    (models / "et5_model.part").write_bytes(b"half")
    (models / "kiwi.unpack").mkdir()
    (models / "kiwi.unpack" / "x").write_bytes(b"half")
    manifest = tmp_path / "models.tsv"
    manifest.write_text(f"file\thttp://127.0.0.1:9/a.bin\t{sha}\ta.bin\n", encoding="utf-8")
    out = _run(["fetch", "--manifest", str(manifest), "--dir", str(models)])
    assert out.returncode == 0, out.stderr
    assert sorted(p.name for p in models.iterdir()) == ["a.bin"]


def _watch_alert(history):
    _build()
    snaps = [(0, "B", 0, WRONG), (900, "B", 0, WRONG)]
    return subprocess.run(
        [str(BIN), "watch", "--stdin", "--history", str(history), *_model_args()],
        input="\n".join(f"{ms}\t{k}\t{s}\t{t}" for ms, k, s, t in snaps) + "\n", capture_output=True, text=True,
    )


def test_history_write_failure_is_reported(tmp_path):
    """[task:spell-alarm-review-nits:T-04] 기록 파일 쓰기에 실패하면 터미널에는 안내하고, 앱은 같은 글을 메뉴 첫 줄 오류로 띄운다."""
    blocker = tmp_path / "not-a-dir"
    blocker.write_text("", encoding="utf-8")
    history_dir = tmp_path / "ok"
    (history_dir / "history.tsv").mkdir(parents=True)  # 판정 수는 써지고 기록만 실패
    for history in (blocker / "history.tsv", history_dir / "history.tsv"):
        out = _watch_alert(history)
        assert out.returncode == 0, out.stderr
        assert "알림\t900" in out.stdout  # 쓰기 실패해도 감시는 계속
        assert "오류: 기록 파일에 쓰지 못했습니다" in out.stderr.splitlines(), history
    # 앱 상태 규칙: 실패하면 첫 줄 오류, 맞는 문장 판정으로는 안 지워지고 기록이 다시 써질 때 지워진다
    failed = "오류: 기록 파일에 쓰지 못했습니다"
    assert _first_two(tmp_path, "--events", "save-fail")[0] == failed
    assert _first_two(tmp_path, "--events", "save-fail,judged")[0] == failed
    assert _first_two(tmp_path, "--events", "save-fail,save-ok")[0] == "감시 중"
    assert _first_two(tmp_path, "--status", "error:판정 오류", "--events", "judged")[0] == "감시 중"


def test_main_header_describes_history():
    """[task:spell-alarm-review-nits:T-05] main.rs 머리 주석이 알림 난 문장만 history.tsv 에 남긴다고 설명한다."""
    head = "\n".join((SRC / "main.rs").read_text(encoding="utf-8").splitlines()[:20])
    assert "저장하지 않는다" not in head
    assert "history.tsv" in head
