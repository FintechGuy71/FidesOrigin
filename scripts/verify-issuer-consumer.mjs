// Run in an isolated consumer with the two GitHub Packages releases installed.
// The transport only accepts the public read-only route. No API key or signing material.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { FidesOriginClient, fides, isSafe, verifyScreeningDigest } from '@fintechguy71/fidesorigin-sdk';
import { FidesOriginSDK, ISSUER_TOKENS, hasReadOnlyObservationHeaders } from '@fintechguy71/on-chain-sdk';

const installed = (pkg) =>
  JSON.parse(readFileSync('node_modules/@fintechguy71/' + pkg + '/package.json', 'utf8')).version;
assert.equal(installed('fidesorigin-sdk'), process.env.HTTP_VERSION);
assert.equal(fides.version, process.env.HTTP_VERSION);
assert.equal(installed('on-chain-sdk'), process.env.CHAIN_VERSION);
assert.equal(typeof FidesOriginSDK.prototype.precheckIssuerTransfer, 'function');

const current = JSON.parse(readFileSync('issuer-readback.json', 'utf8'));
assert.equal(current.readers, 2);
assert.equal(current.transactionAuthorized, false);
assert.ok(Date.parse(current.until) > Date.now());

const origin = 'https://api.fidesorigin.com';
const read = globalThis.fetch;
const client = new FidesOriginClient({ baseUrl: origin });
const scopes = [
  ['0x0b57cde36e6e0c31a10442076dfd03ff8038507d', ISSUER_TOKENS.USDC, ['USDC']],
  ['0x05bb21f31230b3eeac5b0b20c0201cda29c96042', null, ['USDC', 'USDT']],
  ['0x08f68c569010d1c0f0363089c68258ed318133f3', null, []],
];
for (const [address, asset, expected] of scopes) {
  const scope = { chain: 'ethereum', operation: 'screen', ...(asset && { asset }) };
  const params = new URLSearchParams({ address, ...scope, read_only: 'true' });
  const response = await read(origin + '/v1/public/risk-observation?' + params, {
    signal: AbortSignal.timeout(60000),
    redirect: 'error',
  });
  assert.equal(response.status, 200);
  assert.ok(hasReadOnlyObservationHeaders(response.headers), 'Unconfirmed or cacheable observation');
  const row = await response.json();
  // Exercise the public SDK mapper against exactly that observation, with no write-capable request.
  globalThis.fetch = async () => Response.json(row);
  let result;
  try {
    result = await client.checkAddress(address, scope);
  } finally {
    globalThis.fetch = read;
  }
  const finding = result.issuerScreening;
  assert.equal(result.errorCode, undefined);
  assert.ok(verifyScreeningDigest(result.screening));
  assert.equal(result.screening.transaction_authorized, false);
  assert.equal(finding.transaction_authorized, false);
  assert.ok(['match', 'no_match'].includes(finding.status));
  const proof = finding.evidence;
  assert.equal(proof.address, address);
  assert.equal(proof.sha256, current.release);
  assert.equal(proof.issuer_labels.root, current.root);
  assert.equal(proof.issuer_labels.anchor.source_block, current.source);
  assert.equal(proof.issuer_labels.anchor.valid_until, current.until);
  assert.deepEqual(proof.labels.map((l) => l.asset).sort(), expected);
  const hit = expected.length > 0;
  assert.equal(hit, finding.status === 'match');
  assert.equal(result.risk.score, row.risk_score);
  if (hit) {
    assert.equal(isSafe(result), false);
    assert.equal(result.risk.score, Math.max(75, Number(result.screening.issuer.base_risk_score)));
    assert.equal(result.flags.filter((f) => f === 'issuer_restricted').length, 1);
  } else {
    assert.equal(finding.risk_score, null);
    assert.equal(result.risk.score, 0);
    assert.equal(result.screening.issuer, undefined);
    assert.ok(!result.flags.includes('issuer_restricted'));
    assert.ok(proof.events.some((e) => e.kind === 'released' && e.asset === 'USDC'));
    assert.ok(proof.statuses.some((s) => s.asset === 'USDC' && s.restricted === false));
  }
  console.log(JSON.stringify({
    http: fides.version, chain: process.env.CHAIN_VERSION, sample: scopes.findIndex(([a]) => a === address),
    status: finding.status, assets: proof.labels.map((l) => l.asset), score: result.risk.score,
    root: proof.issuer_labels.root, source: proof.issuer_labels.anchor.source_block,
    until: proof.issuer_labels.anchor.valid_until, digestVerified: true, authorized: false,
  }));
}
