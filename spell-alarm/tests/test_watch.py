"""감시 명령(`spell-core watch --stdin`)·모델 내려받기(`fetch`)·배포 묶음을 실행 파일로 확인한다.

watch --stdin 은 줄마다 "가상 시각(ms)\t입력 칸 키\t비밀번호 칸(0|1)\t글" 을 받는다(글의 줄바꿈은 \\n).
출력은 "판정\t시각\t0|1" 과 "알림\t시각" 뿐이다.
"""

import hashlib
import http.server
import io
import re
import subprocess
import tarfile
import threading
import zipfile
from functools import cache
from pathlib import Path

from tests.test_rust_core import BIN, ROOT, _build, _run

WRONG = "됬다고 했잖아"
WRONG2 = "금새 끝났어"
RIGHT = "고마워 잘 받았어"


@cache
def _model_args() -> list[str]:
    import glob

    from bench import engines

    et5_dir = glob.glob(engines.MODEL_GLOB)[0]
    kiwi_dir = str(Path(__import__("kiwipiepy_model").get_model_path()))
    return ["--et5", et5_dir, "--kiwi", kiwi_dir]


def _watch(snaps: list[tuple], cwd: Path | None = None) -> tuple[list[tuple], subprocess.CompletedProcess]:
    _build()
    lines = [f"{ms}\t{key}\t{int(secure)}\t{text.replace(chr(10), chr(92) + 'n')}" for ms, key, secure, text in snaps]
    out = subprocess.run(
        [str(BIN), "watch", "--stdin", *_model_args()], input="\n".join(lines) + "\n", capture_output=True, text=True, cwd=cwd
    )
    events = []
    for line in out.stdout.splitlines():
        kind, *rest = line.split("\t")
        events.append((kind, *map(int, rest)))
    return events, out


def _judged(events) -> list[tuple]:
    return [e for e in events if e[0] == "판정"]


def _alerts(events) -> list[int]:
    return [e[1] for e in events if e[0] == "알림"]


def test_watch_judges_only_after_800ms_quiet():
    """[task:spell-alarm-watch:T-01] 글이 바뀐 뒤 800ms 그대로일 때만 판정하고, 계속 바뀌면 판정하지 않고, 칸이 바뀌면 대기 판정을 버린다."""
    events, out = _watch([(0, "A", 0, WRONG), (500, "A", 0, WRONG), (900, "A", 0, WRONG)])
    assert out.returncode == 0, out.stderr
    assert _judged(events) == [("판정", 900, 1)]

    typing = [(0, "A", 0, "고"), (300, "A", 0, "고마"), (600, "A", 0, "고마워"), (1000, "A", 0, "고마워 잘")]
    events, _ = _watch(typing + [(1500, "A", 0, "고마워 잘"), (1900, "A", 0, "고마워 잘")])
    assert [e[1] for e in _judged(events)] == [1900]

    # A 에서 틀린 글을 치다가 0.5초 만에 B 칸으로 옮기면 A 의 판정은 버린다
    events, _ = _watch([(0, "A", 0, WRONG), (500, "B", 0, RIGHT), (1000, "B", 0, RIGHT), (1400, "B", 0, RIGHT)])
    assert _judged(events) == [("판정", 1400, 0)]
    assert _alerts(events) == []


def test_watch_judges_each_new_sentence_once():
    """[task:spell-alarm-watch:T-02] 문장(. ? ! 줄바꿈)으로 나눠 판정 안 한 문장만 판정하고, 기억은 최근 200개다."""
    two = f"{RIGHT}. {WRONG}"
    snaps = [
        (0, "A", 0, two),
        (900, "A", 0, two),  # 두 문장
        (1000, "A", 0, two + "? 내일 봐요"),
        (1900, "A", 0, two + "? 내일 봐요"),  # 새 문장 하나만
        (2000, "B", 0, WRONG),
        (2900, "B", 0, WRONG),  # 다른 칸이어도 같은 문장은 다시 안 한다
        (3000, "C", 0, "점심 먹었어\n저녁은 뭐 먹지!"),
        (3900, "C", 0, "점심 먹었어\n저녁은 뭐 먹지!"),  # 줄바꿈으로 두 문장
    ]
    events, out = _watch(snaps)
    assert out.returncode == 0, out.stderr
    assert [e[1] for e in _judged(events)] == [900, 900, 1900, 3900, 3900]

    # URL 속 . ? 로 문장이 쪼개지지 않는다(거르기를 먼저 한다)
    url = "https://naver.com/abc?x=1 여기 봐"
    events, _ = _watch([(0, "A", 0, url), (900, "A", 0, url)])
    assert len(_judged(events)) == 1

    # 문장이 200개를 넘는 칸: 뒤쪽 200문장만 기억·판정하고, 글을 조금 고쳐도 기억한 문장을 다시 판정하지 않는다
    many = "\n".join(f"항목 {i}번 확인했어" for i in range(201))
    more = many + "\n끝났어"
    again = "항목 0번 확인했어\n항목 200번 확인했어"
    snaps = [(0, "A", 0, many), (900, "A", 0, many), (1000, "A", 0, more), (1900, "A", 0, more)]
    events, _ = _watch(snaps + [(2000, "B", 0, again), (2900, "B", 0, again)])
    judged = _judged(events)
    assert len([e for e in judged if e[1] == 900]) == 200
    assert len([e for e in judged if e[1] == 1900]) == 1  # 새로 친 "끝났어" 만
    assert len([e for e in judged if e[1] == 2900]) == 1  # 0번은 기억에 없어 판정, 200번은 기억


