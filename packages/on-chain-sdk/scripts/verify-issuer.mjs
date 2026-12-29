#!/usr/bin/env node
// Read-only canary for a published release. This CLI accepts a public release manifest,
// never a visitor address or a key. Raw transaction submission is unavailable.
import { readFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { BrowserProvider, Contract } from 'ethers';
import {
  FidesOriginSDK,
  hasReadOnlyObservationHeaders,
  ISSUER_REGISTRY,
  ISSUER_TOKENS,
  SEPOLIA_ADDRESSES,
} from '../dist/index.mjs';
import { renewalIdentity, checkSnapshot, renewalAssessment } from './issuer-renewal.mjs';

const pointer =
  'https://github.com/FintechGuy71/FidesOrigin/releases/download/intelligence-data-v1/current.json';
const endpoint = 'https://api.fidesorigin.com/v1/public/intelligence';
const nodes = [
  'https://ethereum-sepolia-rpc.publicnode.com',
  'https://sepolia.gateway.tenderly.co',
];
const abi = [
  'function verify(address,address,bytes32,uint32,bytes32[]) view returns (bool)',
  'function snapshot() view returns (bytes32,uint64,uint64,uint32)',
];
const allowed = new Set(['eth_chainId', 'eth_getBlockByNumber', 'eth_getCode', 'eth_call']);
let stage = 'manifest';
const startedAt = Date.now();

async function json(url, options = {}, readOnly = false) {
  const response = await fetch(url, {
    redirect: 'error',
    ...options,
    signal: AbortSignal.timeout(readOnly ? 55000 : 15000),
  });
  if (!response.ok) throw Error('Public read unavailable');
  if (readOnly && !hasReadOnlyObservationHeaders(response.headers))
    throw Error('Unconfirmed observation');
  const parts = [];
  let length = 0;
  for await (const part of response.body) {
    length += part.byteLength;
    if (length > 3950000) throw Error('Oversized public response');
    parts.push(part);
  }
  return JSON.parse(Buffer.concat(parts).toString('utf8'));
}

async function verify(node, query, label, renewal) {
  const provider = new BrowserProvider({
    async request({ method, params }) {
      if (!allowed.has(method)) throw Error('Read-only provider');
      const payload = await json(node, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      });
      if (payload.error || payload.id !== 1 || payload.result == null)
        throw Error('Missing public read');
      return payload.result;
    },
  });
  try {
    const sdk = new FidesOriginSDK(SEPOLIA_ADDRESSES, provider);
    const result = await sdk.getIssuerRestriction(query);
    if (
      result.status !== 'restricted' ||
      result.action !== 'REVIEW' ||
      result.riskScore !== 75 ||
      result.transactionAuthorized !== false ||
      result.root !== query.evidence.issuer_labels.root
    )
      throw Error('Issuer review not verified');
    // Only the public release sample, already a locally verified member, is sent here.
    const registry = new Contract(ISSUER_REGISTRY, abi, provider);
    if (renewal) {
      checkSnapshot(await registry.snapshot({ blockTag: 'finalized' }), query.evidence.issuer_labels);
    }
    if (
      !(await registry.verify(query.token, query.address, label.tx, label.idx, label.proof, {
        blockTag: 'finalized',
      }))
    )
      throw Error('Contract rejected the sample');
    return result;
  } finally {
    provider.destroy();
  }
}

