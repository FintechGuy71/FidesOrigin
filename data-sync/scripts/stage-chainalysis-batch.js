'use strict';

const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { isWakeTrigger } = require('../src/dailyWake');

const repo = 'FintechGuy71/FidesOrigin';
const wakes = new Set(['17 7 * * *', '41 7 * * *', '23 8 * * *']);

function stageBatch(env) {
  if (env.GITHUB_ACTIONS !== 'true' || env.GITHUB_REPOSITORY !== repo ||
      env.GITHUB_WORKFLOW_REF !== repo + '/.github/workflows/daily-sanctions-sync.yml@refs/heads/main' ||
      env.GITHUB_REF !== 'refs/heads/main' || env.GITHUB_RUN_ATTEMPT !== '1' ||
      !isWakeTrigger(env) || !wakes.has(env.DAILY_CRON) ||
      !/^[1-9][0-9]*$/.test(env.GITHUB_RUN_ID) || !/^[a-f0-9]{40}$/.test(env.GITHUB_SHA) ||
      env.BATCH_ADMITTED !== 'true' || env.DRY_RUN !== 'false') return 'invalid';
  const encoded = env.CHAINALYSIS_BATCH_BASE64;
  if (encoded == null || encoded === '') return 'missing';
  const expected = env.CHAINALYSIS_CACHE_SHA256;
  if (expected == null || expected === '') return 'unverified';
  // Bound the encoded secret before allocating. Canonical Base64 is ASCII.
  if (typeof encoded !== 'string' || encoded.length > 48000 ||
      typeof expected !== 'string' || !/^[a-f0-9]{64}$/i.test(expected)) return 'invalid';
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.toString('base64') !== encoded) return 'invalid';
  if (createHash('sha256').update(bytes).digest('hex') !== expected.toLowerCase()) return 'digest-mismatch';
  // Do not accept a path from the caller, recover a partial file or reuse a
  // previous run's directory. The consumer checks the bytes and batch again.
  try {
    const root = env.RUNNER_TEMP;
    if (!path.isAbsolute(root) || !fs.lstatSync(root).isDirectory() || fs.realpathSync(root) !== root) {
      return 'invalid';
    }
    const dir = path.join(root, 'fidesorigin-chainalysis');
    fs.mkdirSync(dir, { mode: 0o700 });
    fs.writeFileSync(path.join(dir, 'chainalysis-sanctions.json'), bytes, {
      flag: 'wx', mode: 0o600, flush: true,
    });
    return 'staged';
  } catch {
    return 'invalid';
  }
}

module.exports = { stageBatch };

if (require.main === module) {
  const status = process.argv.length === 2 ? stageBatch(process.env) : 'invalid';
  process.stdout.write('status=' + status + '\n');
}
