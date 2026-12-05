# Task: Rust 판정 엔진과 macOS·Windows 글자 읽기 (2단계-1, 실행 파일)
- 상태: 확정
- 확정: boo 2026-12-04
- 관련: bench/RESULT_v3.md(확정: et5 그리디 OR Kiwi, 전체 탐지율 기준 78%로 완화), docs/CANDIDATES.md, spikes/AX_RESULT.md, docs/HANDOFF.md
- 배경: 2026-12-04 사용자 결정 — 선택지 A 로 앱 제작. macOS·Windows(Windows 는 VMware Fusion VM 에서 사용자가 시험), 배포 대상은 불특정 다수일 수 있음.
- 배포 형태(2026-12-04 사용자 선택): 화면 있는 앱이 아니라 macOS·Windows 실행 파일 하나씩. 실행하면 처음에 모델을 내려받고(macOS 는 손쉬운 사용 권한 안내), 뒤에서 감시하며 경고음·창 흔들기로 알린다.
- 범위: 이 작업은 위험이 큰 엔진 이식·글자 읽기·라이선스만 먼저 확인한다. 감시 루프·알림·모델 내려받기·배포는 다음 작업에서 한다.

## 완료 조건
- [ ] **T-01** `docs/LICENSES.md` 에 배포에 들어가는 구성요소(et5 ONNX 변환본·원본 j5ng 모델·바탕 ETRI ET5·학습 데이터 모두의 말뭉치 조건, Kiwi 엔진·Kiwi 모델, ONNX Runtime, tokenizers)의 라이선스·재배포 조건·원문 링크가 있고, 불특정 다수 배포가 가능한지 항목마다 가능/불가/확인 못 함으로 적혀 있다 [수동]
- [ ] **T-02** Rust 판정 엔진(`ort` 로 et5 ONNX 그리디, Kiwi C API `typos=basic`, 같은 거르기 규칙)이 `bench/fixtures_v2.tsv` 100문장에서 Python `et5 OR Kiwi` 판정(`bench/RESULT_v3.md` 문장별 표)과 모두 같은 결과를 낸다
- [ ] **T-03** Rust 판정 엔진의 문장 1개 판정 p95 가 이 맥 CPU 기준 400ms 이하이고, 두 모델을 올린 상주 메모리가 1.5GB 이하다
- [ ] **T-04** Rust 거르기 함수가 Python `prefilter` 와 같은 규칙으로 동작한다: URL·이모지·백틱 코드·`@` 멘션과 뒤 영문 단어를 지우고 `\xa0` 를 공백으로 바꾼다(Python 테스트의 6개 예와 같은 결과)
- [ ] **T-05** Rust 입력 칸 판정 규칙: 역할 또는 서브롤이 `AXSecureTextField`(macOS)이거나 비밀번호 칸 표시(Windows UI Automation `IsPassword`)이면 읽지 않는다
- [ ] **T-06** macOS 에서 Rust 확인 프로그램으로 Slack·Chrome 입력 칸의 한글이 원문 그대로 읽힌다(1단계 Python 확인과 같은 결과) [수동]
- [ ] **T-07** Windows(VMware Fusion VM)에서 Rust 확인 프로그램으로 Slack·Chrome 입력 칸의 한글이 원문 그대로 읽히고, 비밀번호 칸은 읽지 않으며, 결과가 `spikes/UIA_RESULT.md` 에 기록되어 있다 [수동]
- [ ] **T-09** Windows(VM)에서 Rust 판정 엔진의 `bench/fixtures_v2.tsv` 100문장 탐지율·오탐률이 macOS 와 같고, p95·메모리와 macOS 와 판정이 다른 문장(CPU 구조 ARM·x64 차이로 경계 문장 판정은 다를 수 있음)이 `spikes/UIA_RESULT.md` 에 기록되어 있다 [수동]

## 단계
1. 라이선스 확인 — T-01 (불가 항목이 나오면 멈추고 상의)
2. Rust 판정 엔진 — T-02, T-03, T-04
3. 글자 읽기 — T-05, T-06, T-07
4. Windows 판정 — T-09 (2026-12-04 사용자 결정: T-08 'macOS 와 같은 결과' 를 x64·ARM INT8 계산 차이 때문에 완화. fp32 모델·Windows ARM 전용 빌드는 추후 검토)
