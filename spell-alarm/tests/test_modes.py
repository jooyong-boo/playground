"""맞춤법·띄어쓰기 지적 따로 켜기 (.harness/tasks/spell-modes.md)."""
import subprocess
from pathlib import Path

from train import evaluate

CORE = Path(__file__).parent.parent / "core"
BIN = CORE / "target" / "release" / "spell-core"
ENGINE = ["--et5", str(evaluate.ORIG_DIR), "--kiwi", str(evaluate.KIWI_DIR)]


def _run(*args: str, text: str = "") -> list[str]:
    subprocess.run(["cargo", "build", "--release", "-q"], cwd=CORE, check=True)
    out = subprocess.run([str(BIN), *args], input=text, capture_output=True, text=True, timeout=600)
    assert out.returncode == 0, out.stderr
    return out.stdout.splitlines()


def test_kind_of_fix():
    """[task:spell-modes:T-01] 공백만 다르면 띄어쓰기, 그 밖(섞임 포함)은 맞춤법."""
    pairs = [("할수있다", "할 수 있다"), ("됬다", "됐다"), ("회의 됬다고", "회의됐다고"), ("연락 드려요", "연락드려요")]
    assert _run("kind", text="".join(f"{w}\t{f}\n" for w, f in pairs)) == ["spacing", "spelling", "spelling", "spacing"]


def test_engine_respects_modes():
    """[task:spell-modes:T-02] 꺼진 종류만 있는 문장은 오류가 아니고, 섞인 지적은 켜진 종류만 남는다. 안 넘기면 둘 다."""
    text = "할수있다 됬다\n됬다고 했잖아\n할수있다\n"
    both = _run("suggest", *ENGINE, text=text)
    spelling = _run("suggest", *ENGINE, "--modes", "spelling", text=text)
    spacing = _run("suggest", *ENGINE, "--modes", "spacing", text=text)
    assert "할 수 있다" in both[0] and "됐다" in both[0]
    assert spelling == ["됬다→됐다", "됬다고→됐다고", ""]
    assert spacing == ["할수있다→할 수 있다", "", "할수있다→할 수 있다"]
    # 한 어절에 오타와 띄어쓰기가 섞이면, 띄어쓰기를 끈 쪽은 원래 띄어쓰기를 둔 채 오타만 고친다
    assert _run("suggest", *ENGINE, "--modes", "spelling", text="됬을거야\n몇일걸려\n") == ["됬을거야→됐을거야", "몇일걸려→며칠걸려"]
    judged = [l.split("\t")[0] for l in _run("judge", *ENGINE, "--modes", "spacing", text="됬다고 했잖아\n할수있다\n") if not l.startswith("rss")]
    assert judged == ["0", "1"]


def _menu(tmp_path, *extra):
    return _run("menu", str(tmp_path), "2026-12-02", *extra)


def test_menu_has_mode_items(tmp_path):
    """[task:spell-modes:T-03] 메뉴에 맞춤법·띄어쓰기 지적 켜기/끄기 두 항목이 있고 누르면 글이 바뀐다."""
    menu = _menu(tmp_path)
    assert "맞춤법 지적 끄기" in menu and "띄어쓰기 지적 끄기" in menu
    after = _menu(tmp_path, "--events", "spacing")
    assert "띄어쓰기 지적 켜기" in after and "맞춤법 지적 끄기" in after


def test_modes_persist(tmp_path):
    """[task:spell-modes:T-04] 설정은 기록 폴더 파일에 남아 다시 켜도 유지된다."""
    _menu(tmp_path, "--events", "spelling")
    assert (tmp_path / "modes.txt").read_text(encoding="utf-8").strip() == "spacing"
    assert "맞춤법 지적 켜기" in _menu(tmp_path)
