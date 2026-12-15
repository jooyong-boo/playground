# playground

여러 작업물을 폴더별로 모아 두는 레포.

| 폴더 | 설명 |
|---|---|
| [slack-spellcheck-bot](slack-spellcheck-bot/) | 슬랙 메시지 맞춤법 오류를 Claude Haiku 5.5 로 찾아 스레드 답글로 알려 주는 봇 |
| [spell-alarm](spell-alarm/) | 입력 칸에서 한국어 맞춤법이 틀리면 틀린 곳 아래에 고칠 말을 띄우는 macOS 메뉴 막대·Windows 알림 영역 앱(et5·Kiwi, 이 컴퓨터 안에서만 판정) |

## 환경변수(.env) 받기

키·토큰은 git 에 넣지 않고 Bitwarden(무료) 보안 메모에 폴더 이름으로 둔다. 평소 실행은 그대로이고, 아래 경우에만 받는다.

| 언제 | 할 일 |
|---|---|
| 처음 등록 | Bitwarden 앱에서 **새 항목 → 보안 메모**, 이름을 폴더 이름(예: `slack-spellcheck-bot`)으로 하고 `.env` 내용을 통째로 붙여 넣는다 |
| 새 기기 | `brew install bitwarden-cli` → `bw login`(기기마다 한 번) → `./env-pull.sh slack-spellcheck-bot` |
| 키 교체 | 앱에서 그 보안 메모를 고친 뒤, 쓰는 기기마다 `./env-pull.sh slack-spellcheck-bot` |

- 잠겨 있으면 마스터 비밀번호를 묻는다. 받은 `.env` 는 권한 600 이고 `.gitignore` 로 커밋되지 않는다.
- 실패(미설치·로그인 안 됨·메모 없음·빈 메모)하면 이유를 알려 주고 기존 `.env` 는 그대로 둔다.
- 테스트: `uvx pytest -q test_env_pull.py` (가짜 `bw` 로 돈다)
