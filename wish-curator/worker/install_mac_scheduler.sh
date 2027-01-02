#!/usr/bin/env bash
# 어느 Mac에서나 1줄로 실행해 추천장인 구독 CLI 워커를 30분마다 자동 체크(launchd) 등록.
# 사용법:
#   ./install_mac_scheduler.sh claude 7 1800  # 엔진, 재분석 쿨다운(일), 체크 간격(초, 기본 1800=30분)
set -euo pipefail

ENGINE="${1:-claude}"
COOLDOWN_DAYS="${2:-7}"
INTERVAL_SECONDS="${3:-1800}"
WORKER_DIR="$(cd "$(dirname "$0")" && pwd)"
ENV_FILE="$(cd "$WORKER_DIR/../web" && pwd)/.env.local"
UV_BIN="$(command -v uv)"
CLI_BIN="$(command -v "$ENGINE" || true)"

if [[ -z "$CLI_BIN" ]]; then
  echo "ERROR: '$ENGINE' CLI를 PATH에서 찾을 수 없습니다." >&2
  exit 1
fi

if [[ ! -f "$ENV_FILE" ]]; then
  echo "ERROR: $ENV_FILE 파일이 없습니다. API_TOKEN=<토큰> 을 먼저 넣어주세요." >&2
  exit 1
fi

PLIST_DIR="$HOME/Library/LaunchAgents"
PLIST_PATH="$PLIST_DIR/com.wishcurator.worker.plist"
LOG_DIR="$HOME/Library/Logs/wish-curator"
mkdir -p "$PLIST_DIR" "$LOG_DIR"

RUN_SCRIPT="$WORKER_DIR/.run-local-worker.sh"
cat > "$RUN_SCRIPT" <<EOF
#!/usr/bin/env bash
set -euo pipefail
export PATH="$(dirname "$UV_BIN"):$(dirname "$CLI_BIN"):/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
set -a
source "$ENV_FILE"
set +a
cd "$WORKER_DIR"
exec "$UV_BIN" run python worker.py --engine "$ENGINE" --api-url "https://wish-curator.pages.dev" --api-token "\$API_TOKEN" --max-items 2 --cooldown-days "$COOLDOWN_DAYS"
EOF
chmod +x "$RUN_SCRIPT"

cat > "$PLIST_PATH" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>com.wishcurator.worker</string>
  <key>ProgramArguments</key>
  <array>
    <string>$RUN_SCRIPT</string>
  </array>
  <key>StartInterval</key>
  <integer>$INTERVAL_SECONDS</integer>
  <key>RunAtLoad</key>
  <true/>
  <key>StandardOutPath</key>
  <string>$LOG_DIR/worker.out.log</string>
  <key>StandardErrorPath</key>
  <string>$LOG_DIR/worker.err.log</string>
</dict>
</plist>
EOF

launchctl unload "$PLIST_PATH" 2>/dev/null || true
launchctl load "$PLIST_PATH"

echo "등록 완료!"
echo "  - 엔진:   $ENGINE (구독 CLI · API 비용 \$0)"
echo "  - 스케줄: 매 $((INTERVAL_SECONDS / 60))분마다 체크 (미분석 항목 즉시 처리 · 기존 항목 ${COOLDOWN_DAYS}일 쿨다운)"
echo "  - 로그:   $LOG_DIR/worker.out.log"
echo "  - 해제:   launchctl unload \"$PLIST_PATH\" && rm \"$PLIST_PATH\""
