// Test-only stand-in for the authenticated monitor service. No configuration, RPC or persisted key.
import { createHash } from 'node:crypto';

export const instant = Date.parse('2026-12-18T11:00:00Z');
export const release = Object.freeze({
  data_version: 'a'.repeat(64),
  policy_version: 'b'.repeat(64),
  block_hash: '0x' + 'c'.repeat(64),
  root: '0x' + 'd'.repeat(64),
});

export function responseFor(request, change = {}) {
  const data = {
    schema_version: 'issuance-check.v1', chain: 'sepolia',
    status: 'current', checked_at: new Date(instant).toISOString(),
    evidence_at: '2026-12-18T07:21:00.000001Z', expires_at: '2026-12-19T09:21:00Z',
    requested_expires_at: request.expires_at, challenge_digest: request.challenge_digest,
    ...release,
    attempt_id: 'e'.repeat(64), attempt_status: 'published',
    attempt_finished_at: '2026-12-18T07:52:00Z', source_complete: true,
    next_sync_at: '2026-12-19T07:17:00Z',
    reason_codes: [], transaction_authorized: false,
    ...change,
  };
  const canonical = JSON.stringify(Object.fromEntries(Object.keys(data).sort().map(k => [k, data[k]])));
  const receipt_digest = createHash('sha256').update(canonical).digest('hex');
  return Response.json({ ...data, receipt_digest });
}
