# 실시간 맞춤법 경고 도구 구현 계획

> **에이전트 작업자용:** 이 계획은 `superpowers:executing-plans` 또는 `harness-core:spec-driven-tests` 루프로 작업 단위별로 실행한다. 각 단계는 체크박스(`- [ ]`)로 추적한다.

**목표:** 맥에서 입력 중인 글의 맞춤법이 틀리면 1초 안에 경고음과 창 흔들기로 알리는 로컬 상시 실행 메뉴바 앱.

**구조:** 접근성 API로 입력 중인 칸의 값을 읽는다. 입력이 0.5초 멈추면 바뀐 완성 문장만 뽑아 로컬 엔진(hunspell-ko, et5 ONNX)으로 판정하고, 오류면 한 번만 알린다. 엔진 조합과 앱 언어는 1단계 벤치마크 결과로 정한다.

**기술 스택:**
- 1단계(검증, 버리는 코드): Python 3.12(uv, `.python-version`), pyobjc 13.1(ApplicationServices·Cocoa), onnxruntime 1.32, tokenizers 0.23, hunspell CLI(`hunspell -a` 파이프. 파이썬 바인딩 `hunspell` 은 빌드 실패), 사전 spellcheck-ko 0.7.94 를 `~/.cache/spell-alarm/dict/` 에 둠(시스템 맞춤법 검사에 영향 안 주려고 `~/Library/Spelling` 대신).
- 2단계(앱): **Swift 또는 Rust.** T3 관문에서 정한다. 라이브러리 이름도 T4에서 확인하기 전까지 후보로 본다.

**근거 문서:** `docs/RESEARCH.md` (원본 `/Users/boo/Documents/spell-alarm/RESEARCH.md` 에서 복사)

## 전체 제약

- 반응속도: 입력이 멈춘 뒤 1초 안. 디바운스 0.5초, 접근성 읽기와 알림 0.1초를 빼면 **엔진 판정 p95 ≤ 400ms**.
- 개인정보: 판정은 로컬에서만 한다. **감시 중 읽은 글은 로그·파일·외부 어디에도 남기지 않는다.** 로그에는 앱 이름, 지연 시간, 오류 개수만 남긴다. 시험 세트 문장은 출력해도 된다.
- 비밀번호 칸(`AXSecureTextField`)은 읽지 않는다.
- macOS 내장 `NSSpellChecker` 는 쓰지 않는다(조사에서 4문장 모두 못 잡음).
- 외부 웹 맞춤법 서비스(부산대 맞춤법 검사기 계열)는 쓰지 않는다.
- 모델 파일(약 740MB)은 레포에 넣지 않는다.

## 기본값으로 정한 결정 (맨 끝 표에서 변경 가능)

| 질문 | 기본값 |
|---|---|
| 감시 범위 | 지정 앱만: Slack, Chrome, Safari, 메모 |
| 알림 방식 | 경고음 + 앞 창 흔들기 |
| 교정문 표시 | 알림만 |
| 외부 API | 로컬만. Jev는 벤치마크 비교 대상으로만 둔다(선택) |
| 앱 언어 | T3 결과로 정한다(관문 표 참고) |

## 리뷰 집중 항목

| # | 입력·상황 | 기대 동작 | 고정하는 곳 |
|---|---|---|---|
| 1 | 한글 입력기 조합 중(마지막 글자 "했ㅅ", 마지막 단어 미완성) | 경고하지 않는다. 공백·문장부호·줄바꿈으로 끝난 단어·문장만 판정 | T5 `ignores_composing_tail` |
| 2 | 같은 오류가 디바운스마다 다시 걸림 | 글이 바뀌기 전까지 같은 오류는 한 번만 알린다 | T7 `alerts_once_per_error` |
| 3 | et5가 맞는 반말을 존댓말로 바꾸고 문장부호를 없앰 | 말투·문장부호만 다르면 오류가 아니다 | T6 `ignores_speech_level_and_punct` |
| 4 | 영어, @멘션, URL, 이모지, `코드`, 사람 이름 | 판정에서 뺀다 | T5 `strips_non_korean_tokens` |
| 5 | 긴 붙여넣기, 문장 중간 수정 | 바뀐 문장만 판정한다 | T5 `only_changed_sentences` |

---

## 1단계: 검증 (Python, 지금 바로 진행)

### T0: 실행 환경 확인

**파일:** 만들기 `pyproject.toml`, `spikes/env_check.py`