def test_watch_alerts_once_per_new_error():
    """[task:spell-alarm-watch:T-03] 새 오류 문장이 있으면 알림 1회, 같은 문장은 다시 안 알리고, 비밀번호 칸은 판정·알림 없음."""
    both = f"{WRONG}. {WRONG2}"
    snaps = [
        (0, "A", 0, both),
        (900, "A", 0, both),  # 오류 두 문장 → 알림 1회
        (1000, "A", 0, both + f". {RIGHT}"),
        (1900, "A", 0, both + f". {RIGHT}"),  # 새 문장은 맞음 → 알림 없음
        (2000, "B", 0, WRONG),
        (2900, "B", 0, WRONG),  # 같은 문장 → 알림 없음
        (3000, "C", 1, "됬어요 진짜"),
        (3900, "C", 1, "됬어요 진짜"),  # 비밀번호 칸
        (4000, "", 0, ""),  # 입력 칸 없음
    ]
    events, out = _watch(snaps)
    assert out.returncode == 0, out.stderr
    assert _alerts(events) == [900]
    assert [e for e in _judged(events) if e[1] >= 3000] == []


def test_watch_leaves_no_text_anywhere(tmp_path):
    """[task:spell-alarm-watch:T-04] watch --stdin 의 알림 횟수가 규칙대로이고, 표준출력·표준에러·작업 폴더에 입력 글이 남지 않는다."""
    snaps = [(0, "A", 0, WRONG), (900, "A", 0, WRONG), (1000, "B", 0, RIGHT), (1900, "B", 0, RIGHT), (2000, "C", 1, WRONG2), (2900, "C", 1, WRONG2)]
    events, out = _watch(snaps, cwd=tmp_path)
    assert out.returncode == 0, out.stderr
    assert _alerts(events) == [900]
    assert len(_judged(events)) == 2
    for piece in ["됬다고", "했잖아", "고마워", "받았어", "금새", "끝났어"]:
        assert piece not in out.stdout and piece not in out.stderr
    assert list(tmp_path.iterdir()) == []


# ---- 모델 내려받기 ----


