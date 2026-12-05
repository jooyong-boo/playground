# 인계: desktop-assistant (Orca 워커 task_1d4e0bfec880)

## 지시 원문(요지 그대로)
- "현재 개인 playground 브랜치에서 새 desktop-assistant/ 모듈과 그 전용 CI만 소유한다. 다른 작업자가 있으므로 변경을 되돌리지 않는다."
- "확정 작업 desktop-assistant의 T-01~T-09 전체를 대상으로 구현 … spec-driven-tests 태그 및 최초 실패 JUnit을 구현 전에 기록하고 후속 성공 기록. 공식 문서와 최신 배포 조건 확인. 실제 비개발자 검증, 서명 자격증명, 외부 계정 등 검증 증거 한계를 구분 … 외부 게시 및 실제 과금 없음."
- "Jev 위임 워커입니다. 재위임하지 마세요 … 완료 기준별 근거와 미완료 항목을 보고하세요."
- 끝낼 때 `orca orchestration send --type worker_done ... --task-id task_1d4e0bfec880 --dispatch-id ctx_47ef9cf0a88e --outcome succeeded` 한 번.

## 코디네이터 승인(메시지 원문 요지)
1. push 와 macOS·Windows CI 실행 허용. 본인 변경만 diff 검토 후 작업 브랜치(jooyong-boo/하네스-프로그램)에. 보호 브랜치 머지·릴리스 게시는 범위 밖.
2. 기존 구독 로그인으로 임시 폴더에서 짧은 고정 문구 1회씩 실제 확인. API 키 자동 대체 차단, 인증 정보·식별자 미출력, 성공 여부·오류 종류만 기록. API 키 경로는 실제 호출 여부를 구분해 보고.
3. Gemini: 개인 로그인은 Antigravity CLI(agy), API 키는 Gemini CLI. 화면에서 구분. agy -p 성공과 앱의 ACP 인증·첫 실행 성공은 별도 증거. T-02 는 실제 앱 경로 기준.
4. Claude 구독 1개로 합성 주문 파일 실제 앱 흐름 1회, 총 5요청까지. API 키 대체·자동 재시도 끄고 요청 수 기록. 처음 결과·질문 답변 근거·취소 제외 후 결과·새 파일 재실행을 기대 행과 비교. 비개발자 사용성 확인은 별도.

## 확정 결정
- Electron 45 + TS. core(src/core)는 electron 없이 테스트. 제공자 CLI 는 읽기 전용·도구 없음으로만 호출(codex -s read-only, claude --tools "", agy --mode plan, gemini --approval-mode plan). 파일 쓰기는 앱의 WorkspaceGuard, 명령은 CommandGate 승인.
- 생성 도구는 `function run(rows, options)` → Node --permission + 모듈 훅·fetch 삭제로 격리 실행(toolHost.mjs).
- API 키: @napi-rs/keyring(키체인·자격 증명 관리자), 실행마다 환경변수로만(CODEX_API_KEY / ANTHROPIC_API_KEY / GEMINI_API_KEY), 자식 환경은 허용 목록.
- 배포: electron-builder.config.cjs. mac dmg+zip, hardenedRuntime, 공증은 APPLE_API_* 있을 때. win nsis, Azure Artifact Signing(AZURE_*) 또는 WIN_CSC_LINK. publish github draft, tagNamePrefix desktop-assistant-v.

## 검증 상태(2026-12-06)
- vitest 32개 통과, tsc 통과. spec_trace: T-03~T-07 구현 전 실패 기록(scratchpad junit-red-keep.xml) → 통과 기록(junit-green1.xml). 이후 파일 수정으로 재실행 필요.
- e2e/flow.mjs(가짜 CLI, 실제 Electron 화면) 7개 통과. e2e/connect-real.mjs: 실제 앱 경로로 codex·claude·agy 계정 각 1회 성공.
- 미검증: Windows 실행(CI 예정), 서명·공증(자격증명 없음), 업데이트 실제 적용(T-08), 비개발자 사용(T-09), 새 사용자 계정 설치(T-01), 로그인 버튼의 실제 브라우저 로그인(이미 로그인된 계정이라 미실행), API 키 실제 호출(과금 우려로 미실행), CLI 설치 버튼 실제 설치(미실행).

- 실제 모델 흐름(Claude 구독, 요청 정확히 5번): 판정 의미는 기대와 일치, 결과 이름만 생성마다 달랐음(늦게 도착/지연-늦게 배송됨). 모델이 조건 전에도 취소를 제외. → 결과 이름 고정 프롬프트 보강(실모델 재확인 안 함).
- 설치본: 한글 productName 이면 macOS 에서 시작 직후 SIGTRAP → productName DevAssistant, 표시 이름만 '개발 비서'. 묶은 앱으로 e2e/flow 7개 통과.
- 증거 파일(스크래치패드): junit-red-keep.xml, junit-green2.xml, e2e-shots/, e2e-packaged/, connect-real/result.json, realflow-evidence/result.json, realflow/requests.log

## 1차 CI·리뷰 후(2026-12-06)
- CI run 47557932917(커밋 17fa94b): macOS·Windows 테스트 32개 통과, macOS 화면 흐름 7개 통과, 두 OS 설치본(서명 없음) 생성. Windows 화면 실행은 그때까지 없었음 → 가짜 CLI 를 `DA_FAKE_CLI`(앱 Node 로 실행)로 바꿔 두 OS 화면 흐름 + 묶은 설치본 실행 검사를 CI 에 추가.
- harness-reviewer 지적 반영: Electron 런타임 `_linkedBinding` 격리 구멍(테스트 먼저 실패 확인 후 수정), 저장 체인 고착(동일), 조건 변경 직후 중지 시 running 고착, 도구 결과 오염 시 멈춤, 되돌리기 순서(정리 후 복사·링크 따라가지 않음), 공증 키 파일, before-quit 정리, 질문 호출 중단, 승인 화면 인자 경계·경고 문구, codex 셸·이미지·앱 도구 끄기.
- 반영 안 함(README 알려진 한계): Windows `.cmd` 명령, 미리보기 중 멈추기 지연, 조건 변경 뒤 이전 단계 부수효과, codex 도구 끄기의 실제 요청 확인.

## 최종 CI(2026-12-06, run 47559672451, 커밋 e02674f) — 모두 통과
- macOS·Windows: vitest 35개 통과, 화면 흐름(가짜 CLI) 7/7, 묶은 설치본(asar) 실행 7/7. 설치본: mac dmg·zip(arm64·x64)+latest-mac.yml, win NSIS(x64·arm64·통합)+latest.yml, 모두 서명 없음.
- 2차 CI(47559471079)에서 Windows 만 '다시 열면 복원' 실패 → 화면이 저장보다 먼저 바뀌어 종료 직후 마지막 저장이 사라짐. before-quit 에서 남은 저장 대기 + Windows rename 재시도로 수정.

## 다음 행동(남은 것: 사람·자격증명이 필요한 항목)
- T-01: 서명 비밀값(MAC_CSC_LINK·APPLE_API_KEY_P8 등 / AZURE_* 또는 WIN_CSC_LINK) 등록 후 새 사용자 계정에서 설치 확인.
- T-02: 브라우저 로그인 버튼·ACP authenticate 실제 실행, API 키 경로 실제 호출(과금 승인 필요), codex 도구 끄기 실제 요청 확인.
- T-08: 태그로 초안 릴리스 두 판을 만든 뒤 업데이트 적용·기존 프로젝트 재실행.
- T-09: 비개발자 본인의 사용 확인.
