-- CreateTable
CREATE TABLE "sync_histories" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "timestamp" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "source" TEXT NOT NULL,
    "addressesCount" INTEGER NOT NULL,
    "newCount" INTEGER NOT NULL,
    "updatedCount" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "details" TEXT,
    "merkleRoot" TEXT,
    "txHash" TEXT,
    "dataSourceId" TEXT,
    CONSTRAINT "sync_histories_dataSourceId_fkey" FOREIGN KEY ("dataSourceId") REFERENCES "data_source_configs" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "address_change_logs" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "timestamp" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "action" TEXT NOT NULL,
    "oldValue" TEXT,
    "newValue" TEXT,
    "reason" TEXT,
    "riskAddressId" TEXT NOT NULL,
    CONSTRAINT "address_change_logs_riskAddressId_fkey" FOREIGN KEY ("riskAddressId") REFERENCES "risk_addresses" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "sync_failures" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "source" TEXT NOT NULL,
    "recordId" TEXT NOT NULL,
    "error" TEXT NOT NULL,
    "retryCount" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    "nextRetryAt" DATETIME
);

-- CreateTable
CREATE TABLE "backup_records" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "timestamp" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "backupType" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "filePath" TEXT,
    "fileSize" INTEGER,
    "checksum" TEXT,
    "durationMs" INTEGER,
    "details" TEXT
);

-- CreateTable
CREATE TABLE "system_configs" (
    "id" TEXT NOT NULL PRIMARY KEY,
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "category" TEXT NOT NULL DEFAULT 'general',
    "updatedAt" DATETIME NOT NULL
);

-- CreateTable
CREATE TABLE "_RiskAddressToSyncHistory" (
    "A" TEXT NOT NULL,
    "B" TEXT NOT NULL,
    CONSTRAINT "_RiskAddressToSyncHistory_A_fkey" FOREIGN KEY ("A") REFERENCES "risk_addresses" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
    CONSTRAINT "_RiskAddressToSyncHistory_B_fkey" FOREIGN KEY ("B") REFERENCES "sync_histories" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);

-- AlterTable
ALTER TABLE "data_source_configs" ADD COLUMN "lastSyncCursor" TEXT;

-- AlterTable
ALTER TABLE "data_source_configs" ADD COLUMN "lastSyncMode" TEXT NOT NULL DEFAULT 'full';

-- CreateIndex
CREATE INDEX "risk_addresses_createdAt_idx" ON "risk_addresses"("createdAt");

-- CreateIndex
CREATE INDEX "risk_addresses_updatedAt_idx" ON "risk_addresses"("updatedAt");

-- CreateIndex
-- 注：schema.prisma 里写的是 @@unique([address, chain], name: "unique_address_chain")，
-- 但 Prisma 迁移引擎会把它规范化为默认名 <table>_<cols>_key（已用 prisma migrate dev
-- 实测确认）。这里必须用引擎实际生成的名字，否则 prisma migrate diff --from-migrations
-- 会一直报 RedefineIndex 漂移。
CREATE UNIQUE INDEX "risk_addresses_address_chain_key" ON "risk_addresses"("address", "chain");

-- CreateIndex
CREATE INDEX "sync_histories_timestamp_idx" ON "sync_histories"("timestamp");

-- CreateIndex
CREATE INDEX "sync_histories_source_idx" ON "sync_histories"("source");

-- CreateIndex
CREATE INDEX "sync_histories_status_idx" ON "sync_histories"("status");

-- CreateIndex
CREATE INDEX "sync_histories_dataSourceId_idx" ON "sync_histories"("dataSourceId");

-- CreateIndex
CREATE INDEX "address_change_logs_riskAddressId_idx" ON "address_change_logs"("riskAddressId");

-- CreateIndex
CREATE INDEX "address_change_logs_timestamp_idx" ON "address_change_logs"("timestamp");

-- CreateIndex
CREATE INDEX "address_change_logs_action_idx" ON "address_change_logs"("action");

-- CreateIndex
CREATE INDEX "sync_failures_source_status_idx" ON "sync_failures"("source", "status");

-- CreateIndex
CREATE INDEX "sync_failures_nextRetryAt_idx" ON "sync_failures"("nextRetryAt");

-- CreateIndex
CREATE INDEX "backup_records_timestamp_idx" ON "backup_records"("timestamp");

-- CreateIndex
CREATE INDEX "backup_records_backupType_idx" ON "backup_records"("backupType");

-- CreateIndex
CREATE INDEX "backup_records_status_idx" ON "backup_records"("status");

-- CreateIndex
CREATE UNIQUE INDEX "system_configs_key_key" ON "system_configs"("key");

-- CreateIndex
CREATE INDEX "system_configs_category_idx" ON "system_configs"("category");

-- CreateIndex
CREATE UNIQUE INDEX "_RiskAddressToSyncHistory_AB_unique" ON "_RiskAddressToSyncHistory"("A", "B");

-- CreateIndex
CREATE INDEX "_RiskAddressToSyncHistory_B_index" ON "_RiskAddressToSyncHistory"("B");
