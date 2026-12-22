'use strict';

// Match the search projection in backend/app/repositories/address_projection.py.
// The two implementations exercise the same PostgreSQL fixture matrix. These
// diagnostics are read-only and must never be used as deletion predicates.
const VISIBILITY_CTE = `
  WITH active AS (
    SELECT manifest
    FROM daily_sync_releases
    WHERE chain = 'sepolia' AND status = 'active'
  ), archive AS (
    SELECT jsonb_array_elements_text(manifest->'risk_only') AS address FROM active
    UNION SELECT jsonb_array_elements_text(manifest->'community'->'excluded') FROM active
  ), listed AS (
    SELECT jsonb_object_keys(manifest->'members') AS address FROM active
    UNION SELECT jsonb_array_elements_text(manifest->'review_candidates') FROM active
    UNION SELECT jsonb_array_elements_text(manifest->'pending_removals') FROM active
  ), evidence AS (
    -- Deduplicate before the joins. Reports and events can outnumber stored
    -- risk records. An unscoped historical event protects any matching chain.
    SELECT address, 'sepolia' AS chain FROM listed
    UNION SELECT lower(address), chain FROM address_reports
    UNION SELECT lower(address), details->>'chain' FROM risk_events
  ), normalized AS (
    SELECT lower(r.address) AS address, r.chain, r.risk_score, r.risk_level, r.status, r.created_at, r.first_seen_at,
      COALESCE(NULLIF(r.tags::jsonb, 'null'::jsonb), '[]'::jsonb) AS tags,
      COALESCE(NULLIF(r.risk_factors::jsonb, 'null'::jsonb), '[]'::jsonb) AS factors,
      (COALESCE(r.report_count, 0) > 0 OR scoped.address IS NOT NULL OR unscoped.address IS NOT NULL) AS protected,
      a.address IS NOT NULL AS in_archive
    FROM address_risks r
    LEFT JOIN archive a ON r.chain = 'sepolia' AND a.address = lower(r.address)
    LEFT JOIN evidence scoped ON scoped.chain = r.chain AND scoped.address = lower(r.address)
    LEFT JOIN evidence unscoped ON unscoped.chain IS NULL AND unscoped.address = lower(r.address)
  ), flags AS (
    SELECT *,
      (tags @> '["SCAM_SNIFFER"]'::jsonb OR tags @> '["SCAM_SNIFFER_STATIC"]'::jsonb) AS marked,
      (risk_score = 0 AND first_seen_at IS NULL AND upper(risk_level) IN ('LOW', 'UNKNOWN')
        AND upper(status) IN ('PENDING', 'CONFIRMED') AND tags = '[]'::jsonb
        -- Zeroed list removals can retain obsolete factors. Preserve any
        -- independent signal and keep this distinct from a PENDING miss.
        AND (factors = '[]'::jsonb OR (upper(status) = 'CONFIRMED'
          AND jsonb_path_query_array(factors,
            '$[*] ? (@.type() == "object" && @.name.type() == "string" && (@.name == "sanctioned_list" || @.name == "scam_list"))'
          ) = factors))
      ) IS TRUE AS empty
    FROM normalized
  ), classified AS (
    SELECT *,
      -- A generic scam tag may be independent. Strip it only when a concrete
      -- importer marker is present, and preserve all other tags or factors.
      -- Delisting can restore archive membership while old list factors remain.
      ((in_archive AND empty) OR ((in_archive OR marked) AND
        (tags = '[]'::jsonb OR
          (marked AND tags <@ '["SCAM_SNIFFER","SCAM_SNIFFER_STATIC","scam"]'::jsonb)) AND
        (factors = '[]'::jsonb OR (jsonb_typeof(factors) = 'array'
          AND factors->0->>'name' = 'scam_list' AND factors->1 IS NULL)))
      ) IS TRUE AS archive_fields,
      (empty AND upper(status) = 'PENDING' AND NOT protected AND NOT in_archive) AS pending_unmatched
    FROM flags
  ), projected AS (
    SELECT *,
      CASE
        WHEN risk_score IS NULL OR risk_level IS NULL OR status IS NULL THEN NULL
        WHEN protected THEN 'live'
        WHEN archive_fields AND risk_score IN (0, 75) THEN 'historical_only'
        WHEN NOT empty THEN 'live'
      END AS record_scope,
      -- A later report or event protects visibility, not the old 75 points.
      CASE WHEN archive_fields AND risk_score IN (0, 75) THEN 0 ELSE risk_score END AS projected_score
    FROM classified
  )`;

