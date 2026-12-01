#!/bin/bash
# Hondana を自分の GitHub（非公開リポジトリ）に上げる。本のデータは上がらない。
#   bash scripts/git-setup.sh                      → gh でログイン中のアカウントに「Hondana」を作って上げる
#   bash scripts/git-setup.sh <リポジトリのURL>     → 指定したリポジトリに上げる
#      例）bash scripts/git-setup.sh https://github.com/<ユーザー名>/Hondana.git
set -e
cd "$(dirname "$0")/.."
REPO_URL="$1"

[ -d .git ] || git init -b main
git config core.hooksPath .githooks
chmod +x .githooks/pre-commit

git add -A
echo "▶ コミットするファイル："
git diff --cached --name-only | sed 's/^/   /'
git commit -m "Hondana: お家図書館アプリ" || echo "（新しい変更はありません）"

if ! git remote | grep -qx origin; then
  if [ -z "$REPO_URL" ]; then
    if command -v gh >/dev/null 2>&1 && gh auth status >/dev/null 2>&1; then
      echo "▶ GitHub に非公開リポジトリ「Hondana」を作って上げます"
      gh repo create Hondana --private --source=. --remote=origin --push
      exit 0
    fi
    echo "リポジトリの URL を指定してください： bash scripts/git-setup.sh https://github.com/<ユーザー名>/Hondana.git"
    exit 1
  fi
  git remote add origin "$REPO_URL"
fi

echo "▶ $(git remote get-url origin) に上げます（パスワードを聞かれたら Personal access token を入れてください）"
git push -u origin main
echo "✅ 完了"
