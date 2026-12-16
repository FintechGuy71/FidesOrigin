'use strict';

function consistent(entry, address, sanctioned) {
  return entry !== null && typeof entry === 'object' && !Array.isArray(entry) &&
    !('error' in entry) && !('errors' in entry) &&
    (!('address' in entry) || (typeof entry.address === 'string' && entry.address.toLowerCase() === address.toLowerCase())) &&
    (!('success' in entry) || entry.success === true) && (!('complete' in entry) || entry.complete === true) &&
    (!('isSanctioned' in entry) || entry.isSanctioned === sanctioned);
}

// The two legacy clients expect different envelopes. Reject unrecognised fields
// (including error wrappers) instead of treating them as a negative screening.
function screeningMatches(response, address, field) {
  const data = response?.data;
  const matches = data?.[field];
  const validMatch = field === 'sanctions'
    ? row => typeof row?.list === 'string' && row.list.trim().length > 0
    : row => row?.category === 'sanctions';
  if (response?.status !== 200 || !Array.isArray(matches) || !consistent(data, address, matches.length > 0) ||
      Object.keys(data).some(key => ![field, 'address', 'success', 'complete', 'isSanctioned'].includes(key)) ||
      !matches.every(row => consistent(row, address, true) && validMatch(row))) {
    throw new Error('Invalid or incomplete Chainalysis screening response');
  }
  return matches;
}

// isSanctioned is the result of a lookup, not a Prisma RiskAddress column.
function toRiskAddress({ isSanctioned, ...record }) {
  if (isSanctioned !== true || record.degraded) throw new Error('Expected a confirmed Chainalysis match');
  return record;
}

module.exports = { screeningMatches, toRiskAddress };
