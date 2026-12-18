/**
 * Chain Profile Sync — 链上档案增量写入（幂等 + 重试 + 字段一致）
 *
 * 解决三个问题：
 *   1. 【重复写入】原 syncToChain 每轮无条件重写全部地址（139 条 / 3 批 / ~3.5M gas），
 *      即使数据零变化。Merkle 根有幂等跳过，profile 写入却没有 —— 两端不一致。
 *      本模块先读链上现状做 diff，只写「状态不一致」的地址；无变化则零交易。
 *   2. 【字段不一致】原实现 `tags = batch.map(() => [])` 恒传空数组，
 *      而本地存储已有 sources 多源归因 —— 链上 tags 与本地不一致。
 *      来源标签与本地和后端同源。仍受 OFAC 制裁的档案额外保留链上的 FATF 周标签。
 *   3. 【失败无重试】原实现批次失败只 catch 记 error 就继续，瞬时故障（RPC 抖动、
 *      nonce 竞争、限流）会造成静默数据缺口。本模块加指数退避重试。
 *
 * 合约约束（RiskRegistry.sol）：
 *   - BATCH_MAX_SIZE = 100（单批上限）
 *   - MAX_TAGS_PER_ADDRESS = 10
 *   - MIN_UPDATE_INTERVAL = 1h：1 小时内已更新的地址会被 skip-and-continue
 *     （不 revert），故重试不会因频率限制而永久失败，但需记录以便排查。
 */

'use strict';

const { ethers } = require('ethers');
const { tagsForEntry, checkBytes32Safe, TAG_BY_STRING, MAX_TAGS_PER_ADDRESS } = require('./riskGrading');

/** 合约单批上限（与 RiskRegistry.BATCH_MAX_SIZE 一致） */
const BATCH_MAX_SIZE = 100;

/** 读链上档案的并发上限（避免打爆公共 RPC 限流） */
const READ_CONCURRENCY = 10;

/** 默认重试策略 */
const DEFAULT_RETRY = { attempts: 3, baseDelayMs: 2000, maxDelayMs: 20000 };

// ==================== bytes32 标签编解码 ====================

/**
 * 标签字符串 → bytes32。
 * 用 ethers.encodeBytes32String（短字符串 UTF-8 编码，≤31 字节），
 * 与合约侧 bytes32 语义一致，可被 decodeBytes32String 无损还原。
 */
function tagToBytes32(tag) {
  return ethers.encodeBytes32String(String(tag));
}

/** bytes32 → 标签字符串；全零或解码失败返回 null（链上空槽/非文本标签） */
function bytes32ToTag(b32) {
  if (!b32 || typeof b32 !== 'string') return null;
  if (/^0x0+$/.test(b32)) return null;
  try {
    const s = ethers.decodeBytes32String(b32);
    return s && s.length ? s : null;
  } catch {
    return null; // 非短字符串编码的 bytes32（历史数据/其他工具写入）
  }
}

/**
 * 计算一条记录的规范链上 tags（bytes32[]）。
 * 过滤不可编码标签 + 截断到合约上限，保证不会因 TagsLimitExceeded 整批 revert。
 * @returns {{tags: string[], dropped: string[]}}
 */
function encodeTags(entry) {
  const raw = tagsForEntry(entry);
  const kept = [];
  const dropped = [];
  for (const t of raw) {
    if (kept.length >= MAX_TAGS_PER_ADDRESS) { dropped.push(t); continue; }
    if (!Object.hasOwn(TAG_BY_STRING, t) || !checkBytes32Safe(t).ok) { dropped.push(t); continue; }
    kept.push(t);
  }
  return { tags: kept, dropped };
}

/** 链上档案 → 可比对的规范形态 */
function normalizeOnChain(profile) {
  const tags = (profile.tags || [])
    .map(bytes32ToTag)
    .filter(Boolean)
    .sort();
  return {
    riskScore: Number(profile.riskScore) || 0,
    tier: Number(profile.tier) || 0,
    sanctioned: Boolean(profile.sanctioned),
    tags,
    lastUpdated: Number(profile.lastUpdated) || 0,
    exists: (Number(profile.lastUpdated) || 0) > 0,
  };
}

