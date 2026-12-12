#!/bin/bash
# FidesOrigin 自动化数据同步脚本
# 每周自动更新地址库和 Merkle Tree
#
# 用法: ./scripts/auto-update.sh
#
# 环境变量:
#   FIDES_WORKSPACE     工作区根目录（默认：仓库根目录，即本脚本所在目录的上一级）
#   FIDES_CACHE_DIR     缓存目录（默认：$FIDES_WORKSPACE/data-sync/cache）
#   DISCORD_WEBHOOK     可选，完成后发送通知

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

# [P1-3 Fix] 工作区不再硬编码 /root/.openclaw/... —— 脚本在仓库内任意位置都应可用。
WORKSPACE="${FIDES_WORKSPACE:-$REPO_ROOT}"
CACHE_DIR="${FIDES_CACHE_DIR:-$WORKSPACE/data-sync/cache}"
LOG_DIR="$WORKSPACE/logs"

# [P1-3 Fix] 日志目录必须在第一次 tee 之前创建。
# 原脚本先 `tee -a "$LOG_FILE"`（目标目录尚不存在）再 `mkdir -p "$WORKSPACE/logs"`，
# 在 `set -e` 下第一句就会因 tee 失败而中止整个脚本。
mkdir -p "$LOG_DIR"

LOG_FILE="$LOG_DIR/auto-update-$(date +%Y%m%d-%H%M%S).log"

echo "========================================" | tee -a "$LOG_FILE"
echo "FidesOrigin Auto-Update: $(date)" | tee -a "$LOG_FILE"
echo "========================================" | tee -a "$LOG_FILE"

# Step 1: Run data sync
echo "[1/5] Running data sync..." | tee -a "$LOG_FILE"
cd "$WORKSPACE"
if [ -f "data-sync/src/index.js" ]; then
    node data-sync/src/index.js 2>&1 | tee -a "$LOG_FILE"
    echo "✅ Data sync completed" | tee -a "$LOG_FILE"
else
    echo "⚠️  data-sync/src/index.js not found, skipping" | tee -a "$LOG_FILE"
fi

# Step 2: Locate the address label database
# [P1-3 Fix] 两个生成器写出的文件名是 address-labels-master.json；
# 原脚本 glob 的是 address-labels-v*.json，两者从来对不上。
LABELS_FILE="${FIDES_LABELS_FILE:-$CACHE_DIR/address-labels-master.json}"
if [ ! -f "$LABELS_FILE" ]; then
    # 兼容旧的版本化命名
    LABELS_FILE="$(ls -t "$CACHE_DIR"/address-labels-v*.json 2>/dev/null | head -1 || true)"
fi
if [ -z "$LABELS_FILE" ] || [ ! -f "$LABELS_FILE" ]; then
    echo "❌ No address database found (looked for $CACHE_DIR/address-labels-master.json)" | tee -a "$LOG_FILE"
    exit 1
fi

echo "[2/5] Latest database: $(basename "$LABELS_FILE")" | tee -a "$LOG_FILE"

# Step 3: Generate Merkle Tree
# [P1-3 Fix] 叶子格式必须与 MerkleRiskRegistry._leaf() 一致：
#   keccak256(bytes.concat(keccak256(abi.encode(address,uint256,uint8))))
# 原脚本用 @openzeppelin/merkle-tree 的 StandardMerkleTree over
# ['address','uint256','string']（tier 是 'GREY'/'BLACK' 字符串），链上永远验证不过。
# 现在统一交给 scripts/build-merkle-tree.js（内部使用 scripts/lib/merkle.js）。
echo "[3/5] Generating Merkle Tree..." | tee -a "$LOG_FILE"
node "$SCRIPT_DIR/build-merkle-tree.js" --input "$LABELS_FILE" --cache-dir "$CACHE_DIR" 2>&1 | tee -a "$LOG_FILE"

# Step 4: Backup old files
echo "[4/5] Creating backup..." | tee -a "$LOG_FILE"
cp "$LABELS_FILE" "$CACHE_DIR/backup-$(date +%Y%m%d).json" 2>/dev/null || true
cp "$CACHE_DIR/merkle-tree.json" "$CACHE_DIR/merkle-tree-backup-$(date +%Y%m%d).json" 2>/dev/null || true
echo "✅ Backup created" | tee -a "$LOG_FILE"

# Step 5: Summary
echo "[5/5] Update Summary:" | tee -a "$LOG_FILE"
echo "  Database: $(basename "$LABELS_FILE")" | tee -a "$LOG_FILE"
if [ -f "$CACHE_DIR/merkle-root-latest.txt" ]; then
    echo "  Merkle Root: $(cat "$CACHE_DIR/merkle-root-latest.txt")" | tee -a "$LOG_FILE"
fi

# Send notification if configured
if [ -n "${DISCORD_WEBHOOK:-}" ]; then
    curl -s -X POST "$DISCORD_WEBHOOK" \
        -H "Content-Type: application/json" \
        -d "{\"content\":\"🔄 FidesOrigin Auto-Update Complete\\nMerkle Root: $(cat "$CACHE_DIR/merkle-root-latest.txt" 2>/dev/null || echo 'N/A')\\nTime: $(date)\"}" \
        > /dev/null 2>&1 || true
fi

echo "========================================" | tee -a "$LOG_FILE"
echo "✅ Auto-update completed at $(date)" | tee -a "$LOG_FILE"
echo "Log saved to: $LOG_FILE"
