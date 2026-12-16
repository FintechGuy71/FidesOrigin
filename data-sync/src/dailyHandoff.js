'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { digest, checkRelease, publicEvidence } = require('./dailyRelease');
const { checkContext, RISK, MERKLE, OWNER } = require('./sepoliaPermissions');
const { writeJsonAtomic } = require('./utils/atomicWrite');
const { syncReport } = require('./dailyEvidence');

const logs = path.resolve(__dirname, '../logs');
const journalPath = path.join(logs, 'sepolia-submissions.jsonl');
const proofPath = path.join(logs, 'sepolia-finality.json');
const privateWrite = { flag: 'wx', mode: 0o600, flush: true };

function requireRun(env) {
  checkContext(env, { chainId: 11155111, riskRegistryAddress: RISK, merkleRegistryAddress: MERKLE }, OWNER);
  if (!/^[1-9][0-9]*$/.test(env.GITHUB_RUN_ID) || !/^[0-9a-f]{40}$/.test(env.GITHUB_SHA) ||
      !env.RUNNER_TEMP || !env.GITHUB_OUTPUT || env.DRY_RUN === 'true') {
    throw Error('Invalid daily release context');
  }
}

function readJournal() {
  return fs.readFileSync(journalPath, 'utf8').split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
}

function report(release, status, extra = {}) {
  const evidence = { ...publicEvidence(release, status), storage: release.storage, ...extra };
  writeJsonAtomic(path.join(logs, 'daily-publication.json'), evidence);
  return evidence;
}

function savePlan(release, env) {
  requireRun(env);
  checkRelease(release);
  fs.writeFileSync(path.join(env.RUNNER_TEMP, 'daily-private-plan.json'), JSON.stringify(release), privateWrite);
  report(release, 'planned');
}

// Keep the private dataset on the runner. Only hashes cross workflow outputs.
function seal({ release, journal, entries, summary }, env = process.env) {
  requireRun(env);
  checkRelease(release);
  const { sourceHealth, chainDiff, stats, backendDb } = summary;
  if (backendDb.status !== 'pending_finality' || chainDiff.finalStateDiffCount !== 0 ||
      chainDiff.finalStateReadErrors !== 0 || stats.merged !== entries.length) {
    throw Error('Daily stage is incomplete');
  }
  const acceptance = syncReport({ ...summary, reviewCandidates: release.manifest.review_candidates.length });
  const stage = { release, entries, sourceHealth, chainDiff, stats, acceptance, journal_digest: digest(journal) };
  fs.writeFileSync(path.join(env.RUNNER_TEMP, 'daily-private-stage.json'), JSON.stringify(stage), privateWrite);
  fs.appendFileSync(env.GITHUB_OUTPUT, 'handoff=' + digest(stage) + '\n');
  return stage;
}

function readStage(env, journal) {
  requireRun(env);
  if (env.SYNC_PRIVATE_KEY || env.PRIVATE_KEY) throw Error('Signing material in a keyless step');
  const stage = JSON.parse(fs.readFileSync(path.join(env.RUNNER_TEMP, 'daily-private-stage.json'), 'utf8'));
  const { release } = stage;
  checkRelease(release);
  if (release.manifest.run_id !== env.GITHUB_RUN_ID || release.manifest.commit !== env.GITHUB_SHA ||
      digest(stage) !== env.DAILY_HANDOFF_SHA256 || digest(journal) !== stage.journal_digest ||
      journal.some(row => row.version !== release.version)) {
    throw Error('Unexpected daily release, journal or run');
  }
  return stage;
}

module.exports = { savePlan, report, seal, readStage, readJournal, journalPath, proofPath };
