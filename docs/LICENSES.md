# 배포 구성요소 라이선스 (2026-12-04 확인)

배포 형태: macOS·Windows 실행 파일. 모델은 처음 실행할 때 내려받는다. 대상은 불특정 다수일 수 있다.

| 구성요소 | 라이선스·조건 | 근거 | 불특정 다수 배포 |
|---|---|---|---|
| Kiwi 엔진 (C++ / C API) | Apache-2.0 | GitHub `bab2min/Kiwi` 라이선스 API, https://github.com/bab2min/Kiwi | 가능 (고지문 포함) |
| Kiwi 모델 (`kiwipiepy_model` 0.25.0) | Apache-2.0 | PyPI 메타데이터 `License-Expression: Apache-2.0` | 가능 (고지문 포함) |
| kiwipiepy (Python, 평가용만) | Apache-2.0 | PyPI 메타데이터, GitHub `bab2min/kiwipiepy` | 배포물에 안 들어감 |
| kiwi-rs (Rust 바인딩) | LGPL-2.1 (조사 보고서 기준, 미재확인) | docs/CANDIDATES.md | 쓰지 않음. Kiwi C API 를 직접 연결한다 |
| ONNX Runtime | MIT | PyPI 메타데이터 `License :: OSI Approved :: MIT License`, https://github.com/microsoft/onnxruntime | 가능 (고지문 포함) |
| tokenizers (Hugging Face) | Apache-2.0 | PyPI 분류자, https://github.com/huggingface/tokenizers | 가능 (고지문 포함) |
| et5 ONNX 변환본 `hueyjeong/et5-typos-corrector-onnx-q8` | 카드에 라이선스 없음. README 는 "원본과 같음" 이라고만 적음 | HF API `cardData.license` 없음, https://huggingface.co/hueyjeong/et5-typos-corrector-onnx-q8 | **확인 못 함** — 직접 변환하면 피할 수 있음 |
| 원본 교정 모델 `j5ng/et5-typos-corrector` | apache-2.0 (카드 표기) | HF API `cardData.license: apache-2.0`, https://huggingface.co/j5ng/et5-typos-corrector | 카드상 가능. 단 아래 두 상위 조건에 묶인다 |
| 바탕 모델 ETRI ET5 | 공식 라이선스 문서를 찾지 못함. aiopen.etri.re.kr 에서 회원가입·인증 후 내려받는 방식이라 별도 이용 약정이 있을 가능성이 높음 | 웹 검색: [ETRI AI 나눔 이용약관](https://nanum.etri.re.kr/service?lang=En_us)은 개인적 이용 위주의 제한적 허락, [ET5 소개 글](https://velog.io/@acdongpgm/NLP.-한국어-T5-임베딩-모델로-사용하기etri-et5-T) | **확인 못 함 (위험 높음)** — ETRI 문의 필요 |
| 학습 데이터 국립국어원 모두의 말뭉치(맞춤법 교정) | 온라인 약정서 승인 후 이용. 파생 모델 배포·상업 이용 조건 원문 미확인 | 웹 검색: [koreascience 논문](https://koreascience.or.kr/article/CFKO202226455348706.pdf), [국립국어원 소식지](https://www.korean.go.kr/nkview/news_pdf/2022_7.pdf) | **확인 못 함 (위험 높음)** — 약정서 원문 확인 또는 국립국어원 문의 필요 |

## 결론

- Kiwi·ONNX Runtime·tokenizers 는 고지문만 넣으면 배포할 수 있다.
- et5 는 원본 카드가 apache-2.0 이지만, 바탕 모델(ETRI ET5)과 학습 데이터(모두의 말뭉치)의 재배포 조건을 확인하지 못했다. 불특정 다수 배포 전에 ETRI·국립국어원 확인이 필요하다.
- 확인 결과 불가면 대안: Kiwi 단독(문맥 25%·오탐 0%, bench/RESULT_v3.md) 또는 라이선스가 분명한 다른 교정 모델(docs/CANDIDATES.md 의 kogrammar 는 mit 이지만 역시 국립국어원 말뭉치로 학습).
