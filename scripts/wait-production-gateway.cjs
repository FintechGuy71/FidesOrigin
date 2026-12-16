'use strict';

const assert = require('node:assert/strict');
const { setTimeout: sleep } = require('node:timers/promises');

// The four homepages can switch before the independent API project.
// Wait on the deployment status. Never treat a stale response as a pass
// or retry an actual safety check until a favourable answer appears.
async function waitForGateway({sha, token, request = fetch, pause = sleep, attempts = 30}) {
  assert.match(sha, /^[0-9a-f]{40}$/);
  assert.ok(token, 'Missing status read token');
  const url = 'https://api.github.com/repos/FintechGuy71/FidesOrigin/commits/' + sha + '/status';
  for (let n = 0; n < attempts; n++) {
    const response = await request(url, {
      redirect: 'error', signal: AbortSignal.timeout(9000),
      headers: { Accept: 'application/vnd.github+json', Authorization: 'Bearer ' + token },
    }).catch(() => null);
    if (response?.status === 200) {
      const report = await response.json();
      assert.ok(report.sha === sha && Array.isArray(report.statuses), 'Unexpected status report');
      const gateway = report.statuses.find(row => /^Vercel [–-] fidesorigin-api$/.test(row.context));
      if (gateway?.state === 'success') {
        assert.match(gateway.target_url, /^https:\/\/vercel\.com\/fintechguy71s-projects\/fidesorigin-api\/[A-Za-z0-9]+$/);
        return;
      }
    } else if (response && response.status < 500) {
      throw Error('Cannot read production deployment status');
    }
    if (n + 1 < attempts) await pause(15000);
  }
  throw Error('Public API deployment did not reach the requested main revision');
}

module.exports = { waitForGateway };
if (require.main === module) {
  waitForGateway({sha: process.env.GITHUB_SHA, token: process.env.GITHUB_TOKEN})
    .then(() => console.log('Confirmed the production API revision.'))
    .catch(error => { console.error(error.message); process.exitCode = 1; });
}
