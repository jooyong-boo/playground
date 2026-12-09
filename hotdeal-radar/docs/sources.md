# 출처 조사

자동 수집 허용이 확인된 출처만 `src/registry.ts` 의 `LIVE_SOURCES` 에 넣는다. robots.txt 허용만으로 수집 권한이 있다고 보지 않는다. 불명확하면 비활성으로 두고 운영자에게 문의한다.

| 출처 | 우선순위 | 확인한 피드/API | 이용약관·robots 확인 | 허용 경로 | 주기 | 상태 | 검증일 |
|---|---|---|---|---|---|---|---|
| 알구몬 | P0 | 미확인 | 미확인 | — | — | enabled=false (2단계 조사 대상) | — |
| 세일톡 | P0 | 미확인 | 미확인 | — | — | enabled=false (2단계 조사 대상) | — |
| 퀘이사존 | P0 | 미확인 | 미확인 | — | — | enabled=false (2단계 조사 대상) | — |
| 루리웹 | P0 | 미확인 | 미확인 | — | — | enabled=false (2단계 조사 대상) | — |
| 뽐뿌 | P0 | 미확인 | 미확인 | — | — | enabled=false (2단계 조사 대상) | — |
| 에펨코리아·아카라이브·어미새 | P1 | 미확인 | 미확인 | — | — | enabled=false | — |
| 클리앙·다모앙·쿨엔조이 | P1 | 미확인 | 미확인 | — | — | enabled=false | — |
| 다나와 등 가격 비교 | P2 | 미확인 | 미확인 | — | — | enabled=false | — |

## 1단계에서 쓰는 것

- `tests/fixtures/*.xml`, `*.html`: 직접 만든 가짜 피드다. 실제 사이트의 주소·selector 가 아니다.
- `SOURCE_FIXTURES=true` 로 켜면 `fixture-rss` 출처가 네트워크 없이 fixture 파일을 읽는다.
