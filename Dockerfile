# [FIX 2026-12-10 P2] The default is now digest-pinned. It used to be the floating tag
# `node:22-alpine`, so any upstream re-push silently changed the build inputs.
# Digest fetched 2026-12-10 from the Docker Hub Registry API and re-verified by fetching it
# back by digest (mediaType application/vnd.oci.image.index.v1+json, multi-arch).
# CI may still override with --build-arg BASE_IMAGE=node:22-alpine@sha256:<newer-digest>.
# ⚠️ A pinned digest does not receive security updates automatically — bump it deliberately.
ARG BASE_IMAGE=node:22-alpine@sha256:4e5e4d771c83a7427bf92fa7706b43a3bb0e0374ff2583319a4af2e46e05e694

# ── Build Stage ───────────────────────────────────────────────────────
FROM ${BASE_IMAGE} AS builder

WORKDIR /app

# Install build dependencies (for native modules)
RUN apk add --no-cache python3 make g++

# Copy dependency manifests
COPY data-publisher/package*.json ./
COPY data-publisher/tsconfig.json ./

# Install dependencies
RUN npm ci

# Copy source code (src + scripts)
COPY data-publisher/src ./src
COPY data-publisher/scripts ./scripts

# Build TypeScript
RUN npm run build

# ── Production Stage ──────────────────────────────────────────────────
FROM ${BASE_IMAGE} AS production

# Security: run as non-root
RUN addgroup -g 1001 -S fides && \
    adduser -u 1001 -S fides -G fides

WORKDIR /app

# Install production dependencies only
COPY data-publisher/package*.json ./
# D1-AUDIT1-086 fix: use --omit=dev instead of deprecated --only=production
RUN npm ci --omit=dev && npm cache clean --force

# Copy built artifacts from builder
COPY --from=builder /app/dist ./dist

# Create logs directory
RUN mkdir -p /app/logs && chown -R fides:fides /app

USER fides

EXPOSE 9090

# [Medium Fix #57] NODE_ENV=production is explicitly set for security.
# This disables development-only code paths that may skip authentication.
ENV NODE_ENV=production
ENV LOG_LEVEL=info

HEALTHCHECK --interval=30s --timeout=10s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://localhost:9090/health').then(r => r.ok ? process.exit(0) : process.exit(1)).catch(() => process.exit(1))"

CMD ["node", "dist/src/index.js"]
