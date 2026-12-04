# 문맥 오류용 로컬 맞춤법 판정 후보 조사 (2026-12-04, 읽기 전용)

조사 범위: Hugging Face 모델 API·카드 README, GitHub 저장소·릴리스, PyPI·crates.io 메타데이터. 모델 가중치는 내려받지 않았고 레포 파일은 고치지 않았다. **실측은 하나도 없다.** 속도·메모리 칸에 "(추정)"이 붙은 값은 레포의 et5 실측(INT8 ONNX, 그리디, CPU p95 44ms, 약 555MB)과 비교한 어림값이다.

관문(.harness/tasks/spell-alarm-ai-eval.md): 문맥 오류 ≥60%, 전체 ≥80%, 오탐 ≤6%, CPU p95 ≤400ms, 메모리 ≤1.5GB. 현재 최고는 et5(문맥 57% = 28개 중 16개, 1개 부족).

## 1. 후보표

확인 수준 열은 그 행의 대표값이다. 칸마다 추정이면 "(추정)"을 붙였다.

| # | 이름 | 방식 | 링크 | 라이선스 | 크기 | 예상 CPU 속도 (문장 1개) | 문맥 오류에 강한지 근거 | macOS·Windows 실행 경로 | 확인 수준 |
|---|---|---|---|---|---|---|---|---|---|
| 1 | **Kiwi 오타 교정** (kiwipiepy 0.25.1 / Kiwi C++ v0.25.0) | 형태소 분석기가 쓰는 오타 후보표(TypoDefinition)와 문맥 n-gram 언어 모델(CoNg)로 더 자연스러운 표기를 고른다. 바뀐 형태소의 `Token.typo_cost > 0` 이면 오류로 본다 | https://github.com/bab2min/kiwipiepy , https://github.com/bab2min/Kiwi | Apache-2.0 (GitHub 두 저장소). PyPI 메타데이터에는 라이선스 칸이 비어 있음 | 모델 `kiwi_model_v0.25.0_base.tgz` 87MB, 휠 4~16MB | x86 문서값: 오타 교정 켠 상태 약 1.7~2.9ms/줄, 로딩 9.4s, 메모리 694MB (Kiwi README의 옛 base 모델·avx2 평가 출력). Apple Silicon: README가 "CoNg 최적화 커널은 x86-64만, Arm64는 느리거나 오류 가능"이라고 적음 → 이 Mac 속도는 확인 못 함 | 기본 오타 후보표(`default_typo_transformer.py`, `TypoDefinition(orig=바른 표기, error=오타)` — `_wrap.py` 문서 확인)를 틀린 표기→바른 표기로 읽으면 `않→안`(반대 방향 `안았어→않았어` 는 없음), `되↔돼`(ㅚ/ㅙ/ㅞ 양방향), `맞추↔맞히`·`맞춰↔맞혀`, `던↔든`, `ㅐ↔ㅔ`(매고/메고·결제/결재), `ㅖ→ㅐ`(계발→개발), `때↔데`, `빛↔빚` 이 들어 있다. 사전에 있는 단어끼리의 혼동을 언어 모델 점수로 고르므로 문맥 오류에 직접 맞는 구조다. 시험 세트에서 et5가 놓친 12개 중 맞춰·메고·춥든지·계발 4개가 후보표 범위에 든다(눈으로 맞춘 추정) | Python 휠: macOS x86_64·arm64, Windows amd64 (PyPI 확인). C API 바이너리: `kiwi_mac_arm64`, `kiwi_mac_x86_64`, `kiwi_win_x64` (GitHub 릴리스 확인). Rust: `kiwi-rs` 크레이트(LGPL-2.1)가 `tokenize_with_typo`·`KiwiTypo` 를 노출한다고 README에 적힘. Swift `Kiwi.xcframework` 도 있음 | 문서 확인 (판정 규칙·탐지 수·Apple Silicon 속도는 추정) |
| 2 | **et5 빔 탐색** (`hueyjeong/et5-typos-corrector-onnx-q8`, 원본 `j5ng/et5-typos-corrector`) | 지금 쓰는 교정 모델을 원본 카드대로 빔 5로 돌린다. 이미 받아 둔 `decoder_with_past_model_quantized.onnx`(198MB)로 키·값 캐시를 쓰면 토큰마다 전체 재계산이 사라진다 | https://huggingface.co/hueyjeong/et5-typos-corrector-onnx-q8 , https://huggingface.co/j5ng/et5-typos-corrector | 원본 j5ng: apache-2.0. ONNX 변환본: 카드에 라이선스 없음 → 확인 못 함. ETRI et5 원 모델 약관·모두의 말뭉치 학습 데이터 조건: 확인 못 함(배포 전 확인 필요) | INT8 ONNX 인코더 149MB + 디코더 199~213MB | 150~300ms (추정, 캐시 없는 지금 구현에 빔 5). 캐시 디코더를 쓰면 60~150ms (추정) | 카드: "모두의 말뭉치 맞춤법 교정 데이터" 318,882쌍으로 학습한 구어체 전용 교정기. 이미 실측에서 문맥 57%·오탐 2%로 가장 근접했고, 그리디는 첫 토큰 하나만 틀려도 원문을 그대로 베끼는 경향이 있어 빔에서 오를 여지가 있다(추정) | onnxruntime: 레포가 macOS에서 이미 사용 중. Windows·Rust(`ort` 크레이트)는 이번에 문서 재확인 안 함 | 문서 확인 (속도·향상폭은 추정) |
| 3 | **KoBART GEC: `Soyoung97/gec_kr`** | KoBART 문법 오류 교정(seq2seq). 고친 결과가 원문과 다르면 오류 | https://huggingface.co/Soyoung97/gec_kr , https://github.com/soyoung97/Standard_Korean_GEC | 가중치: 카드에 라이선스 없음 → 확인 못 함. 코드: "modified MIT"(GitHub README). 바탕 KoBART: mit(HF 카드) | fp32 495.6MB (INT8 변환 시 약 130MB, 추정) | 그리디 20~50ms, 카드 예시대로 빔 4면 80~200ms (추정) | ACL 2023 논문 저장소의 공식 모델. et5와 다른 GEC 데이터로 학습(데이터 구성은 이번에 확인 못 함)해 et5가 놓친 유형을 보완할 가능성(추정). 카드 예시는 띄어쓰기 교정(`한국어는어렵다.`→`한국어는 어렵다.`) | ONNX 변환본 없음. `optimum` 으로 직접 변환해 onnxruntime 으로 돌림(변환 가능 여부 확인 못 함) | 문서 확인 (라이선스·데이터·속도는 확인 못 함/추정) |
| 4 | KoBART GEC: `theSOL1/kogrammar-base` / `-distil` / `-tiny-distil` | KoBART 교정. distil 은 디코더 6층→3층 | https://huggingface.co/theSOL1/kogrammar-distil , https://github.com/SOL1archive/KoGrammar | mit (HF 카드·GitHub) | base 495.6MB, distil 382.2MB, tiny 306.6MB (fp32) | distil 그리디 15~40ms (추정) | 카드: "국립국어원 맞춤법 교정 말뭉치"로 학습(전체의 45~67.5%). et5와 같은 계열 데이터라 et5와 놓치는 유형이 겹칠 수 있음(추정). 카드 지표는 BLEU-2 77.8%·ROUGE-2 55.0%뿐, 탐지율 없음 | 3번과 같음 | 문서 확인 |
| 5 | 소형 LLM 점수 비교 (`naver-hyperclovax/HyperCLOVAX-SEED-Text-Instruct-0.5B` 등) | "예/아니요" 질문 대신, 혼동 쌍(되/돼 등)의 두 표기 문장을 각각 언어 모델 우도로 점수 매겨 원문이 확실히 낮으면 오류 | https://huggingface.co/naver-hyperclovax/HyperCLOVAX-SEED-Text-Instruct-0.5B | other(`hyperclovax-seed`, 내용 미확인) | bf16 1,133MB (Q4 약 400MB, 추정) | 후보 2개 × 20토큰 프리필 50~200ms (추정) | 4B·9B 질문 방식은 문맥 29~39%로 실패했다. 점수 비교는 다른 방식이라 그 결과로 판단할 수 없음. 혼동 쌍 목록이 필요(1번 Kiwi 후보표 재사용 가능) | llama.cpp(레포가 macOS에서 사용 중). llama-server 가 프롬프트 토큰 로그확률을 주는지 확인 못 함 | 추정 |
| 6 | 소형 LLM 질문 방식 (`kakaocorp/kanana-1.5-2.1b-instruct-2505`, `LGAI-EXAONE/EXAONE-4.0-1.2B`) | 지금 run_v2 의 '예' 확률 방식 | https://huggingface.co/kakaocorp/kanana-1.5-2.1b-instruct-2505 , https://huggingface.co/LGAI-EXAONE/EXAONE-4.0-1.2B | kanana: apache-2.0 / EXAONE: other(`exaone`) | 4,634MB / 2,559MB (bf16) | 400ms 이상 (추정, 4B Q4가 CPU 1초) | 근거 약함: 4B·9B 가 et5보다 낮았다 | llama.cpp | 추정 (권하지 않음) |
| 7 | `sionic-ai/nllb-200-ko-gec-600M` | NLLB 번역 모델을 한→한 교정으로 미세조정 | https://huggingface.co/sionic-ai/nllb-200-ko-gec-600M | 카드 없음(README 404) → 확인 못 함. 바탕 NLLB 는 cc-by-nc-4.0(비상업) | 2,460MB (fp32) | 400ms 근처 이상 (추정) | 카드가 없어 학습 데이터·성능 근거 없음 | 3번과 같음 | 확인 못 함 (제외 권장) |

