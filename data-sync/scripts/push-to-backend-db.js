// daily-sync 写链后的后端库同步（Neon Postgres，address_risks 表 upsert）
// 唯一事实源：链上 RiskRegistry——本脚本把刚写链的同一批档案推给后端，
// 让 demo/address-check（走后端视角的公开端点）与链上视角一致。
// 幂等：ON CONFLICT (address, chain) DO UPDATE。
// [P1-1] 支持下架：delistedAddresses 中的地址在 DB 置 score=0/清空 tags（与链上 sanctioned=false 同步）
'use strict';

const { Client } = require('pg');
const { sharedRiskLevel, tagsForEntry } = require('../src/riskGrading');
const { databaseChanges, validateFinality } = require('../src/dailyRelease');
const { activate, readHistory, transaction } = require('../src/dailyStore');

function backendClient(url, env = process.env) {
  const ssl = env.DB_SSL === 'disable'
    ? false
    : {
        rejectUnauthorized: env.DB_SSL_REJECT_UNAUTHORIZED !== 'false',
        ...(env.DB_SSL_CA ? { ca: env.DB_SSL_CA } : {}),
      };
  return new Client({ connectionString: url, ssl, connectionTimeoutMillis: 20000 });
}

// Only race shutdown, never the operation or its COMMIT. A missing close
// acknowledgement cannot establish whether a write succeeded.
async function closeClient(client) {
  let timer;
  try {
    await Promise.race([
      client.end(),
      new Promise((_, reject) => { timer = setTimeout(() => reject(Error('close timeout')), 5000); }),
    ]);
  } catch {
    // pg may wait indefinitely for the peer's end event. This socket belongs
    // to this single-use Client, never a pool or another operation.
    client.connection?.stream?.destroy();
    throw Error('Backend connection close unverified');
  } finally {
    clearTimeout(timer);
  }
}

class BackendRowMismatch extends Error {}

async function useClient(open, operation, message) {
  let client, result, failure;
  let pending = 0, lastError;
  // A socket failure can be emitted before pg rejects the active SELECT
  // with the very same object. No independent event may authorize a retry.
  function acknowledgeReadError(error) {
    if (pending === 1 && error === lastError) pending = 0;
  }
  try {
    client = open();
    // Keep the listener for the client's entire lifetime, including teardown.
    client.on('error', error => {
      pending++;
      lastError = error;
    });
    await client.connect();
    if (!pending) result = await operation(client, acknowledgeReadError);
  } catch (error) {
    failure = error instanceof BackendRowMismatch ? error : Error(message);
  }
  if (client) {
    try {
      await closeClient(client);
    } catch {
      failure ??= Error(message + ' (connection close unverified)');
    }
  }
  if (failure) throw failure;
  if (pending) throw Error(message + ' (connection interrupted)');
  return result;
}

async function withBackend(operation) {
  if (!process.env.BACKEND_DATABASE_URL) throw Error('Backend database must be configured');
  return useClient(() => backendClient(process.env.BACKEND_DATABASE_URL), operation,
    'Backend publication history could not be read or persisted');
}

// Same role, relation and TLS policy as the live upsert, without mutating a row.
async function requireBackend(env = process.env, connect = backendClient) {
  if (!env.BACKEND_DATABASE_URL) throw Error('Backend database must be configured');
  return useClient(() => connect(env.BACKEND_DATABASE_URL, env), async client => {
    const history = await readHistory(client);
    if (history.storage !== 'postgres') throw Error('Missing migration 009');
    return history;
  }, 'Backend database not ready for sync');
}

