import plistlib
import subprocess
from pathlib import Path

import install_launchd as il

BOT = Path("/x/bot")
ENV = Path("/y/.env")
LOG = Path("/z/slack-bot.log")


def make(silent="1", modes="spelling,spacing"):
    return il.plist(BOT, ENV, "/opt/homebrew/bin/uv", LOG, silent, modes)


def test_plist_runs_bot_from_env():
    """[task:slack-bot-launchd:T-01] RunAtLoad·KeepAlive 가 켜져 있고 봇 폴더에서 .env 를 읽고 uv 로 local_bot.py 를 돌리며 로그에 쌓는다."""
    p = make()
    assert p["RunAtLoad"] is True and p["KeepAlive"] is True
    assert p["WorkingDirectory"] == str(BOT)
    cmd = " ".join(p["ProgramArguments"])
    assert f". {ENV}" in cmd and "/opt/homebrew/bin/uv" in cmd and "local_bot.py" in cmd
    assert p["StandardOutPath"] == str(LOG) and p["StandardErrorPath"] == str(LOG)
    plistlib.dumps(p)  # plist 로 쓸 수 있는 값만


def test_plist_env_values_without_jev_key():
    """[task:slack-bot-launchd:T-02] 설치할 때 준 SPELL_SILENT·SPELL_MODES 가 들어가고 TYPESAFE_API_KEY 는 넣지 않고 지운다."""
    p = make(silent="1", modes="spelling")
    env = p["EnvironmentVariables"]
    assert env["SPELL_SILENT"] == "1" and env["SPELL_MODES"] == "spelling"
    assert "TYPESAFE_API_KEY" not in env
    cmd = " ".join(p["ProgramArguments"])
    assert "unset TYPESAFE_API_KEY" in cmd  # .env 에 있어도 Jev 는 꺼진 채로
    assert cmd.index("export SPELL_SILENT=1 SPELL_MODES=spelling") > cmd.index(". /y/.env")  # .env 가 덮어쓰지 못하게


class Runner:
    def __init__(self):
        self.calls = []

    def __call__(self, args, **kw):
        self.calls.append(args)
        return subprocess.CompletedProcess(args, 0)


def test_reinstall_boots_out_first(tmp_path):
    """[task:slack-bot-launchd:T-03] 다시 설치하면 기존 등록을 내리고 새로 올린다."""
    run = Runner()
    il.install(make(), tmp_path, run)
    il.install(make(), tmp_path, run)
    verbs = [c[1] for c in run.calls]
    assert verbs == ["bootout", "bootstrap", "bootout", "bootstrap"]
    files = list(tmp_path.glob("*.plist"))
    assert len(files) == 1 and plistlib.loads(files[0].read_bytes())["Label"] == il.LABEL


def test_uninstall_removes(tmp_path):
    """[task:slack-bot-launchd:T-04] --uninstall 은 등록을 내리고 plist 를 지운다."""
    run = Runner()
    il.install(make(), tmp_path, run)
    il.uninstall(tmp_path, run)
    assert run.calls[-1][1] == "bootout"
    assert not list(tmp_path.glob("*.plist"))


def test_protected_folders():
    """문서·데스크탑·다운로드 아래 경로는 LaunchAgent 가 못 읽으니 설치 전에 막는다."""
    home = Path.home()
    assert il.protected(home / "Documents" / "x" / ".env")
    assert not il.protected(home / ".config" / "spell-alarm" / "slack-bot.env")


def test_plist_follows_app_menu_unless_pinned():
    """[task:spell-alarm-menu-fixes:T-03] --silent·--modes 를 안 주면 SPELL_SILENT·SPELL_MODES 를 넣지 않고 .env 값도 지워 앱 메뉴를 따른다. 주면 그 값으로 고정한다."""
    p = make(silent=None, modes=None)
    assert "SPELL_SILENT" not in p["EnvironmentVariables"] and "SPELL_MODES" not in p["EnvironmentVariables"]
    cmd = " ".join(p["ProgramArguments"])
    assert "export SPELL_SILENT" not in cmd and "SPELL_MODES=" not in cmd
    assert cmd.index("unset SPELL_SILENT SPELL_MODES") > cmd.index(". /y/.env")
    pinned = " ".join(make(silent="0", modes="spacing")["ProgramArguments"])
    assert "SPELL_SILENT=0" in pinned and "SPELL_MODES=spacing" in pinned
    assert il.parser().parse_args([]).silent is None and il.parser().parse_args([]).modes is None
