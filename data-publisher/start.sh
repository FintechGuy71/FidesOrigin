#!/bin/bash
# FidesOrigin Data Publisher — 安全启动脚本
# 支持从多种密码管理器读取私钥，绝不硬编码
#
# Usage:
#   ./start.sh                    # 自动检测密码管理器
#   ./start.sh --env              # 从环境变量读取
#   ./start.sh --1password        # 从 1Password CLI 读取
#   ./start.sh --keychain         # 从 macOS Keychain 读取
#   ./start.sh --pass             # 从 pass (Unix 密码管理器) 读取
#   ./start.sh --bitwarden        # 从 Bitwarden CLI 读取
#   ./start.sh --file <path>      # 从指定文件读取（仅用于测试，不推荐）
#   ./start.sh --shred-key-file   # 服务成功启动后销毁 --file 读取的密钥文件

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_NAME="fidesorigin-data-publisher"

# [Audit 2026-12-08 P1] tsconfig.json uses "rootDir": "." and includes
# src/**, so tsc emits dist/src/index.js (package.json "main"/"start" and the
# Dockerfile CMD use the same path). The old "dist/index.js" did not exist.
ENTRYPOINT="dist/src/index.js"

# Key file to destroy AFTER a successful start (only with --shred-key-file).
KEY_FILE_TO_SHRED=""

echo "═══════════════════════════════════════════════════════"
echo "  FidesOrigin Data Publisher — Secure Startup"
echo "═══════════════════════════════════════════════════════"

# ============================================
# 检测钱包地址（用于验证私钥正确性）
# 从环境变量读取，支持本地覆盖；生产环境由 CI/CD 或 Secret Manager 注入
EXPECTED_ADDRESS="${EXPECTED_ADDRESS:-0x5F6Ae278e7a62E64F9F467a91B693f372b84a374}"

