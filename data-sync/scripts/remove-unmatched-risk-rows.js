'use strict';

// One-time, explicitly confirmed cleanup for rows created by the former
// behaviour that persisted every public lookup. The candidate set is strict:
// zero score, UNKNOWN, PENDING, no evidence, no reports, no events, no
// first-seen timestamp, and not protected by the active Sepolia release.
const { Client } = require('pg');

const CONFIRMATION = 'DELETE_UNMATCHED_RISK_ROWS';

const CANDIDATES_CTE = `
  WITH active AS (
    SELECT manifest
    FROM daily_sync_releases
    WHERE chain = 'sepolia' AND status = 'active'
  ), protected AS (
    SELECT lower(member.address) AS address, 'sepolia'::text AS chain
    FROM active
    CROSS JOIN LATERAL jsonb_object_keys(COALESCE(active.manifest->'members', '{}'::jsonb)) AS member(address)
    UNION
    SELECT lower(review.address), 'sepolia'::text
    FROM active
    CROSS JOIN LATERAL jsonb_array_elements_text(
      COALESCE(active.manifest->'review_candidates', '[]'::jsonb)
    ) AS review(address)
    UNION
    SELECT lower(removal.address), 'sepolia'::text
    FROM active
    CROSS JOIN LATERAL jsonb_array_elements_text(
      COALESCE(active.manifest->'pending_removals', '[]'::jsonb)
    ) AS removal(address)
    UNION
    SELECT lower(archive.address), 'sepolia'::text
    FROM active
    CROSS JOIN LATERAL jsonb_array_elements_text(
      COALESCE(active.manifest->'risk_only', '[]'::jsonb)
    ) AS archive(address)
    UNION
    SELECT lower(excluded.address), 'sepolia'::text
    FROM active
    CROSS JOIN LATERAL jsonb_array_elements_text(
      COALESCE(active.manifest->'community'->'excluded', '[]'::jsonb)
    ) AS excluded(address)
  ), candidates AS (
    SELECT risk.id
    FROM address_risks risk
    WHERE COALESCE(risk.risk_score, 0) = 0
      AND upper(COALESCE(risk.risk_level, '')) = 'UNKNOWN'
      AND upper(COALESCE(risk.status, '')) = 'PENDING'
      AND COALESCE(risk.report_count, 0) = 0
      AND risk.first_seen_at IS NULL
      AND COALESCE(NULLIF(risk.tags::jsonb, 'null'::jsonb), '[]'::jsonb) = '[]'::jsonb
      AND COALESCE(NULLIF(risk.risk_factors::jsonb, 'null'::jsonb), '[]'::jsonb) = '[]'::jsonb
      AND NOT EXISTS (
        SELECT 1 FROM protected
        WHERE protected.chain = risk.chain AND protected.address = lower(risk.address)
      )
      AND NOT EXISTS (
        SELECT 1 FROM address_reports report
        WHERE report.chain = risk.chain AND lower(report.address) = lower(risk.address)
      )
      AND NOT EXISTS (
        SELECT 1 FROM risk_events event
        WHERE lower(event.address) = lower(risk.address)
      )
  )`;

const CLEANUP_SQL = `
  -- name: remove-unmatched-risk-rows
  ${CANDIDATES_CTE}, deleted AS (
    DELETE FROM address_risks risk
    USING candidates
    WHERE risk.id = candidates.id
    RETURNING 1
  )
  SELECT
    (SELECT count(*)::integer FROM candidates) AS candidates,
    (SELECT count(*)::integer FROM deleted) AS deleted
`;

const UNMATCHED_COUNT_SQL = `
  -- name: unmatched-risk-rows
  ${CANDIDATES_CTE}
  SELECT count(*)::integer AS unmatched_rows FROM candidates
`;

class CleanupError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

function check(condition, code) {
  if (!condition) throw new CleanupError(code);
}

async function removeUnmatchedRows({ connectionString, confirmation }) {
  check(confirmation === CONFIRMATION, 'confirmation_required');
  check(typeof connectionString === 'string' && connectionString.length > 0, 'database_configuration');

  const client = new Client({
    connectionString,
    application_name: 'fidesorigin-remove-unmatched-risk-rows',
    statement_timeout: 60000,
    query_timeout: 60000,
  });
  await client.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtext('fidesorigin.unmatched-risk-rows'), hashtext('all'))",
    );
    const result = await client.query(CLEANUP_SQL);
    await client.query('COMMIT');
    return {
      candidates: Number(result.rows[0].candidates),
      deleted: Number(result.rows[0].deleted),
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    await client.end();
  }
}

async function main(env = process.env) {
  const result = await removeUnmatchedRows({
    connectionString: env.BACKEND_DATABASE_URL,
    confirmation: env.CONFIRM_REMOVE_UNMATCHED_ROWS,
  });
  const output = JSON.stringify(result);
  check(!output.includes(env.BACKEND_DATABASE_URL), 'sensitive_output');
  console.log(output);
  if (env.GITHUB_STEP_SUMMARY) {
    require('node:fs').appendFileSync(
      env.GITHUB_STEP_SUMMARY,
      '## Unmatched risk-row cleanup\n\n' + output + '\n',
    );
  }
}

if (require.main === module) {
  main().catch(error => {
    console.error('::error::Unmatched risk-row cleanup failed: ' + (error?.code || 'unavailable'));
    process.exitCode = 1;
  });
}

module.exports = {
  CANDIDATES_CTE,
  CONFIRMATION,
  CLEANUP_SQL,
  UNMATCHED_COUNT_SQL,
  removeUnmatchedRows,
};
