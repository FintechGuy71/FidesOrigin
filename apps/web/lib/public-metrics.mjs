// Build, browser, production verification and session cache share one definition.
export const METHODOLOGY = 'sepolia-attributed-v2';

/** @returns {number} */
function count(value) {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('Invalid public count');
  return value;
}

/** @returns {string} */
function utc(time) {
  if (typeof time !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(time)
      || !Number.isFinite(Date.parse(time))
      || !new Date(time.slice(0, 19) + 'Z').toISOString().startsWith(time.slice(0, 19))) {
    throw new Error('Invalid statistics observation time');
  }
  return /(?:Z|\+00:00)$/.test(time) ? time : new Date(time).toISOString();
}

// The daily list remains independently reportable during a root rotation.
function addressUnion(value, base, expires) {
  if (value?.methodology !== 'evm-address-union-v1') return null;
  const { methodology, total, screening, issuer_labels, issuer_addresses, overlap,
    issuer_root, issuer_block, issuer_generated_at, expires_at } = value;
  try {
    if (screening !== base || count(issuer_labels) < count(issuer_addresses)
        || issuer_labels > 2 * issuer_addresses || count(overlap) > Math.min(base, issuer_addresses)
        || count(total) !== base + issuer_addresses - overlap || !count(issuer_block)
        || typeof issuer_root !== 'string' || !/^0x(?!0{64}$)[a-f0-9]{64}$/.test(issuer_root)) return null;
    const start = Date.parse(utc(issuer_generated_at));
    const end = Date.parse(utc(expires_at));
    if (start > Date.now() + 300000 || end <= start || end > Math.min(Date.parse(expires), start + 10800000)) return null;
    return { methodology, total, screening, issuer_labels, issuer_addresses, overlap,
      issuer_root, issuer_block, issuer_generated_at, expires_at };
  } catch { return null; }
}

export function parsePublicStats(data) {
  if (data?.methodology !== METHODOLOGY) throw new Error('Unexpected statistics methodology');
  const generated = utc(data.generated_at);
  const evidence = utc(data.evidence_at);
  const expiry = utc(data.expires_at);
  const archive = data.archive;
  if (archive?.source !== 'scam_sniffer' || archive.status !== 'historical'
      || typeof archive.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(archive.sha256)) {
    throw new Error('Invalid archive attribution');
  }
  const archivedCount = count(archive.address_count);
  if (archivedCount === 0) throw new Error('Empty archive');
  const updated = utc(archive.updated_at);
  const checked = archive.checked_at === null ? null : utc(archive.checked_at);
  if (Date.parse(evidence) > Date.parse(generated) || Date.parse(expiry) <= Date.parse(evidence)
      || Date.parse(updated) > Date.parse(checked ?? evidence)
      || (checked && Date.parse(checked) > Date.parse(evidence))) {
    throw new Error('Inconsistent source timestamps');
  }
  const total = count(data.risk_addresses_total);
  const high = count(data.risk_addresses_high);
  const sanctions = count(data.sanctions_addresses);
  const phishing = count(data.phishing_addresses);
  const overlap = count(data.overlap_addresses);
  const ofac = count(data.sources?.ofac);
  const uksl = count(data.sources?.uksl);
  const opensanctions = count(data.sources?.opensanctions);
  const scam = count(data.sources?.scam_sniffer);
  // During a rolling deploy an older gateway can omit each whole group.
  // Never derive a review split from overlapping provider totals.
  const split = data.official_list_addresses !== undefined || data.review_required_addresses !== undefined;
  const published = data.data_version !== undefined || data.block_number !== undefined || data.root !== undefined;
  if (split && (count(data.official_list_addresses) + count(data.review_required_addresses) !== total
      || data.official_list_addresses > ofac + uksl)) {
    throw new Error('Invalid review breakdown');
  }
  if (published && (typeof data.data_version !== 'string' ||
      !/^(?!0{64}$)[a-f0-9]{64}$/.test(data.data_version) || count(data.block_number) === 0 ||
      typeof data.root !== 'string' || !/^0x(?!0{64}$)[a-f0-9]{64}$/i.test(data.root))) {
    throw new Error('Invalid release metadata');
  }
  // v2 discloses the frozen address list separately, never as a live feed.
  if (high > total || overlap !== 0 || phishing !== 0 || scam !== 0 || total !== sanctions
      || Math.max(ofac, uksl, opensanctions) > sanctions || sanctions > ofac + uksl + opensanctions) {
    throw new Error('Public counts do not reconcile');
  }
  return {
    methodology: METHODOLOGY,
    risk_addresses_total: total,
    ...(published && data.risk_union && { risk_union: addressUnion(data.risk_union, total, expiry) }),
    ...(split ? {
      official_list_addresses: data.official_list_addresses,
      review_required_addresses: data.review_required_addresses,
    } : {}),
    ...(published ? {
      data_version: data.data_version, block_number: data.block_number, root: data.root,
    } : {}),
    risk_addresses_high: high,
    sanctions_addresses: sanctions,
    phishing_addresses: phishing,
    overlap_addresses: overlap,
    sources: { ofac, uksl, opensanctions, scam_sniffer: scam },
    monitored_transactions: count(data.monitored_transactions),
    blocked_today: count(data.blocked_today),
    archive: {
      source: archive.source,
      status: archive.status,
      address_count: archivedCount,
      updated_at: updated,
      checked_at: checked,
      sha256: archive.sha256,
    },
    evidence_at: evidence,
    expires_at: expiry,
    generated_at: generated,
  };
}

