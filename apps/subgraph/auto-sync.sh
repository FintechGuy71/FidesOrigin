#!/bin/bash
# ═══════════════════════════════════════════════════════════════════
# FidesOrigin Subgraph 自动同步脚本
# ═══════════════════════════════════════════════════════════════════
#
# [AUDIT 2026-12-07] 本脚本此前有 6 处缺陷：
#   1. update_subgraph_yaml 用 yaml.stringify 重写整份 subgraph.yaml ——
#      文件里所有审计注释与缩进全部丢失；
#   2. update_with_sed 兜底里硬编码的 FidesCompliance 地址是
#      0x945392d7Aabbf8dc4116711bD6c8dD6EF2098594（deprecated.FidesCompliance_v0），
#      与当前 0x2625eA99... 永不匹配 → 静默空操作；
#   3. startBlock 默认值 7650000 已过期（当前 11550000 / QuarantineVault 11730000）；
#   4. addressMap / blockMap 都缺 QuarantineVault —— subgraph.yaml 里它的地址
#      永远不会被更新；
#   5. 无论是否真的写入都打印「✅ subgraph.yaml updated」→ 假成功；
#   6. wait_for_sync 只是 sleep 30 分钟、不做任何检查；graph deploy 未传
#      --version-label（graph-cli 0.88 会交互询问并永久卡死）。
#
# 现在地址同步全部委托给 scripts/update-config.cjs（唯一权威实现）。

set -euo pipefail

RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m'

SUBGRAPH_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SUBGRAPH_DIR"

NETWORK="${NETWORK:-sepolia}"
SUBGRAPH_NAME="${SUBGRAPH_NAME:-fidesorigin-sepolia}"
WAIT_FOR_SYNC="${WAIT_FOR_SYNC:-true}"
SYNC_TIMEOUT_MINUTES="${SYNC_TIMEOUT_MINUTES:-30}"
DRY_RUN="${DRY_RUN:-false}"
# 轮询同步状态用；缺省取 apps/subgraph/DEPLOY.md 里记录的生产端点。
STUDIO_QUERY_URL="${STUDIO_QUERY_URL:-https://api.studio.thegraph.com/query/1749664/fidesorigin-sepolia/version/latest}"

log_info()  { echo -e "${BLUE}[INFO]${NC} $1"; }
log_ok()    { echo -e "${GREEN}[OK]${NC} $1"; }
log_warn()  { echo -e "${YELLOW}[WARN]${NC} $1"; }
log_error() { echo -e "${RED}[ERROR]${NC} $1"; }

check_command() {
    if ! command -v "$1" >/dev/null 2>&1; then
        log_error "$1 not found. Please install it first."
        return 1
    fi
    log_ok "$1 is available"
}

# ─── 同步配置（唯一实现）─────────────────────────────────────────
sync_config() {
    log_info "同步 subgraph.yaml / networks.json（scripts/update-config.cjs）"
    if [ "$DRY_RUN" = "true" ]; then
        node scripts/update-config.cjs --network "$NETWORK" --dry-run
    else
        node scripts/update-config.cjs --network "$NETWORK"
    fi
}

run_codegen() {
    log_info "Running graph codegen..."
    if [ "$DRY_RUN" = "true" ]; then
        log_warn "DRY RUN: Would execute 'graph codegen'"
        return
    fi
    graph codegen
    log_ok "Codegen complete"
}

run_build() {
    log_info "Running graph build..."
    if [ "$DRY_RUN" = "true" ]; then
        log_warn "DRY RUN: Would execute 'graph build'"
        return
    fi
    graph build
    log_ok "Build complete"
}

