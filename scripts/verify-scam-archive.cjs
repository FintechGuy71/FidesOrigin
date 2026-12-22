'use strict';

// Independent of the publisher, its secrets, its cache and the signing job.
// Read the EVM file only. A repository HEAD change may just be a domain edit.
const { createHash } = require('node:crypto');
const raw = 'https://raw.githubusercontent.com/scamsniffer/scam-database/main/blacklist/address.json';
const contents = 'https://api.github.com/repos/scamsniffer/scam-database/contents/blacklist/address.json?ref=main';

async function verifyArchive(request = fetch, now = Date.now()) {
  const get = async (url, timeoutMs = 35_000) => {
    const res = await request(url, {
      headers: { Accept: url === contents ? 'application/vnd.github.raw+json' : 'application/json' },
      redirect: 'error', signal: AbortSignal.timeout(timeoutMs),
    });
    if (res.status !== 200) throw Error('Archive verification source unavailable');
    return res.json();
  };
  const [rows, stats] = await Promise.all([
    get(raw).catch(() => get(contents)),
    // The public gateway can take 35s + 1s backoff + 15s on a cold start.
    get('https://fidesorigin.com/api/v1/public/stats', 60_000),
  ]);
  if (!Array.isArray(rows) || !rows.length ||
      !rows.every(a => typeof a === 'string' && /^0x[0-9a-f]{40}$/i.test(a) && !/^0x0{40}$/i.test(a))) {
    throw Error('Invalid archive');
  }
  const members = new Set(rows.map(a => a.toLowerCase()));
  const sha256 = createHash('sha256').update([...members].sort().join('\n')).digest('hex');
  const a = stats.archive;
  const checked = Date.parse(a?.checked_at);
  const evidence = Date.parse(stats.evidence_at);
  const expiry = Date.parse(stats.expires_at);
  if (stats.methodology !== 'sepolia-attributed-v2' || a?.source !== 'scam_sniffer' ||
      a.status !== 'historical' || members.size !== rows.length || a.address_count !== members.size ||
      sha256 !== a.sha256 || stats.phishing_addresses !== 0 || stats.overlap_addresses !== 0 ||
      stats.sources?.scam_sniffer !== 0 || !Number.isSafeInteger(stats.sanctions_addresses) ||
      stats.sanctions_addresses <= 0 || stats.risk_addresses_total !== stats.sanctions_addresses ||
      !(Date.parse(a.updated_at) <= checked && checked <= evidence && evidence <= now &&
        now < expiry && expiry - checked <= 26 * 3600000)) {
    throw Error('Stale, inconsistent or unavailable historical archive');
  }
  return {
    scope: 'historical_only', archive_count: members.size, sha256,
    checked_at: new Date(checked).toISOString(), expires_at: new Date(expiry).toISOString(),
  };
}

if (require.main === module) {
  verifyArchive().then(result => console.log(JSON.stringify(result))).catch(() => {
    console.error('::error::Scam Sniffer archive check failed. Inspect source membership, release age and public counts.');
    process.exitCode = 1;
  });
}

module.exports = { verifyArchive };