class _Server:
    """경로 → (내용, 끊기 여부). 끊기면 Content-Length 만큼 보내지 않고 연결을 닫는다."""

    def __init__(self):
        self.files: dict[str, tuple[bytes, bool]] = {}
        files = self.files

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self):
                if self.path not in files:
                    self.send_error(404)
                    return
                body, cut = files[self.path]
                self.send_response(200)
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body[: len(body) // 2] if cut else body)
                if cut:
                    self.close_connection = True

            def log_message(self, *args):
                pass

        self.httpd = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()
        self.base = f"http://127.0.0.1:{self.httpd.server_address[1]}"


def _sha(b: bytes) -> str:
    return hashlib.sha256(b).hexdigest()


def _tgz(files: dict[str, bytes]) -> bytes:
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as tar:
        for name, data in files.items():
            info = tarfile.TarInfo(name)
            info.size = len(data)
            tar.addfile(info, io.BytesIO(data))
    return buf.getvalue()


def test_fetch_downloads_verifies_and_retries(tmp_path):
    """[task:spell-alarm-watch:T-05] 없거나 해시가 다르면 임시 파일로 받아 확인 후 옮기고, 해시 불일치·끊김이면 임시 파일을 지우고 실패, 다음 실행에 다시 받는다."""
    server = _Server()
    tok, enc = b"tokenizer" * 100, b"encoder" * 1000
    kiwi = {"models/cong/base/a.mdl": b"kiwi-a" * 50, "models/cong/base/b.dict": b"kiwi-b" * 70}
    archive = _tgz(kiwi)
    server.files.update({"/tok": (tok, False), "/enc": (enc, False), "/kiwi.tgz": (archive, False)})
    manifest = tmp_path / "models.tsv"
    manifest.write_text(
        f"file\t{server.base}/tok\t{_sha(tok)}\tet5/tokenizer.json\n"
        f"file\t{server.base}/enc\t{_sha(enc)}\tet5/onnx/enc.onnx\n"
        f"tgz\t{server.base}/kiwi.tgz\t{_sha(archive)}\tkiwi\tmodels/cong/base/\t"
        + ",".join(f"{Path(n).name}={_sha(d)}" for n, d in kiwi.items())
        + "\n",
        encoding="utf-8",
    )
    models = tmp_path / "models"

    def fetch():
        return _run(["fetch", "--manifest", str(manifest), "--dir", str(models)])

    def leftovers():
        return [p.name for p in models.rglob("*") if ".part" in p.name or ".unpack" in p.name]

    # 1) 없으면 받는다
    out = fetch()
    assert out.returncode == 0, out.stderr
    assert (models / "et5/tokenizer.json").read_bytes() == tok
    assert (models / "et5/onnx/enc.onnx").read_bytes() == enc
    assert (models / "kiwi/a.mdl").read_bytes() == kiwi["models/cong/base/a.mdl"]
    assert (models / "kiwi/b.dict").read_bytes() == kiwi["models/cong/base/b.dict"]
    assert leftovers() == []

    # 2) 해시가 다른(망가진) 파일은 다시 받는다
    (models / "et5/onnx/enc.onnx").write_bytes(b"broken")
    (models / "kiwi/b.dict").write_bytes(b"broken")
    out = fetch()
    assert out.returncode == 0, out.stderr
    assert (models / "et5/onnx/enc.onnx").read_bytes() == enc
    assert (models / "kiwi/b.dict").read_bytes() == kiwi["models/cong/base/b.dict"]

    # 3) 서버가 다른 내용을 주면 실패하고, 망가진 파일을 제자리에 두지 않는다
    (models / "et5/tokenizer.json").unlink()
    server.files["/tok"] = (b"evil", False)
    out = fetch()
    assert out.returncode != 0
    assert not (models / "et5/tokenizer.json").exists()
    assert leftovers() == []

    # 4) 받다가 끊기면 실패하고 임시 파일이 남지 않는다
    server.files["/tok"] = (tok, True)
    out = fetch()
    assert out.returncode != 0
    assert not (models / "et5/tokenizer.json").exists()
    assert leftovers() == []

    # 5) 다음 실행에서 서버가 정상이면 다시 받는다
    server.files["/tok"] = (tok, False)
    out = fetch()
    assert out.returncode == 0, out.stderr
    assert (models / "et5/tokenizer.json").read_bytes() == tok
    server.httpd.shutdown()


def test_builtin_manifest_points_to_pinned_models():
    """[task:spell-alarm-watch:T-05] 내장 모델 목록은 et5 세 파일(HF 리비전 고정)과 Kiwi 0.25.0 모델 묶음을 SHA-256 과 함께 가리킨다."""
    text = (ROOT / "core" / "models.tsv").read_text(encoding="utf-8")
    rows = [line.split("\t") for line in text.splitlines() if line and not line.startswith("#")]
    dests = {r[3] for r in rows}
    assert dests == {"et5/tokenizer.json", "et5/onnx/encoder_model_quantized.onnx", "et5/onnx/decoder_model_quantized.onnx", "kiwi"}
    for r in rows:
        assert r[1].startswith("https://") and re.fullmatch(r"[0-9a-f]{64}", r[2])
        assert "/resolve/main/" not in r[1]  # 브랜치가 아니라 리비전으로 고정


# ---- 배포 묶음 ----

ZIPS = {
    "spell-alarm-macos-arm64.zip": {
        "spell-alarm/spell-alarm.app/Contents/Info.plist",
        "spell-alarm/spell-alarm.app/Contents/MacOS/spell-alarm",
        "spell-alarm/spell-alarm.app/Contents/MacOS/libkiwi.0.dylib",
        "spell-alarm/spell-alarm.app/Contents/Resources/AppIcon.icns",
        "spell-alarm/spell-alarm.app/Contents/_CodeSignature/CodeResources",
        "spell-alarm/README.txt",
    },
    "spell-alarm-windows-x64.zip": {
        "spell-alarm/spell-alarm.exe",
        "spell-alarm/kiwi.dll",
        "spell-alarm/DirectML.dll",
        "spell-alarm/README.txt",
    },
}


def test_package_builds_zip_per_os_without_models():
    """[task:spell-alarm-watch:T-09] 배포 스크립트가 OS 별 zip(실행 파일·라이브러리, 모델 없음)을 만들고 크기가 HANDOFF 에 기록되어 있다."""
    subprocess.run(["sh", str(ROOT / "scripts" / "package.sh")], cwd=ROOT, check=True, capture_output=True)
    handoff = (ROOT / "docs" / "HANDOFF.md").read_text(encoding="utf-8")
    for name, expected in ZIPS.items():
        path = ROOT / "dist" / name
        with zipfile.ZipFile(path) as z:
            names = {n for n in z.namelist() if not n.endswith("/")}
        assert names == expected
        size_mb = path.stat().st_size / 1024 / 1024
        recorded = re.search(rf"`{re.escape(name)}`[^\n]*?([\d.]+)\s*MB", handoff)
        assert recorded, f"{name} 크기가 HANDOFF 에 없음"
        assert abs(float(recorded.group(1)) - size_mb) < 1
