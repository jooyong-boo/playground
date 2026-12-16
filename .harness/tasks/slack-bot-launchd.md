# Task: 슬랙 봇 자동 실행(LaunchAgent)
- 상태: 확정
- 확정: boo 2026-12-16
- 관련: 2026-12-14 09:04 재부팅으로 봇이 꺼짐

## 완료 조건
- [ ] **T-01** `slack-spellcheck-bot/install_launchd.py`가 만드는 LaunchAgent plist는 RunAtLoad·KeepAlive가 켜져 있고, 봇 폴더에서 `.env`를 읽은 뒤 uv로 `local_bot.py`를 실행하며, 출력은 `~/Library/Application Support/spell-alarm/slack-bot.log`에 쌓는다
- [ ] **T-02** plist에는 설치할 때 준 `SPELL_SILENT`·`SPELL_MODES` 값이 들어가고, `TYPESAFE_API_KEY`는 넣지 않는다(Jev 꺼진 상태 유지)
- [ ] **T-03** 설치를 다시 실행하면 기존 등록을 내리고 새로 올린다(봇이 두 개 뜨지 않는다)
- [ ] **T-04** `--uninstall`은 등록을 내리고 plist를 지운다
- [ ] **T-05** 설치 뒤 로그아웃·로그인(또는 재시작)하면 봇이 켜져 있고, `pkill -f local_bot.py`로 죽여도 잠시 뒤 다시 켜진다 [수동]

## 단계
1. plist·설치·제거 — T-01, T-02, T-03, T-04
2. 이 맥에서 확인 — T-05