### 제외한 것 (근거)

| 이름 | 제외 이유 | 확인 수준 |
|---|---|---|
| 바른(Bareun) 맞춤법 검사 | bareunpy README: "맞춤법 검사는 `api.bareun.ai` 호스팅 API에서만 사용 가능, 로컬 서버에서는 지원되지 않습니다" → 사내 대화 외부 전송 금지 조건 위반 | 문서 확인 |
| `JihoonLee98/Korean_grammer_correction` | 가중치 약 15GB(LLM급), 라이선스 카드 없음 | 문서 확인 |
| `hsyooooo/kobart_spellcheck`, `QThuan/kobart-gec-v2-Phase_3_Full`, `natashasms/ko-gec-model` | 카드가 자동 생성 문구뿐이라 학습 데이터·목적 불명. QThuan 만 mit | 문서 확인 |
| `skt/kogpt2-base-v2` (점수 비교용) | cc-by-nc-sa-4.0 (비상업) | 문서 확인 |
| `monologg/koelectra-small-v3-discriminator`, `klue/roberta-small` | 맞춤법 학습 모델이 아님. HF 카드 라이선스 없음 → 확인 못 함 | 확인 못 함 |
| py-hanspell·부산대 검사기 등 웹 검사기 | 외부 전송 | 추정(이번에 재확인 안 함) |

