#!/usr/bin/env bash
# Bitwarden 보안 메모 <폴더> 의 내용을 <폴더>/.env 로 받는다. 새 기기에서 처음, 또는 키를 바꾼 뒤에만 실행한다.
#   ./env-pull.sh slack-spellcheck-bot
set -euo pipefail

die() { echo "env-pull: $*" >&2; exit 1; }

cd "$(dirname "$0")"   # 어디서 실행해도 레포 루트 기준
[ $# -eq 1 ] || die "사용법: ./env-pull.sh <폴더>  (예: ./env-pull.sh slack-spellcheck-bot)"
dir="${1%/}"
name="$(basename "$dir")"
[ -d "$dir" ] || die "폴더가 없습니다: $dir"
command -v bw >/dev/null || die "bw 가 없습니다. brew install bitwarden-cli 로 설치한 뒤 bw login 하세요."

case "$(bw status)" in
  *'"unauthenticated"'*) die "Bitwarden 에 로그인하지 않았습니다. bw login 을 먼저 실행하세요." ;;
  *'"locked"'*) BW_SESSION="$(bw unlock --raw)" || die "잠금 해제에 실패했습니다. 마스터 비밀번호를 확인하세요."
                export BW_SESSION ;;
esac
bw sync >/dev/null || die "Bitwarden 동기화에 실패했습니다. 네트워크를 확인하세요."

# mktemp 는 600 으로 만든다. 다 받은 뒤에만 .env 를 바꿔 실패해도 기존 파일이 남는다.
tmp="$(mktemp "$dir/.env.XXXXXX")"
trap 'rm -f "$tmp"' EXIT
bw get notes "$name" >"$tmp" 2>/dev/null \
  || die "Bitwarden 에 '$name' 보안 메모가 없습니다. 앱에서 이 이름으로 보안 메모를 만들고 .env 내용을 붙여 넣으세요."
[ -s "$tmp" ] || die "'$name' 보안 메모가 비어 있습니다. 앱에서 .env 내용을 붙여 넣으세요."
mv "$tmp" "$dir/.env"
echo "env-pull: $dir/.env 를 받았습니다."
