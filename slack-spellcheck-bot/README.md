# slack-spellcheck-bot

봇이 초대된 채널에 올라온 메시지를 Claude(기본 `claude-haiku-5-5`)로 검사해서, 맞춤법·띄어쓰기 오류가 있으면 그 메시지 스레드에 답글을 단다. 은어·이모지·영어·코드·URL은 지적하지 않는다.

```
✏️ 맞춤법 확인
• `됬다` → `됐다` ('되었다'의 준말)
• `안되요` → `안 돼요` ('되어요'의 준말, 띄어쓰기)
> 오늘 회의 됐다 안 돼요
```

## 1. 슬랙 앱 만들기

[api.slack.com/apps](https://api.slack.com/apps) → **Create New App → From a manifest** → 워크스페이스 선택 → 아래 YAML을 붙여 넣는다.

```yaml
display_information:
  name: 맞춤법봇
features:
  bot_user:
    display_name: 맞춤법봇
    always_online: true
oauth_config:
  scopes:
    bot: [channels:history, groups:history, chat:write]
settings:
  event_subscriptions:
    bot_events: [message.channels, message.groups]
  socket_mode_enabled: true
```

1. **Install to Workspace** → `OAuth & Permissions` 의 Bot User OAuth Token(`xoxb-...`) 복사 → `SLACK_BOT_TOKEN`
2. **Basic Information → App-Level Tokens → Generate** (scope `connections:write`) → `xapp-...` 복사 → `SLACK_APP_TOKEN`
3. 검사할 채널에서 `/invite @맞춤법봇`

## 2. Claude API 크레딧·키

[Console](https://platform.claude.com) 에서 크레딧을 충전하고 API 키를 만들어 `ANTHROPIC_API_KEY` 에 넣는다.
(로컬에서만 돌릴 때는 `ant auth login` 으로 로그인해도 SDK가 그대로 쓴다.)

## 3. 로컬 실행 (맥)

```sh
../env-pull.sh slack-spellcheck-bot   # Bitwarden 에서 .env 받기 (루트 README 참고, 처음 한 번)
# Bitwarden 을 안 쓰면: cp .env.example .env 후 토큰 3개 채우기
uv venv && uv pip install -r requirements.txt
set -a; source .env; set +a
.venv/bin/python bot.py
```

## 4. Docker (서버·홈서버)

```sh
docker build -t spellcheck-bot .
docker run -d --restart unless-stopped --env-file .env -v spellcheck-data:/data --name spellcheck-bot spellcheck-bot
docker exec spellcheck-bot python cost.py   # 컨테이너 안에서 비용 확인
```

사용량 기록은 이름 있는 볼륨 `spellcheck-data` 에 남는다. 호스트 폴더에 두고 싶으면 `mkdir data && sudo chown 10001 data` 후 `-v "$PWD/data:/data"` (컨테이너는 uid 10001 로 돈다).

홈서버가 ARM(라즈베리파이 등)이고 맥에서 빌드해 옮길 때는 `docker buildx build --platform linux/arm64,linux/amd64 ...`.

## 5. 비용 확인

호출마다 토큰 사용량이 `usage.jsonl`(Docker는 `/data/usage.jsonl`)에 한 줄씩 쌓인다.

```sh
.venv/bin/python cost.py            # 합계·호출당·30일 환산·모델별·일별
```

가격(1M 토큰당): Haiku 5.5 입력 $0.10 / 출력 $0.50, Sonnet 5.5 입력 $2 / 출력 $10. thinking 은 꺼 둔다(사고 토큰 과금 없음).

실측 전 추정(입력 ~400, 출력 ~40 토큰/메시지 가정):

| 모델 | 메시지당 | 하루 1,000건 | 하루 5,000건 |
|---|---|---|---|
| Haiku 5.5 | ≈ $0.00006 | ≈ $1.8/월 | ≈ $9/월 |
| Sonnet 5.5 | ≈ $0.0012 | ≈ $36/월 | ≈ $180/월 |

`.env` 의 `MODEL=claude-sonnet-5-5` 로 바꾸면 Sonnet 으로 돈다.

## 테스트

```sh
.venv/bin/python -m pytest -q
```
