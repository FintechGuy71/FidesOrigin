'use strict';

const fs = require('node:fs');
const { planDailyRelease, planRemovals, digest } = require('../src/dailyRelease');
const { estimatePlan } = require('../src/sepoliaPermissions');
const { readHistory, prepare, appendRecord, recoveryRef } = require('../src/dailyStore');
const { savePlan, journalPath, seal, report } = require('../src/dailyHandoff');
const { verifyAll, submissions } = require('./verify-daily-finality');
const { withBackend } = require('./push-to-backend-db');

async function reconcile({ previous, prepared }, verify = verifyAll) {
  const prior = new Set([
    ...Object.keys(previous?.manifest.members ?? {}), ...(previous?.manifest.pending_removals ?? []),
  ]);
  for (const row of prepared) {
    // Never re-sign a lost response. Re-read only the existing hashes and
    // refuse the new plan if any prior outcome is ambiguous or unfinalized.
    const signed = submissions(row.journal, { requireSigned: true });
    await verify(signed, undefined, { timeout: 0 });
    for (const a of [...row.manifest.removed, ...row.manifest.pending_removals]) prior.add(a);
  }
  return [...prior];
}

async function prepareDaily({ contract, provider, currentRoot, batchSize, sanctioned, entries, ...input }, env = process.env) {
  const history = await withBackend(readHistory);
  const prior = await reconcile(history);
  const removals = await planRemovals(contract, entries, sanctioned, prior, Math.floor(Date.now() / 1000));
  const release = planDailyRelease({
    ...input, ...removals, entries, runId: env.GITHUB_RUN_ID, commit: env.GITHUB_SHA,
    previous: history.previous, recovered: history.prepared.map(recoveryRef), storage: history.storage,
  });
  release.manifest.calls = await estimatePlan(provider, release.manifest, currentRoot,
    entries, input.initialProfiles, batchSize);
  release.version = digest(release.manifest);
  savePlan(release, env);
  if (history.storage === 'postgres') {
    await withBackend(client => prepare(client, release));
  } else {
    console.warn('::warning::Migration 009 missing. No durable version pointer or cross-run journal. Check the redacted release artifact.');
  }
  report(release, 'prepared');

  const journal = [];
  return {
    release,
    async record(operation) {
      const row = { ...operation, version: release.version };
      fs.appendFileSync(journalPath, JSON.stringify(row) + '\n', { flush: true });
      if (release.storage === 'postgres') {
        await withBackend(client => appendRecord(client, release, journal, row));
      }
      journal.push(row);
    },
    seal(summary) {
      const stage = seal({ release, journal, entries, summary }, env);
      report(release, 'pending_finality');
      return stage;
    },
  };
}

module.exports = { prepareDaily, reconcile };
