#!/bin/bash
# ═══════════════════════════════════════════════════════════════════
# FidesOrigin Subgraph 重新部署脚本（Sepolia）
# ═══════════════════════════════════════════════════════════════════
#
# [AUDIT 2026-12-07] 本脚本此前有 6 处缺陷：
#   1. DEPLOYMENT_FILE 指向 ../deployments（= apps/deployments），而 deploy-full.js
#      写的是 apps/contracts/deployments → 永远走不到 Step 1；
#   2. jq 优先取 .upgrades.*.newImpl（实现地址）而不是代理地址；
#   3. QUARANTINE_VAULT 兜底为已废弃的 0x497176b21CC2EDd90a8725a3023742358311a382
#      （deployments.json 的 deprecated.QuarantineVault_v2），且从未被写入 subgraph.yaml；
#   4. 三条 sed 要求 address 与合约名同行，而 subgraph.yaml 的 address 独立成行
#      → 匹配 0 行；
#   5. 无论 sed 是否命中都打印「✅ subgraph.yaml updated」→ 假成功；
#   6. graph deploy 未传 --deploy-key / --version-label —— graph-cli 0.88 在非 TTY 下
#      会交互询问版本标签并永久卡死，env 里的 token 也从未被消费。
#
# 现在地址同步全部委托给 scripts/update-config.cjs（唯一权威实现，写回后逐项校验）。

set -euo pipefail

SUBGRAPH_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SUBGRAPH_DIR"

NETWORK="${NETWORK:-sepolia}"
SUBGRAPH_SLUG="${SUBGRAPH_NAME:-fidesorigin-sepolia}"

echo "═══════════════════════════════════════════════════════════════"
echo "  FidesOrigin Subgraph Redeploy — ${NETWORK}"
echo "═══════════════════════════════════════════════════════════════"
echo ""

for cmd in node graph; do
    if ! command -v "$cmd" >/dev/null 2>&1; then
        echo "❌ $cmd not found."
        if [ "$cmd" = "graph" ]; then
            echo "   Install with: npm install -g @graphprotocol/graph-cli"
        fi
        exit 1
    fi
done

echo "━━━ Step 1: 同步 subgraph.yaml / networks.json ━━━"
node scripts/update-config.cjs --network "$NETWORK"

echo ""
echo "━━━ Step 2: Codegen & Build ━━━"
graph codegen
echo "✅ Codegen complete"
graph build
echo "✅ Build complete"

echo ""
echo "━━━ Step 3: Deploy to The Graph Studio ━━━"
LABEL="v-$(git rev-parse --short=7 HEAD 2>/dev/null || date +%Y%m%d%H%M%S)"

if [ -n "${SUBGRAPH_ACCESS_TOKEN:-}" ]; then
    graph deploy \
        --node https://api.studio.thegraph.com/deploy/ \
        --deploy-key "$SUBGRAPH_ACCESS_TOKEN" \
        --version-label "$LABEL" \
        "$SUBGRAPH_SLUG"
elif [ -f "$HOME/.graph-cli.json" ]; then
    echo "⚠️  SUBGRAPH_ACCESS_TOKEN 未设置，改用 ~/.graph-cli.json 里的 deploy key"
    graph deploy \
        --node https://api.studio.thegraph.com/deploy/ \
        --version-label "$LABEL" \
        "$SUBGRAPH_SLUG"
else
    echo "❌ 未找到 Graph Studio 凭据。"
    echo "   设置 SUBGRAPH_ACCESS_TOKEN，或先执行 graph auth --studio <DEPLOY_KEY>。"
    echo "   （此前该缺陷被静默吞掉：脚本会打印成功但什么都没发布。）"
    exit 1
fi

echo ""
echo "✅ Subgraph 部署完成"
echo "   查询端点见 apps/subgraph/DEPLOY.md（必须用 version/latest）。"