// Only the weekly FATF publisher's descriptive tags can outlive a daily refresh.
const FATF_TAGS = new Set([
  'fatf-blacklist', 'fatf-call-for-action', 'fatf-greylist', 'fatf-increased-monitoring',
]);

function isFatfTag(tag) {
  if (FATF_TAGS.has(tag) || /^country:[A-Z]{2}$/.test(tag)) return true;
  if (!tag.startsWith('entity:')) return false;
  const name = tag.slice('entity:'.length);
  return name.trim().length > 0 && Buffer.byteLength(name, 'utf8') <= 24 && !/\p{Cc}/u.test(name);
}

function liveOfac(tag) {
  return tag === 'OFAC_SDN' || tag === 'OFAC_SDN_ADVANCED';
}

/**
 * 目标状态 → 可比对的规范形态
 *
 * [FIX 2026-12-08 P3] sanctionedDefault 选项此前只写在 JSDoc 里、没有任何代码读取，
 * 于是「没有显式 sanctioned 字段的条目」一律按 sanctioned=true 写链 ——
 * 风险情报条目也会被写成链上制裁。现真正实现该选项：
 *   - entry.sanctioned 显式给出 → 以它为准；
 *   - 否则用 opts.sanctionedDefault；
 *   - 仍未给出 → 保持既有默认 true（制裁管道语义，向后兼容）。
 *
 * @param {object} entry
 * @param {object} opts { sanctionedDefault, initialProfiles }
 */
function normalizeTarget(entry, opts = {}) {
  const { tags } = encodeTags(entry);
  const previous = opts?.initialProfiles?.get(entry.address.toLowerCase());
  const fallback = opts && opts.sanctionedDefault !== undefined
    ? Boolean(opts.sanctionedDefault)
    : true;
  const sanctioned = entry.sanctioned !== undefined ? Boolean(entry.sanctioned) : fallback;
  if (sanctioned && tags.some(liveOfac)
      && previous?.exists && previous.sanctioned && previous.tags.some(liveOfac)) {
    tags.push(...previous.tags.filter(isFatfTag));
  }
  const unique = new Set(tags);
  // tagsForEntry caps local tags. A chain plan must never silently lose a source.
  const sourceDropped = Array.isArray(entry.sources) && entry.sources.some(
    source => Object.hasOwn(TAG_BY_STRING, source) && !unique.has(source)
  );
  if (sourceDropped || unique.size > MAX_TAGS_PER_ADDRESS) {
    throw new Error(`Daily profile exceeds MAX_TAGS_PER_ADDRESS for ${entry.address}`);
  }
  return {
    riskScore: Number(entry.riskScore) || 0,
    tier: Number(entry.tier) || 0,
    sanctioned,
    tags: [...unique].sort(),
  };
}

/** 状态指纹（用于 diff 与日志） */
function fingerprint(state) {
  return JSON.stringify([state.riskScore, state.tier, state.sanctioned, state.tags]);
}

// ==================== 链上读取 ====================

