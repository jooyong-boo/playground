# Task: Bitwarden 으로 .env 기기 간 공유
- 상태: 확정
- 확정: boo 2026-12-15
- 관련: 없음 (git 이력에 암호문도 남기지 않고, 무료, 혼자 여러 기기)

## 완료 조건
- [ ] **T-01** 레포 루트에서 `./env-pull.sh <폴더>` 한 줄을 실행하면 같은 이름의 Bitwarden 보안 메모 내용이 `<폴더>/.env` 에 그대로 써지고 파일 권한은 600 이다
- [ ] **T-02** Bitwarden 이 잠겨 있고 `BW_SESSION` 이 없으면 `bw unlock` 으로 마스터 비밀번호를 물어 잠금 해제한 뒤 받는다
- [ ] **T-03** `bw` 미설치·로그인 안 됨·항목 없음·메모 비어 있음이면 각각 이유와 다음 할 일을 안내하고 0 이 아닌 코드로 끝나며, 저장 경로의 기존 파일은 바뀌지 않는다
- [x] **T-04** 루트 README 에 첫 등록(앱에서 보안 메모 만들기)·새 기기 추가·키 교체 절차가 있고, slack-spellcheck-bot README 3단계가 `cp .env.example .env` 대신 `./env-pull.sh slack-spellcheck-bot` 을 먼저 안내하고, 평소 실행 명령은 그대로다 [수동]
- [x] **T-05** 실제 Bitwarden 계정에 `slack-spellcheck-bot` 보안 메모를 만들고 env-pull 로 받은 `.env` 로 봇이 뜬다 [수동]

## 단계
1. 받아오기 스크립트 — T-01, T-02, T-03
2. 안내 문서·실계정 확인 — T-04, T-05
