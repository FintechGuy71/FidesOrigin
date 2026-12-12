#!/usr/bin/env bash
set -euo pipefail

# FidesOrigin SDK — Publish to GitHub Packages
# Usage: GITHUB_TOKEN=<your-token> ./publish.sh

if [ -z "${GITHUB_TOKEN:-}" ]; then
  echo "❌ GITHUB_TOKEN is not set. Please export your GitHub personal access token (with write:packages scope)."
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

# .npmrc already references ${GITHUB_TOKEN} via env substitution
# [Audit 2026-12-07 #18 P3] 本包的 scope 是 @fintechguy71（package.json 的 name），
# 而 .npmrc 原来只把 @fidesorigin 映射到 GitHub Packages → 本包既没有 registry 映射，
# publish.sh 也没传 --registry，发布目标取决于 npm 的 scope 回退（可能是公共 npm），
# 而且日志里还打着一个仓库里根本不存在的包名。
echo "🔐 Publishing @fintechguy71/fidesorigin-sdk to GitHub Packages..."
npm publish --access restricted --registry https://npm.pkg.github.com

echo "✅ Publish complete."
