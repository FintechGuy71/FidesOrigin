-- CreateTable
CREATE TABLE "risk_addresses" (
    "id" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "chain" TEXT NOT NULL DEFAULT 'ethereum',
    "category" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "riskScore" INTEGER NOT NULL DEFAULT 0,
    "tags" TEXT NOT NULL,
    "sources" TEXT NOT NULL,
    "metadata" TEXT,
    "syncedToChain" BOOLEAN NOT NULL DEFAULT false,
    "syncedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "risk_addresses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sync_histories" (
    "id" TEXT NOT NULL,
    "timestamp" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "source" TEXT NOT NULL,
    "addressesCount" INTEGER NOT NULL,
    "newCount" INTEGER NOT NULL,
    "updatedCount" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "details" TEXT,
    "merkleRoot" TEXT,
    "txHash" TEXT,
    "dataSourceId" TEXT,

    CONSTRAINT "sync_histories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sync_logs" (
    "id" TEXT NOT NULL,
    "timestamp" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "source" TEXT NOT NULL,
    "addressesCount" INTEGER NOT NULL,
    "newCount" INTEGER NOT NULL,
    "updatedCount" INTEGER NOT NULL,
    "status" TEXT NOT NULL,
    "details" TEXT,

    CONSTRAINT "sync_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "address_change_logs" (
    "id" TEXT NOT NULL,
    "timestamp" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "action" TEXT NOT NULL,
    "oldValue" TEXT,
    "newValue" TEXT,
    "reason" TEXT,
    "riskAddressId" TEXT NOT NULL,

    CONSTRAINT "address_change_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "data_source_configs" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "apiKey" TEXT,
    "apiUrl" TEXT,
    "lastSync" TIMESTAMP(3),
    "requestCount" INTEGER NOT NULL DEFAULT 0,
    "lastSyncCursor" TEXT,
    "lastSyncMode" TEXT NOT NULL DEFAULT 'full',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "data_source_configs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sync_failures" (
    "id" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "recordId" TEXT NOT NULL,
    "error" TEXT NOT NULL,
    "retryCount" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    "nextRetryAt" TIMESTAMP(3),

    CONSTRAINT "sync_failures_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "backup_records" (
    "id" TEXT NOT NULL,
    "timestamp" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "backupType" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "filePath" TEXT,
    "fileSize" INTEGER,
    "checksum" TEXT,
    "durationMs" INTEGER,
    "details" TEXT,

    CONSTRAINT "backup_records_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "system_configs" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "category" TEXT NOT NULL DEFAULT 'general',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "system_configs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "_RiskAddressToSyncHistory" (
    "A" TEXT NOT NULL,
    "B" TEXT NOT NULL
);

-- CreateIndex
CREATE UNIQUE INDEX "risk_addresses_address_key" ON "risk_addresses"("address");

-- CreateIndex
CREATE INDEX "risk_addresses_category_idx" ON "risk_addresses"("category");

-- CreateIndex
CREATE INDEX "risk_addresses_syncedToChain_idx" ON "risk_addresses"("syncedToChain");

-- CreateIndex
CREATE INDEX "risk_addresses_riskScore_idx" ON "risk_addresses"("riskScore");

-- CreateIndex
CREATE INDEX "risk_addresses_chain_idx" ON "risk_addresses"("chain");

-- CreateIndex
CREATE INDEX "risk_addresses_createdAt_idx" ON "risk_addresses"("createdAt");

-- CreateIndex
CREATE INDEX "risk_addresses_updatedAt_idx" ON "risk_addresses"("updatedAt");

-- CreateIndex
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
CREATE INDEX "sync_logs_timestamp_idx" ON "sync_logs"("timestamp");

-- CreateIndex
CREATE INDEX "sync_logs_source_idx" ON "sync_logs"("source");

-- CreateIndex
CREATE INDEX "sync_logs_status_idx" ON "sync_logs"("status");

-- CreateIndex
CREATE INDEX "address_change_logs_riskAddressId_idx" ON "address_change_logs"("riskAddressId");

-- CreateIndex
CREATE INDEX "address_change_logs_timestamp_idx" ON "address_change_logs"("timestamp");

-- CreateIndex
CREATE INDEX "address_change_logs_action_idx" ON "address_change_logs"("action");

-- CreateIndex
CREATE UNIQUE INDEX "data_source_configs_name_key" ON "data_source_configs"("name");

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

-- AddForeignKey
ALTER TABLE "sync_histories" ADD CONSTRAINT "sync_histories_dataSourceId_fkey" FOREIGN KEY ("dataSourceId") REFERENCES "data_source_configs"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "address_change_logs" ADD CONSTRAINT "address_change_logs_riskAddressId_fkey" FOREIGN KEY ("riskAddressId") REFERENCES "risk_addresses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_RiskAddressToSyncHistory" ADD CONSTRAINT "_RiskAddressToSyncHistory_A_fkey" FOREIGN KEY ("A") REFERENCES "risk_addresses"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "_RiskAddressToSyncHistory" ADD CONSTRAINT "_RiskAddressToSyncHistory_B_fkey" FOREIGN KEY ("B") REFERENCES "sync_histories"("id") ON DELETE CASCADE ON UPDATE CASCADE;

