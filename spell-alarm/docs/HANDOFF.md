# 인계 (2026-12-04, 2026-12-06 갱신)

## 이어갈 작업 (2026-12-06, playground/spell-alarm 으로 옮긴 뒤)
- 작업 위치: 이 폴더(`playground/spell-alarm`)만 쓴다. 원래 레포 `jooyong-boo/spelling-checker` 는 폐기(2026-12-06 사용자 결정). 커밋 9개는 subtree 로 이 폴더에 들어 있다.
- 준비: git 에 없는 `vendor/`(Kiwi·onnxruntime 라이브러리)는 로컬에서 이 폴더로 복사해 둠. 새 컴퓨터면 Kiwi v0.25.0 릴리스(mac_arm64·win_x64)를 `vendor/kiwi/` 에 풀어야 빌드된다. Python 은 `uv sync`, 테스트는 이 폴더에서 `uv run pytest`, Rust 는 `core/` 에서 `cargo build`.
- 하네스 작업 기준 파일은 playground 루트 `.harness/tasks/spell-alarm-*.md` 로 옮김(하네스는 git 최상위만 읽음). 테스트는 `spell-alarm/` 에서 `uv run pytest --junitxml=<파일>` 로 돌리고, 결과는 루트에서 spec_trace 로 넘긴다(2026-12-06 옮긴 뒤 48개 통과·태그 연결 확인).

### 1. 사용자 확인 남은 수동 항목
| 작업 | 항목 | 확인할 것 |
|---|---|---|
| app | T-04 | `dist/` 의 `spell-alarm.app` 더블클릭 → 메뉴 막대 `맞춤`, 손쉬운 사용 목록에 `spell-alarm`, 메뉴 5개 동작 (터미널의 `spell-core` 는 먼저 끔) |
| app | T-05 | Windows: 콘솔 창 없이 알림 영역 아이콘·메뉴, 첫 실행 모델 받기 때도 창 없음 |
| review-nits | T-06·T-07 | 내려받기 중 [종료] 뒤 curl 없음, macOS 메뉴 즉시 반영, Windows 트레이 바깥 클릭·탐색기 재시작 |
| jamo | T-04 | Orca·Terminal 의 Claude Code 입력 칸에서 낱자 오탐 없음 |
| history | T-07 | 소리 없이 말풍선, [오탐]·[적용]·[✕] 가 history.tsv 에 반영 |
| study | T-05 | 메뉴 [공부 노트 열기] 의 study.html 이 읽기 좋음 |
| bubble-actions | T-03~T-05 | Slack·Chrome [적용], Windows 같은 동작 (카카오톡 T-06 은 AXValue 로 넣어 확인함) |
| 그 밖 | | overlay T-04~06, watch T-06~08, rust-core T-01·T-06·T-07·T-09 (주로 Windows VM) |

### 2. 리뷰 사소 지적 — 고침 (2026-12-06, `.harness/tasks/spell-alarm-review-nits.md`, 브랜치 fix/spell-alarm-review-nits)
- 자동 T-01~T-05 통과. 켜기/끄기·판정·기록 결과에 따른 메뉴 첫 줄 규칙은 `tray::State`(toggle·ready·judged·saved), `spell-core menu .. --events toggle,ready,judged,save-fail,save-ok [--start-failed]` 로 확인한다.
- 수동 확인(2026-12-06, 에이전트가 조작, 체크는 사용자 몫):
  - T-06 macOS 확인함: 빈 모델 폴더로 `.app` 실행 → curl 내려받는 중 메뉴 [종료] → 앱·curl 모두 끝남(.part 남음, 다음 실행 때 지움). [기록 폴더 열기] 를 마우스 안 움직이고 고르면 0.5초 안에 Finder 열림. 메뉴 막대 `맞춤` 아이콘은 LG 모니터 메뉴 막대(자동 숨김)에 뜬다 — 처음엔 숨김 때문에 안 보였을 뿐.
  - T-07 Windows VM(Arm 3, 열 때 Fusion 이 키체인 암호 사용) 일부 확인: 트레이 메뉴(감시 중·감시 끄기·오늘 점수·공부 노트·기록 폴더·종료) 열림, 메뉴 바깥 클릭으로 닫힘, 탐색기 다시 시작 뒤 아이콘이 다시 뜨고 툴팁 `맞춤법 경고: 감시 중`·메뉴 열림.
  - T-07 내려받기 중 [종료] 확인함: 모델 폴더 비우고 실행 → curl·spell-alarm 실행 중 → 트레이 창(SpellAlarmTray)에 오른쪽 클릭 메시지(WM_APP+1, WM_RBUTTONUP)를 보내 메뉴를 열고 키보드로 [종료] → 3초 뒤 curl·spell-alarm 모두 없음, `.part` 만 남음. 실제 마우스 클릭이 아니라 같은 메시지로 연 것(VM 마우스가 자꾸 어긋남).
  - VM 에 남긴 것: `Downloads\t07` 폴더, 알림 영역 설정 spell-alarm 아이콘 항상 표시(IsPromoted=1). 모델 폴더는 지움(원래 없었음).
