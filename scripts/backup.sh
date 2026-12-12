#!/bin/bash
# ============================================
# FidesOrigin PostgreSQL 备份脚本
# K3 Audit Fix: GPG encrypted + S3 offsite + SHA256 checksums
# ============================================

set -euo pipefail
# [AUDIT FIX 2026-12-09] 备份文件不得是默认的 0644：生产库转储含全部风险事件、地址与
# 审计日志。umask 077 让 dump / .sql.gz / .gpg / .sha256 一律只有属主可读写。
umask 077

# 配置
BACKUP_DIR="/backups"
DB_NAME="${POSTGRES_DB:-fidesorigin}"
DB_USER="${POSTGRES_USER:-fidesorigin}"
DB_HOST="${POSTGRES_HOST:-postgres}"
# [K3-Audit Fix] Retention: 30 days for GDPR, 1 year for financial compliance
RETENTION_DAYS="${BACKUP_RETENTION_DAYS:-30}"
S3_BUCKET="${BACKUP_S3_BUCKET:-}"        # e.g. s3://fidesorigin-backups
S3_REGION="${BACKUP_S3_REGION:-us-east-1}"
GPG_PASSPHRASE="${BACKUP_GPG_PASSPHRASE:-}"
TIMESTAMP=$(date +"%Y%m%d_%H%M%S")
BACKUP_PLAIN="${BACKUP_DIR}/${DB_NAME}_${TIMESTAMP}.sql"
BACKUP_FILE="${BACKUP_DIR}/${DB_NAME}_${TIMESTAMP}.sql.gz"
BACKUP_ENCRYPTED="${BACKUP_DIR}/${DB_NAME}_${TIMESTAMP}.sql.gz.gpg"
CHECKSUM_FILE="${BACKUP_DIR}/${DB_NAME}_${TIMESTAMP}.sha256"

mkdir -p "${BACKUP_DIR}"

echo "[$(date '+%Y-%m-%d %H:%M:%S')] Starting backup of ${DB_NAME}..."

# 1. 创建备份
pg_dump -h "${DB_HOST}" -U "${DB_USER}" -d "${DB_NAME}" \
    --clean --if-exists \
    --create \
    --verbose \
    > "${BACKUP_PLAIN}"

# 2. 压缩
gzip -f "${BACKUP_PLAIN}"

# 3. GPG 加密 (AES256) —— 默认强制
# [AUDIT FIX 2026-12-09] 旧实现在未配置口令时只打印 WARNING 就继续，把【未加密】的生产库
# 转储留在磁盘上。现在默认 fail-closed；确实需要明文备份的部署必须显式设置
# BACKUP_ALLOW_UNENCRYPTED=true（与仓库里 ALLOW_LOCAL_SIGNER 同一范式）。
if [ -n "${GPG_PASSPHRASE}" ]; then
    echo "[$(date '+%Y-%m-%d %H:%M:%S')] Encrypting backup with GPG (AES256)..."
    gpg --batch --yes --passphrase "${GPG_PASSPHRASE}" \
        --symmetric --cipher-algo AES256 \
        --output "${BACKUP_ENCRYPTED}" \
        "${BACKUP_FILE}"
    rm -f "${BACKUP_FILE}"
    FINAL_BACKUP="${BACKUP_ENCRYPTED}"
elif [ "${BACKUP_ALLOW_UNENCRYPTED:-}" = "true" ]; then
    echo "[$(date '+%Y-%m-%d %H:%M:%S')] WARNING: BACKUP_ALLOW_UNENCRYPTED=true — backup is NOT encrypted!"
    FINAL_BACKUP="${BACKUP_FILE}"
else
    echo "[$(date '+%Y-%m-%d %H:%M:%S')] ERROR: BACKUP_GPG_PASSPHRASE is not set." >&2
    echo "    Refusing to leave a production database dump unencrypted on disk." >&2
    echo "    Set BACKUP_GPG_PASSPHRASE, or BACKUP_ALLOW_UNENCRYPTED=true to accept the risk." >&2
    exit 1
fi

# 4. 计算 SHA256 校验和
# [AUDIT FIX 2026-12-09] 旧实现在加密【之前】对 .sql.gz 算校验和，随后又把该文件删掉 ——
# 发布的校验和永远无法验证保留下来的产物。现在对最终产物计算。
# [AUDIT FIX 2026-12-09] 校验和里必须记【相对文件名】而不是绝对路径：从 S3 下载到别的目录后
# `sha256sum -c` 才能对上；写绝对路径会让校验永远失败。子 shell 里的 cd 不影响外层 cwd，
# 且 > 重定向在 cd 之前就已打开（CHECKSUM_FILE 是绝对路径）。
( cd "${BACKUP_DIR}" && sha256sum "$(basename "${FINAL_BACKUP}")" ) > "${CHECKSUM_FILE}"
echo "[$(date '+%Y-%m-%d %H:%M:%S')] SHA256 checksum: $(cat "${CHECKSUM_FILE}")"

# 5. 上传到 S3 (SSE-KMS)
if [ -n "${S3_BUCKET}" ]; then
    echo "[$(date '+%Y-%m-%d %H:%M:%S')] Uploading to S3 (${S3_BUCKET})..."
    # [AUDIT FIX 2026-12-09] 旧实现无条件传 --sse-kms-key-id "${BACKUP_KMS_KEY_ID:-}"，
    # 未配置时传空串，AWS CLI 直接报错并在 set -e 下让整个备份任务失败。
    if [ -n "${BACKUP_KMS_KEY_ID:-}" ]; then
        aws s3 cp "${FINAL_BACKUP}" "${S3_BUCKET}/$(basename ${FINAL_BACKUP})" \
            --region "${S3_REGION}" \
            --server-side-encryption aws:kms \
            --sse-kms-key-id "${BACKUP_KMS_KEY_ID}"
    else
        aws s3 cp "${FINAL_BACKUP}" "${S3_BUCKET}/$(basename ${FINAL_BACKUP})" \
            --region "${S3_REGION}" \
            --server-side-encryption aws:kms
    fi
    aws s3 cp "${CHECKSUM_FILE}" "${S3_BUCKET}/$(basename ${CHECKSUM_FILE})" \
        --region "${S3_REGION}"
    echo "[$(date '+%Y-%m-%d %H:%M:%S')] S3 upload complete."
else
    echo "[$(date '+%Y-%m-%d %H:%M:%S')] WARNING: S3_BUCKET not set — backup is local only."
fi

# 6. 清理旧备份 (本地)
echo "[$(date '+%Y-%m-%d %H:%M:%S')] Cleaning up local backups older than ${RETENTION_DAYS} days..."
find "${BACKUP_DIR}" -name "${DB_NAME}_*.sql.gz*" -mtime +${RETENTION_DAYS} -delete
find "${BACKUP_DIR}" -name "${DB_NAME}_*.sha256" -mtime +${RETENTION_DAYS} -delete

# 7. 清理旧 S3 对象 (保留期策略)
if [ -n "${S3_BUCKET}" ]; then
    echo "[$(date '+%Y-%m-%d %H:%M:%S')] S3 lifecycle policy should handle retention."
    echo "[$(date '+%Y-%m-%d %H:%M:%S')] Ensure S3 bucket has lifecycle rule: delete after ${RETENTION_DAYS} days."
fi

# 8. 验证清单
echo "[$(date '+%Y-%m-%d %H:%M:%S')] Current local backups:"
ls -lh "${BACKUP_DIR}"

echo "[$(date '+%Y-%m-%d %H:%M:%S')] Backup job completed successfully."
