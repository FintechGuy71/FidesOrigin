'use strict';

const fs = require('node:fs');
const { planDailyRelease, planRemovals } = require('../src/dailyRelease');
const { readHistory, prepare, appendRecord, recoveryRef } = require('../src/dailyStore');
const { savePlan, journalPath, seal } = require('../src/dailyHandoff');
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

async function prepareDaily({ contract, sanctioned, entries, ...input }, env = process.env) {
  const history = await withBackend(readHistory);
  const prior = await reconcile(history);
  const removals = await planRemovals(contract, entries, sanctioned, prior, Math.floor(Date.now() / 1000));
  const release = planDailyRelease({
    ...input, ...removals, entries, runId: env.GITHUB_RUN_ID, commit: env.GITHUB_SHA,
    previous: history.previous, recovered: history.prepared.map(recoveryRef), storage: history.storage,
  });
  savePlan(release, env);
  if (history.storage === 'postgres') {
    await withBackend(client => prepare(client, release));
  } else {
    console.warn('::warning::Migration 009 missing. No durable version pointer or cross-run journal. Check the redacted release artifact.');
  }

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
      return seal({ release, journal, entries, summary }, env);
    },
  };
}

module.exports = { prepareDaily, reconcile };
