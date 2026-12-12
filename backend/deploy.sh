#!/bin/bash
# ============================================================
# FidesOrigin 一键部署脚本
# 在 VPS 上执行: ./deploy.sh
# ============================================================

set -euo pipefail

# 颜色输出
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
NC='\033[0m' # No Color

# 配置
PROJECT_NAME="FidesOrigin"
BACKEND_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
COMPOSE_FILE="docker-compose.prod.yml"
HEALTH_RETRIES=30
HEALTH_INTERVAL=2

# ==================== 工具函数 ====================

log_info() {
    echo -e "${BLUE}[INFO]${NC} $1"
}

log_success() {
    echo -e "${GREEN}[SUCCESS]${NC} $1"
}

log_warn() {
    echo -e "${YELLOW}[WARN]${NC} $1"
}

log_error() {
    echo -e "${RED}[ERROR]${NC} $1"
}

# 检查命令是否存在（参数只能是**单个可执行文件名**）
# [P0 FIX 2026-12-08] 原实现被用来检查 "docker compose"（含空格）：
# command -v 会把整串当成一个命令名去 PATH 里查找，永远找不到 → 脚本在做任何
# 事之前就 exit 1，文档化的一键部署 100% 失败。
check_command() {
    if ! command -v "$1" &> /dev/null; then
        log_error "$1 未安装，请先安装"
        exit 1
    fi
}

# 检查 Docker Compose v2 是否可用
# [P0 FIX 2026-12-08] 真实子命令探测：只有 `docker compose version` 成功，
# 才认为 Compose v2 可用（只装了 v1 插件或独立 docker-compose 二进制时会失败）。
check_docker_compose() {
    if ! docker compose version >/dev/null 2>&1; then
        log_error "Docker Compose v2 未安装或不可用（docker compose version 执行失败）"
        log_error "请安装 Compose v2：https://docs.docker.com/compose/install/"
        exit 1
    fi
    log_success "Docker Compose v2 可用"
}