- 알려진 한계: curl 을 띄운 직후·해시 확인·tar 푸는 중에 [종료] 하면 curl·tar 를 놓칠 수 있다. 기록 실패 글은 history.tsv 가 다시 써질 때(다음 알림)까지 남는다.
- 앞선 지적(그대로): 늦게 반영하는 앱에서 두 번 바뀜, 선택 확인 안 함, 커서 기준 OS 별 차이, [적용] 실패해도 줄이 빠짐, 칸 키가 느슨함 (아래 5번 참고)

### 2-1. 앱 아이콘·실행 알림 (2026-12-07, `.harness/tasks/spell-alarm-icon.md`, 브랜치 feat/spell-alarm-icon)
- 아이콘은 `scripts/make_icons.sh`(그림은 make_icons.swift) 하나로 `assets/` 의 icns·메뉴 막대 템플릿 png(보통·경고)·ico·icon.res 를 만든다. 그림을 바꾸면 다시 돌려 커밋한다. Windows 는 build.rs 가 icon.res 를 exe 에 링크하고, 트레이는 그 1번 아이콘을 읽는다(못 읽으면 기본 아이콘).
- 실행 알림: 실행 직후(상태 글을 따라 바뀜)·시작 끝·시작 실패 때 아이콘 근처에 5초. 규칙은 `spell-core notice launch|ready|failed`.
- 수동 확인(2026-12-07, 에이전트가 조작, 체크는 사용자 몫):
  - T-03 macOS: 메뉴 막대(LG 모니터, 자동 숨김)에 `가` 아이콘(권한 대기라 경고 점), Finder 앱 아이콘 같은 그림, 실행 직후 아이콘 아래 `맞춤법 경고를 켰어요 / 손쉬운 사용 권한이 필요합니다…` 말풍선이 5초 뒤 사라짐. 다크 모드에서만 봄(아이콘은 템플릿이라 라이트는 시스템이 칠함). 새 빌드는 임시 서명이 바뀌어 손쉬운 사용 권한을 다시 켜야 한다.
  - T-04 Windows VM(`Downloads\t08`): 탐색기 큰 아이콘·알림 영역(숨은 아이콘 칸) 모두 `가` 아이콘, 툴팁 `맞춤법 경고: 모델 내려받는 중 (3/4)`→`감시 중`. 실행 직후 오른쪽 아래 `맞춤법 경고를 켰어요 / 모델 내려받는 중 (1/4)` 가 5초 뒤 사라짐. 모델이 있을 때 다시 켜면 `모델을 불러오는 중…` → `감시를 시작했어요 / 입력 칸에서…` 로 바뀌고 사라짐.
  - T-05·T-06(2026-12-07): Windows 알림 자리를 `Shell_NotifyIconGetRect`(아이콘 자리)·`SHAppBarMessage`(작업 표시줄 방향)로 정함(`hint::notice_place`, `spell-core notice-place`). VM 에서 아이콘을 숨은 칸에 두면 Windows 가 숨은 아이콘 칸 버튼(`^`) 자리를 돌려줘 그 바로 위에, 작업 표시줄에 꺼내 두면(`IsPromoted=1`) `가` 아이콘 바로 위 가운데에 `켰어요`→`감시를 시작했어요` 가 떴다가 사라짐. 꺼내 둔 `가` 아이콘을 VM 안 마우스로 오른쪽 클릭하면 메뉴(감시 중·감시 끄기·오늘 점수·공부 노트 열기·기록 폴더 열기·종료)가 아이콘 위에 열리고 Esc 로 닫힘. 올려 두면 `맞춤법 경고: 감시 중` 도움말도 뜸. 앞선 시도에서 반응이 없고 입력 줄에 `어` 가 생긴 것은 확인 중 사용자가 맥 마우스·키보드를 함께 움직인 탓.
  - VM 조작 메모: `screencapture -o -l <창>` 은 Fusion 도구 막대까지 찍혀 1122pt 높이, 맨 위가 CG y=-5 다(창 범위 1084pt 로 계산하면 세로가 틀어진다). VM 이 빠른 키 입력의 앞 글자를 놓치므로 입력 전 Esc·0.5초 쉬고 키 간격 22ms.
