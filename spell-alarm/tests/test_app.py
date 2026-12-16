"""따로 실행하는 프로그램: 배포 묶음(.app·창 없는 exe), 메뉴 글, 안내 글이 메뉴 첫 줄로 가는지."""

import plistlib
import struct
import subprocess
import zipfile

from tests.test_rust_core import _run
from tests.test_watch import ROOT

MAC_ZIP = ROOT / "dist" / "spell-alarm-macos-arm64.zip"
WIN_ZIP = ROOT / "dist" / "spell-alarm-windows-x64.zip"
APP = "spell-alarm/spell-alarm.app/Contents/"
IMAGE_SUBSYSTEM_WINDOWS_GUI = 2


def _menu(tmp_path, *extra, date="2026-12-02"):
    (tmp_path / "stats.tsv").write_text("2026-12-02\t10\t1\n", encoding="utf-8")
    out = _run(["menu", str(tmp_path), date, *extra])
    assert out.returncode == 0, out.stderr
    return out.stdout.splitlines()


def test_package_has_app_bundle_and_windowless_exe():
    """[task:spell-alarm-app:T-01] macOS 묶음에 LSUIElement 인 spell-alarm.app, Windows 묶음에 콘솔 없는(GUI) spell-alarm.exe 가 들어간다."""
    subprocess.run(["sh", str(ROOT / "scripts" / "package.sh")], cwd=ROOT, check=True, capture_output=True)
    with zipfile.ZipFile(MAC_ZIP) as z:
        names = set(z.namelist())
        assert {APP + "Info.plist", APP + "MacOS/spell-alarm", APP + "MacOS/libkiwi.0.dylib"} <= names
        info = plistlib.loads(z.read(APP + "Info.plist"))
    assert info["LSUIElement"] is True
    assert info["CFBundleName"] == "spell-alarm" and info["CFBundleExecutable"] == "spell-alarm"
    with zipfile.ZipFile(WIN_ZIP) as z:
        exe = z.read("spell-alarm/spell-alarm.exe")
    pe = struct.unpack_from("<I", exe, 0x3C)[0]
    assert exe[pe : pe + 4] == b"PE\0\0"
    subsystem = struct.unpack_from("<H", exe, pe + 4 + 20 + 68)[0]
    assert subsystem == IMAGE_SUBSYSTEM_WINDOWS_GUI


def test_menu_items_and_score(tmp_path):
    """[task:spell-alarm-app:T-02] 메뉴는 상태 줄 다음에 감시 끄기(꺼져 있으면 켜기)·오늘 점수: N점·공부 노트 열기·기록 폴더 열기·종료."""
    on = _menu(tmp_path)
    settings = ("지적", "슬랙 답글")  # 지적 켜기/끄기는 spell-modes, 슬랙 답글은 spell-alarm-menu-fixes
    assert [t for t in on[1:] if not any(k in t for k in settings)] == ["감시 끄기", "오늘 점수: 90점", "공부 노트 열기", "기록 폴더 열기", "종료"]
    off = _menu(tmp_path, "--off")
    assert off[1] == "감시 켜기"
    assert on[0] != off[0]  # 상태 줄도 감시 중/꺼짐을 구분
    none = _menu(tmp_path, date="2026-12-09")
    assert "오늘 점수: 아직 없음" in none


def test_notices_go_to_menu_first_line(tmp_path):
    """[task:spell-alarm-app:T-03] 모델 내려받는 중·권한 필요·[적용] 실패 안내가 메뉴 첫 줄 글이 되고, 앱 실행 경로는 터미널에 쓰지 않는다."""
    first = lambda s: _menu(tmp_path, "--status", s)[0]
    assert first("downloading:2/4/kiwi") == "모델 내려받는 중 (2/4)"
    assert "손쉬운 사용" in first("permission")
    assert "바꾸지 못했습니다" in first("apply-failed")
    assert first("error:인터넷 연결 확인") == "오류: 인터넷 연결 확인"
    # 앱 실행 경로(app.rs)와 권한 대기는 터미널에 쓰지 않는다
    assert "eprintln!" not in (ROOT / "core" / "src" / "app.rs").read_text(encoding="utf-8")
    assert "eprintln!" not in (ROOT / "core" / "src" / "permission.rs").read_text(encoding="utf-8")
