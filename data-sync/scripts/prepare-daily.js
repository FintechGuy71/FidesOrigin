'use strict';

const fs = require('node:fs');
const { planDailyRelease, planRemovals, digest } = require('../src/dailyRelease');
const { estimatePlan } = require('../src/sepoliaPermissions');
const { readHistory, prepare, appendRecord, recoveryRef } = require('../src/dailyStore');
const { savePlan, journalPath, seal, report } = require('../src/dailyHandoff');
const { verifyRecovery, submissions } = require('./verify-daily-finality');
const { withBackend } = require('./push-to-backend-db');
const { writeSyncReport } = require('../src/dailyEvidence');

async function reconcile({ previous, prepared }, verify = verifyRecovery) {
  const receipts = [];
  const prior = new Set([
    ...Object.keys(previous?.manifest.members ?? {}), ...(previous?.manifest.pending_removals ?? []),
  ]);
  for (const row of prepared) {
    // Never re-sign a lost response. Re-read only the existing hashes and
    // refuse the new plan if any prior outcome is ambiguous or unfinalized.
    const signed = submissions(row.journal, { requireSigned: true });
    if (row.manifest.calls && !signed.every((item, index) => {
      const call = row.manifest.calls[index];
      return call && call.kind === item.kind && call.nonce === item.nonce &&
        call.dataHash === item.dataHash && item.version === row.version;
    })) throw Error('Prior journal does not match the prepared plan');
    receipts.push({ version: row.version, verified: await verify(signed) });
    for (const a of [...row.manifest.removed, ...row.manifest.pending_removals]) prior.add(a);
  }
  return { prior: [...prior], receipts };
}

async function prepareDaily({ contract, provider, currentRoot, batchSize, sanctioned, entries, ...input }, env = process.env) {
  const history = await withBackend(readHistory);
  if (history.storage !== 'postgres') throw Error('Migration 009 required before signing');
  const { prior, receipts } = await reconcile(history);
  const removals = await planRemovals(contract, entries, sanctioned, prior, Math.floor(Date.now() / 1000));
  const release = planDailyRelease({
    ...input, ...removals, entries, runId: env.GITHUB_RUN_ID, commit: env.GITHUB_SHA,
    previous: history.previous, recovered: history.prepared.map(recoveryRef), storage: history.storage,
  });
  if (!release.manifest.community.archive || !release.manifest.risk_only.length) {
    throw Error('No verifiable historical archive for first publication');
  }
  release.manifest.recovery_receipts = receipts;
  release.manifest.calls = await estimatePlan(provider, release.manifest, currentRoot,
    entries, input.initialProfiles, batchSize);
  release.version = digest(release.manifest);
  savePlan(release, env);
  await withBackend(client => prepare(client, release));
  report(release, 'prepared');

  const journal = [];
  return {
    release,
    async record(operation) {
      const row = { ...operation, version: release.version };
      fs.appendFileSync(journalPath, JSON.stringify(row) + '\n', { flush: true });
      await withBackend(client => appendRecord(client, release, journal, row));
      journal.push(row);
    },
    seal(summary) {
      const stage = seal({ release, journal, entries, summary }, env);
      writeSyncReport(stage.acceptance, env);
      report(release, 'pending_finality');
      return stage;
    },
  };
}

module.exports = { prepareDaily, reconcile };
