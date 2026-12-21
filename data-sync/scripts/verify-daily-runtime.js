'use strict';

/** Read-only post-sync verification for chain, public API and local runtime. */
const fs = require('fs');
const path = require('path');
const { ethers } = require('ethers');
const { createClient } = require('redis');
const { diffAgainstChain } = require('../src/chainProfileSync');
const { verifySamples } = require('../src/dailyScreening');

const APP = path.resolve(__dirname, '..');
const ZERO = '0x0000000000000000000000000000000000000000';
// [FIX 2026-12-09 P2] chain id 不再硬编码：provider 构造时把 11155111 当既定网络传入，
//   再配 staticNetwork:true，ethers 就完全不做探测 —— 把 RPC_URL 指到别的链时，
//   事后验收会拿另一条链的状态给出 pass/fail 结论，而不是失败。
const CHAIN_ID = Number(process.env.CHAIN_ID) || 11155111;
const SANCTIONED = '0x252a8bd2319d8a555b872990601221b3a2053bce';
const SCAM = '0x101ce0cedd142f199c9ef61739ae59b6611a0fc0';

async function fetchJson(url, { timeoutMs = 60000, observation = false } = {}) {
  const response = await fetch(url, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout(timeoutMs),
    ...(observation && { redirect: 'error' }),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  if (observation) {
    // A quoted field list or extension is one parameter, even if it contains commas.
    const cache = (response.headers.get('Cache-Control') || '').replace(/"(?:[^"\\]|\\.)*(?:"|\\?$)/g, '""');
    if (response.headers.get('X-FidesOrigin-Read-Only') !== 'true' ||
        !/(?:^|,)[ \t]*no-store[ \t]*(?:,|$)/i.test(cache)) {
      throw new Error('Server did not confirm a read-only screening observation');
    }
  }
  return response.json();
}

function observe(base, address) {
  // A release verifier must never populate the score cache or update the rows it measures.
  const query = new URLSearchParams({ address, chainId: String(CHAIN_ID), operation: 'screen', read_only: 'true' });
  return fetchJson(`${base}/risk-observation?${query}`, { observation: true });
}

async function observeSamples(base, addresses) {
  // Each sample can require historical RPC reads plus a conflict-store check.
  // Keep two in flight at most, including when several services start cold.
  const rows = [];
  for (let offset = 0; offset < addresses.length; offset += 2) {
    const pair = addresses.slice(offset, offset + 2);
    rows.push(...await Promise.all(pair.map(async address => [address, await observe(base, address)])));
  }
  return rows;
}

async function checkChain(summary, initialProfiles) {
  const rpcUrl = process.env.RPC_URL || 'https://ethereum-sepolia-rpc.publicnode.com';
  // 先用不带 network 的探针向节点实取 chainId，不符立即抛错（该检查项记为失败）。
  // 错误信息刻意不含 RPC URL —— URL 可能带 API key。
  const probe = new ethers.JsonRpcProvider(rpcUrl);
  let detectedChainId;
  try {
    detectedChainId = Number((await probe.getNetwork()).chainId);
  } finally {
    probe.destroy();
  }
  if (detectedChainId !== CHAIN_ID) {
    throw new Error(`RPC chain id mismatch: expected ${CHAIN_ID}, got ${detectedChainId}`);
  }
  const provider = new ethers.JsonRpcProvider(rpcUrl, CHAIN_ID, { staticNetwork: true });
  const riskAddress = process.env.RISK_REGISTRY_ADDRESS || process.env.RISK_REGISTRY_CONTRACT;
  if (!riskAddress) throw new Error('RISK_REGISTRY_ADDRESS is required for daily verification');
  const merkleAddress = process.env.MERKLE_REGISTRY_ADDRESS || '0x31A034efbe22eDc1a78ceb37F52BA869D869c33B';
  const risk = new ethers.Contract(riskAddress, [
    'function getRiskProfile(address) view returns (uint8,uint8,bytes32[],uint256,bool)',
    'function totalProfiles() view returns (uint256)',
    'function getSanctionedAddresses() view returns (address[])',
  ], provider);
  const merkle = new ethers.Contract(merkleAddress, ['function merkleRoot() view returns (bytes32)'], provider);
  const targets = JSON.parse(fs.readFileSync(path.join(APP, 'cache', 'risk-database.json'), 'utf8'));
  const diff = await diffAgainstChain(risk, targets, { initialProfiles });
  const [root, totalProfiles, sanctioned] = await Promise.all([
    merkle.merkleRoot(), risk.totalProfiles(), risk.getSanctionedAddresses(),
  ]);
  const expectedRoot = summary.merkle && summary.merkle.root;
  const details = {
    candidateAddresses: targets.length,
    remainingDiff: diff.changed.length,
    readErrors: diff.readErrors,
    expectedRoot,
    onchainRoot: root,
    totalProfiles: Number(totalProfiles),
    sanctionedAddresses: sanctioned.length,
  };
  return {
    pass: diff.changed.length === 0 && diff.readErrors.length === 0 && Boolean(expectedRoot) && root.toLowerCase() === expectedRoot.toLowerCase(),
    details,
  };
}

function publishedStatsMatch(stats, { release, snapshot }) {
  const m = release.manifest;
  const proof = m.community.archive;
  const a = stats.archive;
  const members = Object.values(m.members);
  const total = members.length + m.review_candidates.length;
  const official = members.filter(row => row.review === false &&
    row.sources.some(source => source === 'ofac' || source === 'hmt')).length;
  // A member can appear in several source lists. Compare each list to its own manifest count.
  const sourceCounts = { ofac: m.sources.ofac?.count, uksl: m.sources.hmt?.count,
    opensanctions: m.sources.openSanctions?.count, scam_sniffer: 0 };
  const checked = m.community.healthy
    ? Date.parse(a?.checked_at) === Date.parse(m.community.observed_at) : a?.checked_at === null;
  return stats.methodology === 'sepolia-attributed-v2' &&
    stats.data_version === release.version && stats.root === m.root &&
    stats.block_number === snapshot.block_number &&
    stats.official_list_addresses === official && stats.review_required_addresses === total - official &&
    Date.parse(stats.evidence_at) === Date.parse(m.evidence_at) &&
    Date.parse(stats.expires_at) === Date.parse(m.expires_at) &&
    Date.parse(stats.generated_at) >= Date.parse(m.evidence_at) &&
    stats.risk_addresses_total === total && stats.sanctions_addresses === total &&
    stats.risk_addresses_high === members.filter(row => row.score >= 80).length &&
    stats.phishing_addresses === 0 && stats.overlap_addresses === 0 &&
    Object.entries(sourceCounts).every(([key, count]) =>
      Number.isSafeInteger(count) && count >= 0 && stats.sources?.[key] === count) &&
    a?.source === 'scam_sniffer' && a.status === 'historical' && checked && !!proof &&
    a.address_count === proof.address_count && a.sha256 === proof.sha256 &&
    Date.parse(a.updated_at) === Date.parse(proof.updated_at);
}

async function checkPublic(context = {}) {
  const base = process.env.PUBLIC_API_BASE || 'https://fidesorigin.com/api/v1/public';
  const m = context.release?.manifest;
  const samples = new Set([ZERO]);
  if (m) {
    // Keep the historical probes without assuming they are still on a list.
    samples.add(SANCTIONED).add(SCAM);
    const official = Object.keys(m.members).sort().find(a => !m.members[a].review && !samples.has(a));
    if (official) samples.add(official);
    if (m.risk_only.length) samples.add(m.risk_only[0]);
  }
  const rows = await observeSamples(base, [...samples]);
  let pass = verifySamples(rows, context);
  if (pass && m && !context.preflight) {
    // Redis and the gateway can briefly hold the prior version after COMMIT.
    // Allow one bounded cache rollover. Invalid counts on this version fail immediately.
    const url = base + '/stats?release=' + context.release.version;
    let stats = await fetchJson(url);
    if (Date.parse(stats.evidence_at) < Date.parse(m.evidence_at)) {
      await require('node:timers/promises').setTimeout(95000);
      stats = await fetchJson(url + '&recheck=1');
    }
    pass = publishedStatsMatch(stats, context);
  }
  return { pass, details: { samples: rows.length, version: context.release?.version ?? null } };
}

// Compatibility diagnostic for the separate non-Actions CLI. It has no
// release pointer and cannot produce a versioned publication verdict.
async function legacyLocalSamples() {
  const base = process.env.PUBLIC_API_BASE || 'https://fidesorigin.com/api/v1/public';
  const [rows, stats] = await Promise.all([
    observeSamples(base, [SANCTIONED, SCAM, ZERO]),
    fetchJson(`${base}/stats`),
  ]);
  const [sanctioned, scam, zero] = rows.map(([, sample]) => sample);
  const s = scam.screening;
  const pass = sanctioned.risk_score === 100 && zero.risk_score === 0 &&
    s?.community_scope === 'historical_only' && typeof s.community_listed === 'boolean' &&
    (!s.community_listed || (s.reason_codes?.includes('scam_sniffer_historical') && s.action !== 'allow')) &&
    stats.risk_addresses_total > 0 && stats.risk_addresses_high >= 0;
  return { pass, details: { legacyLocal: true, samples: 3 } };
}

async function checkLocal() {
  const healthBase = process.env.PUBLISHER_HEALTH_BASE || 'http://127.0.0.1:9090';
  const stateFile = process.env.PUBLISHER_STATE_FILE || path.join(APP, '..', '..', 'deployment', 'windows', 'publisher-state.json');
  const publisherState = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  const [health, ready] = await Promise.all([
    fetchJson(`${healthBase}/health`, { timeoutMs: 15000 }),
    fetchJson(`${healthBase}/ready`, { timeoutMs: 15000 }),
  ]);
  const publisherPass = health.status === 'healthy' && ready.ready === true
    && Number(health.pid) === Number(publisherState.publisherPid);
  const redis = createClient({ url: process.env.REDIS_URL || 'redis://127.0.0.1:6379' });
  let queue;
  try {
    await redis.connect();
    const [pending, dlq, rawGroups] = await Promise.all([
      redis.xPending('fides:stream:risk_updates', 'fides:cg:publisher'),
      redis.lLen('fides:mq:dlq'),
      redis.sendCommand(['XINFO', 'GROUPS', 'fides:stream:risk_updates']),
    ]);
    const groups = rawGroups.map(values => {
      const item = {};
      for (let i = 0; i < values.length; i += 2) item[values[i]] = values[i + 1];
      return item;
    });
    queue = { pending: pending.pending, dlq, groups };
  } finally {
    if (redis.isOpen) await redis.quit();
  }
  const queuePass = queue.pending === 0 && queue.dlq === 0 && queue.groups.every(group => Number(group.lag) === 0);
  return { pass: publisherPass && queuePass, details: { health, ready, publisherState, queue } };
}

async function verifyDailyRuntime(summary, dependencies = {}) {
  const localEnabled = process.env.VERIFY_LOCAL_RUNTIME === 'true';
  const legacy = dependencies.legacyLocal && !dependencies.release && process.env.GITHUB_ACTIONS !== 'true';
  const implementations = {
    chain: dependencies.chain || ((report) => checkChain(report, dependencies.initialProfiles)),
    public: dependencies.public || (legacy ? legacyLocalSamples : () => checkPublic({
      release: dependencies.release, snapshot: dependencies.snapshot,
    })),
    local: dependencies.local || checkLocal,
  };
  const checks = [];
  for (const name of ['chain', 'public', 'local']) {
    if (name === 'local' && !localEnabled) {
      checks.push({ name, skipped: true, pass: true, reason: 'Local Windows runtime verification is disabled on this runner' });
      continue;
    }
    try {
      const result = await implementations[name](summary);
      checks.push({ name, skipped: false, pass: result.pass === true, details: result.details });
    } catch (error) {
      checks.push({ name, skipped: false, pass: false, error: error.message });
    }
  }
  return {
    schema: 'fidesorigin-daily-runtime-verification-v1',
    generatedAt: new Date().toISOString(),
    dryRun: Boolean(summary.dryRun),
    pass: checks.every(check => check.pass),
    checks,
  };
}

module.exports = { verifyDailyRuntime, checkChain, checkPublic, checkLocal, SANCTIONED, SCAM, ZERO };
