import os
import stat
import subprocess
from pathlib import Path

ROOT = Path(__file__).parent.parent
SCRIPTS = ROOT / "scripts"


def fake(bin_dir: Path, name: str, body: str) -> None:
    p = bin_dir / name
    p.write_text("#!/bin/sh\n" + body + "\n", encoding="utf-8")
    p.chmod(p.stat().st_mode | stat.S_IEXEC)


def run(script: str, tmp_path: Path, security: str, openssl: str = "") -> subprocess.CompletedProcess:
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir(exist_ok=True)
    log = tmp_path / "calls.log"
    fake(bin_dir, "security", f'echo "security $*" >> "{log}"\n{security}')
    fake(bin_dir, "openssl", f'echo "openssl $*" >> "{log}"\n{openssl}')
    env = {**os.environ, "PATH": f"{bin_dir}:{os.environ['PATH']}", "SPELL_OPENSSL": str(bin_dir / "openssl")}
    return subprocess.run(["sh", str(SCRIPTS / script)], env=env, capture_output=True, text=True, cwd=tmp_path)


HAS = 'echo \'  1) ABCDEF0123 "spell-alarm local"\'\necho "     1 valid identities found"'
NONE = 'echo "     0 valid identities found"'


def test_uses_local_cert_when_present(tmp_path):
    """[task:spell-alarm-local-sign:T-01] 키체인에 spell-alarm local 인증서가 있으면 그것으로 서명한다."""
    out = run("sign-identity.sh", tmp_path, HAS)
    assert out.stdout.strip() == "spell-alarm local"
    text = (SCRIPTS / "package.sh").read_text(encoding="utf-8")
    assert 'codesign -s "$SIGN_ID"' in text and "codesign -s - " not in text  # 앱·libkiwi 둘 다 고른 정체성으로


def test_adhoc_when_missing(tmp_path):
    """[task:spell-alarm-local-sign:T-02] 인증서가 없으면 임시 서명으로 하고 한 줄 알린다."""
    out = run("sign-identity.sh", tmp_path, NONE)
    assert out.stdout.strip() == "-"
    assert "임시 서명" in out.stderr and "손쉬운 사용" in out.stderr


def test_make_cert_creates_and_trusts(tmp_path):
    """[task:spell-alarm-local-sign:T-03] 인증서가 없으면 만들어 로그인 키체인에 넣고 코드 서명용으로 신뢰한다."""
    out = run("make-cert.sh", tmp_path, 'case "$1" in find-identity) echo "     0 valid identities found";; find-certificate) exit 44;; esac', 'for a; do case "$a" in -out) o=1;; -config) c=1;; *) [ -n "$o" ] && touch "$a"; [ -n "$c" ] && cat "$a" >> "' + str(tmp_path / "calls.log") + '"; o=; c=;; esac; done')
    assert out.returncode == 0, out.stderr
    calls = (tmp_path / "calls.log").read_text(encoding="utf-8")
    assert "codeSigning" in calls  # 확장 키 용도
    assert "security import" in calls and "/usr/bin/codesign" in calls
    assert "security add-trusted-cert" in calls and "-p codeSign" in calls


def test_make_cert_skips_existing(tmp_path):
    """[task:spell-alarm-local-sign:T-03] 이미 있으면 다시 만들지 않는다."""
    out = run("make-cert.sh", tmp_path, HAS)
    assert out.returncode == 0
    calls = (tmp_path / "calls.log").read_text(encoding="utf-8")
    assert "openssl" not in calls and "security import" not in calls
    assert "이미" in out.stdout


def test_make_cert_retrusts_untrusted(tmp_path):
    """[task:spell-alarm-local-sign:T-03] 인증서는 있는데 서명용으로 신뢰되지 않았으면(신뢰 단계 취소) 새로 만들지 않고 신뢰만 다시 건다."""
    sec = 'case "$1" in find-identity) echo "     0 valid identities found";; find-certificate) echo "-----BEGIN CERTIFICATE-----";; esac'
    out = run("make-cert.sh", tmp_path, sec)
    assert out.returncode == 0, out.stderr
    calls = (tmp_path / "calls.log").read_text(encoding="utf-8")
    assert "openssl" not in calls and "security import" not in calls
    assert "security add-trusted-cert -p codeSign" in calls
