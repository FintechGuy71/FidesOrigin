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
test('the local scheduler launches one preview and cannot retry a failed occurrence', () => {
  const started = [];
  const child = Object.assign(new EventEmitter(), { stdout: { pipe() {} }, stderr: { pipe() {} } });
  const noop = () => {};
  const modules = {
    fs: {
      mkdirSync: noop, writeFileSync: noop, renameSync: noop, appendFileSync: noop,
      statSync: () => ({ size: 0 }), readFileSync: () => '{}', createWriteStream: () => ({ end: noop }),
    },
    path, dotenv: { config: noop },
    child_process: { spawn(command, args, options) { started.push({ command, args, options }); return child; } },
    '../src/dailySchedule': schedule, '../src/alertManager': { sendAlert: noop },
  };
  const script = require.resolve('../scripts/daily-sync-scheduler');
  const local = { exports: {} };
  const instant = new Date(2026, 11, 18, 6).getTime();
  vm.runInNewContext(readFileSync(script, 'utf8'), {
    module: local, __dirname: path.dirname(script), require: name => modules[name],
    Date: class extends Date {
      constructor(value = instant) { super(value); }
      static now() { return instant; }
    },
    process: {
      execPath: 'node', stdout: { write: noop }, stderr: { write: noop },
      env: { DRY_RUN: 'false', DAILY_SYNC_MAX_ATTEMPTS: '5', DAILY_SYNC_RETRY_DELAY_MS: '0' },
    },
    setTimeout: noop, clearTimeout: noop,
  });
  local.exports.tick();
  child.emit('exit', 1, null);
  local.exports.tick();
  local.exports.runSync(schedule.getScheduledFor(new Date(instant)));
  assert.equal(started.length, 1);
  assert.deepEqual([...started[0].args], [require.resolve('../scripts/daily-sync'), '--dry-run']);
  assert.equal(started[0].options.env.DRY_RUN, 'true');
});

test('the crontab example contains only one daily preview', () => {
  const file = readFileSync(path.resolve(__dirname, '../../scripts/crontab.example'), 'utf8');
  const lines = file.split(/\r?\n/).filter(line => !line.startsWith('#') && line.includes('daily-sync.js'));
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^37 3 \* \* \* .*daily-sync\.js --dry-run\s/);
});