- 알려진 한계: 모델 불러오기(`Checker::load`) 동안은 화면 처리가 멈춰 실행 알림이 그만큼 더 오래 보인다(이 맥에서 약 1초). Windows 알림 자리는 주 모니터 작업 영역 오른쪽 아래 고정(작업 표시줄을 위·옆으로 옮기면 알림 영역과 떨어짐). 아이콘 바이트 비교 테스트는 macOS·글꼴이 바뀌면 다시 만들어야 할 수 있다.

### 3. 배포 마무리
- 서드파티 고지문(et5·Kiwi·onnxruntime) 동봉 — rust-core T-01
- 서명·공증 (지금은 임시 서명이라 다시 빌드하면 손쉬운 사용 권한을 다시 켜야 할 수 있음)
- 로그인 시 자동 실행

### 4. 정확도 개선
- history.tsv 가 쌓이면 `spell-core history-eval <history.tsv> --et5 <폴더> --kiwi <폴더>` 로 오탐이 지금도 걸리는지 다시 판정. 놓침·오탐 중 무엇이 많은지 보고 방향을 정한다(사용자 답 대기 질문).

## 사용자 결정·제약 (원문 요지)
- "나만 쓰는게 아니라 macos, windows에서도 쓰기를 바라고 로컬 설정이 안되어있는 사람들은 스크립트나 모델 설정까지 안내해주고 싶은데"
- "사전만 할꺼면 왜함 근데 로컬ai가 쓰레기면 억지로 쓰는것도 좀 그런데" → AI 평가 후 쓸 만하면 쓰고, 아니면 중단
- 시험 문장: "너가 국립 국어원에서 자주 나오는 틀리는 표현을 바탕으로 해봐" (원문 대조 없이 지식 기반으로 작성함)
- 사내 대화가 외부로 나가지 않는 로컬 판정. 감시 중 읽은 글은 로그·파일에 남기지 않음

## 확정·현황
- 1단계(.harness/tasks/spell-alarm-phase1.md): 완료, 커밋 4c6d5f3. 관문 판정은 "hunspell 단독·Swift" 였으나 위 결정으로 **사실상 대체됨** (bench/RESULT.md 는 아직 그대로)
- 2단계 Swift 앱(.harness/tasks/spell-alarm-app.md): 보류
- spell-alarm-ai-eval·ai-eval2: 자동 항목 통과. [수동] T-07·T-08(RESULT_v2)·T-03·T-04(RESULT_v3) 는 사용자 확인 대기
- 앱 언어 후보: Rust + Tauri (macOS·Windows). 사용자 미확정

## 측정 결과 (2026-12-04)
- bench/RESULT_v2.md: 관문 통과 없음. et5 가장 근접(문맥 57%·전체 70%·오탐 2%·CPU p95 44ms). LLM 4B·9B 는 CPU 1~2초·메모리 5~10GB로 탈락
- 사용자 결정 대기: 중단 / et5 빔 탐색 재측정 / 기준 완화

## 추가 평가 (2026-12-04, .harness/tasks/spell-alarm-ai-eval2.md)
- docs/CANDIDATES.md 조사 → Kiwi 오타 교정 추가. bench/RESULT_v3.md: et5 OR Kiwi 가 문맥 68%·전체 78%(1문장 부족)·오탐 2%·p95 69ms·1060MB. 빔 탐색은 효과 없음
- 사용자 결정 대기: 기준 78%로 완화해 앱 진행 / 중단

