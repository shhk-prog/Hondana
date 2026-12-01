#!/bin/bash
# Hondana をビルドして /Applications に入れる
set -e
cd "$(dirname "$0")/.."

echo "▶ 依存パッケージを入れています…"
npm install

echo "▶ .app を作っています…"
npx electron-builder --mac dir

APP=$(ls -d dist/mac*/Hondana.app | head -n 1)
if [ -z "$APP" ]; then echo "Hondana.app が見つかりません"; exit 1; fi

echo "▶ 署名（自分用のアドホック署名）…"
codesign --force --deep --sign - "$APP"

echo "▶ /Applications にコピー…"
osascript -e 'tell application "Hondana" to quit' >/dev/null 2>&1 || true
rm -rf /Applications/Hondana.app
cp -R "$APP" /Applications/
xattr -dr com.apple.quarantine /Applications/Hondana.app 2>/dev/null || true

echo "✅ 完了：/Applications/Hondana.app を開いてください"
open /Applications/Hondana.app