const UNMATCHED_COUNT_SQL = `
  -- name: unmatched-risk-rows
  ${VISIBILITY_CTE}, candidates AS (
    -- The one-time cleanup ran at this UTC boundary. Only the earlier
    -- Ethereum LOW cohort is retained for review, never an assumed count.
    SELECT (chain = 'ethereum' AND upper(risk_level) = 'LOW'
      AND created_at < timestamptz '2026-12-19T11:32:00Z') IS TRUE AS legacy
    FROM classified WHERE pending_unmatched
  ), conflicts AS (
    SELECT chain, lower(address)
    FROM address_risks
    WHERE address IS NOT NULL
    GROUP BY chain, lower(address)
    HAVING count(*) > 1
  ), diagnostics AS (
    -- Address overlap is diagnostic only. A Sepolia archive entry never
    -- establishes evidence for the same address on a different network.
    SELECT network.chain, count(r.address) AS total_rows,
      (SELECT count(*) FROM conflicts c WHERE c.chain = network.chain) AS case_conflict_groups,
      count(r.address) FILTER (WHERE r.record_scope = 'live') AS live_rows,
      count(r.address) FILTER (WHERE r.record_scope = 'historical_only') AS historical_rows,
      count(r.address) FILTER (WHERE r.record_scope IS NULL) AS hidden_rows,
      count(r.address) FILTER (WHERE r.record_scope = 'live' AND r.projected_score = 0) AS live_zero_rows,
      count(r.address) FILTER (WHERE r.record_scope = 'live' AND r.projected_score = 0
        AND r.factors <> '[]'::jsonb) AS live_zero_with_factors,
      count(r.address) FILTER (WHERE r.record_scope = 'live' AND r.projected_score = 0
        AND (r.factors @> '[{"name":"sanctioned_list"}]'::jsonb
          OR r.factors @> '[{"name":"scam_list"}]'::jsonb)) AS live_zero_with_list_factor,
      count(r.address) FILTER (WHERE r.record_scope = 'live' AND r.projected_score = 0
        AND r.protected) AS live_zero_protected,
      count(r.address) FILTER (WHERE r.risk_score IS NULL) AS null_score_rows,
      count(r.address) FILTER (WHERE r.risk_level IS NULL) AS null_level_rows,
      count(r.address) FILTER (WHERE r.status IS NULL) AS null_status_rows,
      count(a.address) AS archive_rows,
      count(a.address) FILTER (WHERE r.first_seen_at IS NOT NULL) AS archive_first_seen_rows,
      count(a.address) FILTER (WHERE r.risk_score IS NULL) AS archive_null_score_rows,
      count(a.address) FILTER (WHERE r.risk_level IS NULL) AS archive_null_level_rows,
      count(a.address) FILTER (WHERE r.status IS NULL) AS archive_null_status_rows
    FROM (VALUES ('ethereum'), ('sepolia')) AS network(chain)
    LEFT JOIN projected r ON r.chain = network.chain
    LEFT JOIN archive a ON a.address = lower(r.address)
    GROUP BY network.chain
  )
  SELECT count(*)::integer AS unmatched_rows,
    count(*) FILTER (WHERE legacy)::integer AS legacy_unmatched_rows,
    count(*) FILTER (WHERE NOT legacy)::integer AS unexpected_unmatched_rows,
    (SELECT jsonb_object_agg(chain, to_jsonb(diagnostics) - 'chain') FROM diagnostics) AS chain_diagnostics
  FROM candidates
`;

module.exports = { UNMATCHED_COUNT_SQL, VISIBILITY_CTE };