const fmt = value => count(value).toLocaleString('en-US');

export function formatMetrics(data, profiles) {
  return { ...formatScreeningMetrics(data), onchainProfiles: fmt(profiles) };
}

export function formatScreeningMetrics(data) {
  const stats = parsePublicStats(data);
  return {
    methodology: stats.methodology,
    riskAddresses: fmt(stats.risk_addresses_total),
    riskUnion: stats.risk_union ?? null,
    officialListAddresses: stats.official_list_addresses === undefined ? null : fmt(stats.official_list_addresses),
    reviewRequiredAddresses: stats.review_required_addresses === undefined ? null : fmt(stats.review_required_addresses),
    release: stats.data_version === undefined ? null : {
      version: stats.data_version, blockNumber: stats.block_number, root: stats.root,
    },
    highRiskAddresses: fmt(stats.risk_addresses_high),
    sanctionsAddresses: fmt(stats.sanctions_addresses),
    phishingAddresses: fmt(stats.phishing_addresses),
    overlapAddresses: fmt(stats.overlap_addresses),
    sources: {
      ofac: fmt(stats.sources.ofac),
      uksl: fmt(stats.sources.uksl),
      opensanctions: fmt(stats.sources.opensanctions),
      scam_sniffer: fmt(stats.sources.scam_sniffer),
    },
    archive: {
      source: stats.archive.source,
      status: stats.archive.status,
      addressCount: fmt(stats.archive.address_count),
      updatedAt: stats.archive.updated_at,
      checkedAt: stats.archive.checked_at,
      sha256: stats.archive.sha256,
    },
    evidenceAt: stats.evidence_at,
    expiresAt: stats.expires_at,
    txMonitored: fmt(stats.monitored_transactions),
    alertsToday: fmt(stats.blocked_today),
    generatedAt: stats.generated_at,
  };
}

// Static exports and sessionStorage both contain the same en-US display values.
function readCount(text) {
  if (typeof text !== 'string') throw new Error('Missing snapshot count');
  const value = Number(text.replaceAll(',', ''));
  if (fmt(value) !== text) throw new Error('Invalid snapshot count');
  return value;
}

export function parseMetricsSnapshot(value) {
  return formatMetrics({
    methodology: value.methodology,
    risk_addresses_total: readCount(value.riskAddresses),
    risk_union: value.riskUnion,
    ...(value.officialListAddresses == null && value.reviewRequiredAddresses == null ? {} : {
      official_list_addresses: readCount(value.officialListAddresses),
      review_required_addresses: readCount(value.reviewRequiredAddresses),
    }),
    ...(value.release == null ? {} : {
      data_version: value.release.version ?? null,
      root: value.release.root ?? null,
      block_number: value.release.blockNumber ?? null,
    }),
    risk_addresses_high: readCount(value.highRiskAddresses),
    sanctions_addresses: readCount(value.sanctionsAddresses),
    phishing_addresses: readCount(value.phishingAddresses),
    overlap_addresses: readCount(value.overlapAddresses),
    sources: {
      ofac: readCount(value.sources.ofac),
      uksl: readCount(value.sources.uksl),
      opensanctions: readCount(value.sources.opensanctions),
      scam_sniffer: readCount(value.sources.scam_sniffer),
    },
    archive: {
      source: value.archive.source,
      status: value.archive.status,
      address_count: readCount(value.archive.addressCount),
      updated_at: value.archive.updatedAt,
      checked_at: value.archive.checkedAt,
      sha256: value.archive.sha256,
    },
    evidence_at: value.evidenceAt,
    expires_at: value.expiresAt,
    monitored_transactions: readCount(value.txMonitored),
    blocked_today: readCount(value.alertsToday),
    generated_at: value.generatedAt,
  }, readCount(value.onchainProfiles));
}

export const unavailableMetrics = {
  methodology: METHODOLOGY,
  riskAddresses: '—',
  riskUnion: null,
  officialListAddresses: null,
  reviewRequiredAddresses: null,
  release: null,
  highRiskAddresses: '—',
  sanctionsAddresses: '—',
  phishingAddresses: '—',
  overlapAddresses: '—',
  sources: { ofac: '—', uksl: '—', opensanctions: '—', scam_sniffer: '—' },
  archive: { source: '', status: '', addressCount: '—', updatedAt: '', checkedAt: null, sha256: '' },
  evidenceAt: '',
  expiresAt: '',
  onchainProfiles: '—',
  txMonitored: '—',
  alertsToday: '—',
  generatedAt: '',
};

export function snapshotOrUnknown(value) {
  try {
    return parseMetricsSnapshot(value);
  } catch {
    return unavailableMetrics;
  }
}
