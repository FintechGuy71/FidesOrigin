'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Client } = require('pg');
const {
  PROJECTION_SQL, normalizeProjection, validateProjection,
} = require('../scripts/audit-screening-integrity');

const member = '0x' + 'a'.repeat(40);
const second = '0x' + 'b'.repeat(40);
const candidate = '0x' + 'c'.repeat(40);

test('CI isolates projection checks from migrations and preserves the visibility matrix', () => {
  const db = require('node:fs').readFileSync(require('node:path').resolve(
    __dirname, '../../.github/workflows/sync-databases.yml'), 'utf8').replaceAll('\r\n', '\n');
  assert.doesNotMatch(db, /secrets\.|BACKEND_DATABASE_URL|CONFIRM_REMOVE_UNMATCHED_ROWS|node scripts\/remove-unmatched-risk-rows/);
  assert.match(db, /services:\n\s+postgres:[\s\S]+postgres:16@sha256:[a-f0-9]{64}/);
  assert.equal(db.match(/TEST_DATABASE_URL:/g)?.length, 1);
  const steps = db.split(/^ {6}- /m);
  const setup = steps.findIndex(step => step.includes('CREATE DATABASE sync_projection_test TEMPLATE template0'));
  const check = steps.findIndex(step => step.includes('run: node --test test/screening-integrity-projection.test.js'));
  const matrix = steps.findIndex(step => step.includes('node scripts/check-screening-integrity.cjs'));
  assert.ok(setup > 0 && check > setup && matrix > 0 && matrix !== check);
  assert.ok(steps[check].includes('TEST_DATABASE_URL: postgresql://postgres:ci-postgres@127.0.0.1:5432/sync_projection_test\n'));
  assert.ok(steps[matrix].includes('DATABASE_URL: postgresql://postgres:ci-postgres@127.0.0.1:5432/sync_test\n'));
  for (const step of [steps[setup], steps[check], steps[matrix]]) {
    assert.doesNotMatch(step, /continue-on-error:|if:|\|\|/);
  }
});

