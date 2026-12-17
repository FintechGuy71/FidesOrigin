'use strict';

const versionPattern = /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)-[a-z0-9]{3,24}$/;
const hex = (value, length) => typeof value === 'string' && value.length === length && /^[a-f0-9]+$/.test(value);
const count = value => Number.isSafeInteger(value) && value > 0 ? value : null;
const instant = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) &&
  new Date(value).toISOString() === value ? value : null;
const date = value => typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString().startsWith(value) ? value : null;

// Whitelist only public document identifiers. Never emit paths, URL parameters,
// ETags, record IDs, rejected rows, provider errors, or individual addresses.
function publicIntegrity(id, raw) {
  if (!hex(raw?.document_sha256, 64)) return null;
  const indexed = id === 'openSanctions' && raw.endpoint === 'publisher' &&
    typeof raw.version === 'string' && versionPattern.test(raw.version) &&
    hex(raw.upstream_checksum, 40) && hex(raw.index_sha256, 64);
  const verified = raw.http_sha256_verified === true;
  return {
    endpoint: raw.endpoint === 'publisher' ? 'publisher' : 'mirror',
    document_sha256: raw.document_sha256, bytes: count(raw.bytes), observed_at: instant(raw.observed_at),
    http_sha256_verified: verified,
    upstream_algorithm: indexed ? 'sha1' : verified ? 'sha256' : null,
    upstream_checksum: indexed ? raw.upstream_checksum : verified ? raw.document_sha256 : null,
    ...(id !== 'ofac' ? { records: count(raw.records) } : { issued_on: date(raw.issued_on) }),
    ...(id === 'hmt' ? {
      reported_on: date(raw.reported_on),
      etag_matched: raw.etag_matched === true, length_checked: raw.length_checked === true,
    } : {}),
    ...(indexed ? { version: raw.version, index_sha256: raw.index_sha256, published_at: instant(raw.published_at) } : {}),
    ...(id !== 'openSanctions' ? { modified_at: instant(raw.modified_at) } : {}),
  };
}

// UKSL and OFAC can legitimately remain unchanged for long periods. Compare
// publisher dates when available, separately from the fresh online observation.
function publicationCurrent(id, current, prior) {
  if (!current?.observed_at || !current.bytes ||
      (prior?.endpoint === 'publisher' && current.endpoint !== 'publisher') ||
      (prior?.observed_at && current.observed_at < prior.observed_at) ||
      (current.modified_at && (current.modified_at > current.observed_at ||
        (prior?.modified_at && current.modified_at < prior.modified_at)))) return false;
  if (id === 'ofac') {
    const day = current.issued_on;
    return current.http_sha256_verified && (current.endpoint === 'mirror' ||
      (!!day && day <= current.observed_at.slice(0, 10) && (!prior?.issued_on || day >= prior.issued_on)));
  }
  if (!current.records) return false;
  if (current.endpoint === 'mirror') return true;
  if (id === 'hmt') {
    const day = current.reported_on;
    const today = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/London' }).format(Date.parse(current.observed_at));
    return !!day && current.length_checked && day <= today && (!prior?.reported_on || day >= prior.reported_on);
  }
  if (id !== 'openSanctions' || !current.version || !current.published_at) return false;
  const stamp = current.version.replace(versionPattern, '$1-$2-$3T$4:$5:$6Z');
  const now = Date.parse(current.observed_at);
  for (const date of [stamp, current.published_at]) {
    const ms = Date.parse(date);
    if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 19) !== date.slice(0, 19) ||
        ms > now || now - ms > 48 * 3600000) return false;
  }
  if (!prior?.version) return true;
  if (current.version === prior.version) {
    return current.upstream_checksum === prior.upstream_checksum &&
      current.document_sha256 === prior.document_sha256 && current.published_at === prior.published_at;
  }
  return current.version.slice(0, 14) > prior.version.slice(0, 14) && current.published_at >= prior.published_at;
}

module.exports = { publicIntegrity, publicationCurrent, versionPattern };
