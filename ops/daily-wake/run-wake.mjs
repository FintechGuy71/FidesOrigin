// Manual runner for the daily wake Worker.
//
// Use an explicit slot for both modes. A manual dispatch cannot attest that
// a Cloudflare Cron Trigger fired, even when it uses the same transport.
//
//   node run-wake.mjs '17 7 * * *'         # rehearsal: no claim, no signer
//   node run-wake.mjs '17 7 * * *' --live  # live wake, still subject to admission

import { dispatch, WAKES } from './worker.mjs';

function fail(message) {
  console.error('daily-wake: ' + message);
  process.exit(1);
}

const [cron, flag, ...extra] = process.argv.slice(2);
if (!WAKES.has(cron) || (flag !== undefined && flag !== '--live') || extra.length) {
  fail("usage: node run-wake.mjs '17 H * * *' [--live] (choose the current UTC slot, H=7 through 14)");
}

const env = {
  GITHUB_REPOSITORY: process.env.GITHUB_REPOSITORY,
  GITHUB_TOKEN: process.env.GITHUB_TOKEN,
};
if (!env.GITHUB_REPOSITORY || !env.GITHUB_TOKEN)
  fail('GITHUB_REPOSITORY and GITHUB_TOKEN are required');

dispatch(env, cron, flag !== '--live')
  .then((result) => console.log('daily-wake: dispatched ' + JSON.stringify(result)))
  .catch((error) => fail(error && error.message ? error.message : String(error)));
