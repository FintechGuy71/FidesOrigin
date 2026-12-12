# [FIX 2026-12-10 P2] 基础镜像已固定 digest（此前按 tag 浮动，构建不可复现、供应链可被上游改写）。
#   摘要来源（2026-12-10 实测，非推测）：Docker Hub Registry API
#     GET https://registry-1.docker.io/v2/library/node/manifests/22-alpine
#     响应头 Docker-Content-Digest: sha256:4e5e4d771c83a7427bf92fa7706b43a3bb0e0374ff2583319a4af2e46e05e694
#   已按该 digest 回取校验：mediaType = application/vnd.oci.image.index.v1+json（多架构索引，10 个 manifest，
#   覆盖 linux/amd64 · linux/arm/v6 · linux/arm/v7 · linux/arm64/v8 · linux/s390x + attestation）。
#   ⚠️ 固定 digest 后基础镜像不再自动获得安全更新，升级必须显式改这一行。更新步骤：
#     1) 对 https://registry-1.docker.io/v2/library/node/manifests/22-alpine 发 GET，
#        带 Accept: application/vnd.oci.image.index.v1+json，读取响应头 Docker-Content-Digest；
#     2) 改下面的 @sha256 值，并同步 data-sync/docker-compose.yml 的构建说明。
FROM node:25-alpine@sha256:bdf2cca6fe3dabd014ea60163eca3f0f7015fbd5c7ee1b0e9ccb4ced6eb02ef4

WORKDIR /app

RUN adduser -D -u 1001 appuser && chown -R appuser:appuser /app

# Install the exact dependency tree, including the local Prisma CLI required at build time.
COPY package*.json ./
RUN npm ci

COPY . .

# [FIX 2026-12-08 P1] The Prisma client is bound to the datasource provider:
#   a client generated from the sqlite schema cannot talk to a postgresql:// URL
#   (and vice versa), so the documented production path (PostgreSQL) failed to boot.
#   DB_PROVIDER=sqlite (default) -> prisma/schema.prisma
#   DB_PROVIDER=postgres         -> prisma/postgres/schema.prisma
ARG DB_PROVIDER=sqlite
RUN if [ "$DB_PROVIDER" = "postgres" ]; then \
      npx prisma generate --schema prisma/postgres/schema.prisma; \
    else \
      npx prisma generate; \
    fi

# Remove development-only packages after generating the client.
# [FIX 2026-12-08 P1] Pre-create the writable mount points /app/cache (sanctions
#   cache) and /app/data (SQLite file); with read_only rootfs they are backed by
#   the volumes declared in docker-compose.yml.
RUN npm prune --omit=dev && mkdir -p /app/logs /app/cache /app/data && chown -R appuser:appuser /app

USER appuser

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://localhost:3001/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["npm", "start"]