- [ ] `uv init --python 3.12` 로 프로젝트를 만든다.
- [ ] 후보 의존성을 추가한다: `pyobjc-framework-ApplicationServices`, `pyobjc-framework-Cocoa`, `onnxruntime`, `huggingface_hub`. 토크나이저는 et5 저장소 파일 구성을 보고 `tokenizers` 또는 `sentencepiece` 중에서 고른다.
- [ ] hunspell 연결 방식을 정한다. `brew install hunspell` 하고 사전(spellcheck-ko/hunspell-dict-ko 릴리스)을 `~/Library/Spelling/ko.dic|aff` 에 둔다. 파이썬 바인딩이 3.12에서 설치되면 그것을 쓰고, 안 되면 `hunspell -d ko -a` 파이프 방식으로 간다.
- [ ] `uv run spikes/env_check.py` 를 실행한다. AX 함수, onnxruntime 세션, hunspell 단어 1개 판정을 import·호출해 모두 `OK` 를 출력해야 한다.
- [ ] 확정된 패키지 이름과 hunspell 방식을 이 문서의 "기술 스택" 줄에 고쳐 적는다.

### T1: 접근성 읽기 확인 (가장 먼저. 실패하면 나머지는 의미가 없다)

**파일:** 만들기 `spikes/ax_probe.py`

**만드는 것:** `read_focused_text() -> tuple[str, str, str] | None` 은 (앱 bundle id, 역할, 값)을 돌려준다. 비밀번호 칸이거나 읽지 못하면 `None` 이다. 2단계에서 고른 언어로 옮긴다.

- [ ] 구현: 맨 앞 앱은 창 순서(`CGWindowListCopyWindowInfo`)로 찾고, 그 앱 요소의 `AXFocusedUIElement` 에서 `AXRole`·`AXSubrole`·`AXValue` 를 읽는다. 역할 또는 서브롤이 `AXSecureTextField` 면 `None` 을 돌려준다. (`NSWorkspace.frontmostApplication` 은 처음 값에 멈추고, 시스템 전체 `AXFocusedApplication` 은 -25204 로 실패했다 — `spikes/AX_RESULT.md`)
- [ ] Electron 앱은 앱 요소에 `AXManualAccessibility=True` 를, Chrome은 `AXEnhancedUserInterface=True` 를 설정하는 함수를 둔다.
- [ ] `uv run spikes/ax_probe.py` 를 실행한다. 1초마다 앱 이름, 역할, 값 길이, 값 앞 20자를 출력한다. 앞 20자 출력은 **확인 스크립트에만** 허용한다.
- [ ] [수동] 결과를 `spikes/AX_RESULT.md` 표에 적는다.
  - 대상: Slack 메시지 칸, Chrome `textarea`, Chrome 일반 편집기(예: GitHub 댓글), Safari, 메모, 비밀번호 칸.
  - 이모지, 멘션, 줄바꿈이 섞여도 원문 그대로 읽히는지 본다.
  - Chrome 창 애니메이션이 느려지는지 본다.

**통과 기준:** Slack과 Chrome `textarea` 에서 값이 원문 그대로 읽힌다. 실패하면 여기서 멈추고 OCR 보조안을 다시 정한다.

### T2: 시험 세트

**파일:** 만들기 `bench/fixtures.tsv` (열: `text`, `label`(`wrong`/`ok`), `note`)

- [ ] `wrong` 15문장: 조사 문서의 4문장(맞춤뻡이 틀렸습니다 / 어의없네 진짜 / 할수있다 / 됬다고 했잖아)에 되/돼, 안/않, 띄어쓰기, 문맥 오류를 섞는다.
- [ ] `ok` 15문장: 맞는 반말, 구어체("ㅋㅋ 그니까"), 문장부호 없는 문장, 영어·@멘션·URL·이모지가 섞인 문장.
- [ ] 판단이 갈리는 문장은 `note` 에 이유를 적는다.

### T3: 엔진 벤치마크와 앱 언어 결정

**파일:** 만들기 `bench/engines.py`, `bench/run.py`, 테스트 `tests/test_bench.py`

**만드는 것:** 엔진마다 `check(text: str) -> bool` (True = 오류 있음). et5는 `correct(text: str) -> str` 도 만든다.
- `hunspell_check`: 한글 단어 중 사전에 없는 단어가 있으면 True.
- `et5_check`: `normalize(text) != normalize(correct(text))` 면 True. `normalize` 는 문장부호·공백 정리만 하는 최소판을 먼저 쓴다(T6에서 다듬는다).
- `llm_check` (선택): `llama-server` `/completion` 에 예/아니오를 묻고, `n_probs` 에서 '예' 확률이 0.5 이상이면 True. 모델은 Qwen·Gemma 4B~8B 중 하나.
- `jev_check` (선택): 작업 전에 `typesafe:typesafe-ai` 스킬로 최신 문서를 읽는다. API 세부를 기억으로 적지 않는다.

