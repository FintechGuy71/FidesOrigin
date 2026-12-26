# Node 24 LTS. Pin the multi-platform index verified against docker-library/repo-info.
# https://github.com/docker-library/repo-info/blob/master/repos/node/remote/24-alpine.md
FROM node:26-alpine@sha256:5f34ae846dc28d3666d2929d94301a3cf79ca946c36f467525ee869dfb171e33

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
      npm run db:generate:pg; \
    else \
      npm run db:generate; \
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