# ============================================
# 帮助信息
# ============================================
show_help() {
    cat <<EOF
用法: ./start.sh [选项]

选项:
  --env              从 PUBLISHER_PRIVATE_KEY 环境变量读取
  --1password        从 1Password CLI 读取 (op://vault/item/field)
  --keychain         从 macOS Keychain 读取
  --pass             从 pass (Unix 密码管理器) 读取
  --bitwarden        从 Bitwarden CLI 读取
  --file <path>      从指定文件读取（不推荐用于生产）
  --shred-key-file   服务成功启动后销毁 --file 读取的密钥文件
  --help             显示此帮助

环境变量:
  PUBLISHER_PRIVATE_KEY    私钥（仅在 --env 模式下使用）
  ONEPASSWORD_ITEM         1Password 项路径 (如: "op://FidesOrigin/publisher/private-key")
  KEYCHAIN_SERVICE         macOS Keychain service 名称
  PASS_PATH                pass 存储路径 (如: "fintech/fidesorigin/publisher")
  BITWARDEN_ITEM           Bitwarden 项名称
  DRY_RUN                  是否启用干运行模式 (默认: true — 脚本会 export 给服务)
  NODE_ENV                 服务运行环境 (production 时禁止明文私钥)
  ALLOW_LOCAL_SIGNER       明文私钥的显式开关 (仅 development/test 需要 =true)
  EXPECTED_ADDRESS         期望的钱包地址（不匹配时拒绝启动）
  ALLOW_ADDRESS_MISMATCH   允许地址不匹配时继续启动 (true)

示例:
  ./start.sh --env                          # 从环境变量启动（默认 DRY_RUN=true）
  DRY_RUN=false ./start.sh --env            # 真实写链（必须显式关闭干运行）
  ONEPASSWORD_ITEM="op://Dev/fidesorigin/key" ./start.sh --1password
  ./start.sh --pass                         # 从 pass 读取
EOF
}

# ============================================
# 验证私钥并导出地址
# ============================================
verify_key() {
    local key="$1"
    local source="$2"

    # [Audit 2026-12-08 P1] 先做格式校验。私钥通过 stdin 传给 node，
    # 绝不再拼接进 node -e 的程序字符串：那样私钥会出现在进程表
    # (argv 对本机所有用户可见)，而且会被当成 JavaScript 代码解析。
    if ! [[ "$key" =~ ^0x[0-9a-fA-F]{64}$ ]]; then
        echo "❌ 私钥格式无效 (期望 0x + 64 位十六进制)"
        return 1
    fi

    echo "验证私钥来源: $source..."

    local address
    if ! address=$(printf '%s' "$key" | (cd "$SCRIPT_DIR" && node -e '
        const fs = require("fs");
        const { Wallet } = require("ethers");
        let key = "";
        try {
            key = fs.readFileSync(0, "utf-8").trim();
            console.log(new Wallet(key).address);
        } catch (e) {
            console.error("Invalid private key: " + e.message);
            process.exit(1);
        }
    ' 2>&1)); then
        echo "❌ 私钥验证失败: $address"
        return 1
    fi

    echo "  钱包地址: $address"

    # 验证是否匹配预期地址
    if [ "$address" != "$EXPECTED_ADDRESS" ]; then
        echo "⚠️  警告: 钱包地址不匹配!"
        echo "  预期: $EXPECTED_ADDRESS"
        echo "  实际: $address"
        echo ""

        if [ "${ALLOW_ADDRESS_MISMATCH:-false}" = "true" ]; then
            echo "⚠️  ALLOW_ADDRESS_MISMATCH=true — 忽略地址不匹配并继续"
        elif [ -t 0 ]; then
            read -p "是否继续? (y/N) " -n 1 -r
            echo
            if [[ ! $REPLY =~ ^[Yy]$ ]]; then
                exit 1
            fi
        else
            echo "❌ 非交互式环境无法确认地址不匹配，已拒绝启动。"
            echo "   如需继续: EXPECTED_ADDRESS=<实际地址> 或 ALLOW_ADDRESS_MISMATCH=true"
            exit 1
        fi
    fi

    echo "✅ 私钥验证通过"
    export PUBLISHER_ADDRESS="$address"
    return 0
}

# ============================================
# 从环境变量读取
# ============================================
load_from_env() {
    if [ -z "${PUBLISHER_PRIVATE_KEY:-}" ]; then
        echo "❌ PUBLISHER_PRIVATE_KEY 环境变量未设置"
        echo "  export PUBLISHER_PRIVATE_KEY=0x..."
        exit 1
    fi

    verify_key "$PUBLISHER_PRIVATE_KEY" "环境变量"
}

# ============================================
# 从 1Password 读取
# ============================================
load_from_1password() {
    if ! command -v op &> /dev/null; then
        echo "❌ 1Password CLI (op) 未安装"
        echo "  安装: https://developer.1password.com/docs/cli/get-started/"
        exit 1
    fi

    if [ -z "${ONEPASSWORD_ITEM:-}" ]; then
        echo "❌ ONEPASSWORD_ITEM 环境变量未设置"
        echo "  例如: export ONEPASSWORD_ITEM='op://vault/item/field'"
        exit 1
    fi

    echo "从 1Password 读取私钥..."
    local key
    key=$(op read "$ONEPASSWORD_ITEM" 2>&1) || {
        echo "❌ 从 1Password 读取失败: $key"
        exit 1
    }

    verify_key "$key" "1Password"
    export PUBLISHER_PRIVATE_KEY="$key"
}

# ============================================
# 从 macOS Keychain 读取
# ============================================
load_from_keychain() {
    if ! command -v security &> /dev/null; then
        echo "❌ security 命令不可用（仅 macOS）"
        exit 1
    fi

    local service="${KEYCHAIN_SERVICE:-fidesorigin-publisher}"
    echo "从 Keychain 读取私钥 (service: $service)..."

    local key
    key=$(security find-generic-password -s "$service" -w 2>&1) || {
        echo "❌ 从 Keychain 读取失败"
        echo "  请先添加私钥: security add-generic-password -s '$service' -a 'publisher' -w '0x...'"
        exit 1
    }

    verify_key "$key" "macOS Keychain"
    export PUBLISHER_PRIVATE_KEY="$key"
}

# ============================================
# 从 pass (Unix 密码管理器) 读取
# ============================================
load_from_pass() {
    if ! command -v pass &> /dev/null; then
        echo "❌ pass 未安装"
        echo "  安装: https://www.passwordstore.org/"
        exit 1
    fi

    if [ -z "${PASS_PATH:-}" ]; then
        echo "❌ PASS_PATH 环境变量未设置"
        echo "  例如: export PASS_PATH='fintech/fidesorigin/publisher'"
        exit 1
    fi

    echo "从 pass 读取私钥 (path: $PASS_PATH)..."
    local key
    key=$(pass "$PASS_PATH" 2>&1) || {
        echo "❌ 从 pass 读取失败"
        echo "  请先添加: pass insert $PASS_PATH"
        exit 1
    }

    verify_key "$key" "pass"
    export PUBLISHER_PRIVATE_KEY="$key"
}

# ============================================
# 从 Bitwarden CLI 读取
# ============================================
load_from_bitwarden() {
    if ! command -v bw &> /dev/null; then
        echo "❌ Bitwarden CLI (bw) 未安装"
        echo "  安装: https://bitwarden.com/help/cli/"
        exit 1
    fi

    if [ -z "${BITWARDEN_ITEM:-}" ]; then
        echo "❌ BITWARDEN_ITEM 环境变量未设置"
        echo "  例如: export BITWARDEN_ITEM='fidesorigin-publisher'"
        exit 1
    fi

    echo "从 Bitwarden 读取私钥 (item: $BITWARDEN_ITEM)..."

    # Check if logged in
    bw status | grep -q "unlocked" || {
        echo "  Bitwarden 未解锁，尝试解锁..."
        bw unlock
    }

    local key
    key=$(bw get password "$BITWARDEN_ITEM" 2>&1) || {
        echo "❌ 从 Bitwarden 读取失败: $key"
        exit 1
    }

    verify_key "$key" "Bitwarden"
    export PUBLISHER_PRIVATE_KEY="$key"
}

# ============================================
# 从文件读取（不推荐生产环境）
# ============================================
load_from_file() {
    local filepath="${1:-}"

    if [ -z "$filepath" ]; then
        echo "❌ 请提供文件路径: --file /path/to/key"
        exit 1
    fi

    if [ ! -f "$filepath" ]; then
        echo "❌ 文件不存在: $filepath"
        exit 1
    fi

    # [Audit 2026-12-08 P1] 旧实现在这里立即 shred 掉密钥文件——早于私钥校验，
    # 也早于服务启动：输错路径/错链的密钥文件会被不可恢复地销毁。
    # 现在只在“校验通过且服务成功启动之后”才销毁（且必须显式 --shred-key-file）。
    echo "从文件读取私钥 (文件在验证通过前不会被删除)..."
    local key
    key=$(sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' "$filepath" | tr -d '\r\n')

    verify_key "$key" "文件"
    export PUBLISHER_PRIVATE_KEY="$key"
    KEY_FILE_TO_SHRED="$filepath"
}

# ============================================
# 自动检测密码管理器
# ============================================
auto_detect() {
    echo "自动检测密码管理器..."

    if command -v op &> /dev/null && [ -n "${ONEPASSWORD_ITEM:-}" ]; then
        echo "  检测到 1Password"
        load_from_1password
        return
    fi

    if command -v bw &> /dev/null && [ -n "${BITWARDEN_ITEM:-}" ]; then
        echo "  检测到 Bitwarden"
        load_from_bitwarden
        return
    fi

    if command -v pass &> /dev/null && [ -n "${PASS_PATH:-}" ]; then
        echo "  检测到 pass"
        load_from_pass
        return
    fi

    if command -v security &> /dev/null && [ -n "${KEYCHAIN_SERVICE:-}" ]; then
        echo "  检测到 macOS Keychain"
        load_from_keychain
        return
    fi

    if [ -n "${PUBLISHER_PRIVATE_KEY:-}" ]; then
        echo "  检测到环境变量"
        load_from_env
        return
    fi

    echo "❌ 未检测到密码管理器配置"
    echo ""
    echo "可选方案:"
    echo "  1. 设置 PUBLISHER_PRIVATE_KEY 环境变量"
    echo "  2. 安装并配置 1Password CLI (op) + ONEPASSWORD_ITEM"
    echo "  3. 安装并配置 Bitwarden CLI (bw) + BITWARDEN_ITEM"
    echo "  4. 安装并配置 pass + PASS_PATH"
    echo "  5. macOS 用户: 配置 Keychain + KEYCHAIN_SERVICE"
    echo ""
    show_help
    exit 1
}

# ============================================
# 健康检查（用于判断服务是否成功启动）
# ============================================
health_probe() {
    local host="$1"
    local port="$2"
    local url="http://${host}:${port}${MONITOR_HEALTH_PATH:-/health}"

    if command -v curl >/dev/null 2>&1; then
        curl -sf --max-time 3 "$url" >/dev/null 2>&1
    elif command -v wget >/dev/null 2>&1; then
        wget -q -T 3 -O /dev/null "$url" >/dev/null 2>&1
    else
        # 没有 HTTP 客户端：退化为“进程仍然存活”判定
        return 0
    fi
}

wait_for_ready() {
    local pid="$1"
    local host="${MONITOR_HOST:-127.0.0.1}"
    local port="${MONITOR_PORT:-9090}"
    local attempts="${STARTUP_TIMEOUT_SECONDS:-60}"
    local i=0

    while [ "$i" -lt "$attempts" ]; do
        if ! kill -0 "$pid" 2>/dev/null; then
            return 1
        fi
        if health_probe "$host" "$port"; then
            return 0
        fi
        sleep 1
        i=$((i + 1))
    done
    return 1
}

# ============================================
# 销毁密钥文件（仅在服务成功启动之后，且仅在显式要求时）
# ============================================
shred_key_file() {
    if [ -z "$KEY_FILE_TO_SHRED" ]; then
        return 0
    fi

    if [ "${SHRED_KEY_FILE:-false}" != "true" ]; then
        echo "⚠️  私钥文件仍然存在: $KEY_FILE_TO_SHRED"
        echo "   如需在服务启动后销毁它，请加上 --shred-key-file 重新启动。"
        return 0
    fi

    echo "🗑️  销毁私钥文件: $KEY_FILE_TO_SHRED"
    shred -u "$KEY_FILE_TO_SHRED" 2>/dev/null || rm -f "$KEY_FILE_TO_SHRED"
    KEY_FILE_TO_SHRED=""
}

# ============================================
# 启动服务
# ============================================
start_service() {
    echo ""
    echo "═══════════════════════════════════════════════════════"
    echo "  启动 Data Publisher"
    echo "═══════════════════════════════════════════════════════"
    echo ""

    cd "$SCRIPT_DIR"

    # [Audit 2026-12-08 P0] DRY_RUN 必须被 export：Node 服务从环境变量读取它
    # (src/config.ts -> getEnvBool('DRY_RUN', false))。旧实现只用了一个
    # shell 局部变量，服务实际按 false (真实写链) 运行，而横幅却宣称
    # “不会发送交易到链上”。现在横幅与实际行为一致。
    export DRY_RUN="${DRY_RUN:-true}"

    if [ "$DRY_RUN" = "true" ]; then
        echo "⚠️  DRY RUN 模式 — 不会发送交易到链上"
        echo "  确认正常后运行: DRY_RUN=false ./start.sh"
    else
        echo "🔴 LIVE 模式 — 交易会被真实发送到链上 (DRY_RUN=$DRY_RUN)"
    fi
    echo ""

    if [ ! -f "$ENTRYPOINT" ]; then
        echo "❌ 入口文件不存在: $SCRIPT_DIR/$ENTRYPOINT"
        echo "   请先执行: npm run build"
        exit 1
    fi

    # [Audit 2026-12-08 P1] 服务放到后台启动：只有在确认它真的起来之后，
    # 才允许销毁 --file 读取的密钥文件。
    node "$ENTRYPOINT" &
    local node_pid=$!
    trap 'kill -TERM "$node_pid" 2>/dev/null || true' INT TERM

    if ! wait_for_ready "$node_pid"; then
        echo "❌ 服务未能成功启动（进程退出或健康检查超时）"
        kill -TERM "$node_pid" 2>/dev/null || true
        exit 1
    fi

    echo "✅ 服务已启动 (pid=$node_pid)"
    shred_key_file

    wait "$node_pid"
}

# ============================================
# 主逻辑
# ============================================
main() {
    case "${1:-}" in
        --env|-e)
            load_from_env
            ;;
        --1password|-1)
            load_from_1password
            ;;
        --keychain|-k)
            load_from_keychain
            ;;
        --pass|-p)
            load_from_pass
            ;;
        --bitwarden|-b)
            load_from_bitwarden
            ;;
        --file|-f)
            load_from_file "${2:-}"
            ;;
        --shred-key-file)
            SHRED_KEY_FILE=true
            ;;
        --help|-h)
            show_help
            exit 0
            ;;
        "")
            auto_detect
            ;;
        *)
            echo "❌ 未知选项: $1"
            show_help
            exit 1
            ;;
    esac

    start_service
}

main "$@"
