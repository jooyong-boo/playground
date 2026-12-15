"""env-pull.sh 를 가짜 bw 로 돌려 본다. 실제 Bitwarden 계정은 쓰지 않는다."""
import shutil
import stat
import subprocess
from pathlib import Path

import pytest

SCRIPT = Path(__file__).with_name("env-pull.sh")
SESSION = "fake-session"

# 가짜 bw: FAKE_STATE(unauthenticated|locked|unlocked)·FAKE_NOTES(메모 파일, 없으면 항목 없음)로 동작한다.
# 잠긴 상태에선 BW_SESSION 이 맞아야 get 이 된다. 호출은 FAKE_LOG 에 남긴다.
FAKE_BW = f"""#!/bin/bash
echo "$*" >> "$FAKE_LOG"
state="$FAKE_STATE"
[ "$state" = locked ] && [ "$BW_SESSION" = "{SESSION}" ] && state=unlocked
case "$1" in
  status) echo '{{"serverUrl":null,"status":"'"$state"'"}}' ;;
  unlock) read -r pw; [ "$pw" = master ] || {{ echo "Invalid master password." >&2; exit 1; }}; echo "{SESSION}" ;;
  sync) [ "$state" = unlocked ] || exit 1; echo "Syncing complete." ;;
  get) [ "$state" = unlocked ] || {{ echo "Vault is locked." >&2; exit 1; }}
       [ "$3" = "slack-spellcheck-bot" ] && [ -f "$FAKE_NOTES" ] || {{ echo "Not found." >&2; exit 1; }}
       [ "$2" = item ] && {{ echo '{{"name":"slack-spellcheck-bot"}}'; exit 0; }}
       # 실제 bw 2026.11.2: get notes 는 빈 메모 항목을 걸러 내 Not found. 를 낸다
       [ -s "$FAKE_NOTES" ] || {{ echo "Not found." >&2; exit 1; }}
       cat "$FAKE_NOTES" ;;
esac
"""

NOTES = "SLACK_BOT_TOKEN=xoxb-fake\nANTHROPIC_API_KEY=sk-ant-fake\n"


@pytest.fixture
def env(tmp_path):
    bin_dir = tmp_path / "bin"
    bin_dir.mkdir()
    bw = bin_dir / "bw"
    bw.write_text(FAKE_BW)
    bw.chmod(0o755)
    repo = tmp_path / "repo"
    (repo / "slack-spellcheck-bot").mkdir(parents=True)
    shutil.copy(SCRIPT, repo / SCRIPT.name)  # 레포 루트에 둔 스크립트를 쓴다
    notes = tmp_path / "notes.txt"
    notes.write_text(NOTES)
    return {
        "repo": repo,
        "env": {
            "PATH": f"{bin_dir}:/usr/bin:/bin",
            "HOME": str(tmp_path),
            "FAKE_STATE": "unlocked",
            "FAKE_NOTES": str(notes),
            "FAKE_LOG": str(tmp_path / "bw.log"),
        },
        "notes": notes,
        "log": tmp_path / "bw.log",
    }


def run(env, folder="slack-spellcheck-bot", stdin="", **overrides):
    return subprocess.run(
        ["/bin/bash", "../env-pull.sh", folder],
        cwd=env["repo"] / "slack-spellcheck-bot",  # README 처럼 봇 폴더 안에서 실행
        env={**env["env"], **overrides},
        input=stdin,
        capture_output=True,
        text=True,
    )


def dotenv(env):
    return env["repo"] / "slack-spellcheck-bot" / ".env"


def test_pull_writes_notes_with_600(env):
    """[task:env-share:T-01] ./env-pull.sh <폴더> 가 같은 이름 메모를 <폴더>/.env 에 600 으로 쓴다."""
    result = run(env)

    assert result.returncode == 0, result.stderr
    assert dotenv(env).read_text() == NOTES
    assert stat.S_IMODE(dotenv(env).stat().st_mode) == 0o600
    assert "xoxb-fake" not in result.stdout + result.stderr
    assert "sync" in env["log"].read_text()  # 다른 기기에서 바꾼 값도 받도록 동기화한다


def test_pull_accepts_trailing_slash(env):
    """[task:env-share:T-01] 탭 완성으로 붙은 / 가 있어도 같은 메모를 받는다."""
    result = run(env, folder="slack-spellcheck-bot/")

    assert result.returncode == 0, result.stderr
    assert dotenv(env).read_text() == NOTES


def test_locked_vault_prompts_unlock(env):
    """[task:env-share:T-02] 잠겨 있고 BW_SESSION 이 없으면 bw unlock 으로 비밀번호를 물어 받는다."""
    result = run(env, stdin="master\n", FAKE_STATE="locked")

    assert result.returncode == 0, result.stderr
    assert "unlock" in env["log"].read_text()
    assert dotenv(env).read_text() == NOTES
    assert SESSION not in result.stdout + result.stderr


def test_existing_session_skips_unlock(env):
    """[task:env-share:T-02] BW_SESSION 이 이미 있으면 비밀번호를 다시 묻지 않는다."""
    result = run(env, FAKE_STATE="locked", BW_SESSION=SESSION)

    assert result.returncode == 0, result.stderr
    assert "unlock" not in env["log"].read_text()


OLD = "OLD=keep\n"


@pytest.mark.parametrize(
    "case, overrides, hint",
    [
        ("bw 미설치", {"PATH": "/usr/bin:/bin"}, "brew install bitwarden-cli"),
        ("로그인 안 됨", {"FAKE_STATE": "unauthenticated"}, "bw login"),
        ("항목 없음", {"FAKE_NOTES": "/nonexistent"}, "보안 메모가 없습니다"),
        ("메모 비어 있음", {"EMPTY": "1"}, "비어"),
    ],
)
def test_failures_explain_and_keep_existing_file(env, case, overrides, hint):
    """[task:env-share:T-03] 실패하면 이유·다음 할 일을 알리고 0 이 아닌 코드로 끝나며 기존 .env 를 건드리지 않는다."""
    if overrides.pop("EMPTY", None):
        env["notes"].write_text("")
    dotenv(env).write_text(OLD)

    result = run(env, **overrides)

    assert result.returncode != 0, case
    assert hint in result.stderr, (case, result.stderr)
    assert dotenv(env).read_text() == OLD
    leftovers = [p.name for p in dotenv(env).parent.iterdir() if p.name != ".env"]
    assert leftovers == [], leftovers
