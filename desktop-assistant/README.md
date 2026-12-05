# 개발 비서 (desktop-assistant)

개발자가 아닌 사람이 말로 설명해 업무 도구(CSV 판정 도구)를 만들고, 결과와 이유를 확인하고, 새 파일로 다시 쓰는 macOS·Windows 데스크톱 앱.
AI 는 사용자가 이미 쓰는 Codex · Claude Code · Gemini 를 계정 로그인이나 API 키로 연결한다.

## 쓰는 흐름

1. **AI 연결**: 제공자마다 [설치] → [브라우저로 로그인] 또는 API 키 저장 → [연결 확인]. 화면에 실제 연결 방식(예: `Claude 계정 로그인 (pro)`)이 보인다.
2. **새 도구 만들기**: 하고 싶은 일, 예시 CSV, 작업 폴더, 쓸 AI 를 고른다. 규칙 정리 → 도구 만들기 → 미리보기가 차례로 돈다.
3. **실행 중**: [물어보기]는 작업 기록을 근거로 답하고 실행은 멈추지 않는다. [멈추기], [조건 바꾸기](규칙부터 다시 만들어 미리보기에 반영).
4. **한도·끊김**: 끝낸 단계는 남기고, 이어서 쓸 AI 를 사용자가 고른다.
5. **다시 쓰기**: 앱을 다시 열면 프로젝트·규칙·결과가 그대로 있고, [새 파일로 다시 실행]은 AI 를 부르지 않는다.
6. **되돌리기**: 도구·결과 파일 변경과 승인한 명령 실행은 묶음별로 되돌린다.

## 제공자 연결 방식 (2026-12-06 확인)

| 제공자 | 계정 로그인 | API 키 | 호출 방식(읽기 전용) |
|---|---|---|---|
| Codex | `codex login` (ChatGPT) | `CODEX_API_KEY` (exec 전용) | `codex exec -s read-only --output-schema --json` |
| Claude Code | `claude auth login --claudeai` | `ANTHROPIC_API_KEY` (`-p` 에서 로그인보다 우선) | `claude -p --tools "" --json-schema` |
| Gemini | Antigravity CLI `agy acp` 의 `oauth-personal` | Gemini CLI `GEMINI_API_KEY` | `agy -p --mode plan --json-schema` / `gemini -p --approval-mode plan -o json` |

- Gemini CLI 의 개인 Google 로그인은 2026-06-18 에 중단됐다(실측 오류: `This client is no longer supported for Gemini Code Assist for individuals`). 개인 계정은 후속 공식 도구인 Antigravity CLI 로, API 키는 계속 지원되는 Gemini CLI 로 연결한다.
- 설치: Claude Code·Antigravity CLI 는 공식 설치 스크립트(`claude.ai/install.sh|ps1`, `antigravity.google/cli/install.sh|ps1`), Codex·Gemini CLI 는 앱에 든 npm 으로 앱 데이터 폴더에 설치한다.
- 실측 출력은 `tests/fixtures/real/` 에 식별자를 지우고 남겼다.

## 안전 장치

- **AI 는 파일을 직접 바꾸지 못한다**: 모든 CLI 를 읽기 전용·도구 없음으로 부르고(codex 는 `-s read-only` 에 더해 셸·이미지 읽기·연결 앱 도구를 끈다), 결과(JSON)를 앱이 받아 작업 폴더 안에만 쓴다(`WorkspaceGuard`: `..`·절대경로·심볼릭 링크 탈출·Windows 대소문자/드라이브/UNC 차단).
- **명령은 승인한 것만**: AI 가 제안한 명령은 [승인하고 실행]을 눌러야 한 번 실행되고, 실행 전 작업 폴더를 백업한다(`CommandGate`). 승인한 명령은 사용자 권한으로 그대로 돌기 때문에 작업 폴더 밖도 바꿀 수 있고, 되돌리기는 작업 폴더만 복구한다(화면에 같은 경고를 보인다).
- **만든 도구는 격리 실행**: Node 권한 모델(`--permission`)로 파일 쓰기·다른 파일 읽기·자식 프로세스·애드온을 막고, 네트워크는 전역(`fetch` 등)·내장 모듈 통로·`import` 를 닫는다(`toolHost.mjs`).
- **API 키**: macOS 키체인·Windows 자격 증명 관리자(`@napi-rs/keyring`)에만 두고, 실행마다 환경변수로만 넘긴다. 자식 환경은 허용 목록이라 계정 모드에 다른 키가 끼어들지 않는다. 기록·프로젝트 파일·내보내기는 알려진 키를 가린다.

