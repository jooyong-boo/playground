"""메뉴 되살리기·슬랙 답글 켜고 끄기·적용 고치기 (.harness/tasks/spell-alarm-menu-fixes.md)."""
import subprocess
from pathlib import Path

CORE = Path(__file__).parent.parent / "core"
BIN = CORE / "target" / "release" / "spell-core"


def _run(*args: str, text: str = "") -> list[str]:
    subprocess.run(["cargo", "build", "--release", "-q"], cwd=CORE, check=True)
    out = subprocess.run([str(BIN), *args], input=text, capture_output=True, text=True, timeout=120)
    assert out.returncode == 0, out.stderr
    return out.stdout.splitlines()


def _menu(tmp_path, *extra):
    return _run("menu", str(tmp_path), "2026-12-16", *extra)


def test_slack_reply_menu_toggles_and_persists(tmp_path):
    """[task:spell-alarm-menu-fixes:T-01] 메뉴에 슬랙 답글 항목이 있고 누를 때마다 켜짐·꺼짐이 바뀌며 slack-reply.txt 에 남는다."""
    assert "슬랙 답글 켜기" in _menu(tmp_path)  # 파일이 없으면 꺼짐(기록만)
    assert "슬랙 답글 끄기" in _menu(tmp_path, "--events", "slack-reply")
    assert (tmp_path / "slack-reply.txt").read_text(encoding="utf-8").strip() == "on"
    assert "슬랙 답글 끄기" in _menu(tmp_path)  # 다시 켜도 유지
    assert "슬랙 답글 켜기" in _menu(tmp_path, "--events", "slack-reply")
    assert (tmp_path / "slack-reply.txt").read_text(encoding="utf-8").strip() == "off"


def test_apply_counts_only_when_text_really_changed():
    """[task:spell-alarm-menu-fixes:T-05] 적용 뒤 칸 글이 바랄 글과 같을 때만 바뀐 것으로 친다(그대로이거나 되돌아가면 실패)."""
    cases = [
        ("됐다고 했잖아", "됐다고 했잖아", "1"),
        ("됐다고 했잖아", "됐다고\u00a0했잖아", "1"),  # 앱이 공백을 nbsp 로 바꿔도 같은 글
        ("됐다고 했잖아", "됐다고 했잖아\n", "1"),  # 끝에 줄바꿈을 붙여도 같은 글
        ("됐다고 했잖아", "됬다고 했잖아", "0"),  # 받아들인 척만 하고 그대로(또는 되돌림)
        ("됐다고 했잖아", "됐다고 했잖아됐다고", "0"),  # 엉뚱하게 바뀜
    ]
    out = _run("apply-check", text="".join(f"{e}\t{n.replace(chr(10), chr(92) + 'n')}\n" for e, n, _ in cases))
    assert out == [want for *_, want in cases]