// [回退 2026-12-09 P2] 下架清零行的 risk_level 保持 'UNKNOWN'。
//   本轮曾把它改成 sharedRiskLevel(0)（= 'LOW'），依据是 riskGrading.js 的
//   SHARED_RISK_THRESHOLDS「无 UNKNOWN 档」。该依据【已被证伪】：
//     - packages/shared/src/constants/index.ts:178-184 的 RISK_THRESHOLDS 是 5 档，
//       含 unknown: { min: 0, max: 29 }（:154 注明 2026-12-08 刚补回）；
//     - backend/app/services/risk_sync_service.py:33-53 的 _level_from_score(<30)
//       返回 RiskLevel.UNKNOWN；
//     - backend/app/models.py:41 与 alembic/versions/001_initial.py:32 的枚举都含 UNKNOWN。
//   因此 score=0 的行在后端口径下就是 UNKNOWN；改成 'LOW' 反而会制造
//   「直读库 vs 走端点」的分叉 —— 正是本模块存在的目的所要防止的。
//   真正的缺陷是 data-sync 的 SHARED_RISK_THRESHOLDS 与 packages/shared 漂移（N35），
//   那是跨模块契约问题，需用户拍板，不在本脚本内单方面改。
const DELISTED_RISK_LEVEL = 'UNKNOWN';
const RETURN_FIELDS = 'RETURNING address, chain, risk_score, risk_level, tags, status';

function verifyRows(operation, result, chain, expected) {
  const mismatch = () => new BackendRowMismatch(`Backend ${operation} rows do not match the plan`);
  if (result.rowCount !== expected.size || result.rows.length !== expected.size) throw mismatch();
  for (const row of result.rows) {
    const target = expected.get(row.address);
    if (!target || row.chain !== chain || row.status !== 'CONFIRMED' ||
        row.risk_score == null || Number(row.risk_score) !== target.score ||
        row.risk_level !== target.level || JSON.stringify(row.tags) !== JSON.stringify(target.tags)) {
      throw mismatch();
    }
    expected.delete(row.address);
  }
  return result.rowCount;
}

// [FIX] 原实现用链上 tier 映射展示 level：TIER_TO_LEVEL = ['UNKNOWN','LOW','MEDIUM','HIGH','CRITICAL']
// 当时链上 tier 阈值（30/50/80/95）与全站展示阈值（30/70/90）不同，
// 实证：scam 地址 score=75 → 链上 tier=2 → 存库 'MEDIUM'，而引擎重算返回 'HIGH'，
// 同一地址两套档位（直读库与走端点结果不一致）。现统一走 sharedRiskLevel()。
//
// [2026-10-02 更新] 展示阈值已对齐链上（decision：展示对齐链上、不升合约），
// 两套档位边界现一致（50/80/95）。仍必须走 sharedRiskLevel() 而非 TIER_TO_LEVEL：
// 链上有 UNKNOWN(0-29) 档、展示层无（并入 LOW），且展示层直接由 score 判定，
// 用 tier 反查 level 会在 UNKNOWN 档产生偏差。

/**
 * @param {Array<{address:string, riskScore:number, tier:number, reason?:string, sources?:string[]}>} entries
 * @param {string[]} [delistedAddresses] 已从名单移除的地址（DB 清零处理）
 * @param {{dryRun?: boolean}} [options] dryRun=true 时不连库、不写库，只报告将要发生的写入量
 */
