'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { writeJsonAtomic } = require('./utils/atomicWrite');
const { publicIntegrity } = require('./services/sourceIntegrity');
const { MAX_AGE_MS: screeningWindow } = require('./chainalysisCache');

const sources = ['ofac', 'hmt', 'openSanctions', 'scamSniffer'];
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const flag = value => typeof value === 'boolean' ? value : null;
const fields = (object, names, normalize = count) =>
  Object.fromEntries(names.map(name => [name, normalize(object?.[name])]));
const allowed = (value, names) => names.includes(value) ? value : 'unknown';
const iso = value => typeof value === 'string' && Number.isFinite(Date.parse(value))
  ? new Date(value).toISOString() : null;

// Revalidate the counts at the observation time. The stage and activation
// reports both pass through this boundary. Private scope digests stay out.
function publicScreening(summary) {
  const cache = summary.chainalysisCache ?? {};
  let status = allowed(cache.status, [
    'ok', 'missing', 'unverified', 'unreadable', 'digest-mismatch', 'invalid', 'future', 'stale',
    'no-eligible', 'scope-mismatch', 'partial-coverage', 'no-match',
  ]);
  const counts = fields(cache, ['screened', 'positive', 'matched', 'eligible', 'covered', 'missing', 'extra']);
  const { screened, positive, matched, eligible, covered, missing, extra } = counts;
  const fetchedAt = iso(cache.fetchedAt);
  const age = Date.parse(iso(summary.timestamp)) - Date.parse(fetchedAt);
  if (status === 'ok' || (status === 'no-match' && cache.coverageComplete === true)) {
    if (!Number.isFinite(age) || fetchedAt !== cache.fetchedAt) status = 'invalid';
    else if (age < 0) status = 'future';
    else if (age > screeningWindow) status = 'stale';
    else if (summary.stats?.merged !== eligible) status = 'scope-mismatch';
  }
  const coverageComplete = cache.coverageComplete === true && cache.digestVerified === true &&
    fetchedAt === cache.fetchedAt && age >= 0 && age <= screeningWindow &&
    eligible > 0 && screened === eligible && covered === eligible && missing === 0 && extra === 0 &&
    positive === matched && positive <= screened &&
    ((status === 'ok' && matched > 0) || (status === 'no-match' && matched === 0));
  const gap = !coverageComplete || status !== 'ok' || cache.gap !== false ||
    summary.stats?.chainalysis !== matched || summary.sourceHealth?.chainalysis !== true;
  if ((gap && status === 'ok') || (status === 'no-match' && !coverageComplete)) status = 'invalid';
  if (gap && counts.matched !== null) counts.matched = 0;
  return {
    status, fetchedAt, digestVerified: flag(cache.digestVerified),
    coverageComplete: coverageComplete && (status === 'ok' || status === 'no-match'), gap, ...counts,
  };
}

// A successful preview checks the file without publishing a release. Keep
// both timestamps and the checksums, including across the sealed handoff.
function archiveReceipt(summary) {
  const a = summary.archive;
  if (!a || summary.sourceHealth?.scamSniffer !== true ||
      !count(a.address_count) || a.address_count !== summary.sources?.scamSniffer ||
      ![a.document_sha256, a.sha256].every(h => typeof h === 'string' && /^[0-9a-f]{64}$/.test(h)) ||
      typeof a.commit !== 'string' || !/^[0-9a-f]{40}$/.test(a.commit)) return null;
  const updated_at = iso(a.updated_at), checked_at = iso(a.checked_at);
  if (!(Date.parse(updated_at) <= Date.parse(checked_at) &&
      Date.parse(checked_at) <= Date.parse(iso(summary.timestamp)))) return null;
  return {
    scope: 'historical_only', updated_at, checked_at, commit: a.commit,
    address_count: a.address_count, sha256: a.sha256, document_sha256: a.document_sha256,
  };
}

