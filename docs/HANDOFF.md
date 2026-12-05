# 인계 (2026-12-04)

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
- `spell-core`(배포 이름 `spell-alarm`)를 인자 없이 실행하면 모델 확인·내려받기 → (macOS) 손쉬운 사용 권한 안내 → 200ms 마다 입력 칸을 읽어 800ms 동안 그대로면 새 문장만 판정 → 오류면 경고음 + 말풍선(2단계-3에서 창 흔들기 대체).
- 모델: `core/models.tsv` — et5 세 파일은 HF `hueyjeong/et5-typos-corrector-onnx-q8` 리비전 7f6bbb3 고정, Kiwi 는 GitHub 릴리스 `kiwi_model_v0.25.0_base.tgz`(kiwipiepy_model 0.25.1 과 100문장 Kiwi 판정 같음). 저장 위치: macOS `~/Library/Application Support/spell-alarm/models`, Windows `%LOCALAPPDATA%\spell-alarm\models`. 받기는 OS 의 curl·tar 를 쓴다.
- 배포 묶음: `sh scripts/package.sh` → `dist/` (모델 없음, 서명·공증 안 함 — macOS 는 임시 서명만)
  - `spell-alarm-macos-arm64.zip` 15.7 MB (spell-alarm, libkiwi.0.dylib, README.txt)
  - `spell-alarm-windows-x64.zip` 20.6 MB (spell-alarm.exe, kiwi.dll, DirectML.dll, README.txt)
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
   - 카카오톡(T-06)은 아직 조사 전: 입력 칸이 접근성으로 AXValue 를 내주는지부터 본다(글 없이 역할·속성 이름만).
6. 그 다음: 서드파티 고지문 동봉, 서명·공증, 로그인 시 자동 실행, (선택) .app 묶음으로 권한 목록에 spell-alarm 이름 표시

## 미검증
- Windows UI Automation 으로 Slack·Chrome 글 읽기 (코드는 Windows 타깃 컴파일 검사만 통과)
- VMware Fusion(Apple Silicon)의 Windows 는 ARM 판이라 x64 실행 파일은 에뮬레이션으로 돈다 — 속도 수치가 실제 x64 PC 와 다를 수 있음
- 실제 사내 대화 기준 오탐률 (시험 세트는 에이전트 작성)
- 감시 앱 실사용: 입력 중 멈춤 오탐, 가만히 있을 때 CPU 사용률, 창 흔들기가 Slack·Chrome 에서 먹는지, Windows 경고음·창 흔들기
