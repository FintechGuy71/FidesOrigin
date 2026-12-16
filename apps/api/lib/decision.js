const { createHash } = require('node:crypto');

// Mirrors the sorted ASCII schema keys in backend/app/services/screening.py.
// Decimal scores travel as strings. A checksum detects drift, not issuer authority.
function validDecision(decision, score) {
  const { decision_digest, ...fields } = decision ?? {};
  if (fields.schema_version !== 'screening.v1' || typeof fields.address !== 'string' ||
      typeof fields.risk_score !== 'string' || !/^[0-9]+(?:\.[0-9]+)?$/.test(fields.risk_score) ||
      !Number.isFinite(score) || Number(fields.risk_score) !== score || score < 0 || score > 100) return false;
  try {
    const canonical = JSON.stringify(fields, (_key, value) => {
      if (typeof value === 'number' && !Number.isSafeInteger(value)) throw new Error('Invalid decision number');
      if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
      return Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]]));
    });
    return createHash('sha256').update(canonical, 'utf8').digest('hex') === decision_digest;
  } catch {
    return false;
  }
}

module.exports = { validDecision };