- [ ] 실패 테스트를 먼저 쓴다.
  - `test_hunspell_flags_known_typo`: `hunspell_check("맞춤뻡이 틀렸습니다") is True`
  - `test_hunspell_passes_plain`: `hunspell_check("오늘 회의는 세 시야") is False`
- [ ] `uv run pytest tests/test_bench.py -v` 로 FAIL 을 확인하고, 구현한 뒤 PASS 를 확인한다.
- [ ] et5 모델(`hueyjeong/et5-typos-corrector-onnx-q8`)을 `~/.cache` 로 받는다.
- [ ] `uv run bench/run.py` 를 실행한다. 엔진별 탐지율(wrong 중 True), 오탐률(ok 중 True), 첫 로드 시간, 워밍 후 p50·p95, 상주 메모리를 표로 출력하고 `bench/RESULT.md` 에 저장한다.
- [ ] 조합도 잰다: hunspell 단독, et5 단독, hunspell OR et5, (선택) et5 → LLM 거르기.

**관문 1: 엔진 조합**

| 지표 | 기준 |
|---|---|
| 탐지율 | ≥ 80% (wrong 15개 중 12개 이상) |
| 오탐률 | ≤ 7% (ok 15개 중 1개 이하) |
| 판정 p95 (워밍 후, 문장 1개) | ≤ 400ms |
| 상주 메모리 | ≤ 1.5GB |

기준을 넘는 조합 중 가장 단순한 것을 고른다. 하나도 못 넘으면 2단계로 가지 않고 결과표를 들고 다시 상의한다.

**관문 2: 앱 언어**

| 고른 조합 | 언어 | 이유 |
|---|---|---|
| hunspell만 | **Swift** | 엔진이 가벼워 남는 일이 대부분 macOS 화면·권한 작업이다. 접근성, 창 흔들기, 메뉴바를 기본 기능으로 쓸 수 있다. |
| et5 포함 | **Rust** | 가장 큰 위험인 et5 실행을 `ort`(ONNX Runtime)와 `tokenizers`(Rust로 만든 원본 라이브러리)로 처리할 수 있다. 접근성 쪽은 함수 몇 개라 C API를 직접 불러도 감당할 수 있다. |

사용자가 특정 언어를 더 편하게 쓰면 위 표보다 그 선호를 앞에 둔다.

- [ ] [수동] 고른 조합, 언어, 이유를 `bench/RESULT.md` 맨 위에 적는다.

---

## 2단계: 메뉴바 앱 (관문 통과 뒤, Swift 또는 Rust)

시그니처는 Python 표기로 적었고, 고른 언어의 관례대로 옮긴다. 테스트 이름과 단언은 그대로 유지한다. 테스트는 Swift면 `swift test`, Rust면 `cargo test` 로 돌린다.

### T4: 앱 골격과 엔진 실행 시험 (2단계의 위험 먼저)

**파일:** 앱 프로젝트 생성(Swift: Xcode 메뉴바 앱 / Rust: cargo 프로젝트와 앱 번들 도구)

- [ ] 사용할 라이브러리의 현재 버전과 macOS 지원 여부를 확인하고, 확정한 이름을 "기술 스택" 줄에 적는다.
  - Swift: ONNX Runtime 패키지, 토크나이저, hunspell C 연결.
  - Rust: `ort`, `tokenizers`, hunspell 바인딩 또는 호환 구현체, 접근성 API용 objc2 계열, `tray-icon`, `cargo-bundle`.
- [ ] T1의 `read_focused_text` 를 옮긴다. [수동] Slack과 Chrome에서 Python판과 같은 값이 나오는지 확인한다.
- [ ] 고른 엔진을 옮긴다. et5가 포함되면 토크나이즈, 인코더, 그리디 디코딩 반복까지 옮긴다.
- [ ] `fixtures_match_python` 테스트: `bench/fixtures.tsv` 30문장의 판정 결과가 T3 Python판과 모두 같다.
- [ ] 판정 p95 ≤ 400ms 를 다시 잰다. 넘거나 옮기기가 막히면 여기서 멈추고 상의한다.

### T5: 바뀐 완성 문장 추출

**만드는 것:** `changed_sentences(prev: str, curr: str) -> list[str]`, `strip_non_korean(sentence: str) -> str`