## 개발

```sh
npm ci
npm test            # vitest (가짜 CLI 로 세 제공자 출력·한도·끊김 재현)
npm run typecheck
npm start           # 빌드 후 Electron 실행
npm run build && node e2e/flow.mjs <스크린샷 폴더>         # 실제 화면 흐름(가짜 CLI)
npm run build && node e2e/connect-real.mjs <폴더>           # 로그인된 계정으로 [연결 확인] 1회씩 (실제 요청)
npm run build && DA_CLI_DIR=<래퍼> node e2e/real-flow.mjs <폴더>  # 실제 모델로 전체 흐름 (요청 5번)
npm run dist        # 설치본 (서명 비밀값 없으면 서명 없이, 게시 안 함)
```

환경변수 `DA_USER_DATA` 는 데이터 위치, `DA_CLI_DIR` 은 CLI 위치, `DA_FAKE_CLI` 는 가짜 CLI 스크립트를 바꾼다(검사용).

## 배포·업데이트

`electron-builder.config.cjs` · `.github/workflows/desktop-assistant.yml`

| | macOS | Windows |
|---|---|---|
| 설치본 | dmg + zip (arm64·x64), zip 은 자동 업데이트용 | NSIS 한 번 클릭 설치(사용자 폴더, 관리자 권한 불필요) |
| 서명 | Developer ID (`MAC_CSC_LINK`·`MAC_CSC_KEY_PASSWORD`), hardened runtime | Azure Artifact Signing(`AZURE_*`) 또는 인증서(`WIN_CSC_LINK`) |
| 공증 | App Store Connect API 키(비밀값 `APPLE_API_KEY_P8`=.p8 내용, `APPLE_API_KEY_ID`·`APPLE_API_ISSUER`; CI 가 임시 파일로 써서 `APPLE_API_KEY` 경로로 넘김) | — |
| 업데이트 | electron-updater, GitHub 릴리스(`desktop-assistant-v*` 태그, 초안) | 같음, 서명 검증(`verifyUpdateCodeSignature`) |

- Azure Artifact Signing 은 2025-10 기준 미국·캐나다의 조직(3년 이상)과 개인만 가입할 수 있다. 그 밖에서는 HSM 기반 OV/EV 인증서가 필요하다.
- 프로젝트는 앱 데이터 폴더(`projects/*.json`, 판 번호 포함)에 있어 업데이트해도 남고, 더 새 판의 파일은 열지 않고 업데이트를 안내한다.
- 생성 도구 실행과 JS CLI 실행에 `ELECTRON_RUN_AS_NODE` 를 쓰므로 Electron 의 RunAsNode 퓨즈는 끄지 않는다.

## 알려진 한계

- 실제 모델은 생성할 때마다 결과 이름을 다르게 지을 수 있다(실측: `늦게 도착` / `지연-늦게 배송됨`). 이전 이름을 이어 쓰게 프롬프트를 보강했지만 보강 뒤 실제 모델로는 다시 확인하지 않았다.
- 입력은 CSV(UTF-8·CP949)만 받는다. 엑셀(xlsx)은 CSV 로 저장해 쓴다.
- 도구의 네트워크 차단은 통로를 닫는 방식이다. Electron 의 Node 에 `--allow-net` 이 들어오면 권한 모델로 바꾼다.
- 명령 실행 전 백업은 작업 폴더 전체 복사라 큰 폴더에서는 느리다.
- Windows 에서 승인한 명령은 셸 없이 실행하므로 `npm`·`npx` 같은 배치 파일(`.cmd`) 명령은 실행되지 않는다(셸을 거치면 인자가 명령으로 해석될 수 있어 막아 둠).
- codex 의 도구 끄기(`-c features.*=false`)는 `codex features list` 로 반영을 확인했지만, 실제 요청에서 모델이 셸을 못 쓰는지는 요청 승인 범위 밖이라 확인하지 않았다. agy `--mode plan`·gemini `--approval-mode plan` 도 읽기 도구는 쓸 수 있다.
- 미리보기(도구 실행) 중 [멈추기]는 도구 실행이 끝날 때까지(최대 60초) 기다린다. 조건을 바꾼 뒤 끝난 이전 단계의 결과 파일은 지우지 않고 다음 실행이 덮어쓴다.