## 2. 상위 3개 추천

| 순위 | 후보 | 이유 | 가장 큰 위험 |
|---|---|---|---|
| 1 | **Kiwi 오타 교정** (단독, 그리고 `et5 OR Kiwi`) | 신경망이 아니라 수 ms 수준이라 속도 관문에 여유가 크다. 후보표가 바로 문맥 오류(안/않, 되/돼, 맞추/맞히, 던/든, ㅐ/ㅔ) 목록이고, et5가 놓친 것 중 4개가 범위에 든다(추정). 16+4=20/28(71%)이면 문맥 관문은 여유 있게 넘는다(추정, 오탐 없을 때). **하지만 전체 탐지율 ≥80% 는 최선이어도 경계선이다**: et5 는 wrong 50개 중 35개를 잡았고, 놓친 15개(문맥 12 + `결제 올렸어요`·`낳아질`·`숫가락`) 중 Kiwi 후보표에 걸릴 만한 것은 맞춰·메고·춥든지·계발·결제 5개뿐이라 모두 잡아도 40/50 = 정확히 80%다. 하나라도 놓치면 탈락이고, `결제` 를 잡는 `ㅐ↔ㅔ` 규칙은 ok 문장 `결재 올렸어요` 오탐과 같은 규칙이라 서로 맞물린다. 그래서 Kiwi 를 써도 `기준 완화` 논의가 여전히 필요할 수 있다. macOS·Windows 바이너리와 Rust 바인딩이 있어 Tauri 경로와 맞는다 | ① `ㅐ/ㅔ` 는 결재/결제처럼 둘 다 맞는 단어에도 걸려 ok 문장 `부장님께 결재 올렸어요` 가 오탐 날 수 있다. ② Apple Silicon에서 CoNg 가 느리거나 오류날 수 있다(README). ③ et5(약 555MB) + Kiwi(문서상 694MB) 합이 1.5GB 관문에 가깝다 |
| 2 | **et5 빔 탐색 (캐시 디코더)** | 새 모델·새 의존성 없이 이미 받은 파일로 잰다. 1개만 더 잡으면 문맥 60%. 인계 문서의 "사용자 결정 대기" 선택지와 같다 | 빔이 탐지율을 올린다는 근거는 없다(추정). 전체 탐지율 70%→80%는 빔만으로 어려울 수 있다 |
| 3 | **KoBART GEC (`gec_kr`, 대안 `kogrammar-distil`)** | et5와 다른 모델·데이터라 OR 조합 시 보완 가능성. 크기가 et5보다 작다 | gec_kr 가중치 라이선스 확인 못 함(배포 불가일 수 있음). ONNX 변환이 필요. 띄어쓰기·문장부호까지 고쳐 구어체 오탐이 늘 수 있다 |