## 2단계-1 Rust 엔진 (2026-12-04, .harness/tasks/spell-alarm-rust-core.md)
- 결정: 화면 있는 앱이 아니라 OS 별 실행 파일 하나(사용자 선택). 엔진 et5 그리디 OR Kiwi(선택지 A, 기준 78%).
- `core/`: Rust 실행 파일 `spell-core` — `prefilter`·`secure`·`judge`·`probe`(macOS 접근성 / Windows UI Automation)·`kiwi`·`correct`(비교용).
- 결과: 100문장 판정이 Python 과 모두 같음. p50 35ms·p95 66ms, 상주 메모리 1017MB (이 맥 CPU).
- 함정: `ort` 는 세션마다 장치 자동 선택을 "효율 우선"으로 걸어 CPU 전용 융합 최적화가 빠지고 et5 교정 결과가 Python 과 달라진다 → `with_auto_device(PreferCPU)` 로 해결.
- Kiwi 는 C API 직접 연결(kiwi-rs 는 LGPL). 개발 중 Kiwi 라이브러리는 `vendor/kiwi/`(gitignore) — GitHub bab2min/Kiwi v0.25.0 릴리스의 `kiwi_mac_arm64_v0.25.0.tgz`·`kiwi_win_x64_v0.25.0.zip` 을 받아 푼다. Windows 는 실행 시 `kiwi.dll` 이 exe 옆에 있어야 한다. 모델은 kiwipiepy_model 폴더(kiwipiepy 0.25.1 — C 라이브러리 0.25.0 과 버전이 다름, 100문장은 같음).
- tokenizers 는 순수 Rust 정규식(fancy-regex) — Windows 빌드에 C 컴파일러가 필요 없게.
- 라이선스: docs/LICENSES.md — ETRI ET5·모두의 말뭉치 재배포 조건 확인 못 함(위험 높음). 불특정 다수 배포 전 확인 필요.

## Windows 판정 결과 (2026-12-04, VM: Windows 11 ARM 에서 x64 실행 파일 에뮬레이션)
- 100문장 중 4문장이 맥과 다름 (17 춥든지·47 깨끗히·49 일일히·50 숫가락, 모두 정답 wrong). 탐지 수는 같음(2개 더 잡고 2개 놓침), 오탐 변화 없음.
- 원인: x64 ONNX Runtime INT8 계산이 ARM 과 달라 경계 문장 판정이 갈림. Rosetta x64 Python onnxruntime 1.23.2 로 같은 결과 재현 → 코드 문제 아님, CPU 구조 차이.
- p50 214ms·p95 481ms·최대 메모리 735MB (에뮬레이션 수치, 실제 x64 PC 미측정).
- 사용자 결정(2026-12-04): 알려진 한계로 완화(T-08→T-09). 추후 fp32 모델·Windows ARM 전용 빌드 검토. 결과는 spikes/UIA_RESULT.md.

## 2단계-2 감시·알림·모델 내려받기 (2026-12-04, .harness/tasks/spell-alarm-watch.md)
- `spell-core`(배포 이름 `spell-alarm`)를 인자 없이 실행하면 모델 확인·내려받기 → (macOS) 손쉬운 사용 권한 안내 → 200ms 마다 입력 칸을 읽어 800ms 동안 그대로면 새 문장만 판정 → 오류면 말풍선(2단계-3에서 창 흔들기 대체, history 작업에서 경고음 제거).
- 모델: `core/models.tsv` — et5 세 파일은 HF `hueyjeong/et5-typos-corrector-onnx-q8` 리비전 7f6bbb3 고정, Kiwi 는 GitHub 릴리스 `kiwi_model_v0.25.0_base.tgz`(kiwipiepy_model 0.25.1 과 100문장 Kiwi 판정 같음). 저장 위치: macOS `~/Library/Application Support/spell-alarm/models`, Windows `%LOCALAPPDATA%\spell-alarm\models`. 받기는 OS 의 curl·tar 를 쓴다.
- 배포 묶음: `sh scripts/package.sh` → `dist/` (모델 없음, 서명·공증 안 함 — macOS 는 임시 서명만)
  - `spell-alarm-macos-arm64.zip` 15.8 MB (spell-alarm.app — Info.plist·MacOS/spell-alarm·MacOS/libkiwi.0.dylib·Resources/AppIcon.icns, README.txt)
  - `spell-alarm-windows-x64.zip` 20.7 MB (spell-alarm.exe 창 없는 GUI 실행 파일·아이콘 리소스, kiwi.dll, DirectML.dll, README.txt)
