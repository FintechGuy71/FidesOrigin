'use strict';

const fs = require('node:fs');

// A manual run can validate the pipeline, but cannot establish that cron fired.
// Keep payloads, addresses, upstream errors and connection details out of the summary.
function dailyEvidence(result, event) {
  const trigger = event === 'schedule' ? 'scheduled' : event === 'workflow_dispatch' ? 'manual' : 'other';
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

module.exports = { dailyEvidence, recordEvidence };