# 读取 backend/.env 中某个变量的值
# 不 source 整个 .env，避免密码里的特殊字符引发 shell 解析错误。
read_env_value() {
    local key="$1"
    local default_value="$2"
    local value=""
    if [[ -f "$BACKEND_DIR/.env" ]]; then
        # `|| true`：grep 无匹配时退出码为 1，配合 set -euo pipefail 会让脚本
        # 在这里静默退出（pipefail 会把 grep 的失败码带出管道）。
        value=$(grep -E "^[[:space:]]*${key}=" "$BACKEND_DIR/.env" | tail -n 1 | cut -d= -f2- | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//' -e 's/^"//' -e 's/"$//' || true)
    fi
    if [[ -z "$value" ]]; then
        value="$default_value"
    fi
    printf '%s' "$value"
}

# TLS 证书预检（fail-closed）
# [P0 FIX 2026-12-08] nginx 的 ssl_certificate 是强制项：证书缺失时 nginx 会
# 拒绝启动（不会退化成明文 HTTP 对外提供服务）。这里提前给出可操作的报错，
# 避免部署到一半才发现 nginx 崩溃重启。
check_tls_certificates() {
    local cert_file
    local key_file
    cert_file=$(read_env_value SSL_CERT_FILE "$BACKEND_DIR/ssl/cert.pem")
    key_file=$(read_env_value SSL_KEY_FILE "$BACKEND_DIR/ssl/key.pem")
    if [[ ! -s "$cert_file" ]]; then
        log_error "TLS 证书缺失或为空：$cert_file"
        log_error "生产部署必须提供 TLS 证书；nginx 在无证书时会拒绝启动（不会降级为明文 HTTP）"
        log_error "请将证书放到 backend/ssl/cert.pem 与 backend/ssl/key.pem，或在 .env 中设置 SSL_CERT_FILE / SSL_KEY_FILE"
        exit 1
    fi
    if [[ ! -s "$key_file" ]]; then
        log_error "TLS 私钥缺失或为空：$key_file"
        log_error "请将私钥放到 backend/ssl/key.pem，或在 .env 中设置 SSL_KEY_FILE"
        exit 1
    fi
    log_success "TLS 证书就绪：$cert_file"
}

# 健康检查
health_check() {
    local url="$1"
    local retries=${2:-$HEALTH_RETRIES}
    local interval=${3:-$HEALTH_INTERVAL}

    log_info "等待后端服务就绪..."
    for i in $(seq 1 $retries); do
        if curl -sf "$url" &>/dev/null; then
            log_success "服务健康检查通过: $url"
            return 0
        fi
        echo -n "."
        sleep $interval
    done
    echo ""
    log_error "健康检查失败: $url"
    return 1
}

# 显示部署信息
show_info() {
    echo ""
    echo "========================================"
    echo -e "${GREEN}${PROJECT_NAME} 部署完成${NC}"
    echo "========================================"
    echo ""
    echo "服务状态:"
    docker compose -f "$COMPOSE_FILE" ps
    echo ""
    echo "访问地址:"
    echo "  - API 文档:  http://your-domain.com/docs (开发环境)"
    echo "  - 健康检查:  http://your-domain.com/health"
    echo "  - 版本信息:  http://your-domain.com/api/version"
    echo ""
    echo "常用命令:"
    echo "  查看日志:    docker compose -f $COMPOSE_FILE logs -f backend"
    echo "  重启服务:    docker compose -f $COMPOSE_FILE restart backend"
    echo "  进入容器:    docker compose -f $COMPOSE_FILE exec backend sh"
    echo "  数据库迁移:  docker compose -f $COMPOSE_FILE --profile migration run --rm migration"
    echo "  备份数据:    docker compose -f $COMPOSE_FILE exec postgres pg_dump -U fidesorigin fidesorigin > backup.sql"
    echo ""
}

# ==================== 主流程 ====================

echo "========================================"
echo -e "${BLUE}${PROJECT_NAME} 生产部署脚本${NC}"
echo "========================================"
echo ""

# 1. 检查环境
# [P0 FIX 2026-12-08] 拆成两步：command -v 只查可执行文件名（docker），
# Compose v2 用真实子命令探测（docker compose version）。
check_command docker
check_docker_compose
check_command curl

# 2. 检查 .env 文件
if [[ ! -f "$BACKEND_DIR/.env" ]]; then
    log_warn ".env 文件不存在，从 .env.example 复制"
    if [[ -f "$BACKEND_DIR/.env.example" ]]; then
        cp "$BACKEND_DIR/.env.example" "$BACKEND_DIR/.env"
        log_error "请先编辑 .env 文件，填入实际的安全密钥和密码后再运行"
        exit 1
    else
        log_error ".env.example 文件也不存在，无法继续部署"
        exit 1
    fi
fi

# 2.1 预检 TLS 证书
# [P0 FIX 2026-12-08] nginx 没有证书会拒绝启动；提前失败并给出可操作提示。
check_tls_certificates

# 3. 检查是否在生产环境
cd "$BACKEND_DIR"

# 4. 拉取最新代码（如果当前目录是 git 仓库）
if [[ -d "$BACKEND_DIR/../.git" ]]; then
    log_info "拉取最新代码..."
    cd "$BACKEND_DIR/.."
    git pull origin main || git pull origin master || log_warn "Git pull 失败，使用本地代码继续"
    cd "$BACKEND_DIR"
else
    log_warn "非 Git 仓库，跳过代码拉取"
fi

# 5. 构建镜像
log_info "构建 Docker 镜像..."
docker compose -f "$COMPOSE_FILE" build --no-cache backend migration

# 6. 只启动数据库与缓存
# [AUDIT 2026-12-09 P2] 原实现直接 `up -d` 启动全栈，再在已运行的 backend 容器里
# exec alembic upgrade head —— schema 变更落在实时流量之下，迁移失败时 API 已经用
# 旧 schema 对外服务过请求。现在先只起 postgres / redis，迁移成功后才启动 backend。
log_info "启动数据库与缓存..."
docker compose -f "$COMPOSE_FILE" up -d postgres redis

# 7. 等待 PostgreSQL 就绪（pg_isready 轮询，替代原来的固定 sleep 5）
log_info "等待数据库就绪..."
DB_USER_VALUE=$(read_env_value DB_USER fidesorigin)
DB_NAME_VALUE=$(read_env_value DB_NAME fidesorigin)
DB_READY=0
for i in $(seq 1 30); do
    if docker compose -f "$COMPOSE_FILE" exec -T postgres \
        pg_isready -U "$DB_USER_VALUE" -d "$DB_NAME_VALUE" >/dev/null 2>&1; then
        DB_READY=1
        log_success "PostgreSQL 已就绪（第 $i 次探测）"
        break
    fi
    sleep 2
done
if [[ "$DB_READY" -ne 1 ]]; then
    log_error "PostgreSQL 30 次探测（60 秒）仍未就绪，部署中止"
    docker compose -f "$COMPOSE_FILE" logs --tail=50 postgres || true
    exit 1
fi

# 7.1 迁移前备份
# [AUDIT 2026-12-09 P2] 原实现没有任何迁移前备份：迁移失败会留下半迁移的库，而
# 后面的 image prune 又会删掉上一个 backend 镜像（回滚产物）。这里先 pg_dump。
BACKUP_DIR="$BACKEND_DIR/backups"
mkdir -p "$BACKUP_DIR"
BACKUP_FILE="$BACKUP_DIR/pre-migrate-$(date +%Y%m%d-%H%M%S).sql.gz"
log_info "迁移前备份数据库 -> $BACKUP_FILE"
if docker compose -f "$COMPOSE_FILE" exec -T postgres \
    pg_dump -U "$DB_USER_VALUE" -d "$DB_NAME_VALUE" --clean --if-exists | gzip > "$BACKUP_FILE"; then
    log_success "备份完成：$BACKUP_FILE"
else
    log_error "pg_dump 失败，部署中止（迁移前必须有可用备份）"
    exit 1
fi

# 8. 执行数据库迁移（在 backend 启动之前）
log_info "执行数据库迁移 (Alembic)..."
# [P0 FIX 2026-12-08] 原实现吞掉 Alembic 的错误输出（2>/dev/null），失败后回退到
# init_db()（create_all）：生产库会产生**没有 alembic_version** 的表，下次部署
# 真正的 alembic upgrade head 会因表已存在而永久失败，003 的链上重命名也不会生效。
# 现在迁移失败直接中止部署，不再回退。
# [AUDIT 2026-12-09 P2] 改用一次性 migration 服务（profiles: [migration]），
# 不再 exec 进已在对外服务的 backend 容器。
if docker compose -f "$COMPOSE_FILE" --profile migration run --rm migration; then
    log_success "数据库迁移完成"
else
    log_error "Alembic 迁移失败，部署已中止（不会回退到 create_all，避免生成缺少 alembic_version 的表）"
    log_error "排查：docker compose -f $COMPOSE_FILE logs --tail=100 postgres"
    log_error "回滚：gunzip -c $BACKUP_FILE | docker compose -f $COMPOSE_FILE exec -T postgres psql -U $DB_USER_VALUE -d $DB_NAME_VALUE"
    exit 1
fi

# 8.1 启动其余服务（backend / nginx）
log_info "启动后端与 Nginx..."
docker compose -f "$COMPOSE_FILE" up -d

# 9. 健康检查
log_info "执行健康检查..."
if health_check "http://localhost:8000/health"; then
    log_success "后端服务正常运行"
else
    log_error "后端服务未通过健康检查，查看日志:"
    docker compose -f "$COMPOSE_FILE" logs --tail=50 backend
    exit 1
fi

# 10. 检查就绪状态
if health_check "http://localhost:8000/ready" 10 2; then
    log_success "后端服务已就绪"
else
    log_warn "就绪检查未通过，可能 Redis 连接有问题"
fi

# 11. 保留旧镜像（回滚产物）
# [AUDIT 2026-12-09 P2] 原实现 `docker image prune -f` 会删掉上一个 backend 镜像
# （rebuild 之后旧镜像变成 dangling），回滚路径被销毁。改为不清理；需要回收空间时
# 由运维在确认当前版本稳定之后手动执行 `docker image prune`。
log_info "跳过旧镜像清理（保留回滚产物）"

# 12. 显示结果
show_info

log_success "部署脚本执行完毕"
