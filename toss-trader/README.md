# toss-trader

토스증권 Open API 를 감싼 MCP 서버. ChatGPT·Claude 대화에서 계좌 조회·포트폴리오 진단·관심종목·가격 알림·주문을 한다.

- 주문은 대화에서 **요청만** 한다. 텔레그램 [확인]을 눌러야 나간다.
- 가격 규칙 자동 주문은 등록 때 텔레그램 [활성화]를 한 번 누르면, 조건이 맞을 때 확인 없이 한도 안에서 주문한다.
- 한도는 텔레그램(`/menu` 버튼 또는 `/setlimit`)에서만 바꾼다. 한도가 하나라도 비어 있으면 모든 주문이 막힌다.
- 설계: `../docs/superpowers/specs/2026-12-15-toss-trader-design.md`

## 집 맥(상시 실행)에 설치

토스는 키 하나에 토큰 하나만 살아 있다. **토큰을 받는 곳은 집 맥 한 대뿐**이어야 한다(`TOSS_ALLOW_TOKEN_ISSUE=1`).

1. 토스증권 PC 웹 → 설정 → Open API 에서 Client ID·Secret 발급, **허용 IP 관리**에 집 공인 IP(`curl https://api.ipify.org`) 등록
2. 텔레그램 @BotFather 로 봇을 만들고, 봇에게 말을 건 뒤 `https://api.telegram.org/bot<토큰>/getUpdates` 에서 내 chat id 확인
3. Tailscale 설치·로그인 후 `tailscale funnel --bg 8765` → 나온 주소(`<맥이름>.<tailnet>.ts.net`)가 `PUBLIC_HOST`
4. `cp .env.example .env` 후 값 채우기. `MCP_LOGIN_PASSWORD` 는 길게, `MCP_STATIC_TOKEN` 은 `openssl rand -hex 32`
5. 잠자기 끄기: `sudo pmset -c sleep 0` (전원 연결 시)
6. 상시 실행 등록:
   ```sh
   uv sync --frozen
   sed "s#__INSTALL_DIR__#$PWD#g" deploy/com.boo.toss-trader.plist > ~/Library/LaunchAgents/com.boo.toss-trader.plist
   launchctl bootstrap gui/$UID ~/Library/LaunchAgents/com.boo.toss-trader.plist
   tail -f data/toss-trader.log
   ```
7. 텔레그램에서 한도 정하기: `/menu` → [💰 한도] → 한도를 눌러 숫자만 보내기. 다섯 개 모두 설정

## 대화 앱 연결

- **ChatGPT**: 설정 → 앱/커넥터 → 사용자 지정 MCP 추가, URL `https://<PUBLIC_HOST>/mcp`, 인증 OAuth. 연결할 때 뜨는 화면에 `MCP_LOGIN_PASSWORD` 입력
- **Claude (claude.ai·Desktop)**: 설정 → 커넥터 → 사용자 지정 커넥터 추가, 같은 URL(OAuth 로그인)
- **Claude Code**: `claude mcp add --transport http toss https://<PUBLIC_HOST>/mcp --header "Authorization: Bearer <MCP_STATIC_TOKEN>"`

예: "포폴 분석해줘", "MSFT 더 살까?", "XYL 90달러 밑이면 알려줘", "삼성전자 8만원 넘으면 10주 팔아(자동)".

## 텔레그램 명령

| 명령 | 하는 일 |
|---|---|
| `/menu` (`/start`) | 버튼 메뉴: 한도 보기·바꾸기, 규칙 보기·끄기, 감시 재개 |
| `/limits` | 한도 보기 |
| `/setlimit <이름> <값>` | 한도 바꾸기 (`per_order_krw`, `daily_total_krw`, `per_symbol_holding_krw`, `per_symbol_daily_buys`, `per_tag_weight_pct`) |
| `/rules`, `/ruleoff <번호>` | 자동 주문 규칙 보기·끄기 |
| `/resume` | IP 차단 알림 뒤 허용 IP 를 등록했으면 감시·주문 다시 시작 |

## 개발

```sh
uv sync
uv run pytest
```

테스트는 공식 명세(`tests/fixtures/toss_examples.json`, openapi.json v1.2.32 의 응답 예시)로 만든 가짜 토스를 쓴다. 개발 맥에서는 `TOSS_ALLOW_TOKEN_ISSUE` 를 켜지 않는다(켜면 집 맥 토큰이 끊긴다).
