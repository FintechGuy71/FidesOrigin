process.env.RISK_REGISTRY_ADDRESS = '0x0000000000000000000000000000000000000001';
process.env.FATF_RISK_REGISTRY_ADDRESS = process.env.RISK_REGISTRY_ADDRESS;
process.env.PUBLISHER_PRIVATE_KEY = '0x' + '11'.repeat(32);

const Transport = require('winston-transport');
const { logger } = require('../dist/src/logger');

const LEVEL = Symbol.for('level');
const MESSAGE = Symbol.for('message');

class ProbeTransport extends Transport {
  constructor(options) {
    super(options);
    this.records = [];
  }
  log(info, callback) {
    this.records.push(info);
    callback();
  }
}

async function waitFor(probe, count) {
  for (let i = 0; i < 100; i++) {
    if (probe.records.length >= count) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

// [Audit 2026-12-10 P1] Two regressions in src/logger.ts:
//  1. deepRedact() rebuilt the record from Object.keys(), dropping
//     Symbol.for('level'). winston-transport filters with
//     `this.levels[level] >= this.levels[info[LEVEL]]` (modern.js:80), so every
//     record was silently discarded — no stdout output and 0-byte log files.
//  2. `logger.error(err)` makes winston use the Error instance itself as the
//     record (create-logger.js:78); `message`/`stack` are own NON-enumerable,
//     so `{ ...info }` dropped them and the record carried no error content.
describe('logger record delivery and redaction', () => {
  let probe;

  beforeEach(() => {
    probe = new ProbeTransport();
    logger.add(probe);
  });

  afterEach(() => {
    logger.remove(probe);
  });

  it('delivers an info record to the transport', async () => {
    logger.info('delivery probe');
    await waitFor(probe, 1);
    expect(probe.records).toHaveLength(1);
    expect(probe.records[0][LEVEL]).toBe('info');
  });

  it('keeps the level symbol for warn and error records', async () => {
    logger.warn('warn probe');
    logger.error('error probe');
    await waitFor(probe, 2);
    expect(probe.records.map((record) => record[LEVEL])).toEqual(['warn', 'error']);
  });

  it('still redacts sensitive metadata', async () => {
    logger.info('redaction probe', {
      apiKey: 'SECRET_VALUE',
      keyId: 'kms-key-id',
      vaultPath: '/secret/data/fidesorigin',
    });
    await waitFor(probe, 1);
    const json = String(probe.records[0][MESSAGE]);
    expect(json).not.toContain('SECRET_VALUE');
    expect(json).not.toContain('kms-key-id');
    expect(json).not.toContain('/secret/data/fidesorigin');
    expect(json).toContain('***REDACTED***');
  });

  it('keeps the message and redacts the stack for logger.error(err)', async () => {
    logger.error(new Error('top level boom'));
    await waitFor(probe, 1);
    const record = probe.records[0];
    expect(record.message).toBe('top level boom');
    const json = String(record[MESSAGE]);
    expect(json).toContain('top level boom');
    expect(json).toContain('[STACK REDACTED]');
  });

  it('redacts the stack of an Error passed as metadata', async () => {
    logger.error('context message', { error: new Error('metadata boom') });
    await waitFor(probe, 1);
    const json = String(probe.records[0][MESSAGE]);
    expect(json).toContain('metadata boom');
    expect(json).toContain('[STACK REDACTED]');
  });
});
