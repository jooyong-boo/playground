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

1. 압축을 모두 푼 뒤 spell-alarm 폴더 안의 spell-alarm(macOS 는 spell-alarm.app)을 더블클릭합니다.
   창은 뜨지 않고 메뉴 막대(macOS, '맞춤')나 알림 영역(Windows) 아이콘으로 돕니다. 메뉴 첫 줄에 지금 상태가 보입니다.
2. 처음 실행하면 맞춤법 모델(약 450MB)을 내려받습니다. 메뉴 첫 줄에 진행이 보입니다.
3. macOS 는 '손쉬운 사용' 권한 창이 나오면 목록에서 spell-alarm 을 켭니다. 켜면 바로 감시를 시작합니다.
4. 이후 입력 칸에서 맞춤법이 틀린 문장을 치고 잠시 멈추면 틀린 곳 아래에 고칠 말이 뜹니다(소리는 나지 않습니다). [적용] 을 누르면 고쳐 주고, 잘못 잡았으면 [오탐], 그냥 닫으려면 [✕] 를 누릅니다.

판정 기록: 알림이 난 문장과 고칠 말, 누른 버튼만 이 컴퓨터의 history.tsv 에 남깁니다(최근 1000줄).
  macOS: ~/Library/Application Support/spell-alarm/history.tsv
  Windows: %LOCALAPPDATA%\spell-alarm\history.tsv
공부 노트(같은 폴더의 study.html)에도 틀린 문장 예시가 들어갑니다.
이 파일들은 어디로도 보내지 않으며, 지우고 싶으면 history.tsv 와 study.html 을 지우면 됩니다.

입력한 글은 이 컴퓨터 안에서만 판정하고 밖으로 보내지 않습니다. 저장하는 것은 위 기록(history.tsv·study.html)과 날짜별 판정 수(stats.tsv, 숫자만)뿐입니다.
아이콘 메뉴: 감시 켜기/끄기, 오늘 점수, 공부 노트 열기(틀린 말 모음과 최근 14일 점수), 기록 폴더 열기, 종료.
EOF
}

pack() { # $1 zip 이름
  rm -f "$DIST/$1"
  (cd "$STAGE" && zip -qr "$DIST/$1" spell-alarm)
  rm -rf "$STAGE"
}

# macOS: Dock 아이콘 없이 메뉴 막대에만 뜨는 앱 묶음(LSUIElement). 라이브러리는 실행 파일 옆(@executable_path)에 둔다
rm -rf "$STAGE" && mkdir -p "$STAGE/spell-alarm"
APP="$STAGE/spell-alarm/spell-alarm.app/Contents"
mkdir -p "$APP/MacOS" "$APP/Resources"
cp "$ROOT/assets/AppIcon.icns" "$APP/Resources/"   # 아이콘은 scripts/make_icons.sh 로 만든다
cp "$CARGO_TARGET_DIR/release/spell-core" "$APP/MacOS/spell-alarm"
cp -L "$ROOT/vendor/kiwi/mac_arm64/lib/libkiwi.0.dylib" "$APP/MacOS/"
cat > "$APP/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>spell-alarm</string>
  <key>CFBundleDisplayName</key><string>spell-alarm</string>
  <key>CFBundleExecutable</key><string>spell-alarm</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>CFBundleIdentifier</key><string>local.spell-alarm</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>0.1.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSMinimumSystemVersion</key><string>12.0</string>
  <key>LSUIElement</key><true/>
</dict>
</plist>
PLIST
# 개발용 절대 경로 rpath 를 빼고 @executable_path 만 남긴다. 고치면 서명이 깨지므로 임시 서명을 다시 한다
install_name_tool -delete_rpath "$ROOT/core/../vendor/kiwi/mac_arm64/lib" "$APP/MacOS/spell-alarm"
codesign -s - -f "$APP/MacOS/libkiwi.0.dylib" 2>/dev/null
# 손쉬운 사용 허용은 지정 요구 사항에 묶인다. 임시 서명 기본값(cdhash)은 빌드마다 바뀌어 허용이 풀리므로 번들 ID 로 묶는다
codesign -s - -f -r='designated => identifier "local.spell-alarm"' "$STAGE/spell-alarm/spell-alarm.app" 2>/dev/null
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
