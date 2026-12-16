'use strict';

// This step receives the backend role only. The signing process has exited.
const fs = require('node:fs');
const path = require('node:path');
const { digest, validateFinality } = require('../src/dailyRelease');
const { readJournal, readStage, proofPath, report } = require('../src/dailyHandoff');
const { writeJsonAtomic } = require('../src/utils/atomicWrite');
const { buildMerkleTree, dumpTree } = require('../src/merkleBuilder');
const { recordEvidence, writeSyncReport } = require('../src/dailyEvidence');
const { submissions } = require('./verify-daily-finality');
const { publishFinalized } = require('./push-to-backend-db');
const { verifyDailyRuntime } = require('./verify-daily-runtime');

function refresh(entries, tree) {
  const cache = path.resolve(__dirname, '../cache');
  writeJsonAtomic(path.join(cache, 'risk-database.json'), entries);
  writeJsonAtomic(path.join(cache, 'merkle-tree.json'), JSON.parse(dumpTree(tree)));
  fs.writeFileSync(path.join(cache, 'merkle-root-latest.txt'), tree.root);
}

async function publishDaily(env, journal, proof) {
  const stage = readStage(env, journal);
  const { release, entries, sourceHealth, stats, chainDiff } = stage;
  if (digest(proof) !== env.DAILY_PROOF_SHA256) throw Error('Unexpected finality proof');
  submissions(journal, { requireSigned: true });
  validateFinality(release, journal, proof);
  const tree = buildMerkleTree(entries);
  if (tree.root !== release.manifest.root || tree.count !== stats.merged) throw Error('Cache input changed');

  const summary = {
    ...stage.acceptance, dryRun: false, sourceHealth, stats, chainDiff,
    merkle: { root: tree.root, leaves: tree.count }, backendDb: { status: 'pending_publication' },
  };
  writeSyncReport(summary, env);
  let receipt;
  try {
    receipt = await publishFinalized(release, journal, proof);
  } catch (error) {
    // A lost commit acknowledgement must not be reported as a known rollback.
    summary.backendDb.status = 'unverified';
    writeSyncReport(summary, env);
    throw error;
  }
  summary.backendDb = { status: 'success', results: [receipt] };
  writeSyncReport(summary, env);
  const status = 'active';
  const detail = { snapshot: proof.snapshot, database: receipt, cache: 'pending' };
  report(release, status, detail);
  try {
    refresh(entries, tree);
    detail.cache = 'updated';
  } catch {
    report(release, status, { ...detail, cache: 'failed' });
    throw Error('Database committed. Refresh the cache without replaying transactions.');
  }

  // Retain the live runtime/public checks in addition to the pinned readback.
  summary.runtimeVerification = await verifyDailyRuntime(summary, { release, snapshot: proof.snapshot });
  writeSyncReport(summary, env);
  const verified = recordEvidence(summary, env);
  report(release, status, { ...detail, runtime_verified: verified });
  if (!verified) throw Error('Committed release needs runtime reconciliation');
  console.log('Verified the daily publication', release.version, status);
}

if (require.main === module) {
  Promise.resolve().then(() => publishDaily(process.env, readJournal(),
    JSON.parse(fs.readFileSync(proofPath, 'utf8')))).then(() => process.exit(0)).catch(() => {
    console.error('Daily publication incomplete. Inspect the release status and reconcile the original hashes. Do not replay the signing step.');
    process.exit(1);
  });
}

module.exports = { publishDaily };
