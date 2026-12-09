# Task: 핫딜 레이더 — 로그인 시 자동 실행 서비스(launchd)
- 상태: 확정
- 확정: boo 2026-12-09

## 완료 조건
- [ ] **T-01** `npm run service:install` 은 빌드(`dist/`) 뒤 `~/Library/LaunchAgents/` 에 plist 를 만든다. plist 에는 설치 시점 node 절대 경로, 작업 폴더, `.env` 경로, 로그 파일 경로, 로그인 시 실행(`RunAtLoad`), 비정상 종료 시 재시작(`KeepAlive`)이 들어 있다
- [ ] **T-02** 설치를 다시 실행하면 기존 서비스를 내리고 새 plist 로 한 번만 올린다(중복 실행 없음). `npm run service:uninstall` 은 서비스를 내리고 plist 를 지우며, DB·`.env`·로그는 지우지 않는다
- [ ] **T-03** `npm run service:status` 는 등록 여부·pid·`/healthz` 응답을 보여 주고, plist 의 node 경로가 사라졌으면(nvm 버전 변경 등) 다시 설치하라고 알린다
- [ ] **T-04** 실제 Mac 에서 설치 → 로그아웃·로그인 뒤 `/status` 응답, 프로세스를 강제 종료하면 자동으로 다시 뜸, 제거 뒤 `/healthz` 응답 없음을 확인한다 [수동]

## 단계
1. plist·설치 명령 — T-01, T-02
2. 상태 확인 — T-03
3. 실기 확인 — T-04
