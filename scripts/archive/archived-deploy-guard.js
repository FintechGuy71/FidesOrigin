'use strict';

/**
 * Guard for the archived deploy scripts.
 *
 * The scripts in scripts/archive/ deploy contracts and send live-chain
 * transactions. They are inert by default: running one without an explicit
 * opt-in exits non-zero and does nothing else, so a stray "node
 * scripts/archive/..." can never touch a live network.
 *
 * Opt in deliberately:
 *   ALLOW_ARCHIVED_DEPLOY=1 node scripts/archive/deploy-multichain.js
 *
 * Set ALLOW_ARCHIVED_DEPLOY=1 in the environment of the deployment job, not
 * in a committed file.
 */

const ALLOW_FLAG = 'ALLOW_ARCHIVED_DEPLOY';

function assertArchivedDeployAllowed(env = process.env, exit = process.exit) {
  if (env[ALLOW_FLAG] === '1') return true;
  console.error(
    '[archived] REFUSING TO RUN: this script can deploy contracts and send live-chain transactions.',
    '[archived] Set ALLOW_ARCHIVED_DEPLOY=1 to run it deliberately:',
    '[archived]   ALLOW_ARCHIVED_DEPLOY=1 node scripts/archive/<script>.js'
  );
  exit(1);
  return false;
}

module.exports = { assertArchivedDeployAllowed, ALLOW_FLAG };