// Only these fields may enter the Actions artifact. Do not copy arbitrary
// source, provider, sample, transaction, SQL or exception data into it.
function syncReport(summary) {
  const { delist = {}, backendDb: database = {},
    runtimeVerification: runtime = {} } = summary;
  const checks = ['chain', 'public', 'local'].map(name => {
    const result = Array.isArray(runtime.checks) && runtime.checks.find(row => row.name === name);
    const skipped = result?.skipped !== false;
    const check = { name, skipped, pass: skipped ? null : flag(result.pass) };
    if (name === 'chain' && !skipped) {
      const details = result.details ?? result;
      check.remainingDiff = count(details.remainingDiff);
      check.readErrors = Array.isArray(details.readErrors) ? details.readErrors.length : count(details.readErrors);
    }
    return check;
  });
  const chainalysisCache = publicScreening(summary);
  const stats = fields(summary.stats, [...sources, 'local', 'chainalysis', 'merged', 'unique']);
  if (chainalysisCache.gap && stats.chainalysis !== null) stats.chainalysis = 0;
  const sourceHealth = fields(summary.sourceHealth, [...sources, 'chainalysis', 'localCache'], flag);
  if (sourceHealth.chainalysis === true && chainalysisCache.gap) sourceHealth.chainalysis = false;
  return {
    timestamp: iso(summary.timestamp), dryRun: flag(summary.dryRun),
    stats,
    sources: fields(summary.sources, sources),
    archive: archiveReceipt(summary),
    sourceIntegrity: Object.fromEntries(['ofac', 'hmt', 'openSanctions'].map(id =>
      [id, publicIntegrity(id, summary.sourceIntegrity?.[id])])),
    sourceHealth,
    provenance: Object.fromEntries(sources.map(id => [id, {
      ...fields(summary.provenance?.[id], ['input', 'accepted', 'rejected', 'duplicates', 'previousCount']),
      consistencyOk: flag(summary.provenance?.[id]?.consistencyOk),
    }])),
    chainalysisCache,
    reviewCandidates: count(summary.reviewCandidates),
    delist: {
      delisted: count(delist.delisted),
      confirmed: summary.dryRun !== false ? null :
        (Array.isArray(delist.addresses) ? delist.addresses.length : count(delist.confirmed)),
      rateLimited: Array.isArray(delist.rateLimited) ? delist.rateLimited.length : count(delist.rateLimited),
      failed: Array.isArray(delist.results) ? delist.results.filter(r => r.error).length : count(delist.failed),
    },
    chainDiff: fields(summary.chainDiff, [
      'candidateCount', 'actualUpdated', 'contractSkipped', 'postWriteDiffCount', 'postWriteReadErrors',
      'finalStateDiffCount', 'finalStateReadErrors', 'unchanged', 'readErrors', 'failedBatches',
    ]),
    backendDb: {
      status: allowed(database.status, ['success', 'failed', 'pending_finality', 'pending_publication',
        'unverified', 'not_run', 'skipped']),
      results: Array.isArray(database.results)
        ? database.results.map(r => fields(r, ['upserted', 'delisted'])) : [],
    },
    runtimeVerification: {
      pass: runtime.pass === true ? checks.slice(0, 2).every(c => c.pass === true) : flag(runtime.pass),
      checks,
    },
  };
}

function writeSyncReport(summary, env = process.env, directory = path.resolve(__dirname, '../logs')) {
  if (!/^[1-9][0-9]*$/.test(env.GITHUB_RUN_ID)) throw Error('Invalid daily run id');
  const report = syncReport(summary);
  writeJsonAtomic(path.join(directory, 'sync-' + env.GITHUB_RUN_ID + '.json'), report);
  return report;
}

// A manual run can validate the pipeline, but cannot establish that cron fired.
// Keep payloads, addresses, upstream errors and connection details out of the summary.
function dailyEvidence(result, event) {
  const trigger = event === 'schedule' ? 'scheduled' : event === 'repository_dispatch' ? 'external'
    : event === 'workflow_dispatch' ? 'manual' : 'other';
  const verification = result.runtimeVerification;
  const checks = Array.isArray(verification?.checks) ? verification.checks : [];
  const checked = name => checks.some(c => c.name === name && c.pass === true && c.skipped === false);
  const live = result.dryRun === false;
  const onlineOfac = result.sourceHealth?.ofac === true;
  const database = ['success', 'failed', 'skipped', 'not_run'].includes(result.backendDb?.status)
    ? result.backendDb.status : 'unknown';
  const verified = live && onlineOfac && database === 'success' && verification?.pass === true
    && checked('chain') && checked('public')
    && result.chainDiff?.finalStateDiffCount === 0 && result.chainDiff.finalStateReadErrors === 0;
  const count = n => Number.isSafeInteger(n) && n >= 0 ? n : 'unknown';
  const rows = [
    ['Trigger', trigger],
    ['Mode', live ? 'live' : 'dry run'],
    ['OFAC primary feed', onlineOfac ? 'online' : 'unverified'],
    ['Merged addresses', count(result.stats?.merged)],
    ['Scam Sniffer historical file', archiveReceipt(result)?.updated_at ?? 'unverified'],
    ['Archive checked', archiveReceipt(result)?.checked_at ?? 'unverified'],
    ['Backend database', database],
    ['Chain verification', checked('chain') ? 'passed' : 'unverified'],
    ['Public API verification', checked('public') ? 'passed' : 'unverified'],
    ['Remaining differences', count(result.chainDiff?.finalStateDiffCount)],
    ['Read errors', count(result.chainDiff?.finalStateReadErrors)],
  ];
  const markdown = [
    '## Daily sync evidence', '', '| Measurement | Result |', '| --- | --- |',
    ...rows.map(([label, value]) => `| ${label} | ${value} |`), '',
  ].join('\n');
  return { verified, markdown };
}

function recordEvidence(result, env = process.env) {
  const { verified, markdown } = dailyEvidence(result, env.GITHUB_EVENT_NAME);
  if (env.GITHUB_STEP_SUMMARY) {
    try {
      fs.appendFileSync(env.GITHUB_STEP_SUMMARY, markdown, 'utf8');
    } catch {
      // A reporting outage must not lead to replaying an already completed sync.
      console.warn('Daily sync step summary unavailable');
    }
  }
  return verified;
}

module.exports = { dailyEvidence, recordEvidence, syncReport, writeSyncReport };
