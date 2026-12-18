'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { readFileSync } = require('node:fs');
const { EventEmitter } = require('node:events');
const path = require('node:path');
const vm = require('node:vm');
const schedule = require('../src/dailySchedule');

// Exercise the real scheduler without spawning a process, loading local
// configuration, writing state to disk or contacting alert destinations.
function startScheduler(env) {
  const started = [];
  const reads = [];
  const saved = [];
  const outputs = [];
  const timeouts = [];
  const child = Object.assign(new EventEmitter(), { stdout: { pipe() {} }, stderr: { pipe() {} } });
  const noop = () => {};
  const modules = {
    fs: {
      mkdirSync: noop, writeFileSync: (_, json) => saved.push(JSON.parse(json)), renameSync: noop,
      appendFileSync: file => outputs.push(file), statSync: () => ({ size: 0 }),
      readFileSync(file) { reads.push(file); return '{}'; },
      createWriteStream(file) { outputs.push(file); return { end: noop }; },
    },
    path, dotenv: { config: options => reads.push(options.path) },
    child_process: { spawn(command, args, options) { started.push({ command, args, options }); return child; } },
    '../src/dailySchedule': schedule, '../src/alertManager': { sendAlert: noop },
  };
  const script = require.resolve('../scripts/daily-sync-scheduler');
  const local = { exports: {} };
  const instant = new Date(2026, 11, 18, 6).getTime();
  vm.runInNewContext(readFileSync(script, 'utf8'), {
    module: local, __dirname: path.dirname(script), require: name => modules[name], URL,
    Date: class extends Date {
      constructor(value = instant) { super(value); }
      static now() { return instant; }
    },
    process: {
      execPath: 'node', stdout: { write: noop }, stderr: { write: noop },
      env,
    },
    setTimeout: (_, ms) => timeouts.push(ms), clearTimeout: noop,
  });
  local.exports.tick();
  return { started, child, scheduler: local.exports, instant, reads, saved, outputs, timeouts };
}

test('the local scheduler launches one preview and cannot retry a failed occurrence', () => {
  const { started, child, scheduler, instant } = startScheduler({
    DRY_RUN: 'false', DAILY_SYNC_MAX_ATTEMPTS: '5', DAILY_SYNC_RETRY_DELAY_MS: '0',
  });
  child.emit('exit', 1, null);
  scheduler.tick();
  scheduler.runSync(schedule.getScheduledFor(new Date(instant)));
  assert.equal(started.length, 1);
  assert.deepEqual([...started[0].args], [require.resolve('../scripts/daily-sync'), '--dry-run']);
  assert.equal(started[0].options.env.DRY_RUN, 'true');
});

test('the preview child never receives credentials, workflow state or Node loader overrides', () => {
  const sensitive = [
    'SYNC_PRIVATE_KEY', 'PRIVATE_KEY', 'DEPLOYER_PRIVATE_KEY', 'AWS_KMS_KEY_ID', 'AWS_SECRET_ACCESS_KEY',
    'KMS_PROVIDER', 'ALLOW_LOCAL_SIGNER', 'DATABASE_URL', 'BACKEND_DATABASE_URL', 'DATABASE_URL_SYNC_VALUE',
    'CHAIN_WRITE_REDIS_URL', 'REDIS_URL', 'SLACK_WEBHOOK_URL', 'PAGERDUTY_KEY', 'GITHUB_TOKEN',
    'GITHUB_ACTIONS', 'GITHUB_OUTPUT', 'GITHUB_RUN_ID', 'CHAINALYSIS_BATCH_BASE64', 'CHAINALYSIS_BATCH_FILE',
    'CHAINALYSIS_CACHE_SHA256', 'DOTENV_CONFIG_PATH', 'NODE_OPTIONS', 'Node_Options', 'NODE_PATH',
    'NODE_V8_COVERAGE', 'NODE_TLS_REJECT_UNAUTHORIZED', 'LD_PRELOAD', 'FUTURE_PROVIDER_CREDENTIAL',
    'RPC_URL', 'RPC_URLS', 'OPEN_SANCTIONS_URL', 'DAILY_SYNC_LOG_FILE',
  ];
  const parent = Object.fromEntries(sensitive.map(key => [key, 'synthetic-sensitive']));
  parent.NODE_OPTIONS = '--require=synthetic-sensitive';
  parent.DRY_RUN = 'false';
  const { started: [{ options, args }] } = startScheduler(parent);
  assert.equal(options.env.DRY_RUN, 'true');
  assert.equal(options.env.ELECTRON_RUN_AS_NODE, '1');
  assert.doesNotMatch(JSON.stringify({ options, args }), /synthetic-sensitive/);
  assert.equal(parent.NODE_OPTIONS, '--require=synthetic-sensitive');
});