async function application(query, summary, renewal, label) {
  stage = 'screening';
  const path = 'https://api.fidesorigin.com/v1/public/risk-observation?';
  const params = new URLSearchParams({
    chain: 'ethereum',
    address: query.address,
    asset: query.token,
    operation: 'screen',
    read_only: 'true',
  });
  const observed = await json(path + params, {}, true);
  const decision = observed.screening;
  const finding = observed.issuer_screening;
  if (
    finding?.status !== 'match' ||
    finding.evidence?.sha256 !== query.evidence.sha256 ||
    finding.evidence.address !== query.address ||
    finding.transaction_authorized !== false ||
    decision?.issuer?.root !== summary.root ||
    decision.transaction_authorized !== false ||
    !['review', 'block'].includes(decision.action) ||
    !decision.reason_codes?.includes('issuer_restricted') ||
    !Number.isFinite(observed.risk_score) ||
    observed.risk_score !== Math.max(75, Number(decision.issuer.base_risk_score))
  ) throw Error('Unverified assessment');
  stage = 'statistics';
  const stats = await json('https://fidesorigin.com/api/v1/public/stats');
  const union = stats.risk_union;
  if (
    union?.issuer_root !== summary.root ||
    union.issuer_addresses !== summary.addresses ||
    union.issuer_labels !== summary.active ||
    union.screening !== stats.risk_addresses_total ||
    !Number.isInteger(union.overlap) ||
    union.overlap < 0 || union.overlap > Math.min(union.screening, union.issuer_addresses) ||
    union.total !== union.screening + union.issuer_addresses - union.overlap ||
    !(Date.parse(union.expires_at) > Date.now())
  ) throw Error('Unverified union');
  const result = { total: union.total, overlap: union.overlap, observedScore: observed.risk_score };
  if (!renewal) return result;
  const website = process.env.RENEWAL_EXACT === 'true'
    ? await json('https://fidesorigin.com/api/v1/public/intelligence')
    : undefined;
  return { ...result, ...renewalAssessment(query, label, observed, stats, website) };
}

async function main() {
  const monitor = process.argv[2] === '--application';
  const renewal = monitor && process.argv.length === 4 && process.argv[3] === '--renewal';
  if (process.argv.length > 3 && !renewal) throw Error('Expected at most one manifest path');
  const manifest = process.argv[2] && !monitor
    ? JSON.parse(await readFile(process.argv[2], 'utf8'))
    : await json(pointer, { redirect: 'follow' });
  const { issuer_labels: summary, issuer_probe: probe } = manifest;
  if (
    !summary?.anchor ||
    summary.active === 0 ||
    Date.parse(summary.expires_at) <= Date.now() ||
    Date.parse(summary.anchor.valid_until) <= Date.now()
  ) {
    if (monitor) throw Error('Missing active commitment');
    console.log('No active issuer commitment to verify');
    return;
  }
  if (
    !probe ||
    !/^0x[0-9a-f]{40}$/.test(probe.address) ||
    !Object.hasOwn(ISSUER_TOKENS, probe.asset)
  )
    throw Error('Missing public sample');
  stage = 'sample';
  const identity = renewal ? renewalIdentity(manifest) : {};
  const evidence = await json(endpoint + '?chain=eip155:1&address=' + probe.address);
  const label = evidence.labels?.find(
    (l) => l.asset === probe.asset && l.tx === probe.tx && l.idx === probe.idx
  );
  if (
    !label || (renewal && !isDeepStrictEqual(evidence.issuer_labels, summary)) ||
    evidence.sha256 !== manifest.sha256 ||
    evidence.issuer_labels?.root !== summary.root ||
    evidence.issuer_labels?.anchor?.source_block !== summary.anchor.source_block ||
    evidence.issuer_labels?.anchor?.valid_until !== summary.anchor.valid_until
  )
    throw Error('Unexpected live release');
  const query = { chainId: 1, token: ISSUER_TOKENS[probe.asset], address: probe.address, evidence };
  stage = 'finalized-proof';
  const [result] = await Promise.all(nodes.map((node) => verify(node, query, label, renewal)));
  const assessment = monitor ? await application(query, summary, renewal, label) : {};
  console.log(
    JSON.stringify({
      release: manifest.sha256,
      root: result.root,
      source: summary.anchor.source_block,
      until: summary.anchor.valid_until,
      asset: result.asset,
      action: result.action,
      riskScore: result.riskScore,
      transactionAuthorized: result.transactionAuthorized,
      readers: nodes.length,
      ...identity,
      ...assessment,
    })
  );
}

main().catch(() => {
  // Do not forward upstream redirects, request payloads or arbitrary input to CI logs.
  console.error(
    'Issuer SDK verification failed. stage=' + stage + ' elapsed_ms=' + (Date.now() - startedAt)
  );
  process.exitCode = 1;
});
