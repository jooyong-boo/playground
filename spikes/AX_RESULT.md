# 접근성 읽기 확인 결과 (T-03, T-04)

실행: 터미널에 손쉬운 사용 권한을 준 뒤 `uv run python -m spikes.ax_probe`. 각 앱 입력 칸에 아래 시험 글을 입력하고, 출력된 `앞부분` 이 원문과 같은지 적는다.

시험 글: `안녕 😀 @멘션 테스트` 입력 → 줄바꿈(Shift+Enter) → `둘째 줄`

| 대상 | 역할(role) | 원문 그대로? | 이모지·멘션·줄바꿈 | 비고 |
|---|---|---|---|---|
| Slack 메시지 칸 | AXTextArea | 한글·줄바꿈 O, 이모지 X | 이모지: 문자로 안 남고 `\n` 으로 읽힘(이미지로 그려서로 추정). 멘션: `@표시 이름` 글자로 읽힘(공백 포함 여러 단어). 줄바꿈: O. 이모지 검색 중엔 `AXTextField` 길이 0 이 잡힘 | 빈 칸은 `'\n'`(길이 1)로 읽힘. 입력 중 조합 글자가 그대로 보임('되'→'됬다') |
| Google Chrome 입력칸 | AXTextArea | O | 미확인 | `AXEnhancedUserInterface` 설정 후 원문 그대로 읽힘('크롬 기준 테스트입니다.') |
| ego lite(Chromium 계열) 입력칸 1 | AXTextArea | O | 미확인 | bundle id 가 Chrome 목록에 없어 `AXManualAccessibility` 만 설정했는데도 읽힘 |
| ego lite 입력칸 2 | AXTextArea | O | 미확인 | 칸 사이를 옮길 때 `AXWebArea`·`AXGroup` 길이 0 이 잠깐 잡힘. 어느 칸이 `textarea` 이고 어느 칸이 일반 편집기인지는 구분 못 함 |
| Safari 입력창 | AXComboBox | O | 미확인 | 끝 공백이 `\xa0`(줄바꿈 없는 공백)으로 들어옴 → 단어 분리 때 일반 공백으로 바꿔야 함 |
| 메모 | AXTextArea | O | 미확인 | 조합 중 글자('ㅁ')가 그대로 보임 |
| 비밀번호 칸 (Chrome) | AXTextField / 서브롤 AXSecureTextField | `None` 으로 걸러짐 | — | 역할이 아니라 서브롤로만 구분됨 → 리뷰 지적대로 서브롤 확인이 필요했음 |

## 관찰

- 2026-12-04 Slack: 입력하는 대로 1초 단위로 값이 바뀜. 한글 조합 중인 글자도 값에 들어오므로 2단계 T5(조합 중 마지막 단어 제외)가 필요함이 확인됨.
- `NSWorkspace.frontmostApplication` 은 이벤트 루프 없는 스크립트에서 처음 값에 멈추고, 시스템 전체 `AXFocusedApplication` 은 -25204 로 실패 → 창 순서(`CGWindowListCopyWindowInfo`)로 맨 앞 앱을 찾음.
- Slack 멘션은 `@이름 영문이름` 처럼 공백이 낀 표시 이름으로 들어온다. 2단계 T5에서 `@\S+` 만 지우면 뒤 단어(사람 이름)가 남아 hunspell 오탐이 난다 → 멘션 표시 이름 전체를 빼는 규칙이 필요.
- 이모지가 `\n` 으로 읽혀 문장 끝(줄바꿈)으로 오인될 수 있다. T5의 문장 끝 판단에 영향.

Chrome 창 애니메이션 체감(접근성 켠 뒤 느려졌는지): 느려지지 않음 (2026-12-04, 사용자 확인)