## 3. bench/run_v2.py · bench/fixtures_v2.tsv 로 검증하는 방법

### 공통 준비 (세 후보 모두)

1. **결과 파일 보존**: `write_report()` 가 `bench/RESULT_v2.md` 를 통째로 다시 써서 맨 위 관문 판정 초안이 "(작성 전)"으로 지워진다. bench/run.py 의 `keep_gate_section()` 같은 보존 장치가 run_v2 에는 없다. 실행 전 `cp bench/RESULT_v2.md bench/RESULT_v2.bak.md` 하거나 `RESULT` 를 `RESULT_v3.md` 로 바꾼다.
2. **LLM 재측정 끄기**: `main()` 은 `LLM_MODELS` 를 매번 돌린다(4B·9B × GPU·CPU × 100문장, 수 분 이상). 새 엔진만 볼 때는 `LLM_MODELS = {}` 로 비운다.
3. **엔진 함수는 `prefilter` 를 거친다**: `et5_check` 처럼 `text = prefilter(text); if not text: return False`. T-05 와 같은 조건이어야 비교가 공정하다. tests/test_engines.py 에 `https://github.com 여기 들어가 봐`·`고마워 🙏` 가 오류가 아니라는 테스트를 먼저 추가한다(TDD).
4. **등록**: `main()` 에서 et5 와 같은 형태로 `results["kiwi"] = {"flags": f, "ms": {"CPU만": ms}, "rss": 0.0}`. `hunspell OR X` 조합은 자동으로 생기지만 **`et5 OR kiwi` 는 자동이 아니다** — `flags = [a or b ...]`, `ms = [a + b ...]` 로 직접 넣는다.
5. **메모리는 따로 잰다**: run_v2 는 LLM 이 아닌 엔진의 메모리를 재지 않는다("1단계 RESULT.md 참고"). bench/run.py 의 `probe()` (spawn 프로세스 + `ru_maxrss`) 를 쓰거나 `/usr/bin/time -l uv run python -c "from bench import engines; engines.kiwi_check('테스트')"` 의 maximum resident set size 를 본다. **et5+Kiwi 조합은 두 모델을 한 프로세스에 올린 값으로 잰다**(관문 1.5GB 근처).
6. **과적합 주의**: 시험 세트에서 놓친 항목(로서/로써, 붙이/부치 등)을 보고 Kiwi 사용자 후보표나 프롬프트에 넣으면 시험 세트에 맞춘 셈이다. 추가 항목은 국립국어원 자주 틀리는 표현 목록 같은 외부 출처에서만 가져오고, fixtures_v2 와 겹치지 않는 별도 문장 세트로 다시 확인한다.

### 후보 1: Kiwi

1. 먼저 이 Mac(arm64)에서 속도·메모리만 잰다(README 의 Arm64 경고 때문). 관문을 못 넘으면 정확도 측정 전에 멈춘다.
2. `uv add kiwipiepy` 후 bench/engines.py 에 추가(예시, 미실행):
   ```python
   @cache
   def _kiwi():
       from kiwipiepy import Kiwi
       return Kiwi()

   def kiwi_check(text: str) -> bool:
       text = prefilter(text)
       if not text:
           return False
       return any(t.typo_cost > 0 for t in _kiwi().tokenize(text, typos="basic"))
   ```
   `typo_cost` 의 의미는 `.pyi` 설명 한 줄("현재 형태소의 오타 교정 비용")뿐이라, `typo_cost > 0` 규칙이 맞는지 확인용으로 `typos=None` 결과와 `form` 열을 비교하는 방식도 같이 돌려 두 결과가 같은지 본다.
