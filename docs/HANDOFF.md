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

## 다음 행동
0. (2026-12-04 진행 중) Windows 시험 묶음 `dist/windows-x64/`(gitignore, zip 350MB)를 맥 임시 웹 서버(172.16.180.1·172.16.213.1:8765, 스크래치 폴더에서 실행)로 VM 에 전달. 사용자가 VM 에서 check_judge.cmd(T-08)·probe.cmd(T-07) 실행 후 결과를 알려 주면 `spikes/UIA_RESULT.md` 에 기록하고 서버를 끈다. VM(Windows 11 ARM, 암호화)은 vmrun 불가·Orca 화면 조작 시 키 입력이 안 들어가 사용자가 직접 조작.
1. T-06: 사용자가 맥에서 `core/target/release/spell-core probe` 로 Slack·Chrome 읽기 확인
2. T-07·T-08: Windows 실행 파일 빌드 방법 결정(맥에서 cargo-xwin 교차 빌드 / VM 안에서 Rust 빌드 / GitHub Actions) 후 VM 시험, `spikes/UIA_RESULT.md` 기록
3. 다음 작업: 감시 루프·알림(경고음·창 흔들기)·처음 실행 시 모델 내려받기·권한 안내·배포·서명

## 미검증
- Windows UI Automation 으로 Slack·Chrome 글 읽기 (코드는 Windows 타깃 컴파일 검사만 통과)
- VMware Fusion(Apple Silicon)의 Windows 는 ARM 판이라 x64 실행 파일은 에뮬레이션으로 돈다 — 속도 수치가 실제 x64 PC 와 다를 수 있음
- 실제 사내 대화 기준 오탐률 (시험 세트는 에이전트 작성)