- [ ] `only_changed_sentences`: prev가 "가. 나." 이고 curr가 "가. 나. 다." 이면 결과는 `["다."]` 다.
- [ ] `ignores_composing_tail`: curr가 "됬다고 했ㅅ" 처럼 공백·문장부호로 끝나지 않으면 마지막 단어를 판정에서 뺀다. 문장 끝은 `.?!` 와 줄바꿈으로만 판단한다.
- [ ] `mid_edit`: 가운데 문장만 고치면 그 문장 하나만 돌려준다.
- [ ] `strips_non_korean_tokens`: `strip_non_korean("@boo 이거 https://x.io 봐줘 🙏 `foo()`")` 결과에 @멘션, URL, 이모지, 백틱 구간, 영어 단어가 남지 않는다.

### T6: 교정문 비교 정규화 (et5를 쓸 때만)

**만드는 것:** `normalize(text: str) -> str`, `is_real_diff(original: str, corrected: str) -> bool`

- [ ] `ignores_speech_level_and_punct`: `is_real_diff("밥 먹었어?", "밥 먹었어요")` 는 False 다. 문장부호 차이와 `요`·`습니다` 계열 어미 차이를 무시한다.
- [ ] `detects_spelling`: `is_real_diff("됬다고 했잖아", "됐다고 했잖아")` 는 True 다.
- [ ] 무시할 말투 목록은 T3에서 et5가 실제로 바꾼 예를 보고 정한다. 규칙을 하나 늘릴 때마다 fixtures의 ok 문장으로 고정한다.

### T7: 판정 파이프라인과 중복 억제

**만드는 것:** `Judge(engines)`. `errors(sentences: list[str]) -> list[str]` 는 오류 문장을 돌려주되, 이미 알린 문장은 뺀다.

- [ ] `alerts_once_per_error`: 같은 문장으로 두 번 호출하면 두 번째 결과는 `[]` 다.
- [ ] `realerts_after_change`: 고쳤다가 다시 틀리게 쓰면 다시 돌려준다.
- [ ] 엔진 순서는 T3에서 고른 조합을 따른다. 가짜 엔진을 넣어 단위 테스트한다.

### T8: 알림, 감시 루프, 메뉴바

**만드는 것:**
- `beep()`: 시스템 경고음 하나를 낸다.
- `shake_front_window()`: 앞 창의 AX `AXPosition` 을 좌우로 몇 번 옮긴 뒤 원래 위치로 돌려놓는다.
- `run(apps: set[str], debounce: float = 0.5)`: 0.1초 간격으로 `read_focused_text()` 를 부른다. 값이 0.5초 동안 그대로면 T5 → T7 → 알림 순으로 처리한다.
- 메뉴바 아이콘: 켜기/끄기, 종료.

- [ ] 엔진은 앱을 시작할 때 한 번만 로드한다.
- [ ] `log_has_no_text`: 로그 함수에 감시 중 읽은 글이 들어가지 않는다.
- [ ] [수동] 앱 번들을 만들고, 손쉬운 사용 권한을 **이 앱**에 준 뒤 실행되는지 확인한다.
- [ ] [수동] Slack과 Chrome에서 "됬다고 했잖아 " 를 입력하면 1초 안에 경고음과 창 흔들기가 한 번 나온다.
- [ ] [수동] 맞는 반말 5문장을 입력하면 알림이 없다.
- [ ] [수동] 비밀번호 칸에 입력하면 알림도 로그도 없다.
- [ ] [수동] 빌드 방법, 권한 주는 방법, 모델 받는 위치를 `README.md` 에 적는다.

빼놓은 것: 로그인 시 자동 실행, 코드 서명·공증, 모델 자동 다운로드. 매일 쓰게 되면 그때 추가한다.

---

## 바꿀 수 있는 결정

| 질문 | 기본값 | 대안 | 차이 |
|---|---|---|---|
| 감시 범위 | 지정 앱 4개 | 전체 앱 | 전체로 넓히면 VS Code·터미널의 코드와 영어 때문에 오탐이 늘고, Electron 앱마다 접근성 켜기 요청이 필요하다. |
| 알림 | 경고음 + 창 흔들기 | 화면 번쩍임 추가 | 전체 화면 오버레이 창이 필요하다. 화면 공유 중이면 상대에게도 보인다. |
| 교정문 | 알림만 | 고친 문장 표시 | 알림 창 UI가 필요하다. hunspell 단독이면 고친 문장이 없다(et5만 만든다). |
| 외부 API | 로컬만 | Jev 보조 | 하루 약 $0.18이 들고 사내 대화가 밖으로 나간다. 교정문은 만들 수 없다. 로컬 오탐률이 7%를 넘을 때만 다시 본다. |
| 앱 언어 | T3 결과로 결정 | 지금 고정 | 지금 고정하면 엔진 조합과 맞지 않는 언어를 고를 수 있다. 예: Swift를 골랐는데 et5가 필요해지면 그 이식이 가장 큰 작업이 된다. |
