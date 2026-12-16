"""슬랙 봇을 LaunchAgent 로 등록·해제한다(로그인하면 켜지고, 죽으면 다시 켜진다).

    python install_launchd.py --env-file <.env 경로> [--silent 1] [--modes spelling,spacing]
    python install_launchd.py --uninstall
"""
import argparse
import os
import plistlib
import shlex
import shutil
import subprocess
import time
from pathlib import Path

LABEL = "local.spell-alarm.slack-bot"
AGENTS = Path.home() / "Library" / "LaunchAgents"
LOG = Path.home() / "Library" / "Application Support" / "spell-alarm" / "slack-bot.log"
THROTTLE = 30  # .env·모델이 없어 바로 죽을 때 다시 켜는 간격(초). 기본 10초면 로그가 너무 빨리 쌓인다
BOOTSTRAP_TRIES = 3  # 다시 설치할 때 이전 작업이 아직 내려가는 중이면 bootstrap 이 실패해 잠시 뒤 다시 한다
# .env 를 읽은 뒤 설치할 때 준 값을 다시 넣고, Jev 키는 .env 에 있어도 지워 Jev 는 꺼진 채로 돈다
COMMAND = ('set -a; . {env}; set +a; export SPELL_SILENT={silent} SPELL_MODES={modes}; unset TYPESAFE_API_KEY; '
           'exec {uv} run --no-project --with-requirements requirements.txt python local_bot.py')


def plist(bot_dir: Path, env_file: Path, uv: str, log: Path, silent: str, modes: str) -> dict:
    return {
        "Label": LABEL,
        "ProgramArguments": ["/bin/sh", "-c", COMMAND.format(
            env=shlex.quote(str(env_file)), uv=shlex.quote(uv), silent=shlex.quote(silent), modes=shlex.quote(modes))],
        "WorkingDirectory": str(bot_dir),
        "EnvironmentVariables": {
            "SPELL_SILENT": silent,
            "SPELL_MODES": modes,
            "PATH": "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin",
        },
        "RunAtLoad": True,
        "KeepAlive": True,
        "ThrottleInterval": THROTTLE,
        "StandardOutPath": str(log),
        "StandardErrorPath": str(log),
    }


PROTECTED = ("Documents", "Desktop", "Downloads")  # macOS 가 막는 폴더: LaunchAgent 의 sh 는 여기 파일을 못 읽는다


def protected(path: Path) -> bool:
    """홈의 문서·데스크탑·다운로드 아래에 있나."""
    return any(path.resolve().is_relative_to(Path.home() / d) for d in PROTECTED)


def _domain() -> str:
    return f"gui/{os.getuid()}"


def install(plist_data: dict, agents_dir: Path, run=subprocess.run) -> None:
    path = agents_dir / f"{LABEL}.plist"
    run(["launchctl", "bootout", f"{_domain()}/{LABEL}"], check=False, capture_output=True)  # 없으면 실패해도 그만
    agents_dir.mkdir(parents=True, exist_ok=True)
    path.write_bytes(plistlib.dumps(plist_data))
    for i in range(BOOTSTRAP_TRIES):
        if run(["launchctl", "bootstrap", _domain(), str(path)], check=False).returncode == 0:
            return
        time.sleep(1)
    raise SystemExit(f"launchctl bootstrap 실패: {path}")


def uninstall(agents_dir: Path, run=subprocess.run) -> None:
    run(["launchctl", "bootout", f"{_domain()}/{LABEL}"], check=False, capture_output=True)
    (agents_dir / f"{LABEL}.plist").unlink(missing_ok=True)


def main() -> None:
    ap = argparse.ArgumentParser()
    bot_dir = Path(__file__).resolve().parent
    ap.add_argument("--env-file", type=Path, default=bot_dir / ".env")
    ap.add_argument("--silent", default="1")
    ap.add_argument("--modes", default="spelling,spacing")
    ap.add_argument("--uninstall", action="store_true")
    a = ap.parse_args()
    if a.uninstall:
        uninstall(AGENTS)
        print(f"해제함: {LABEL}")
        return
    if not a.env_file.is_file():
        raise SystemExit(f".env 가 없음: {a.env_file} (--env-file 로 지정)")
    for p in (a.env_file, bot_dir):
        if protected(p):
            raise SystemExit(f"macOS 보호 폴더라 LaunchAgent 가 읽지 못함: {p} (예: ~/.config/spell-alarm/ 로 옮긴 뒤 다시 설치)")
    uv = shutil.which("uv") or "/opt/homebrew/bin/uv"
    LOG.parent.mkdir(parents=True, exist_ok=True)
    install(plist(bot_dir, a.env_file.resolve(), uv, LOG, a.silent, a.modes), AGENTS)
    print(f"등록함: {LABEL} (로그 {LOG})")


if __name__ == "__main__":
    main()