deploy_to_studio() {
    log_info "Deploying to The Graph Studio: $SUBGRAPH_NAME"
    if [ "$DRY_RUN" = "true" ]; then
        log_warn "DRY RUN: Would execute graph deploy"
        return
    fi

    LABEL="v-$(git rev-parse --short=7 HEAD 2>/dev/null || date +%Y%m%d%H%M%S)"

    if [ -n "${SUBGRAPH_ACCESS_TOKEN:-}" ]; then
        graph deploy \
            --node https://api.studio.thegraph.com/deploy/ \
            --deploy-key "$SUBGRAPH_ACCESS_TOKEN" \
            --version-label "$LABEL" \
            "$SUBGRAPH_NAME"
    elif [ -f "$HOME/.graph-cli.json" ]; then
        log_warn "SUBGRAPH_ACCESS_TOKEN 未设置，改用 ~/.graph-cli.json 里的 deploy key"
        graph deploy \
            --node https://api.studio.thegraph.com/deploy/ \
            --version-label "$LABEL" \
            "$SUBGRAPH_NAME"
    else
        log_error "未找到 Graph Studio 凭据（SUBGRAPH_ACCESS_TOKEN / ~/.graph-cli.json）"
        log_info "先执行: graph auth --studio <DEPLOY_KEY>"
        exit 1
    fi
    log_ok "Deployment initiated!"
}

# ─── 等待同步完成（真实轮询 _meta，不再是空 sleep）───────────────
wait_for_sync() {
    if [ "$WAIT_FOR_SYNC" != "true" ]; then
        log_info "Skipping sync wait (WAIT_FOR_SYNC=false)"
        return
    fi
    if [ "$DRY_RUN" = "true" ]; then
        log_warn "DRY RUN: Would poll $STUDIO_QUERY_URL"
        return
    fi
    if ! command -v curl >/dev/null 2>&1; then
        log_warn "curl 不可用，跳过同步状态轮询（请到 Studio 面板人工确认）"
        return
    fi

    log_info "Polling $STUDIO_QUERY_URL (timeout ${SYNC_TIMEOUT_MINUTES} min)"
    local deadline=$(( $(date +%s) + SYNC_TIMEOUT_MINUTES * 60 ))

    while [ "$(date +%s)" -lt "$deadline" ]; do
        local resp
        resp=$(curl -sS -X POST -H 'Content-Type: application/json' \
            --data '{"query":"{ _meta { block { number } hasIndexingErrors } }"}' \
            "$STUDIO_QUERY_URL" 2>/dev/null || true)

        if echo "$resp" | grep -q '"hasIndexingErrors":false'; then
            local block
            block=$(echo "$resp" | sed -n 's/.*"number":\([0-9]*\).*/\1/p' | head -n 1)
            log_ok "同步正常：hasIndexingErrors=false, block=${block:-unknown}"
            return
        fi
        if echo "$resp" | grep -q '"hasIndexingErrors":true'; then
            log_error "索引报错（hasIndexingErrors=true），请到 Studio 面板查看"
            return 1
        fi

        printf '\r  waiting... %s' "$(date +%H:%M:%S)"
        sleep 30
    done

    echo ""
    log_warn "同步等待超时（${SYNC_TIMEOUT_MINUTES} 分钟），请到 Studio 面板确认"
    return 1
}

verify_sync() {
    log_info "Subgraph verification checklist:"
    echo "  [ ] Subgraph deployed successfully"
    echo "  [ ] Syncing to latest block"
    echo "  [ ] No indexing errors"
    echo "  [ ] Query endpoint responding"
    log_info "Verify at: https://thegraph.com/studio/"
}

# ═══════════════════════════════════════════════════════════════════
# 主流程
# ═══════════════════════════════════════════════════════════════════
main() {
    echo "═══════════════════════════════════════════════════════════════"
    echo "  FidesOrigin Subgraph Auto-Sync"
    echo "═══════════════════════════════════════════════════════════════"
    echo "  Subgraph Name: $SUBGRAPH_NAME"
    echo "  Network:       $NETWORK"
    echo "  Dry Run:       $DRY_RUN"
    echo "  Wait for Sync: $WAIT_FOR_SYNC"
    echo ""

    log_info "Checking prerequisites..."
    check_command node || exit 1
    check_command graph || {
        log_error "graph CLI not installed"
        log_info "Install with: npm install -g @graphprotocol/graph-cli"
        exit 1
    }
    echo ""

    sync_config
    run_codegen
    run_build
    deploy_to_studio
    wait_for_sync
    verify_sync

    echo ""
    echo "═══════════════════════════════════════════════════════════════"
    echo "  Subgraph Auto-Sync Complete!"
    echo "═══════════════════════════════════════════════════════════════"
}

main "$@"
