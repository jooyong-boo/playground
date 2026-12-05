#!/bin/sh
# OS 별 배포 zip(모델 없음)을 dist/ 에 만든다. macOS(arm64)에서 실행하고, Windows 는 cargo xwin 으로 교차 빌드한다.
# 모델은 처음 실행할 때 내려받는다(core/models.tsv). 서명·공증은 아직 하지 않는다.
set -eu
ROOT=$(cd "$(dirname "$0")/.." && pwd)
DIST="$ROOT/dist"
STAGE="$DIST/stage"
WIN=x86_64-pc-windows-msvc
# 실행 파일에 이 맥의 홈 경로가 남지 않게 하고, 개발용 빌드와 섞이지 않게 따로 빌드한다
export RUSTFLAGS="--remap-path-prefix=$HOME=~"
export CARGO_TARGET_DIR="$ROOT/core/target/dist"

cd "$ROOT/core"
cargo build --release -q
cargo xwin build --release -q --target "$WIN"

readme() {
  cat <<'EOF'
맞춤법 경고 (spell-alarm)

1. 압축을 모두 푼 뒤 spell-alarm 폴더 안의 실행 파일을 실행합니다.
2. 처음 실행하면 맞춤법 모델(약 450MB)을 내려받습니다.
3. macOS 는 '손쉬운 사용' 권한 안내가 나오면 허용합니다.
4. 이후 입력 칸에서 맞춤법이 틀린 문장을 치고 잠시 멈추면 경고음이 나고, 틀린 곳 아래에 고칠 말이 뜹니다. [적용] 을 누르면 고쳐 주고, [✕] 로 닫습니다.

입력한 글은 이 컴퓨터 안에서만 판정하고 어디에도 저장하거나 보내지 않습니다.
끝내려면 실행 창을 닫거나 Ctrl+C 를 누릅니다.
EOF
}

pack() { # $1 zip 이름
  rm -f "$DIST/$1"
  (cd "$STAGE" && zip -qr "$DIST/$1" spell-alarm)
  rm -rf "$STAGE"
}

# macOS
rm -rf "$STAGE" && mkdir -p "$STAGE/spell-alarm"
cp "$CARGO_TARGET_DIR/release/spell-core" "$STAGE/spell-alarm/spell-alarm"
cp -L "$ROOT/vendor/kiwi/mac_arm64/lib/libkiwi.0.dylib" "$STAGE/spell-alarm/"
# 개발용 절대 경로 rpath 를 빼고 @executable_path 만 남긴다. 고치면 서명이 깨지므로 임시 서명을 다시 한다
install_name_tool -delete_rpath "$ROOT/core/../vendor/kiwi/mac_arm64/lib" "$STAGE/spell-alarm/spell-alarm"
codesign -s - -f "$STAGE/spell-alarm/spell-alarm" 2>/dev/null
readme > "$STAGE/spell-alarm/README.txt"
pack spell-alarm-macos-arm64.zip

# Windows (메모장에서 한글이 깨지지 않게 README 는 UTF-8 BOM)
mkdir -p "$STAGE/spell-alarm"
cp "$CARGO_TARGET_DIR/$WIN/release/spell-core.exe" "$STAGE/spell-alarm/spell-alarm.exe"
cp "$CARGO_TARGET_DIR/$WIN/release/DirectML.dll" "$ROOT/vendor/kiwi/win_x64/lib/kiwi.dll" "$STAGE/spell-alarm/"
{ printf '\357\273\277'; readme | sed 's/$/\r/'; } > "$STAGE/spell-alarm/README.txt"
pack spell-alarm-windows-x64.zip

for z in spell-alarm-macos-arm64.zip spell-alarm-windows-x64.zip; do
  echo "$z $(du -k "$DIST/$z" | cut -f1)KB"
done
