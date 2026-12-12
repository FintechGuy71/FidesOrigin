# [HIGH Fix] Pin base image digest to prevent supply-chain attacks.
#
# [Audit 2026-12-07 #09 P2] The comment above claimed the digest pin was in
# place, but the default was the floating tag `node:22-alpine` — any new
# `node:22-alpine` push would silently change the build inputs. The default
# is now the digest-pinned multi-arch manifest list.
#
# In CI, override with:
#   --build-arg BASE_IMAGE=node:22-alpine@sha256:<digest>
ARG BASE_IMAGE=node:22-alpine@sha256:4e5e4d771c83a7427bf92fa7706b43a3bb0e0374ff2583319a4af2e46e05e694

FROM ${BASE_IMAGE} AS builder

WORKDIR /app

# Copy package files (including lock file for reproducible builds)
COPY package.json package-lock.json tsconfig.json ./
RUN npm ci

# Copy source code
COPY src/ ./src/
COPY scripts/ ./scripts/

# Build TypeScript
RUN npm run build

# Production image
FROM ${BASE_IMAGE}

# [Audit 2026-12-08 P1] The image never set NODE_ENV, so the "no plaintext
# private key in production" guarantee was inert inside the container (the
# guard only fired for NODE_ENV=production, and NODE_ENV defaulted to
# development). The production image is explicitly a production environment:
# a plaintext key now aborts the startup, KMS/Vault is required.
ENV NODE_ENV=production

WORKDIR /app

# Create non-root user
RUN addgroup -g 1001 -S publisher && \
    adduser -S publisher -u 1001

# Copy built files
COPY --from=builder /app/dist ./dist
COPY package.json package-lock.json ./

# [P2-Fix] Install only production dependencies to reduce image size
RUN npm ci --omit=dev && npm cache clean --force

# Create logs directory
RUN mkdir -p /app/logs && chown -R publisher:publisher /app

USER publisher

# Health check
HEALTHCHECK --interval=30s --timeout=10s --start-period=30s --retries=3 \
    CMD wget --quiet --tries=1 --spider http://localhost:9090/health || exit 1

EXPOSE 9090

CMD ["node", "dist/src/index.js"]
