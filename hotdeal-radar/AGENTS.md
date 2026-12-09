# hotdeal-radar 작업 규칙

- 명세: `docs/spec.md`. 진행 기준: `../.harness/tasks/hotdeal-radar-phase1.md`(1단계). 테스트 제목에 `[task:hotdeal-radar-phase1:T-xx]` 태그를 단다.
- 명령: `pnpm test`, `pnpm lint`, `pnpm typecheck`, `pnpm build`. 커밋 전에 넷 다 통과시킨다.
- 실제 사이트 주소·selector·API 를 지어내지 않는다. `docs/sources.md` 에서 허용을 확인한 출처만 `src/registry.ts` 의 `LIVE_SOURCES` 에 넣는다. 403·CAPTCHA·로그인 벽을 우회하지 않는다.
- 테스트는 네트워크 없이 `tests/fixtures` 와 로컬 HTTP 서버로만 돈다.
- 토큰·키는 `.env` 에만 둔다. 로그는 `createLogger` 가 마스킹한다.
- 시각은 DB 에 UTC ISO 문자열, 사용자에게는 KST. KRW 는 정수.
- 결정을 바꾸면 `docs/decisions.md` 에 이유와 대안을 적는다.
- 현재 상태: 1단계(fixture 로 끝까지) 구현. 실제 출처 0개, AI 없음(`AI_PROVIDER=none` 만 허용), 배포 파일 없음.