// CI supplies a disposable PostgreSQL service. Never use a publication connection
// or persistent tables, even if that service is shared with other test files.
test('the PostgreSQL audit checks each published member separately from review candidates', {
  skip: !process.env.TEST_DATABASE_URL,
}, async t => {
  const db = new Client({ connectionString: process.env.TEST_DATABASE_URL });
  await db.connect();
  try {
    await db.query('BEGIN');
    await db.query('SET LOCAL search_path TO pg_temp, pg_catalog');
    await db.query(`
      CREATE TEMP TABLE daily_sync_releases (chain text, status text, manifest jsonb);
      CREATE TEMP TABLE risk_events (address text, details json);
      CREATE TEMP TABLE address_reports (address text, chain text, status text);
      CREATE TEMP TABLE risk_rules (
        id bigint, name text, risk_weight numeric(5,2), risk_score_impact numeric(5,2),
        condition json, is_active boolean
      );
      INSERT INTO risk_rules VALUES
        (7, 'sanctioned_list', 1, 100, '{"source":"OFAC SDN"}', true),
        (8, 'disabled', 1, 70, '{}', false);
      CREATE TEMP TABLE address_risks (
        address text, chain text, risk_score numeric(5,2), report_count integer,
        risk_level text DEFAULT 'MEDIUM', status text DEFAULT 'CONFIRMED', created_at timestamptz,
        first_seen_at timestamptz, tags json, risk_factors json, UNIQUE (address, chain)
      );
    `);
    const manifest = {
      members: {
        [member]: { score: 100, sources: ['ofac', 'openSanctions'], review: false },
        [second]: { score: 90, sources: ['hmt', 'openSanctions'], review: false },
      },
      review_candidates: [candidate],
      risk_only: [],
    };
    await db.query("INSERT INTO daily_sync_releases VALUES ('sepolia', 'active', $1)", [manifest]);
    await db.query(`
      INSERT INTO address_risks (address, chain, risk_score, status)
      VALUES ($1, 'sepolia', 100, 'CONFIRMED'), ($2, 'sepolia', 90, 'CONFIRMED'),
             ($1, 'ethereum', 75, 'CONFIRMED')
    `, [member, second]);

    async function auditProjection(reviewCount = 1) {
      const { rows } = await db.query(PROJECTION_SQL);
      const projection = normalizeProjection(rows[0]);
      validateProjection({ member_count: 2, review_count: reviewCount, opensanctions_count: 2 + reviewCount },
        projection);
      return projection;
    }

    async function scenario(name, run) {
      await t.test(name, async () => {
        await db.query('SAVEPOINT fixture');
        try { await run(); } finally { await db.query('ROLLBACK TO fixture'); }
      });
    }

    await scenario('a new candidate exists in the manifest without a scored row', async () => {
      const result = await auditProjection();
      assert.equal(result.member_rows, 2);
      assert.equal(result.review_rows, 0);
    });
    await scenario('a second casing of one correct row cannot compensate for a missing member', async () => {
      await db.query(`UPDATE address_risks SET address = $1, risk_score = 100
        WHERE address = $2 AND chain = 'sepolia'`, ['0x' + 'A'.repeat(40), second]);
      await assert.rejects(auditProjection(), { code: 'member_projection_count' });
    });
    await scenario('a formal member needs exactly one canonical publication row', async () => {
      await db.query("UPDATE address_risks SET address = $1 WHERE address = $2 AND chain = 'sepolia'",
        ['0x' + 'A'.repeat(40), member]);
      await assert.rejects(auditProjection(), { code: 'member_projection_count' });
    });
    await scenario('an uppercase duplicate fails even if every canonical member exists', async () => {
      await db.query("INSERT INTO address_risks (address, chain, risk_score) VALUES ($1, 'sepolia', 100)",
        ['0x' + 'A'.repeat(40)]);
      await assert.rejects(auditProjection(), { code: 'member_projection_count' });
    });
    await scenario('an invalid member cannot be verified by an equally invalid row', async () => {
      const altered = structuredClone(manifest);
      const zero = '0x' + '0'.repeat(40);
      altered.members[zero] = altered.members[second];
      delete altered.members[second];
      await db.query('UPDATE daily_sync_releases SET manifest = $1', [altered]);
      await db.query('UPDATE address_risks SET address = $1 WHERE address = $2', [zero, second]);
      await assert.rejects(auditProjection(), { code: 'member_projection_count' });
    });
    await scenario('swapped scores are rejected even when their total is unchanged', async () => {
      await db.query("UPDATE address_risks SET risk_score = 190 - risk_score WHERE chain = 'sepolia'");
      await assert.rejects(auditProjection(), { code: 'member_projection_score' });
    });
    await scenario('JSON null factors have the same historical projection as SQL NULL', async () => {
      await db.query(`INSERT INTO address_risks (address, chain, risk_score, tags, risk_factors)
        VALUES ($1, 'sepolia', 75, '["SCAM_SNIFFER","scam"]', 'null')`, ['0x' + 'd'.repeat(40)]);
      assert.equal((await auditProjection()).legacy_75_archived_rows, 1);
    });
    await scenario('a recalculated archive marker with zero score and no active factors is harmless', async () => {
      await db.query(`INSERT INTO address_risks
        (address, chain, risk_score, risk_level, report_count, tags, risk_factors)
        VALUES ($1, 'sepolia', 0, 'UNKNOWN', 0, '["SCAM_SNIFFER","scam"]', '[]')`,
      ['0x' + 'd'.repeat(40)]);
      const result = await auditProjection();
      assert.equal(result.active_scam_sniffer_rows, 0);
      assert.equal(result.legacy_75_archived_rows, 0);
      assert.equal(result.historical_projection_rows, 1);
    });
    await scenario('a zero keeps its historical exemption only with UNKNOWN and no remaining factors', async () => {
      const account = '0x' + 'd'.repeat(40);
      await db.query(`INSERT INTO address_risks
        (address, chain, risk_score, risk_level, report_count, tags, risk_factors)
        VALUES ($1, 'sepolia', 0, 'LOW', 0, '["SCAM_SNIFFER_STATIC","scam"]', '[]')`, [account]);
      await assert.rejects(auditProjection(), { code: 'active_scam_sniffer_row' });
      await db.query(`UPDATE address_risks SET risk_level = 'UNKNOWN',
        risk_factors = '[{"name":"scam_list"}]' WHERE address = $1`, [account]);
      await assert.rejects(auditProjection(), { code: 'active_scam_sniffer_row' });
    });
    await scenario('an unrecognized or missing factor name never clears a legacy 75-point marker', async () => {
      const account = '0x' + 'd'.repeat(40);
      await db.query(`INSERT INTO address_risks (address, chain, risk_score, tags)
        VALUES ($1, 'sepolia', 75, '["SCAM_SNIFFER","scam"]')`, [account]);
      for (const factors of ['[null]', '[{}]', '[{"name":null}]']) {
        await db.query('UPDATE address_risks SET risk_factors = $1 WHERE address = $2', [factors, account]);
        const { rows } = await db.query(PROJECTION_SQL);
        assert.equal(Number(rows[0].legacy_75_exposed_rows), 1, factors);
        await assert.rejects(auditProjection(), { code: 'legacy_75_exposed_row' });
      }
    });
    await scenario('an archived marker may retain a live score only when independent factors explain it', async () => {
      const account = '0x' + 'd'.repeat(40);
      await db.query('UPDATE daily_sync_releases SET manifest = $1', [{ ...manifest, risk_only: [account] }]);
      await db.query(`INSERT INTO risk_rules VALUES
        (43, 'large_amount_transfer', 1, 30, '{}', true),
        (44, 'new_address', 0.8, 20, '{}', true),
        (45, 'high_frequency_transactions', 0.75, 40, '{}', true)`);
      await db.query(`INSERT INTO address_risks (address, chain, risk_score, tags)
        VALUES ($1, 'sepolia', 75, '["SCAM_SNIFFER","scam"]')`, [account]);
      const transfer = { name: 'large_amount_transfer', weight: 1, score: 30 };
      const age = { name: 'new_address', weight: 0.8, score: 12.345 };
      const frequency = { name: 'high_frequency_transactions', weight: 0.75, score: 50 };
      async function check(score, level, factors) {
        await db.query(`UPDATE address_risks SET risk_score = $1, risk_level = $2,
          risk_factors = $3 WHERE address = $4`, [score, level, JSON.stringify(factors), account]);
        return auditProjection();
      }
      const live = await check(30, 'LOW', [transfer]);
      assert.equal(live.active_scam_sniffer_rows, 0);
      assert.equal(live.historical_projection_rows, 0);
      await check(42.35, 'LOW', [transfer, age]);
      await check(100, 'CRITICAL', [{ ...transfer, score: 90 }, frequency]);
      const independent = await check(75, 'MEDIUM', [{ ...transfer, score: 75 }]);
      assert.equal(independent.legacy_75_archived_rows, 0);
      for (const factors of [
        [], [null], [{}], [transfer, null], [transfer, transfer], [{ ...transfer, name: 'unknown' }],
        [{ ...transfer, score: '30' }], [{ ...transfer, weight: 0.5 }], [{ ...transfer, score: 31 }],
        [{ ...age, score: 30 }], [{ ...frequency, score: 29 }, { ...age, score: 1 }],
      ]) await assert.rejects(check(30, 'LOW', factors), { code: 'active_scam_sniffer_row' });
      await assert.rejects(check(30, 'HIGH', [transfer]), { code: 'active_scam_sniffer_row' });
      await assert.rejects(check(75, 'MEDIUM', [transfer, { name: 'scam_list', weight: 1, score: 45 }]),
        { code: 'legacy_75_exposed_row' });
      await db.query('UPDATE risk_rules SET is_active = false WHERE id = 43');
      await assert.rejects(check(30, 'LOW', [transfer]), { code: 'active_scam_sniffer_row' });
    });
    await scenario('a live score uses the engine accumulation order before decimal storage, including small positive hits', async () => {
      const account = '0x' + 'd'.repeat(40);
      await db.query('UPDATE daily_sync_releases SET manifest = $1', [{ ...manifest, risk_only: [account] }]);
      await db.query("INSERT INTO risk_rules VALUES (43, 'large_amount_transfer', 0.15, 30, '{}', true), " +
        "(45, 'high_frequency_transactions', 0.2, 40, '{}', true)");
      const factors = [
        { name: 'high_frequency_transactions', weight: 0.2, score: 243 / 240 * 40 * 0.2 },
        { name: 'large_amount_transfer', weight: 0.15, score: 109 / 100 * 30 * 0.15 },
      ];
      const total = factors.reduce((sum, item) => sum + item.score, 0);
      assert.equal(String(total), '13.004999999999999');
      await db.query('INSERT INTO address_risks (address, chain, risk_score, risk_level, tags, risk_factors) ' +
        'VALUES ($1, $2, $3, $4, $5, $6)', [account, 'sepolia', String(total), 'LOW',
        JSON.stringify(['SCAM_SNIFFER', 'scam']), JSON.stringify(factors)]);
      assert.equal((await auditProjection()).active_scam_sniffer_rows, 0);
      await db.query('UPDATE address_risks SET risk_score = 13.01 WHERE address = $1', [account]);
      await assert.rejects(auditProjection(), { code: 'active_scam_sniffer_row' });
    });
    await scenario('positive transfer evidence can round to stored zero without becoming a clean historical sample', async () => {
      const account = '0x' + 'd'.repeat(40);
      await db.query('UPDATE daily_sync_releases SET manifest = $1', [{ ...manifest, risk_only: [account] }]);
      await db.query("INSERT INTO risk_rules VALUES (43, 'large_amount_transfer', 0.01, 0.01, '{}', true)");
      const factors = [{ name: 'large_amount_transfer', weight: 0.01, score: 0.0001 }];
      await db.query('INSERT INTO address_risks (address, chain, risk_score, risk_level, tags, risk_factors) ' +
        'VALUES ($1, $2, $3, $4, $5, $6)', [account, 'sepolia', '0.0001', 'LOW',
        JSON.stringify(['SCAM_SNIFFER', 'scam']), JSON.stringify(factors)]);
      const result = await auditProjection();
      assert.equal(result.active_scam_sniffer_rows, 0);
      assert.equal(result.historical_projection_rows, 0);
      await db.query('UPDATE address_risks SET risk_level = $1 WHERE address = $2', ['UNKNOWN', account]);
      await assert.rejects(auditProjection(), { code: 'active_scam_sniffer_row' });
    });
    await scenario('transfer floors use the executable threshold truncated to whole wei', async () => {
      const account = '0x' + 'd'.repeat(40);
      await db.query('UPDATE daily_sync_releases SET manifest = $1', [{ ...manifest, risk_only: [account] }]);
      await db.query("INSERT INTO risk_rules VALUES (43, 'large_amount_transfer', 0.15, 30, '{}', true)");
      await db.query("INSERT INTO address_risks (address, chain, risk_score, risk_level, tags) VALUES ($1, 'sepolia', 0, 'UNKNOWN', $2)",
        [account, JSON.stringify(['SCAM_SNIFFER', 'scam'])]);
      const evaluate = async (condition, score) => {
        await db.query('UPDATE risk_rules SET condition = $1 WHERE id = 43', [condition]);
        const factors = [{ name: 'large_amount_transfer', weight: 0.15, score }];
        await db.query('UPDATE address_risks SET risk_score = $1, risk_level = $2, risk_factors = $3 WHERE address = $4',
          [score, 'LOW', JSON.stringify(factors), account]);
        await auditProjection();
        const { rows } = await db.query(PROJECTION_SQL);
        return rows[0].scoring_rules.find(rule => rule.id === 43).transfer_min;
      };
      assert.equal(await evaluate({}, 4.5), 4.5);
      assert.equal(await evaluate({ threshold_eth: 100 }, 4.5), 4.5);
      await assert.rejects(evaluate({}, 1), { code: 'active_scam_sniffer_row' });
      assert.equal(await evaluate({ threshold_eth: 1.5e-18 }, 3), 3);
      await assert.rejects(evaluate({ threshold_eth: 1.5e-18 }, 2.99), { code: 'active_scam_sniffer_row' });
      for (const threshold_eth of [null, 0, -1, 'invalid', '100', 1e-19, 1e19]) {
        await assert.rejects(evaluate({ threshold_eth }, 4.5), { code: 'active_scam_sniffer_row' });
      }
    });
    await scenario('review addresses must be unique, canonical, nonzero and disjoint from members', async () => {
      for (const review of [[candidate, candidate], [member], ['not-an-address'], ['0x' + '0'.repeat(40)]]) {
        await db.query('UPDATE daily_sync_releases SET manifest = $1', [{ ...manifest, review_candidates: review }]);
        await assert.rejects(auditProjection(review.length), { code: 'review_manifest_scope' });
      }
    });
    await scenario('an existing independent row is optional but cannot be duplicated by casing', async () => {
      const other = '0x' + 'd'.repeat(40);
      await db.query('UPDATE daily_sync_releases SET manifest = $1',
        [{ ...manifest, review_candidates: [candidate, other] }]);
      const add = address => db.query(`INSERT INTO address_risks (address, chain, risk_score, tags)
        VALUES ($1, 'sepolia', 75, '["fraud"]')`, [address]);
      await add(candidate);
      assert.equal((await auditProjection(2)).review_rows, 1);
      await add('0x' + 'C'.repeat(40));
      await assert.rejects(auditProjection(2), { code: 'review_projection_count' });
    });
    await scenario('the full candidate set is counted once alongside OpenSanctions members', async () => {
      assert.doesNotMatch(JSON.stringify(await auditProjection()), /0x[0-9a-f]{40}/);
      const altered = structuredClone(manifest);
      altered.members[member].sources = ['ofac'];
      await db.query('UPDATE daily_sync_releases SET manifest = $1', [altered]);
      await assert.rejects(auditProjection(), { code: 'review_source_count' });
    });
    await scenario('only the first, middle and last candidate can be sampled, including archive overlaps', async () => {
      const review = ['f', 'e', 'd', 'c', '9'].map(value => '0x' + value.repeat(40));
      const archive = ['0x' + '4'.repeat(40), review[1], review[2]];
      await db.query('UPDATE daily_sync_releases SET manifest = $1',
        [{ ...manifest, review_candidates: review, risk_only: archive }]);
      const { rows } = await db.query(PROJECTION_SQL);
      assert.deepEqual(rows[0].review_samples.map(({ address, historical }) => ({ address, historical })), [
        { address: review[4], historical: false },
        { address: review[2], historical: true },
        { address: review[0], historical: false },
      ]);
      assert.deepEqual(rows[0].archive_samples.map(r => r.candidate), [false, true, true]);
      assert.doesNotMatch(JSON.stringify(normalizeProjection(rows[0])), /0x[0-9a-f]{40}/i);
    });
    await scenario('archive reserves exclude primary controls and prefer fixed samples with no independent evidence', async () => {
      const archive = Array.from({ length: 12 }, (_, i) => '0x' + (i + 1).toString(16).padStart(40, '0'));
      async function check(riskOnly, primary, reserves, overrides = {}) {
        await db.query('UPDATE daily_sync_releases SET manifest = $1',
          [{ ...manifest, risk_only: riskOnly, ...overrides }]);
        const { rows: [row] } = await db.query(PROJECTION_SQL);
        assert.deepEqual(row.archive_sample_indices, primary);
        assert.deepEqual(row.archive_reserve_indices, reserves);
      }
      await check([], [], []);
      await check(archive.slice(0, 2), [], [0, 1]);
      await check(archive.slice(0, 3), [0, 1, 2], []);
      await check(archive.slice(0, 4), [0, 1, 3], [2]);
      await check(archive.slice(0, 5), [0, 2, 4], [1, 3]);

      // Exclude indices 6 to 9. The other-chain report at fixed index 5
      // leaves it eligible and preferred over lower, unchecked positions.
      await db.query('INSERT INTO risk_events VALUES ($1, $2)', [archive[8], {}]);
      await db.query(`INSERT INTO address_reports VALUES
        ($1, 'sepolia', 'confirmed'), ($2, 'ethereum', 'confirmed')`, [archive[9], archive[5]]);
      await check(archive.filter((_, i) => i !== 6), [0, 3, 11], [5, 1, 2], {
        community: { excluded: [archive[6]] }, review_candidates: [archive[7]],
      });
    });
    await scenario('independent tags follow the live strategy and missing report conditions default to one', async () => {
      await db.query(`INSERT INTO risk_rules VALUES (42, 'reported_address', 0.5, 40, '{}', true)`);
      await db.query(`INSERT INTO address_risks (address, chain, risk_score) VALUES ($1, 'sepolia', 75)`, [candidate]);
      for (const [tags, scam] of [
        [['SCAM_SNIFFER_STATIC', 'scam'], false], [['SCAM_SNIFFER', 'hack'], true],
        [['phishing'], true], [['scam'], true], [['FRAUD'], false],
      ]) {
        await db.query('UPDATE address_risks SET tags = $1 WHERE address = $2', [JSON.stringify(tags), candidate]);
        const { rows } = await db.query(PROJECTION_SQL);
        assert.equal(rows[0].review_samples[0].scam, scam);
        assert.equal(rows[0].scoring_rules.find(rule => rule.id === 42).min_reports, 1);
      }
    });
    await scenario('a case-insensitive lookup retains the independent evidence of a single stored candidate', async () => {
      await db.query(`INSERT INTO address_risks (address, chain, risk_score, tags)
        VALUES ($1, 'sepolia', 75, '["SCAM_SNIFFER","fraud"]')`, [candidate.toUpperCase()]);
      const { rows } = await db.query(PROJECTION_SQL);
      assert.equal(rows[0].review_samples[0].scam, true);
      assert.equal((await auditProjection()).review_rows, 1);
    });
    await scenario('archive probes bind exclusions, independent fraud and confirmed same-chain reports', async () => {
      const independent = '0x' + 'd'.repeat(40);
      await db.query('UPDATE daily_sync_releases SET manifest = $1', [{
        ...manifest, risk_only: [candidate, independent], community: { excluded: [member] },
      }]);
      await db.query(`INSERT INTO address_risks (address, chain, risk_score, tags) VALUES
        ($1, 'sepolia', 75, '["SCAM_SNIFFER", "scam"]'),
        ($2, 'sepolia', 75, '["SCAM_SNIFFER", "fraud"]')`, [candidate, independent]);
      await db.query(`INSERT INTO address_reports VALUES
        ($1, 'sepolia', 'pending'), ($1, 'ethereum', 'confirmed'),
        ($2, 'sepolia', 'confirmed'), ($2, 'sepolia', 'confirmed')`,
      [candidate, independent]);
      await db.query(`INSERT INTO risk_rules VALUES (42, 'reported_address', 0.5, 40, '{"min_reports":2}', true)`);
      const { rows } = await db.query(PROJECTION_SQL);
      const [listed, plain, fraud] = rows[0].archive_samples;
      assert.equal(plain.candidate, true);
      assert.equal(plain.historical, true);
      assert.equal(plain.scam, false);
      assert.equal(plain.reports, 0);
      assert.deepEqual(plain, rows[0].review_samples[0]);
      assert.equal(listed.historical, false);
      assert.equal(listed.excluded, true);
      assert.deepEqual(listed.member, manifest.members[member]);
      assert.equal(fraud.scam, true);
      assert.equal(fraud.reports, 2);
      const rules = rows[0].scoring_rules;
      assert.equal(rules.length, 2);
      assert.equal(rules.find(rule => rule.id === 7).scoped, true);
      assert.equal(rules.find(rule => rule.id === 42).min_reports, 2);
      assert.doesNotMatch(JSON.stringify(normalizeProjection(rows[0])), /sanctioned_list|disabled/);
      assert.doesNotMatch(JSON.stringify(normalizeProjection(rows[0])), /0x[0-9a-f]{40}/i);
    });
  } finally {
    try { await db.query('ROLLBACK'); } finally { await db.end(); }
  }
});