3. 보조 변수: `typo_cost_threshold`(기본 2.5), `typos="basic_with_continual"`. 값을 여러 개 고르면 시험 세트에 맞춘 셈이니 최대 2~3개만 비교하고 고른 값을 결과에 적는다.
4. 판정: 단독과 `et5 OR kiwi` 를 관문 5개로 본다. 문장별 표에서 `부장님께 결재 올렸어요`, `어떡해 이거 어떻게 하지` 같은 ok 문장 오탐을 먼저 확인한다.

### 후보 2: et5 빔 탐색

1. 그리디와 나란히 비교하도록 새 엔진 이름(`et5 빔5`)으로 추가한다. 기존 `et5` 는 그대로 둔다.
2. 구현 길은 둘 중 하나: ① 이미 받은 `decoder_with_past_model_quantized.onnx` 로 직접 빔 5 루프(의존성 없음, 코드 길어짐) ② `optimum` 의 `ORTModelForSeq2SeqLM.generate(num_beams=5)`(의존성 추가, 코드 짧음). 정확도부터 보려면 ②가 빠르다.
3. 판정: 문맥 탐지 17/28 이상 + CPU p95 ≤400ms. 전체 탐지율 80% 는 따로 본다.

### 후보 3: KoBART GEC

1. 정확도만 먼저: transformers(PyTorch CPU)로 카드 예시 형식(`[bos] + ids + [eos]`, `num_beams=4`)을 그대로 따라 100문장 판정. 판정은 `normalize(text) != normalize(output)` 로 et5 와 같게 한다(문장부호 차이는 무시, 띄어쓰기 차이는 오류).
2. 정확도가 et5 보다 나은 경우에만 `optimum-cli export onnx` + INT8 양자화로 속도·메모리를 잰다.
3. 배포 후보로 올리기 전에 gec_kr 가중치 라이선스를 저자에게 확인한다(확인 전에는 kogrammar(mit)로 대체).

## 4. 완료 기준별 근거

| 기준 (브리프) | 상태 | 근거 |
|---|---|---|
| 후보표: 이름·방식·링크·라이선스·크기·예상 CPU 속도·문맥 근거·macOS/Windows 경로·확인 수준 | 완료 | 1절 표 7행 + 제외 6행. 라이선스·크기는 HF API(`/api/models/<id>?blobs=true`), GitHub API, PyPI JSON 에서 읽음 |
| 상위 3개 추천 | 완료 | 2절 |
| 각 추천을 run_v2.py·fixtures_v2.tsv 로 검증하는 방법 | 완료 | 3절. run_v2.py 를 읽고 덮어쓰기·LLM 재실행·조합 자동 생성 범위·메모리 미측정 함정을 반영 |
| 모델 미다운로드·레포 미수정 | 지킴 | 메타데이터·README·소스 파일만 조회. 레포는 읽기만 함 |
| 확인 못 한 모델·라이선스 표시 | 완료 | hueyjeong ONNX·gec_kr·nllb ko-gec·koelectra/klue 라이선스, ETRI et5 원 약관, 학습 데이터 조건, llama-server 프롬프트 로그확률, Windows onnxruntime 재확인 |
| 한국어 보고 | 완료 | |

## 5. 미완료·미검증

- 실측 없음: 모든 탐지율·속도·메모리 추정치는 위 검증 절차로 재야 한다.
- Apple Silicon 에서 Kiwi CoNg 속도·안정성 미확인(README 가 위험을 명시).
- Kiwi 메모리 694MB 는 옛 base 모델 기준 문서값이다. 현재 CoNg 모델 값은 미확인.
- Windows 실행은 바이너리·휠 존재만 확인했고 실제 실행은 안 했다(Windows 기기 없음).
- gec_kr 학습 데이터 구성, kogrammar 의 시험 세트 성능, HyperCLOVA X SEED 라이선스 본문은 읽지 않았다.
