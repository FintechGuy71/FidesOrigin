# ============================================================
# FidesOrigin Backend Dockerfile
# Multi-stage build for production deployment
# ============================================================

# ---------------- Stage 1: Builder ----------------
# Both stages use the same multi-platform index for Python 3.13.
# https://github.com/docker-library/repo-info/blob/master/repos/python/remote/3.13-slim.md
# ⚠️ A pinned digest does not receive security updates automatically — bump it deliberately.
FROM python:3.15-slim@sha256:0f67aa500f18586fe4e9bb124c4431661e28e5254fddab76027fc8b8fc751b8a AS builder

WORKDIR /app

# Install build dependencies
RUN apt-get update && apt-get install -y --no-install-recommends \
    gcc \
    libpq-dev \
    && rm -rf /var/lib/apt/lists/*

# Install Python dependencies into a virtual environment
RUN python -m venv /opt/venv
ENV PATH="/opt/venv/bin:$PATH"

COPY requirements.txt .
RUN pip install --no-cache-dir --upgrade pip && \
    pip install --no-cache-dir -r requirements.txt

# ---------------- Stage 2: Production ----------------
FROM python:3.15-slim@sha256:0f67aa500f18586fe4e9bb124c4431661e28e5254fddab76027fc8b8fc751b8a AS production

LABEL maintainer="FidesOrigin DevOps"
LABEL description="FidesOrigin Backend - Blockchain Risk Detection API"

WORKDIR /app

# Install runtime dependencies only
RUN apt-get update && apt-get install -y --no-install-recommends \
    libpq5 \
    && rm -rf /var/lib/apt/lists/*

# Health check — use Python (already in image) instead of curl to reduce attack surface
# [K3-Audit Fix] Remove curl from production image; use Python built-in for health checks

# Copy virtual environment from builder
COPY --from=builder /opt/venv /opt/venv
ENV PATH="/opt/venv/bin:$PATH"
# Render overrides CMD. Keep the control socket off even with its custom worker count.
ENV GUNICORN_CMD_ARGS="--no-control-socket"

# Create non-root user for security
RUN groupadd -r appgroup && useradd -r -g appgroup appuser

# Copy application code
COPY app/ ./app/
COPY alembic/ ./alembic/
COPY alembic.ini .
COPY requirements.txt .

# Set proper ownership
RUN chown -R appuser:appgroup /app

# Switch to non-root user
USER appuser

# Expose the application port
EXPOSE 8000

# Keep the probe on loopback and supply a Host allowed by TrustedHostMiddleware.
HEALTHCHECK --interval=30s --timeout=10s --start-period=30s --retries=3 \
    CMD python -c "from http.client import HTTPConnection; c = HTTPConnection('127.0.0.1', 8000, timeout=5); c.request('GET', '/health', headers={'Host': 'api.fidesorigin.com'}); raise SystemExit(c.getresponse().status != 200)"

# Run with Gunicorn + Uvicorn workers for production
# Using 2*CPU+1 workers as recommended
# [AUDIT 2026-12-09 P3] worker 回收：原实现固定 4 个 worker 且无 --max-requests，
# 长跑后 worker 内存只增不减、连接句柄不释放。--max-requests-jitter 避免 4 个
# worker 同时重启造成瞬时容量塌陷。worker 数仍固定为 4（未改为按 CPU 推导：
# 容器内 CPU 配额与宿主机核数不一致，2*CPU+1 在文档化的 2 核 VPS 上会超订）。
# --graceful-timeout 60：worker 回收会触发 lifespan shutdown（app/main.py 的
# finally -> shutdown_container -> ws_manager.close_all()，向所有 WebSocket
# 客户端发 1001 Server shutting down）。默认 30s 不够 close_all 并发关闭最多
# 400 条连接（CLOSE_TIMEOUT_SECONDS=5/条）。
# 注意：--max-requests 会周期性断开长连 WebSocket，客户端必须能自动重连。
# The container doesn't use gunicornc, and appuser has no writable home.
CMD ["gunicorn", \
     "--no-control-socket", \
     "-k", "uvicorn.workers.UvicornWorker", \
     "-w", "4", \
     "--bind", "0.0.0.0:8000", \
     "--access-logfile", "-", \
     "--error-logfile", "-", \
     "--log-level", "info", \
     "--timeout", "60", \
     "--keep-alive", "5", \
     "--max-requests", "1000", \
     "--max-requests-jitter", "100", \
     "--graceful-timeout", "60", \
     "app.main:app"]
