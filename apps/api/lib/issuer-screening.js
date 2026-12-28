'use strict';

const { decisionDigest } = require('./decision');

const REVIEW_FLOOR = 75;
const tokenByContract = new Map([
  ['0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', 'USDC'],
  ['0xdac17f958d2ee523a2206206994597c13d831ec7', 'USDT'],
]);
const descriptions = {
  en: 'Verified Ethereum issuer restriction. Review the listed token(s).',
  cn: '已核实以太坊主网发行方限制，请复核所列资产。',
  tw: '已核實以太坊主網發行方限制，請複核所列資產。',
  jp: 'Ethereum メインネットの発行者制限を確認しました。対象資産を再確認してください。',
};

function issuerResult(snapshot, address, token) {
  let evidence = snapshot?.lookup(address.toLowerCase());
  if (evidence && token) {
    const applies = row => row.asset === token;
    evidence = {
      ...evidence, labels: evidence.labels.filter(applies),
      events: evidence.events.filter(applies), statuses: evidence.statuses.filter(applies),
      ...(evidence.issuer_transition && {
        issuer_transition: { ...evidence.issuer_transition, proofs: evidence.issuer_transition.proofs.filter(applies) },
      }),
    };
  }
  const hit = evidence && evidence.labels.length > 0;
  return {
    status: hit ? 'match' : evidence ? 'no_match' : 'unavailable',
    risk_score: hit ? REVIEW_FLOOR : null, action: hit ? 'review' : null,
    transaction_authorized: false, evidence: evidence || null,
  };
}

// Validate the upstream screening before entering this module. The combined decision
// has its own checksum and references the exact upstream decision. Nothing is persisted.
function assess(row, assessment, lang) {
  const result = { ...row, issuer_screening: assessment };
  if (!row.screening || assessment.status === 'no_match') return result;
  const { decision_digest, ...base } = row.screening;
  if (assessment.status === 'unavailable') {
    if (base.action !== 'allow') return result;
    const degraded = {
      ...base, action: 'review', degraded: true,
      reason_codes: ['issuer_evidence_unavailable'],
    };
    return { ...result, screening: { ...degraded, decision_digest: decisionDigest(degraded) } };
  }
  const { issuer_labels: summary, labels, sha256 } = assessment.evidence;
  const assets = labels.map(label => label.asset);
  const score = Math.max(row.risk_score, REVIEW_FLOOR);
  const issuer = {
    policy_version: 'issuer-review-75.v1', assets, root: summary.root, sha256,
    expires_at: summary.expires_at, valid_until: summary.anchor.valid_until,
    base_decision_id: base.decision_id, base_decision_digest: decision_digest,
    base_risk_score: base.risk_score, base_action: base.action,
  };
  const combined = {
    ...base, issuer, action: base.action === 'block' ? 'block' : 'review',
    reason_codes: [...new Set([...(base.reason_codes || []), 'issuer_restricted'])],
    risk_score: String(score), known_address: true, transaction_authorized: false,
  };
  const factor = {
    name: 'issuer_restricted', weight: 1, score: REVIEW_FLOOR,
    description: descriptions[lang] + ' ' + assets.join(', '),
  };
  return {
    ...result, record_scope: 'live', risk_score: score, known_address: true,
    risk_level: score >= 95 ? 'CRITICAL' : score >= 80 ? 'HIGH' : 'MEDIUM',
    risk_factors: [...(row.risk_factors || []), factor],
    screening: { ...combined, decision_digest: decisionDigest(combined) },
  };
}

// A public lookup can spend up to 51s on a backend retry. Bound the extra
// wait without cancelling an in-flight public download shared by other readers.
async function readSnapshot() {
  let timer;
  try {
    return await Promise.race([
      require('./public/intelligence').readIssuerSnapshot(),
      new Promise(resolve => { timer = setTimeout(() => resolve(null), 5000); }),
    ]);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function screenIssuers(rows, context, { lang = 'en', includeIssuer = false } = {}) {
  if (context.chain !== 'ethereum' && !includeIssuer) return rows;
  const { asset } = context.fields;
  const token = tokenByContract.get(asset);
  if ((asset !== undefined && !token) || rows.every(row => row.error_code)) return rows;
  const snapshot = await readSnapshot();
  if (includeIssuer) {
    return rows.map(row => ({ ...row, issuer_screening: issuerResult(snapshot, row.address, token) }));
  }
  return rows.map(row => row.error_code ? row : assess(row, issuerResult(snapshot, row.address, token), lang));
}

module.exports = { screenIssuers };
