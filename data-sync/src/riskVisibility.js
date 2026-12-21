'use strict';

// Read-only checks for unsubstantiated stored lookups. Never use this query
// as a deletion predicate. A zero score alone tells us nothing about scope.
const UNMATCHED_COUNT_SQL = `
  -- name: unmatched-risk-rows
  WITH active AS (
    SELECT manifest
    FROM daily_sync_releases
    WHERE chain = 'sepolia' AND status = 'active'
  ), archive AS (
    SELECT jsonb_array_elements_text(manifest->'risk_only') AS address FROM active
    UNION SELECT jsonb_array_elements_text(manifest->'community'->'excluded') FROM active
  ), protected AS (
    SELECT jsonb_object_keys(manifest->'members') AS address FROM active
    UNION SELECT jsonb_array_elements_text(manifest->'review_candidates') FROM active
    UNION SELECT jsonb_array_elements_text(manifest->'pending_removals') FROM active
    UNION SELECT address FROM archive
  ), candidates AS (
    -- The one-time cleanup ran at this UTC boundary. Only the earlier
    -- Ethereum LOW cohort is retained for review, never an assumed count.
    SELECT (risk.chain = 'ethereum' AND upper(risk.risk_level) = 'LOW'
      AND risk.created_at < timestamptz '2026-12-19T11:32:00Z') IS TRUE AS legacy
    FROM address_risks risk
    WHERE risk.risk_score = 0
      AND upper(risk.risk_level) IN ('UNKNOWN', 'LOW')
      AND upper(risk.status) = 'PENDING'
      AND COALESCE(risk.report_count, 0) = 0
      AND risk.first_seen_at IS NULL
      AND COALESCE(NULLIF(risk.tags::jsonb, 'null'::jsonb), '[]'::jsonb) = '[]'::jsonb
      AND COALESCE(NULLIF(risk.risk_factors::jsonb, 'null'::jsonb), '[]'::jsonb) = '[]'::jsonb
      AND NOT EXISTS (
        SELECT 1 FROM protected
        WHERE risk.chain = 'sepolia' AND protected.address = lower(risk.address)
      )
      AND NOT EXISTS (
        SELECT 1 FROM address_reports report
        WHERE report.chain = risk.chain AND lower(report.address) = lower(risk.address)
      )
      AND NOT EXISTS (
        SELECT 1 FROM risk_events event
        WHERE lower(event.address) = lower(risk.address)
          AND (event.details->>'chain' IS NULL OR event.details->>'chain' = risk.chain)
      )
  ), diagnostics AS (
    -- Address overlap is diagnostic only. A Sepolia archive entry never
    -- establishes evidence for the same address on a different network.
    SELECT network.chain, count(r.address) AS total_rows,
      count(r.address) FILTER (WHERE r.risk_score IS NULL) AS null_score_rows,
      count(r.address) FILTER (WHERE r.risk_level IS NULL) AS null_level_rows,
      count(r.address) FILTER (WHERE r.status IS NULL) AS null_status_rows,
      count(a.address) AS archive_rows,
      count(a.address) FILTER (WHERE r.first_seen_at IS NOT NULL) AS archive_first_seen_rows,
      count(a.address) FILTER (WHERE r.risk_score IS NULL) AS archive_null_score_rows,
      count(a.address) FILTER (WHERE r.risk_level IS NULL) AS archive_null_level_rows,
      count(a.address) FILTER (WHERE r.status IS NULL) AS archive_null_status_rows
    FROM (VALUES ('ethereum'), ('sepolia')) AS network(chain)
    LEFT JOIN address_risks r ON r.chain = network.chain
    LEFT JOIN archive a ON a.address = lower(r.address)
    GROUP BY network.chain
  )
  SELECT count(*)::integer AS unmatched_rows,
    count(*) FILTER (WHERE legacy)::integer AS legacy_unmatched_rows,
    count(*) FILTER (WHERE NOT legacy)::integer AS unexpected_unmatched_rows,
    (SELECT jsonb_object_agg(chain, to_jsonb(diagnostics) - 'chain') FROM diagnostics) AS chain_diagnostics
  FROM candidates
`;

module.exports = { UNMATCHED_COUNT_SQL };