async function pushToBackendDb(entries, delistedAddresses = [], options = {}) {
  const dryRun = options.dryRun === true;
  const url = process.env.BACKEND_DATABASE_URL || process.env.DATABASE_URL_SYNC_VALUE;
  if (!url) {
    // [FIX 2026-12-09 P2] 部署形态要求后端同步时，未配置 URL 必须抛错。
    //   此前一律打印「跳过」并正常返回 —— docker-compose.yml 此前恰好不传
    //   BACKEND_DATABASE_URL，于是容器部署里公开端点（demo/address-check）
    //   与链上视角长期分叉，而日志里只有一行看似无害的提示。
    if (process.env.BACKEND_SYNC_REQUIRED === 'true') {
      throw new Error('BACKEND_SYNC_REQUIRED=true 但未配置 BACKEND_DATABASE_URL —— 拒绝静默跳过');
    }
    console.log('\n⏭️ 后端库未配置（BACKEND_DATABASE_URL），跳过 DB 同步');
    return { skipped: true };
  }
  const hasUpserts = entries && entries.length > 0;
  const hasDelists = delistedAddresses.length > 0;
  if (!hasUpserts && !hasDelists) {
    console.log('\n⏭️ 无数据需要同步到后端库');
    return { skipped: true, reason: 'empty' };
  }

  const chain = process.env.BACKEND_CHAIN || 'sepolia';
  if (!/^[a-z0-9_-]+$/i.test(chain)) throw new Error('Invalid BACKEND_CHAIN');
  const publication = options.publication;
  if (publication && chain !== publication.release.manifest.chain) throw Error('Wrong publication chain');
  const addresses = [...entries.map(row => row.address), ...delistedAddresses].map(a => a.toLowerCase());
  if (new Set(addresses).size !== addresses.length) throw new Error('Duplicate or conflicting backend update');

  // [FIX 2026-12-09 P2] --dry-run：不连库、不写库，只报告将要发生的写入量。
  //   批量写生产 Neon 库此前既无 dry-run 也无确认/快照。
  if (dryRun) {
    console.log(`\n🧪 [DRY-RUN] 将 upsert ${entries.length} 条档案 / 清零 ${delistedAddresses.length} 个下架地址（chain=${chain}）`);
    console.log('   未连接数据库，未做任何写入。');
    return { dryRun: true, wouldUpsert: entries.length, wouldDelist: delistedAddresses.length };
  }

  console.log(`\n🗄️ Syncing ${entries.length} profiles to backend DB...`);
  const receipt = await useClient(() => backendClient(url),
    client => transaction(client, chain, () => writeProfiles(client)),
    'Backend connection or profile update unverified');
  console.log(`   ✅ Backend DB sync complete: ${receipt.upserted} upserted, ${receipt.delisted} delisted`);
  return receipt;

  async function writeProfiles(client) {
    let upserted = 0;
    const CHUNK = 25;
    for (let i = 0; i < entries.length; i += CHUNK) {
      const chunk = entries.slice(i, i + CHUNK);
      const values = [];
      const params = [];
      const expected = new Map();
      chunk.forEach((e, idx) => {
        const base = idx * 8;
        // 兼容复数 sources（mergeData 输出）与单数 source（直接 fetch 未 merge），
        // 两者都缺时才兜底 ['OFAC']。
        const srcs = (e.sources && e.sources.length)
          ? e.sources
          : (e.source ? [e.source] : ['OFAC']);
        // 风险源（SCAM_*）默认 75 分，制裁源默认 100 分
        const isRiskSource = srcs.some((s) => String(s).toUpperCase().startsWith('SCAM'));
        const score = e.riskScore ?? (isRiskSource ? 75 : 100);
        // 展示档位走全站阈值（2026-10-02 已对齐链上 tier：50/80/95，无 UNKNOWN 共 4 档），
        // 与后端引擎重算结果一致
        const level = sharedRiskLevel(score);
        // tags 与链上/本地同源：优先用记录自带的规范 tags（mergeData 已算好），
        // 否则由 tagsForEntry 统一推导（含 sanctioned/scam marker 兜底 + 排序 + 限量）。
        // ⚠️ marker 决定后端引擎命中哪个策略：scam 地址绝不能带 'sanctioned'，
        //    否则被 SanctionedListStrategy 误判满分封号（历史 bug，已由 tagsForEntry 按
        //    category 分流保证）。
        const tags = (Array.isArray(e.tags) && e.tags.length)
          ? e.tags
          : tagsForEntry({ ...e, sources: srcs });
        values.push(`($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}, $${base + 8})`);
        expected.set(e.address.toLowerCase(), { score, level, tags });
        params.push(
          e.address.toLowerCase(),
          chain,
          score,
          level,
          JSON.stringify(tags),
          'CONFIRMED',
          new Date().toISOString(),
          0 // report_count：DB 列无默认值，缺省会留 NULL 并使响应模型 int 校验 500
        );
      });

      const result = await client.query(
        `INSERT INTO address_risks (id, address, chain, risk_score, risk_level, tags, status, last_updated_at, report_count)
         SELECT gen_random_uuid(), v.address, v.chain, v.risk_score::numeric, v.risk_level, v.tags::jsonb, v.status, v.last_updated_at::timestamptz, v.report_count::int
         FROM (VALUES ${values.join(', ')}) AS v(address, chain, risk_score, risk_level, tags, status, last_updated_at, report_count)
         ON CONFLICT (address, chain)
         DO UPDATE SET
           risk_score = EXCLUDED.risk_score,
           risk_level = EXCLUDED.risk_level,
           tags = EXCLUDED.tags,
           status = EXCLUDED.status,
           last_updated_at = EXCLUDED.last_updated_at
         ${RETURN_FIELDS}`,
        params
      );
      upserted += verifyRows('upsert', result, chain, expected);
      console.log(`   📤 ${upserted}/${entries.length} upserts pending commit`);
    }

    // [P1-1] 下架地址清零：score=0 + 清空 tags（引擎 SanctionedListStrategy 按 tags 判定，
    // 必须清干净——任何残留 OFAC/SDN 字样都会继续被判满分）；保留行作审计轨迹
    let delisted = 0;
    if (delistedAddresses.length > 0) {
      console.log(`   🗑️ Zeroing ${delistedAddresses.length} delisted addresses...`);
      const now = new Date().toISOString();
      for (const addr of delistedAddresses) {
        if (publication?.release.manifest.repair.includes(addr)) {
          // Only an older, recorded removal whose *finalized* profile is now
          // zero may repair a missing tombstone. A first zero-row write fails.
          await client.query(`INSERT INTO address_risks
            (id, address, chain, risk_score, risk_level, tags, status, last_updated_at, report_count)
            VALUES (gen_random_uuid(), $1, $2, 0, $3, '[]'::jsonb, 'CONFIRMED', $4, 0)
            ON CONFLICT (address, chain) DO NOTHING`, [addr, chain, DELISTED_RISK_LEVEL, now]);
        }
        const result = await client.query(
          `UPDATE address_risks
             SET risk_score = 0, risk_level = $4, tags = '[]'::jsonb,
                 status = 'CONFIRMED', last_updated_at = $2
           WHERE address = $1 AND chain = $3
           ${RETURN_FIELDS}`,
          [addr.toLowerCase(), now, chain, DELISTED_RISK_LEVEL]
        );
        delisted += verifyRows('delist', result, chain, new Map([
          [addr.toLowerCase(), { score: 0, level: DELISTED_RISK_LEVEL, tags: [] }],
        ]));
      }
      console.log(`   ${delisted} delistings pending commit`);
    }

    if (publication) {
      const { release, journal, proof } = publication;
      validateFinality(release, journal, proof);
      await activate(client, release, journal, proof, { upserted, delisted });
    }
    return { upserted, delisted };
  }
}

async function publishFinalized(release, journal, proof) {
  validateFinality(release, journal, proof);
  const { entries, removed } = databaseChanges(release.manifest);
  const receipt = await pushToBackendDb(entries, removed, { publication: { release, journal, proof } });
  if (receipt.upserted !== entries.length || receipt.delisted !== removed.length) {
    throw Error('Missing publication receipt');
  }
  return receipt;
}

// 独立运行：node scripts/push-to-backend-db.js（读 cache/risk-database.json）
if (require.main === module) {
  (async () => {
    const fs = require('fs');
    const path = require('path');
    const dbFile = path.join(__dirname, '../cache/risk-database.json');
    const data = JSON.parse(fs.readFileSync(dbFile, 'utf8'));
    const entries = data.addresses || data;
    // [FIX 2026-12-09 P2] 独立运行支持 --dry-run（写生产库前先看一眼影响面）
    const dryRun = process.argv.includes('--dry-run');
    await pushToBackendDb(entries, [], { dryRun });
  })().catch((e) => {
    console.error('💥 push-to-backend-db failed:', e.message);
    process.exit(1);
  });
}

module.exports = { pushToBackendDb, requireBackend, withBackend, publishFinalized };
