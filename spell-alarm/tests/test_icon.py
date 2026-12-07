"""앱 아이콘 통일(macOS 앱·메뉴 막대·Windows exe·트레이)과 실행 말풍선 문구."""

import plistlib
import struct
import subprocess
import zipfile

from tests.test_app import APP, MAC_ZIP, WIN_ZIP
from tests.test_rust_core import _run
from tests.test_watch import ROOT

RT_ICON, RT_GROUP_ICON = 3, 14


def _png_size(data):
    assert data[:8] == b"\x89PNG\r\n\x1a\n"
    return struct.unpack(">II", data[16:24])


def _resources(exe):
    """PE 리소스 디렉터리: {형식 번호: {이름 번호}}."""
    pe = struct.unpack_from("<I", exe, 0x3C)[0]
    opt = pe + 24
    rva = struct.unpack_from("<I", exe, opt + 112 + 2 * 8)[0]  # PE32+ 데이터 디렉터리 2 = 리소스
    n_sec = struct.unpack_from("<H", exe, pe + 6)[0]
    sec = opt + struct.unpack_from("<H", exe, pe + 20)[0]
    for i in range(n_sec):
        vsize, vaddr, _, raw = struct.unpack_from("<IIII", exe, sec + i * 40 + 8)
        if vaddr <= rva < vaddr + vsize:
            root = raw + rva - vaddr

            def entries(off):  # (번호, 하위 디렉터리 위치)
                named, ids = struct.unpack_from("<HH", exe, off + 12)
                pairs = (struct.unpack_from("<II", exe, off + 16 + 8 * k) for k in range(named, named + ids))
                return {i: root + (to & 0x7FFFFFFF) for i, to in pairs}

            return {t: set(entries(sub)) for t, sub in entries(root).items()}
    return {}


def test_icons_from_one_script_and_packaged(tmp_path):
    """[task:spell-alarm-icon:T-01] 스크립트 하나로 icns·메뉴 막대 흑백 아이콘·ico 가 나오고, 배포 zip 의 앱·exe 에 아이콘이 들어간다."""
    out = tmp_path / "icons"
    subprocess.run(["sh", str(ROOT / "scripts" / "make_icons.sh"), str(out)], check=True, capture_output=True)
    assert (out / "AppIcon.icns").read_bytes()[:4] == b"icns"
    for name in ("menubar.png", "menubar-warn.png"):
        assert _png_size((out / name).read_bytes()) == (36, 36)  # 18pt @2x
    ico = (out / "icon.ico").read_bytes()
    assert ico[:4] == b"\0\0\1\0" and struct.unpack_from("<H", ico, 4)[0] >= 4
    # 저장소의 아이콘은 이 스크립트로 만든 것과 같다
    for name in ("AppIcon.icns", "menubar.png", "menubar-warn.png", "icon.ico", "icon.res"):
        assert (ROOT / "assets" / name).read_bytes() == (out / name).read_bytes(), name

    subprocess.run(["sh", str(ROOT / "scripts" / "package.sh")], cwd=ROOT, check=True, capture_output=True)
    with zipfile.ZipFile(MAC_ZIP) as z:
        assert z.read(APP + "Resources/AppIcon.icns") == (ROOT / "assets" / "AppIcon.icns").read_bytes()
        info = plistlib.loads(z.read(APP + "Info.plist"))
    assert info["CFBundleIconFile"] == "AppIcon"
    with zipfile.ZipFile(WIN_ZIP) as z:
        exe = z.read("spell-alarm/spell-alarm.exe")
    res = _resources(exe)
    assert len(res.get(RT_ICON, ())) == 5
    # 탐색기는 첫 아이콘 묶음을, 트레이는 같은 묶음 1번(ICON_ID)을 읽는다
    assert res.get(RT_GROUP_ICON) == {1}
    assert "ICON_ID: usize = 1;" in (ROOT / "core" / "src" / "overlay_win.rs").read_text(encoding="utf-8")


def _notice(*args):
    out = _run(["notice", *args])
    assert out.returncode == 0, out.stderr
    return out.stdout.splitlines()


def test_launch_and_ready_notices():
    """[task:spell-alarm-icon:T-02] 실행 직후 `맞춤법 경고를 켰어요`+지금 상태, 시작 끝나면 `감시를 시작했어요`+쓰는 법, 5초 뒤 닫힘."""
    assert _notice("launch", "--status", "loading") == ["맞춤법 경고를 켰어요", "모델을 불러오는 중…", "닫힘\t5000"]
    assert _notice("launch", "--status", "downloading:1/3/et5")[1] == "모델 내려받는 중 (1/3)"
    assert "손쉬운 사용" in _notice("launch", "--status", "permission")[1]
    ready = _notice("ready")
    assert ready[0] == "감시를 시작했어요" and "입력 칸" in ready[1] and ready[-1] == "닫힘\t5000"
    assert len(ready) == 3
    # 시작 중에 감시를 꺼 두었으면 꺼져 있다고 알린다
    assert _notice("ready", "--off")[0] == "준비가 끝났어요 (감시 꺼짐)"
    failed = _notice("failed", "--status", "error:인터넷 연결 확인")
    assert failed[:2] == ["맞춤법 경고를 시작하지 못했어요", "오류: 인터넷 연결 확인"]