test('only the scheduler reads its explicit local settings and never opens the deployment .env', () => {
  const { reads, saved, outputs, timeouts, started } = startScheduler({
    DAILY_SYNC_HOUR: '04', DAILY_SYNC_MINUTE: '09', DAILY_SYNC_TIMEOUT_MS: '123456',
    DAILY_SYNC_STATE_FILE: 'local.json', DAILY_SYNC_LOG_FILE: 'scheduler.log',
    DAILY_SYNC_PREVIEW_LOG_FILE: 'preview.log',
  });
  assert.deepEqual(reads, ['local.json']);
  assert.equal(saved.at(-1).schedule, '04:09 daily');
  assert.deepEqual(outputs, ['scheduler.log', 'preview.log']);
  assert.deepEqual(timeouts, [123456]);
  assert.doesNotMatch(JSON.stringify(started), /DAILY_SYNC_|local\.json|scheduler\.log|preview\.log/);
});

test('preview keeps system paths, credential-free proxies and validated read-only Sepolia options', () => {
  const system = {
    PATH: '/bin', SystemRoot: 'C:\\Windows', TMPDIR: '/scratch', TZ: 'UTC',
    HTTPS_PROXY: 'http://localhost:8088', http_proxy: 'https://[::1]:8443',
    NO_PROXY: 'localhost,127.0.0.1,.example.test',
  };
  const options = {
    RISK_REGISTRY_ADDRESS: '0x' + '1'.repeat(40), MERKLE_REGISTRY_ADDRESS: '0x' + '2'.repeat(40),
    BATCH_SIZE: '25', OFAC_DOWNLOAD_INACTIVITY_MS: '30000',
  };
  const { started } = startScheduler({
    ...system, ...options, CHAIN_ID: '1',
    RPC_URL: 'https://rpc.example.test/secret', RPC_URLS: 'https://secret@example.test',
    HTTP_PROXY: 'http://secret:pw@example.test', https_proxy: 'https://proxy.test/?token=secret',
    ALL_PROXY: 'http://proxy.test/secret', all_proxy: 'bad-proxy', no_proxy: 'http://secret@example.test',
    RISK_REGISTRY_CONTRACT: 'secret', OFAC_DOWNLOAD_MAX_DURATION_MS: '-1',
  });
  const { env } = started[0].options;
  for (const [key, value] of Object.entries({ ...system, ...options })) assert.equal(env[key], value, key);
  assert.equal(env.CHAIN_ID, '11155111');
  assert.equal(env.RPC_URL, 'https://ethereum-sepolia-rpc.publicnode.com');
  for (const key of ['RPC_URLS', 'HTTP_PROXY', 'https_proxy', 'ALL_PROXY', 'all_proxy',
    'no_proxy', 'RISK_REGISTRY_CONTRACT', 'OFAC_DOWNLOAD_MAX_DURATION_MS']) assert.equal(env[key], undefined, key);
});

test('the crontab example contains only one daily preview', () => {
  const file = readFileSync(path.resolve(__dirname, '../../scripts/crontab.example'), 'utf8');
  const lines = file.split(/\r?\n/).filter(line => !line.startsWith('#') && line.includes('daily-sync.js'));
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^37 3 \* \* \* .*daily-sync\.js --dry-run\s/);
});
