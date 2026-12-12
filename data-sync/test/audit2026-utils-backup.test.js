'use strict';

/**
 * Audit 2026-12-07 · 备份服务
 *   P1：isRunning 闩锁在 ensureBackupDir() 抛错时永不释放
 *   P2：就地写入留下被截断的备份；目录/文件权限过宽；宣称支持 S3/压缩但从未实现
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const { BackupService } = require('../src/backup');

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(process.cwd(), prefix));
}

function fakePrisma() {
  const records = [];
  return {
    records,
    backupRecord: {
      create: async ({ data }) => {
        const rec = { id: 'rec_' + (records.length + 1), ...data };
        records.push(rec);
        return rec;
      },
      update: async ({ where, data }) => {
        const rec = records.find((r) => r.id === where.id);
        if (rec) Object.assign(rec, data);
        return rec;
      },
      findFirst: async () => null,
    },
    riskAddress: { findMany: async () => [] },
    syncHistory: { findMany: async () => [] },
    dataSourceConfig: { findMany: async () => [] },
  };
}

test('P1：ensureBackupDir 失败时闩锁被释放，之后的备份不再永久失败', async () => {
  const dir = tempDir('.test-audit2026-backup-');
  try {
    const service = new BackupService(fakePrisma(), { backupDir: path.join(dir, 'backups') });
    const original = service.ensureBackupDir.bind(service);
    service.ensureBackupDir = async () => { throw new Error('EACCES: mkdir failed'); };

    await assert.rejects(() => service.createBackup('FULL'), /mkdir failed/);
    assert.equal(service.isRunning, false, '闩锁必须被释放');

    service.ensureBackupDir = original;
    const result = await service.createBackup('FULL');
    assert.ok(fs.existsSync(result.filepath));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('P2：备份先写临时文件再原子 rename，目录里不残留 .tmp', async () => {
  const dir = tempDir('.test-audit2026-backup-');
  try {
    const service = new BackupService(fakePrisma(), { backupDir: path.join(dir, 'backups') });
    const result = await service.createBackup('FULL');

    const files = fs.readdirSync(path.join(dir, 'backups'));
    assert.deepEqual(files, [result.filename], '不得残留临时文件');
    assert.equal((await service.listBackups()).length, 1);
    assert.equal(service.prisma.records[0].status, 'SUCCESS');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('P2：写入失败时不留下被 listBackups 当成正常备份的截断文件', async () => {
  const dir = tempDir('.test-audit2026-backup-');
  try {
    const prisma = fakePrisma();
    prisma.riskAddress.findMany = async () => { throw new Error('DB read failed'); };
    const service = new BackupService(prisma, { backupDir: path.join(dir, 'backups') });

    await assert.rejects(() => service.createBackup('FULL'), /DB read failed/);

    const backupDir = path.join(dir, 'backups');
    const files = fs.existsSync(backupDir) ? fs.readdirSync(backupDir) : [];
    assert.deepEqual(files, [], '不得留下截断/临时文件');
    assert.equal((await service.listBackups()).length, 0);
    assert.equal(prisma.records[0].status, 'FAILED');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('P2：声明不支持的备份目标时明确报错，不记 SUCCESS', async () => {
  const dir = tempDir('.test-audit2026-backup-');
  try {
    const prisma = fakePrisma();
    const service = new BackupService(prisma, {
      backupDir: path.join(dir, 'backups'),
      backupTargets: ['s3'],
    });

    await assert.rejects(() => service.createBackup('FULL'), /不支持的备份目标/);
    assert.equal(prisma.records.length, 0, '不得创建 SUCCESS 备份记录');
    assert.equal(service.isRunning, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('P2：备份目录与备份文件使用 0700 / 0600 权限', {
  skip: process.platform === 'win32' ? 'POSIX 权限位在 Windows 上不生效' : false,
}, async () => {
  const dir = tempDir('.test-audit2026-backup-');
  try {
    const backupDir = path.join(dir, 'backups');
    const service = new BackupService(fakePrisma(), { backupDir });
    const result = await service.createBackup('FULL');

    assert.equal(fs.statSync(backupDir).mode & 0o777, 0o700);
    assert.equal(fs.statSync(result.filepath).mode & 0o777, 0o600);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