- 알려진 한계: 입력 칸 구분은 앱+역할 기준이라 같은 앱의 두 칸을 오가면 한 칸으로 본다(글이 바뀌니 판정은 다시 대기). 치다가 단어 중간에서 0.8초 멈추면 덜 친 문장(예: "고마")을 판정해 오탐이 날 수 있다 — T-07 실사용에서 확인.
- 배포 전 남은 것: 서드파티 고지문(Apache-2.0·MIT) 동봉, 서명·공증, 라이선스 확인(docs/LICENSES.md).

## 다음 행동
0. T-07(Windows 글 읽기 앱별 확인)은 사용자가 나중에 확인하기로 함(2026-12-04). VM 의 windows-x64 폴더에서 probe.cmd 실행 → Slack·Chrome 입력 칸·Chrome 비밀번호 칸 결과를 spikes/UIA_RESULT.md 표에 기록. 임시 웹 서버는 종료함.
1. T-06: 사용자가 맥에서 `core/target/release/spell-core probe` 로 Slack·Chrome 읽기 확인
2. T-07·T-08: Windows 실행 파일 빌드 방법 결정(맥에서 cargo-xwin 교차 빌드 / VM 안에서 Rust 빌드 / GitHub Actions) 후 VM 시험, `spikes/UIA_RESULT.md` 기록
3. 2단계-2 수동 확인(.harness/tasks/spell-alarm-watch.md): T-06 권한 안내, T-07 macOS 실사용(`dist/spell-alarm-macos-arm64.zip`), T-08 Windows VM 실사용(`dist/spell-alarm-windows-x64.zip`). 자동 테스트는 `watch --stdin` 가짜 입력 칸으로 규칙만 확인한다 — 실제 입력 칸 읽기·비밀번호 칸 건너뛰기·알림 호출은 이 수동 확인이 맡는다.
4. 2단계-3 말풍선(.harness/tasks/spell-alarm-overlay.md): 창 흔들기를 없애고, 오류면 경고음 + 틀린 어절 아래 말풍선(`틀린 말 → 고친 말`, 최대 3개, 5초 또는 글이 바뀌면 사라짐). 어절 좌표가 없으면 입력 칸 아래, 그것도 없으면 화면 테두리 빨간 표시. 고칠 말은 et5 교정과 어절 비교, et5 가 그대로면 Kiwi 가 고친 형태를 원래 어절에 끼움. spell-alarm 을 실행한 앱(macOS 조상 .app, Windows 콘솔)은 판정 안 함.
   - macOS: objc2 투명 창(클릭 통과·포커스 안 뺏음·전체 화면 위), 어절 좌표는 AXBoundsForRange. Windows: 최상위 투명 창(WS_EX_TRANSPARENT|NOACTIVATE), 어절 좌표는 UIA TextPattern.FindText→GetBoundingRectangles. Windows 는 교차 컴파일만 확인.
   - 이 맥 텍스트 편집기에서 확인함(2026-12-05): "됬다고" 바로 아래에 `됬다고 → 됐다고 / 구지 → 굳이` 가 뜨고 5초 뒤 사라짐. Slack·Chrome·Windows 는 미확인(T-05·T-06 수동).
   - 알려진 한계: macOS 는 조상 프로세스 pid 전체를 빼므로 tmux·데몬형 터미널(조상이 launchd 로 끊김)은 못 뺀다. Windows 는 실행한 앱 대신 콘솔·Windows Terminal·cmd·powershell 전체를 판정에서 뺀다. 말풍선 위치는 틀린 어절을 글에서 마지막으로 나온 곳으로 찾고, 문장부호가 낀 구간처럼 못 찾으면 입력 칸 아래에 띄운다.
   - 개발용: `SPELL_ALARM_MODELS=<폴더>` 로 이미 받은 모델 폴더(et5/, kiwi/)를 쓴다.
   - 사용자 요청 원문: "디스플레이 테두리에 알려주거나 아니면 화면에 직접 어느부분이 틀린건지, 어떻게 고쳐야하는지 알려줘". 권한 안내 원문: "안내 팝업하고 설정창하고 동시에 떠서 헷갈리는데 둘중에 하나만 해라" → 시스템 권한 창 하나만.
   - 확인된 사실: Slack 전체 화면이면 AXPosition settable=False 라 창 흔들기가 실패했다(흔들기를 없앤 이유 중 하나).
