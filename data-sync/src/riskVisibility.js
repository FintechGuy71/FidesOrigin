'use strict';

// Read-only checks for unsubstantiated stored lookups. Never use this query
// as a deletion predicate. A zero score alone tells us nothing about scope.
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
    WHERE risk.risk_score = 0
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

const UNMATCHED_COUNT_SQL = `
  -- name: unmatched-risk-rows
  ${CANDIDATES_CTE}
  SELECT count(*)::integer AS unmatched_rows FROM candidates
`;

module.exports = { UNMATCHED_COUNT_SQL };
