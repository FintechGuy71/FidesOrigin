// Manual runner for the daily wake Worker.
//
// It imports the exact module that is deployed to Cloudflare and invokes the
// same dispatch path, so a local run verifies the deployed code. Use it for
// an operational wake when the external scheduler did not fire, and for the
// rehearsal that must run before the first live external wake.
//
//   node run-wake.mjs '17 7 * * *' true    # rehearsal: no claim, no signer
//   node run-wake.mjs '17 7 * * *'         # live wake

import { dispatch, WAKES } from './worker.mjs';

function fail(message) {
  console.error('daily-wake: ' + message);
  process.exit(1);
}

const [cron, rehearsalFlag] = process.argv.slice(2);
if (!cron || !WAKES.has(cron))
  fail('usage: node run-wake.mjs <' + [...WAKES.keys()].join('|') + '> [true]');
if (rehearsalFlag !== undefined && rehearsalFlag !== 'true' && rehearsalFlag !== 'false') {
  fail('the rehearsal flag must be true or false');
}

const env = {
  GITHUB_REPOSITORY: process.env.GITHUB_REPOSITORY,
  GITHUB_TOKEN: process.env.GITHUB_TOKEN,
};
if (!env.GITHUB_REPOSITORY || !env.GITHUB_TOKEN)
  fail('GITHUB_REPOSITORY and GITHUB_TOKEN are required');

dispatch(env, cron, rehearsalFlag === 'true')
  .then((result) => console.log('daily-wake: dispatched ' + JSON.stringify(result)))
  .catch((error) => fail(error && error.message ? error.message : String(error)));