5. 말풍선 닫기·적용(.harness/tasks/spell-alarm-bubble-actions.md, 2026-12-05): 말풍선은 시간으로 사라지지 않고 [✕]·다른 칸/앱·틀린 말이 글에서 모두 없어질 때 숨긴다(overlay T-03 의 5초 숨김 대체). 줄마다 [적용]: 커서 앞쪽 가장 가까운 틀린 말을 고친 말로 바꾼다.
   - macOS: NonactivatingPanel 이라 눌러도 원래 앱이 맨 앞에 남는다. 틀린 어절을 AXSelectedTextRange 로 선택 → AXSelectedText 로 바꾸고, 글이 그대로면 선택한 자리에 키 입력(CGEvent 유니코드)으로 친다. 텍스트 편집기에서 [적용] 확인함(2026-12-05: `구지 → 굳이` 바뀜, 맨 앞 앱 유지). Slack·Chrome·[✕] 는 미확인(T-03·T-04).
   - Windows: 말풍선만 클릭 가능(WS_EX_TRANSPARENT 뺌, WM_MOUSEACTIVATE→MA_NOACTIVATE). UIA TextPattern 으로 커서 앞 FindText(뒤로) → Select → SendInput 유니코드. 교차 컴파일만 확인(T-05).
   - 알려진 한계: 틀린 말은 문장부호를 뺀 어절이라 문장부호가 낀 구간(예: "됬다, 구지")은 글에서 못 찾아 [적용] 이 아무것도 안 한다(터미널에 안내). AXSelectedText 를 받아들인 척하고 80ms 뒤에 반영하는 앱이면 두 번 바뀔 수 있다. 선택이 실제로 잡혔는지는 확인하지 않는다(앱이 성공만 돌려주면 커서 자리에 끼워 넣을 수 있음). [적용] 이 실패해도 그 줄은 말풍선에서 빠진다. 칸 키가 앱+역할이라 같은 앱의 다른 칸(Slack 본문↔스레드)으로 옮겨도 같은 틀린 말이 있으면 말풍선이 남는다. macOS 키 입력 경로(Slack·Chrome 에서 쓰일 수 있음)는 미검증.
   - 카카오톡(2026-12-05 확인): 입력 칸은 일반 AXTextArea(AXValue 읽기·바꾸기, AXBoundsForRange 지원). 시스템 전체 AXFocusedApplication 은 -25204 로 실패하지만 창 겹침 순서로 카카오톡을 찾는다. 빈 입력 칸에 AXValue 로 틀린 문장을 넣으면 3초 안에 말풍선이 뜨고, [적용] 으로 첫 틀린 말만 바뀌고 남은 줄이 다시 뜨며, [✕] 로 닫히고 카카오톡이 맨 앞에 남았다(시험 뒤 칸 비움). 직접 쳤을 때는 미확인.
   - Chrome·Slack [적용] 은 미확인(자동 시험으로 Chrome 새 창을 못 열어 중단).
