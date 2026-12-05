2026-12-06 이 Mac 의 구독 계정으로 실제 요청 1회씩 보낸 출력에서 식별자·사용량을 지우고 판단에 쓰는 필드만 남겼다.
- codex-exec.jsonl: `codex exec -s read-only --json --output-schema` (codex-cli 0.174.0)
- claude-print.json: `claude -p --tools "" --output-format json --json-schema` (Claude Code 2.1.337)
- agy-print.json: `agy -p --output-format json --json-schema --mode plan` (Antigravity CLI)
- gemini-cli 0.71.1 의 개인 Google 로그인은 "This client is no longer supported for Gemini Code Assist for individuals" 로 실패해 출력이 없다.
