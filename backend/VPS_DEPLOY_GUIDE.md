# FidesOrigin VPS 部署指南 — 一键闭环

## 前提
- 一台 Linux VPS（Ubuntu 22.04+）
- Docker + Docker Compose v2 已安装（`docker compose version` 必须可用）
- 域名已指向 VPS IP
- **TLS 证书已就绪**（见步骤 3：nginx 没有证书会拒绝启动，不会退化成明文 HTTP）

## 步骤

### 1. 在 VPS 上 clone 代码
```bash
git clone https://github.com/FintechGuy71/FidesOrigin.git
cd FidesOrigin
```

### 2. 配置环境变量
```bash
cd backend
cp .env.example .env
nano .env  # 编辑以下关键变量
```

**必须修改的变量**（变量名必须与 `backend/app/config.py` 的字段完全一致）：

```env
# ---------- 数据库（与 docker-compose.prod.yml 创建的库/用户一致） ----------
DB_HOST=postgres
DB_PORT=5432
DB_USER=fidesorigin
DB_PASSWORD=改成强密码
DB_NAME=fidesorigin
# 应用默认用 DB_* 拼装连接串（密码含 @ : / 等特殊字符也安全）。
# 若要显式写 URL，注意必须是**异步**驱动：
#   DATABASE_URL=postgresql+asyncpg://fidesorigin:<pw>@postgres:5432/fidesorigin
#   （postgresql:// 是同步驱动，create_async_engine 会直接报错；
#     Alembic 迁移同样走异步 URL）

# ---------- 应用密钥（注意：是 SECRET_KEY，不是 JWT_SECRET） ----------
# 应用从未读取 JWT_SECRET；漏配 SECRET_KEY 会在启动时被 validate_security() 拒绝。
SECRET_KEY=至少32位随机串
API_KEY=给外部调用方使用的 API Key
API_KEY_PEPPER=至少32位随机串
HMAC_SECRET=请求签名（HMAC）密钥
HMAC_ENABLED=true

# ---------- Admin 账号 ----------
ADMIN_USERNAME=admin
ADMIN_PASSWORD=至少12位+大小写+数字+特殊字符

# ---------- 受信任主机（漏配 → 自有域名的所有请求都是 400） ----------
# 逗号分隔；必须包含实际对外域名。
ALLOWED_HOSTS=api.example.com,example.com,www.example.com

# ---------- 可信代理（nginx→backend 拓扑必须声明） ----------
# 漏配时所有客户端共用一个 60 req/min 限流桶，一个客户端即可耗尽全站配额。
# 必须是 JSON 数组（与 backend/.env.example 写法一致）；
# 172.16.0.0/12 覆盖 docker-compose.prod.yml 中定义的 172.28.0.0/16。
TRUSTED_PROXIES=["172.16.0.0/12"]

# ---------- CORS（生产不允许 *） ----------
CORS_ORIGINS=https://example.com,https://www.example.com

# ---------- 链上只读配置（字段名与 config.py 一致） ----------
SEPOLIA_RPC_URL=https://ethereum-sepolia-rpc.publicnode.com
RISK_REGISTRY_ADDRESS=0x953f985f38f94d6159c0600d1f15D543895cE896
```

`app/config.py` 的 `validate_security()` 在生产环境会拒绝启动，缺任一项都会以明确的
错误信息退出（SECRET_KEY 长度、API_KEY_PEPPER 长度、ADMIN_PASSWORD 强度、
TRUSTED_PROXIES 为空等）。`docker-compose.prod.yml` 里的 `ALLOWED_HOSTS` 使用
`$ALLOWED_HOSTS:?...`：未配置时 compose 直接报错，不会静默上线一个处处 400 的部署。

### 3. 放置 TLS 证书（**必做**）
nginx 的 `ssl_certificate` 是强制项：**证书缺失时 nginx 拒绝启动**（fail-closed，
不会退化成明文 HTTP 对外提供服务），`deploy.sh` 也会在启动前预检并直接报错退出。

```bash
cd backend
mkdir -p ssl
# 把证书和私钥放进来（文件名与 nginx.conf / docker-compose.prod.yml 一致）
sudo cp /path/to/fullchain.pem ssl/cert.pem
sudo cp /path/to/privkey.pem   ssl/key.pem
chmod 600 ssl/key.pem
```

证书放在别处时，在 `.env` 里指定**宿主机**路径（compose 会挂载到容器内固定的
`/etc/nginx/ssl/cert.pem` 与 `/etc/nginx/ssl/key.pem`）：

```env
SSL_CERT_FILE=/etc/letsencrypt/live/example.com/fullchain.pem
SSL_KEY_FILE=/etc/letsencrypt/live/example.com/privkey.pem
```

用 certbot 申请证书：

```bash
sudo apt install certbot
sudo certbot certonly --standalone -d example.com -d www.example.com
# 再把上面的 SSL_CERT_FILE / SSL_KEY_FILE 指向 certbot 的输出目录
```

### 4. 一键部署
```bash
chmod +x deploy.sh
./deploy.sh
```

`deploy.sh` 依次执行：检查 docker / Docker Compose v2 / curl → 检查 .env → 预检 TLS
证书 → 构建镜像 → 启动服务 → 执行 `alembic upgrade head`（失败即中止，不会回退到
`create_all`）→ 健康检查。

### 5. 验证
```bash
# 查看服务状态
docker compose -f docker-compose.prod.yml ps

# 后端直连（8000 只监听 127.0.0.1）
curl http://localhost:8000/health

# 经 nginx（需带域名 Host；自签证书加 -k）
curl -k -H "Host: example.com" https://localhost/health
```

### 6. 配置域名
`backend/nginx.conf` 的 `server_name` 当前为 `_`（匹配所有域名）；如需固定域名，
把 HTTPS server 块的 `server_name _;` 改成实际域名，并同步写进 `ALLOWED_HOSTS`。

### 7. 更新（后续）
```bash
cd ~/FidesOrigin
git pull origin main
backend/deploy.sh
```

---

## 文件清单（已准备就绪）
- `backend/Dockerfile` — 后端容器
- `backend/docker-compose.prod.yml` — 生产编排（ALLOWED_HOSTS / TRUSTED_PROXIES / TLS 挂载）
- `backend/.env.example` — 环境变量模板
- `backend/deploy.sh` — 一键部署脚本
- `backend/nginx.conf` — 反向代理配置（TLS 路径 / WebSocket 代理头）
- `.github/workflows/publish-sdk.yml` — SDK 自动发布

## 注意事项
- 首次部署会下载 PostgreSQL 和 Redis 镜像，可能需要 2-3 分钟
- 默认端口：8000（API，仅本机）、5432（PostgreSQL，仅本机）、6379（Redis，仅本机）、80/443（Nginx）
- 确保防火墙放行 80/443 端口
- `ALLOWED_HOSTS` 必须包含实际对外域名，否则应用对所有请求返回 400
- `TRUSTED_PROXIES` 必须声明，否则所有客户端共用一个 60 req/min 限流桶
- 证书缺失时 nginx 拒绝启动 —— 这是有意的 fail-closed 行为，不会以明文 HTTP 对外服务