6. (2026-12-05, 커밋 17063bc) 네 작업 확정·자동 항목 모두 통과:
   - `.harness/tasks/spell-alarm-jamo.md`: 터미널(Orca Claude Code 칸) 화면 글에 입력기 조합 중 낱자가 섞여 오탐(`수ㅗㅇ동 ㅎ확인 → 수동 ㅎ 확인`, `ㅇㅇ → ㅇㅇ`). 낱자만 된 어절 지우기, 낱자+완성 글자 섞인 문장 판정 안 함, 바뀐 게 없는 항목 제외. Rust `core/src/prefilter.rs` 와 Python 거르기(bench) 를 함께 고쳐야 함(rust-core T-04 동등성 테스트).
   - `.harness/tasks/spell-alarm-history.md`: 사용자 원문 "소리는 안나오게 해도될듯", "히스토리 남겨서 잘못 분석한것들 개선할 수 있게 해". 경고음 제거 + 알림 난 문장만 로컬 history.tsv 기록(반응: 적용/닫음/오탐) + `history-eval` 로 오탐 재판정. 기존 "읽은 글은 어디에도 남기지 않는다" 제약을 이 범위로 바꾸는 것이라 사용자 확인 필요.
   - `.harness/tasks/spell-alarm-study.md`: 원문 "틀린 맞춤법들 정리해서 나중에 나 스스로도 공부할 수 있게 정리해주고 일일 점수같은걸 낼 수 있게도 해줘" → 날짜별 판정 수·틀린 수(숫자만), 점수=100×(1−틀림/판정), 공부 노트 study.html. history 다음.
   - `.harness/tasks/spell-alarm-app.md`: 원문 "지금은 터미널로하는데 따로 프로그램으로 할 수 있게 만들어줘" → macOS 메뉴 막대 .app, Windows 트레이 exe(콘솔 없음).
   - 권장 순서: jamo → history → study → app. 사용자가 네 개 모두 "확정 루프"(2026-12-05). 루프 대상 4개, 상한 8.
   - 진행: jamo T-01~03, history T-01~06, study T-01~04, app T-01~03 테스트 통과(전체 48개), 루프 리뷰 마침.
     - app: `core/src/app.rs`(아이콘 먼저 → 내려받기 스레드·진행을 메뉴 첫 줄 → 권한 대기도 pump → 감시, 시작 실패는 메뉴에 오류 띄우고 [종료] 대기), `core/src/tray.rs`(메뉴 글 순수 함수, `spell-core menu <폴더> <날짜> [--off] [--status ..]`), macOS NSStatusItem(`맞춤`, 경고면 `맞춤 !`), Windows Shell_NotifyIconW + `windows_subsystem="windows"`(하위 명령은 AttachConsole), curl·tar 는 CREATE_NO_WINDOW. 배포: `spell-alarm.app`(LSUIElement, 임시 서명).
     - 리뷰 사소 지적(안 고침): 시작 중 [감시 끄기] 누르면 시작 뒤 상태 줄이 "감시 중"으로 보임 / Error 상태에서 끄면 오류 글이 남음 / Windows `Uia::new` 실패는 메뉴 대신 그냥 종료 / 내려받기 중 [종료] 하면 curl 자식·.part 가 남을 수 있음 / Windows 트레이 창이 NOACTIVATE·TRANSPARENT 스타일이라 메뉴 바깥 클릭으로 안 닫힐 수 있고, WM_NULL·TaskbarCreated 처리 없음 / macOS 메뉴 동작이 늦게 오면 다음 이벤트까지 밀릴 수 있음 / `count`·`record` 의 eprintln 은 앱에서 안 보임 / main.rs 머리 주석 "저장하지 않는다" 낡음.
     - 알려진 한계: 임시 서명이라 다시 빌드하면 손쉬운 사용 권한을 다시 켜야 할 수 있음.
     - 구현: `core/src/history.rs`(append/react/1000줄), `core/src/study.rs`(stats.tsv·score·notes·study.html), prefilter `is_jamo`/`has_composing`, `hint::changed`, 경고음 코드 삭제, 말풍선 첫 줄에 [오탐](Action::FalseAlarm). 하위 명령: `diff`, `history react`, `history-eval`, `score`, `notes`, `study`, `watch --stdin --history`.
     - 주의: 공유 JUnit 경로(`$TMPDIR/harness-junit.xml`)를 다른 세션이 덮어씀 → 이 작업은 세션 스크래치패드의 `spell-junit.xml` 사용.
   - 사용자 실행 위치: Terminal.app 에서 `core/target/release/spell-core` (그래서 Orca 칸은 판정 대상이 맞음).
   - 정확도 질문(놓침 vs 오탐 중 무엇이 많은지) 답 대기. 기록 기능이 생기면 그 데이터로 판단.
7. 그 다음: 서드파티 고지문 동봉, 서명·공증, 로그인 시 자동 실행

## 미검증
- Windows UI Automation 으로 Slack·Chrome 글 읽기 (코드는 Windows 타깃 컴파일 검사만 통과)
- VMware Fusion(Apple Silicon)의 Windows 는 ARM 판이라 x64 실행 파일은 에뮬레이션으로 돈다 — 속도 수치가 실제 x64 PC 와 다를 수 있음
- 실제 사내 대화 기준 오탐률 (시험 세트는 에이전트 작성)
- 감시 앱 실사용: 입력 중 멈춤 오탐, 가만히 있을 때 CPU 사용률, 창 흔들기가 Slack·Chrome 에서 먹는지, Windows 경고음·창 흔들기