/** 限流并发执行（简易池，避免 Promise.all 一次性打满 RPC） */
async function mapWithConcurrency(items, limit, fn) {
  const out = new Array(items.length);
  let cursor = 0;
  async function worker() {
    while (cursor < items.length) {
      const i = cursor++;
      out[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/**
 * 批量读取链上档案现状。
 * 单个地址读取失败不致命：记为 null，后续 diff 会当作「需要写入」处理。
 */
async function readOnChainProfiles(contract, addresses, opts = {}) {
  const concurrency = opts.concurrency || READ_CONCURRENCY;
  const errors = [];
  const profiles = await mapWithConcurrency(addresses, concurrency, async (addr) => {
    try {
      const p = await contract.getRiskProfile(addr);
      // ABI: (uint8 riskScore, uint8 tier, bytes32[] tags, uint256 lastUpdated, bool sanctioned)
      if (Array.isArray(p)) {
        return { riskScore: p[0], tier: p[1], tags: p[2], lastUpdated: p[3], sanctioned: p[4] };
      }
      return p;
    } catch (e) {
      errors.push({ address: addr, error: e.message });
      return null;
    }
  });
  return { profiles, errors };
}

// ==================== diff ====================

/**
 * 计算需要写链的地址（幂等核心）。
 *
 * @param {object} contract RiskRegistry 实例
 * @param {Array} entries 目标档案（含 address/riskScore/tier/sources）
 * @param {object} opts { onLog, sanctionedDefault, initialProfiles }
 * @returns {{changed: Array, unchanged: number, readErrors: Array, details: Array, initialProfiles: Map}}
 */
async function diffAgainstChain(contract, entries, opts = {}) {
  const log = opts.onLog || (() => {});
  const addresses = entries.map((e) => e.address);

  log(`   🔎 Reading on-chain state for ${addresses.length} addresses...`);
  const { profiles, errors } = await readOnChainProfiles(contract, addresses, opts);
  if (errors.length) {
    log(`   ⚠️ ${errors.length} on-chain reads failed (unknown profile state)`);
  }

  const changed = [];
  const details = [];
  // Reuse the pre-write snapshot. Deriving expected tags from a later read
  // would make a lost enrichment invisible to verification.
  const initialProfiles = opts.initialProfiles ?? new Map();
  let unchanged = 0;

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const onchain = profiles[i] ? normalizeOnChain(profiles[i]) : null;
    if (!opts.initialProfiles) initialProfiles.set(entry.address.toLowerCase(), onchain);
    const target = normalizeTarget(entry, { ...opts, initialProfiles });

    if (onchain && fingerprint(onchain) === fingerprint(target)) {
      unchanged++;
      details.push({ address: entry.address, status: 'unchanged' });
      continue;
    }

    changed.push({ entry, target, previous: onchain });
    details.push({
      address: entry.address,
      status: onchain && onchain.exists ? 'update' : 'insert',
      from: onchain ? { score: onchain.riskScore, tier: onchain.tier, tags: onchain.tags } : null,
      to: { score: target.riskScore, tier: target.tier, tags: target.tags },
    });
  }

  log(`   📊 Diff: ${changed.length} to write, ${unchanged} already in sync, ${errors.length} read errors`);
  return { changed, unchanged, readErrors: errors, details, initialProfiles };
}

// ==================== 写入（分批 + 重试） ====================

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

/** 指数退避延迟 */
function backoffDelay(attempt, cfg) {
  const d = cfg.baseDelayMs * Math.pow(2, Math.max(0, attempt - 1));
  // 加 ±20% 抖动，避免多批同时重试打爆节点
  const jitter = d * (0.8 + Math.random() * 0.4);
  return Math.min(Math.round(jitter), cfg.maxDelayMs);
}

/**
 * 写入一批档案到链上（含重试）。
 * @returns {{ok: boolean, hash?: string, block?: number, gasUsed?: string,
 *            attempts: number, error?: string, skipped?: boolean}}
 */
async function writeBatchWithRetry(contract, batch, opts = {}) {
  const cfg = { ...DEFAULT_RETRY, ...(opts.retry || {}) };
  const log = opts.onLog || (() => {});

  const accounts = batch.map((b) => b.entry.address);
  const riskScores = batch.map((b) => b.target.riskScore);
  const tiers = batch.map((b) => b.target.tier);
  const sanctioned = batch.map((b) => b.target.sanctioned);
  const tags = batch.map((b) => b.target.tags.map(tagToBytes32));

  let lastError = null;
  for (let attempt = 1; attempt <= cfg.attempts; attempt++) {
    let submitted;
    try {
      const gasEstimate = await contract.batchUpdateRiskProfiles.estimateGas(
        accounts, riskScores, tiers, sanctioned, tags
      );
      const tx = await contract.batchUpdateRiskProfiles(
        accounts, riskScores, tiers, sanctioned, tags,
        { gasLimit: (gasEstimate * 12n) / 10n } // +20% buffer
      );
      submitted = tx.hash;
      log(`      📝 TX: ${tx.hash} (attempt ${attempt})`);
      const receipt = await tx.wait(1, 180000);
      if (receipt.status !== 1) {
        throw new Error(`tx reverted (status=${receipt.status}) hash=${receipt.hash}`);
      }
      // 以合约事件为准统计实际更新与跳过，不能把交易 status=1 当作业务写入成功。
      let skipped = 0;
      let updated = 0;
      let hasCompletionEvent = false;
      let profileEvents = 0;
      const skippedDetails = [];
      for (const l of receipt.logs || []) {
        try {
          const parsed = contract.interface.parseLog({ topics: l.topics, data: l.data });
          if (parsed && parsed.name === 'BatchUpdateSkipped') {
            skipped++;
            skippedDetails.push({
              index: Number(parsed.args[0]),
              address: parsed.args[1],
              reason: parsed.args[2],
            });
          } else if (parsed && parsed.name === 'RiskProfileUpdated') {
            profileEvents++;
          } else if (parsed && parsed.name === 'BatchUpdateCompleted') {
            hasCompletionEvent = true;
            updated = Number(parsed.args[0]);
          }
        } catch { /* 非本合约日志 */ }
      }
      if (opts.failClosed && (!hasCompletionEvent || skipped !== 0 ||
          updated !== accounts.length || profileEvents !== accounts.length)) {
        return {
          ok: false, attempts: attempt, hash: submitted, updated, skipped, skippedDetails,
          error: 'Incomplete batch events. Verify the original receipt.',
        };
      }
      // 旧 mock 或不产生完成事件的兼容合约使用保守差额。
      if (!hasCompletionEvent) updated = Math.max(0, accounts.length - skipped);

      return {
        ok: true,
        hash: receipt.hash,
        block: Number(receipt.blockNumber),
        gasUsed: receipt.gasUsed.toString(),
        attempts: attempt,
        updated,
        skipped,
        skippedDetails,
      };
    } catch (e) {
      if (opts.failClosed && !submitted) {
        // A missing RPC response does not prove the write did not happen.
        // Keep untrusted node responses and signed bytes out of the logs.
        return { ok: false, attempts: attempt, error: 'Batch stopped. Reconcile the original journal.' };
      }
      if (submitted || e.code === 'SEPOLIA_POLICY') {
        const reverted = e.receipt?.status === 0 || e.message?.startsWith('tx reverted');
        return { ok: false, attempts: attempt, hash: submitted,
          error: submitted ? (reverted ? 'Submitted batch reverted' : 'Submitted batch not verified. Check the original receipt.') : e.message };
      }
      lastError = e;
      const msg = String(e.message || e);
      // nonce/替换类错误重试前需清 nonce，否则会用同一 nonce 反复失败
      const nonceIssue = /nonce|already known|replacement|underpriced/i.test(msg);
      log(`      ⚠️ Attempt ${attempt}/${cfg.attempts} failed: ${msg.slice(0, 160)}`);
      if (attempt < cfg.attempts) {
        const delay = backoffDelay(attempt, cfg);
        if (nonceIssue && opts.wallet) {
          try {
            const n = await opts.wallet.getNonce('pending');
            log(`      🔧 nonce resync → ${n}`);
          } catch { /* ignore */ }
        }
        log(`      ⏳ retrying in ${delay}ms`);
        await sleep(delay);
      }
    }
  }
  return { ok: false, attempts: cfg.attempts, error: String(lastError && lastError.message || lastError) };
}

/**
 * 增量同步链上档案（主入口）。
 *
 * @param {object} contract RiskRegistry
 * @param {Array} entries 目标档案
 * @param {object} opts { dryRun, batchSize, onLog, onPlan, retry, wallet, maxBatches }
 * @returns {{skipped?: boolean, dryRun?: boolean, total: number, toWrite: number,
 *            unchanged: number, batches: number, results: Array, readErrors: Array,
 *            ok: boolean, failedBatches: number}}
 */
async function syncProfilesToChain(contract, entries, opts = {}) {
  const log = opts.onLog || (() => {});
  const batchSize = Math.min(opts.batchSize || 50, BATCH_MAX_SIZE);
  const dryRun = Boolean(opts.dryRun);

  if (!contract) {
    log('\n⏭️ Skipping chain sync (no contract configured)');
    return { skipped: true, ok: true, total: entries.length, toWrite: 0, unchanged: 0, batches: 0, results: [], readErrors: [], failedBatches: 0 };
  }
  if (!entries || entries.length === 0) {
    return { skipped: true, ok: true, total: 0, toWrite: 0, unchanged: 0, batches: 0, results: [], readErrors: [], failedBatches: 0 };
  }

  const diffOptions = { onLog: log, concurrency: opts.concurrency, sanctionedDefault: opts.sanctionedDefault };
  const { changed, unchanged, readErrors, initialProfiles } = await diffAgainstChain(contract, entries, diffOptions);
  const unknownOfac = changed.some(({ previous, target }) =>
    !previous && target.sanctioned && target.tags.some(liveOfac)
  );
  if (!dryRun && (unknownOfac || (opts.failClosed && readErrors.length))) {
    throw new Error('Profile read failed. No automatic rewrite for unknown state.');
  }

  if (dryRun) {
    log(`   [DRY RUN] would write ${changed.length} addresses (${unchanged} already in sync)`);
    return {
      dryRun: true, ok: true, total: entries.length, toWrite: changed.length,
      candidateCount: changed.length, actualUpdated: null, contractSkipped: null,
      postWriteDiffCount: null, postWriteReadErrors: null,
      unchanged, batches: 0, results: [], readErrors, failedBatches: 0,
    };
  }

  // The same plan also authorizes root publication and delisting on no-op days.
  await opts.onPlan?.(initialProfiles);

  if (changed.length === 0) {
    log('   ✅ All addresses already in sync — no chain write needed (idempotent)');
    return {
      ok: true, total: entries.length, toWrite: 0, candidateCount: 0,
      actualUpdated: 0, contractSkipped: 0, postWriteDiffCount: 0,
      postWriteReadErrors: 0, unchanged, batches: 0, results: [], readErrors, failedBatches: 0,
    };
  }

  const batches = [];
  for (let i = 0; i < changed.length; i += batchSize) {
    batches.push(changed.slice(i, i + batchSize));
  }
  log(`   ✍️ Writing ${changed.length} changed addresses in ${batches.length} batch(es)...`);

  const results = [];
  let failedBatches = 0;
  for (let i = 0; i < batches.length; i++) {
    log(`   📤 Batch ${i + 1}/${batches.length} (${batches[i].length} addresses)`);
    const r = await writeBatchWithRetry(contract, batches[i], { ...opts, onLog: log });
    r.batch = i + 1;
    r.count = batches[i].length;
    results.push(r);
    if (r.ok) {
      log(`      ✅ Confirmed (block ${r.block}, gas ${r.gasUsed}, updated ${r.updated}, skipped ${r.skipped})`);
      for (const detail of r.skippedDetails || []) {
        log(`      ⏭️ Skipped ${detail.address}: ${detail.reason}`);
      }
    } else {
      failedBatches++;
      log(`      ❌ Batch ${i + 1} failed after ${r.attempts} attempts: ${r.error}`);
      if (opts.failClosed) break;
    }
    if (i < batches.length - 1) await sleep(3000); // 批间延迟防限流
  }

  const actualUpdated = results.reduce((sum, r) => sum + (r.updated || 0), 0);
  const contractSkipped = results.reduce((sum, r) => sum + (r.skipped || 0), 0);
  let postWriteDiffCount = null;
  let postWriteReadErrors = null;
  let postWriteChanged = null;
  let postWriteUnchanged = null;

  if (opts.verifyWrite !== false) {
    log('   🔁 Verifying post-write on-chain state...');
    const verification = await diffAgainstChain(contract, entries, { ...diffOptions, initialProfiles });
    postWriteDiffCount = verification.changed.length;
    postWriteReadErrors = verification.readErrors.length;
    postWriteChanged = verification.changed;
    postWriteUnchanged = verification.unchanged;
  }

  const verificationOk = opts.verifyWrite === false
    || (postWriteDiffCount === 0 && postWriteReadErrors === 0);

  return {
    ok: failedBatches === 0 && verificationOk,
    total: entries.length,
    toWrite: changed.length,
    candidateCount: changed.length,
    actualUpdated,
    contractSkipped,
    postWriteDiffCount,
    postWriteReadErrors,
    postWriteChanged,
    postWriteUnchanged,
    unchanged,
    batches: batches.length,
    results,
    readErrors,
    failedBatches,
  };
}

module.exports = {
  BATCH_MAX_SIZE,
  DEFAULT_RETRY,
  tagToBytes32,
  bytes32ToTag,
  encodeTags,
  normalizeOnChain,
  normalizeTarget,
  fingerprint,
  readOnChainProfiles,
  diffAgainstChain,
  writeBatchWithRetry,
  syncProfilesToChain,
  mapWithConcurrency,
};
