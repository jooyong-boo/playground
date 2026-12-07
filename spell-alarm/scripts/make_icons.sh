#!/bin/sh
# 아이콘을 모두 만든다(그림은 make_icons.swift). 인자: 출력 폴더(기본 assets/)
set -eu
ROOT=$(cd "$(dirname "$0")/.." && pwd)
swift "$ROOT/scripts/make_icons.swift" "${1:-$ROOT/assets}"
