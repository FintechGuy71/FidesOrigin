// Build, browser, production verification and session cache share one definition.
export const METHODOLOGY = 'sepolia-tagged-v1';

/** @returns {number} */
function count(value) {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('Invalid public count');
  return value;
}

export function parsePublicStats(data) {
  if (data?.methodology !== METHODOLOGY) throw new Error('Unexpected statistics methodology');
  const time = data.generated_at;
  if (typeof time !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(time)
      || !Number.isFinite(Date.parse(time))
      || !new Date(time.slice(0, 19) + 'Z').toISOString().startsWith(time.slice(0, 19))) {
    throw new Error('Invalid statistics observation time');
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
  // An address may occur on several sanctions feeds and also on the phishing list.
  if (high > total || overlap > Math.min(sanctions, phishing)
      || total - sanctions !== phishing - overlap || phishing !== scam
      || Math.max(ofac, uksl, opensanctions) > sanctions || sanctions > ofac + uksl + opensanctions) {
    throw new Error('Public counts do not reconcile');
  }
  return {
    methodology: METHODOLOGY,
    risk_addresses_total: total,
    risk_addresses_high: high,
    sanctions_addresses: sanctions,
    phishing_addresses: phishing,
    overlap_addresses: overlap,
    sources: { ofac, uksl, opensanctions, scam_sniffer: scam },
    monitored_transactions: count(data.monitored_transactions),
    blocked_today: count(data.blocked_today),
    generated_at: /(?:Z|\+00:00)$/.test(time) ? time : new Date(time).toISOString(),
  };
}

const fmt = value => count(value).toLocaleString('en-US');

export function formatMetrics(data, profiles) {
  const stats = parsePublicStats(data);
  return {
    methodology: stats.methodology,
    riskAddresses: fmt(stats.risk_addresses_total),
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
    onchainProfiles: fmt(profiles),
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
    monitored_transactions: readCount(value.txMonitored),
    blocked_today: readCount(value.alertsToday),
    generated_at: value.generatedAt,
  }, readCount(value.onchainProfiles));
}

export const unavailableMetrics = {
  methodology: METHODOLOGY,
  riskAddresses: '—',
  highRiskAddresses: '—',
  sanctionsAddresses: '—',
  phishingAddresses: '—',
  overlapAddresses: '—',
  sources: { ofac: '—', uksl: '—', opensanctions: '—', scam_sniffer: '—' },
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
