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
    bot: [channels:history, groups:history, chat:write, reactions:read]
settings:
  event_subscriptions:
    bot_events: [message.channels, message.groups, reaction_added]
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
cp .env.example .env   # 토큰 3개 채우기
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

## 6. 로컬 엔진 모드 (API 없이, 맥)

`local_bot.py` 는 Claude 대신 이 맥의 spell-alarm 엔진(`spell-core suggest`, kiwi+ET5)으로 판정한다. 판정은 이 맥에서 한다. `TYPESAFE_API_KEY` 가 있으면 엔진이 지적한 메시지만 Jev(TypeSafe)에 보내 맞는 지적인지 한 번 더 묻는다(아래). 답글에는 `틀린 말` → `고친 말` 만 붙는다(이유 없음).

같은 슬랙 앱 토큰을 쓰므로 **Docker 봇(`bot.py`)은 끄고** 켠다. 둘 다 켜 두면 메시지가 둘 중 한쪽에만 간다.

```sh
docker stop spellcheck-bot
(cd ../spell-alarm/core && cargo build --release)   # spell-core
# 모델: spell-alarm 앱을 한 번 실행하면 ~/Library/Application Support/spell-alarm/models 에 내려받는다
set -a; source .env; set +a                         # SLACK_BOT_TOKEN·SLACK_APP_TOKEN 만 쓴다
.venv/bin/python local_bot.py
```

경로가 다르면 `SPELL_CORE`(실행 파일)·`SPELL_MODELS`(et5·kiwi 가 든 폴더)·`SPELL_HISTORY`(기록 파일)로 지정한다.
**답글 켜고 끄기**: 기본은 답글 없이 기록만 한다. spell-alarm 앱 메뉴의 "슬랙 답글 켜기" 를 누르면(`~/Library/Application Support/spell-alarm/slack-reply.txt` 가 `on`) 다음 메시지부터 방에 답글을 단다. 맞춤법·띄어쓰기 지적도 앱 메뉴 설정(`modes.txt`)을 따른다. `SPELL_SILENT`(1 이면 기록만)·`SPELL_MODES` 를 주면 메뉴 대신 그 값으로 고정한다.

**로그인하면 자동 실행(LaunchAgent)**: `.env` 를 `~/Documents` 같은 macOS 보호 폴더 밖(예: `~/.config/spell-alarm/slack-bot.env`)에 두고 `python3 install_launchd.py --env-file <그 경로>` 로 등록한다(`--uninstall` 로 해제). `--silent`·`--modes` 를 주지 않으면 앱 메뉴를 따른다. 예전 버전으로 등록했다면 `SPELL_SILENT=1` 이 박혀 있으니 한 번 다시 등록한다.
`SPELL_MODES=spelling` 이면 맞춤법 지적만, `SPELL_MODES=spacing` 이면 띄어쓰기 지적만 단다(기본 둘 다). 엔진(`spell-core`)이 `--modes` 를 아는 빌드(feat/spell-modes 이후)여야 한다.
붙여 써도 되는 보조 용언 띄어쓰기(`해보세요→해 보세요`)는 늘 뺀다. `TYPESAFE_API_KEY` 가 있으면 남은 지적을 Jev 에 묻고 확률이 `JEV_MIN`(기본 0.7) 미만이면 뺀다. 키가 없거나 Jev 가 실패하면 엔진 결과대로 단다. Jev 에는 엔진이 지적한 메시지 글만 가고, 지적이 없는 메시지는 보내지 않는다.

**기록·오탐**: 답글을 단 메시지는 `~/Library/Application Support/spell-alarm/slack-history.tsv` 에 한 줄 남는다(spell-alarm `history.tsv` 와 같은 형식, 앱 칸 `slack`, 최근 1000줄, 맥 밖으로 보내지 않음). 봇 답글에 ❌(`:x:`) 반응을 달면 그 줄이 `오탐` 이 되고, 오탐인 `틀린 말→고친 말` 짝은 다음부터 답글에서 빠진다. 다시 판정해 보려면 `spell-core history-eval <slack-history.tsv> --et5 … --kiwi …` (결과 `history-eval.tsv` 는 같은 폴더에 써서 앱 쪽 결과를 덮는다).
반응을 받으려면 슬랙 앱에 권한 `reactions:read`·이벤트 `reaction_added` 가 있어야 한다(위 1절 YAML 에 들어 있음). 예전에 만든 앱이면 둘을 더하고 다시 설치한다.
슬랙이 앱 대신 보낸 메시지 끝에 붙이는 출처 줄(`다음을 사용하여 보냄 @앱`)은 판정하지 않는다. 첫 메시지는 모델을 불러오느라 1~2초, 그다음은 줄당 수십 ms. 엔진이 죽거나 20초 안에 답하지 않으면 그 메시지는 건너뛰고 다음 메시지 때 다시 띄운다.

## 테스트

```sh
.venv/bin/python -m pytest -q
```
