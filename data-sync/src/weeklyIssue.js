'use strict';

const assert = require('node:assert/strict');

// Validate the handoff independently of the collector. These are assigned
// ISO 3166-1 codes, not every possible pair of letters.
const ASSIGNED_ISO2 = new Set(
  `
  AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI
  BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN
  CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK
  FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM
  HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN
  KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK
  ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP
  NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW
  SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF
  TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI
  VN VU WF WS YE YT ZA ZM ZW
`
    .trim()
    .split(/\s+/)
);

const INDEX = 'https://www.fatf-gafi.org/en/countries/black-and-grey-lists.html';
const NOTICE = '/money-laundering-advisory-notice-high-risk-third-countries--2';
const TREASURY = 'https://www.gov.uk/api/content/government/publications' + NOTICE + NOTICE;
const FIU = 'https://www.fiu.gov.ai/notices/fatf-and-fsrbs-updates';
const CURRENT = {
  blacklist: ['IR', 'KP', 'MM'],
  greylist: 'AO BO BA CM HT IQ KE KW LA LB NP PG SS SY VE VN VG YE'.split(' '),
};

// Independent cutoff dates from the FATF plenary calendar. Each Monday
// through Friday window needs fresh, matching publications. Never extend
// the last issue when the next boundary is not yet published.
const starts = ['2027-02-22', '2027-06-21', '2027-10-18', '2028-02-14', '2028-06-19', '2028-10-23'];
function requireWindow(v, at) {
  const day = 86400000;
  const docs = v.documents.map((d) => d.url);
  if (at < Date.parse(starts.at(-1))) {
    const i = starts.findIndex(
      (start) => at >= Date.parse(start) && at < Date.parse(start) + 5 * day
    );
    assert(i >= 0 && i + 1 < starts.length);
    assert.equal(v.validUntil, starts[i + 1] + 'T00:00:00.000Z');
    assert.deepEqual(docs, [INDEX, TREASURY, FIU]);
    return;
  }
  // After the reviewed dates, also require online evidence of adjacent
  // complete meeting weeks. The printed statements still set the issue date.
  assert.deepEqual(docs, [
    INDEX,
    TREASURY,
    FIU,
    'https://www.fatf-gafi.org/en/calendars/events.html',
  ]);
  const issued = new Date(at);
  const month = issued.getUTCMonth();
  const weekday = issued.getUTCDay();
  assert([1, 5, 9].includes(month) && weekday >= 1 && weekday <= 5);
  const start = at - (weekday - 1) * day;
  assert.equal(new Date(start).getUTCMonth(), month);
  assert.equal(new Date(start + 4 * day).getUTCMonth(), month);
  if (at < Date.parse('2029-01-01')) assert.equal(start, Date.parse(starts.at(-1)));
  const until = new Date(v.validUntil);
  assert.equal(until.toISOString().slice(0, 10) + 'T00:00:00.000Z', v.validUntil);
  assert.equal(until.getUTCDay(), 1);
  assert.equal(until.getUTCMonth(), (month + 4) % 12);
  assert.equal(new Date(until.getTime() + 4 * day).getUTCMonth(), until.getUTCMonth());
  const days = (until.getTime() - start) / day;
  assert(days >= 98 && days <= 140);
}

function laterIssue(v, now) {
  const at = Date.parse(v.asOf);
  assert(new Date(at).toISOString().slice(0, 10) === v.asOf);
  assert(now >= at && now < Date.parse(v.validUntil));
  requireWindow(v, at);
  const month = new Date(at)
    .toLocaleString('en-US', { month: 'long', timeZone: 'UTC' })
    .toLowerCase();
  const base =
    'https://www.fatf-gafi.org/content/fatf-gafi/en/publications/High-risk-and-other-monitored-jurisdictions/';
  const suffix = '-' + month + '-' + v.asOf.slice(0, 4) + '.html';
  const { blacklist, greylist, statements } = v.issue;
  assert.deepEqual(statements, {
    blacklist: base + 'call-for-action' + suffix,
    greylist: base + 'increased-monitoring' + suffix,
  });
  const codes = [...blacklist, ...greylist];
  assert(codes.length === new Set(codes).size && codes.every((c) => ASSIGNED_ISO2.has(c)));
  for (const [name, reviewed] of Object.entries(CURRENT)) {
    const list = v.issue[name];
    assert.deepEqual(list, [...list].sort());
    assert(
      reviewed.every((code) => list.includes(code)),
      'removal or reclassification needs review'
    );
  }
  return { blacklist, greylist };
}

function checkedLists(v, now) {
  if (v?.source === 'fatf-index+hm-treasury+anguilla-fiu') return laterIssue(v, now);
  assert(
    v?.asOf === '2026-10-30' && v.validUntil === '2027-02-22T00:00:00.000Z',
    'unverified release'
  );
  assert(now >= Date.parse(v.asOf) && now < Date.parse(v.validUntil), 'release expired');
  const urls =
    v.source === 'fatf-index'
      ? [INDEX]
      : v.source === 'hm-treasury+anguilla-fiu'
        ? [TREASURY, FIU]
        : [];
  assert(urls.length > 0 && v.issue === undefined);
  assert.deepEqual(
    v.documents.map((d) => d.url),
    urls,
    'unapproved verification URL'
  );
  return CURRENT;
}

function checkOfacVersion(o, now) {
  assert(/^\d{14}-[a-z0-9]{3}$/.test(o.version), 'invalid export version');
  const stamp = o.version.slice(0, 14);
  const date = stamp.replace(/^(....)(..)(..)(..)(..)(..)$/, '$1-$2-$3T$4:$5:$6Z');
  const at = Date.parse(date);
  assert(
    Number.isFinite(at) &&
      new Date(at).toISOString().slice(0, 19) + 'Z' === date &&
      at <= Date.parse(o.checkedAt) + 300_000 &&
      now - at < 86400000,
    'expired OFAC export'
  );
}

// A later addition may be absent from the original 2026 baseline. Retain
// it in the same list even if no current on-chain profile uses that code.
function verifyContinuity(prior, current) {
  const next = checkedLists(current, Date.parse(current.checkedAt));
  if (!prior) {
    assert.equal(current.asOf, '2026-10-30', 'missing previous issue');
    return;
  }
  const accepted = checkedLists(prior, Date.parse(prior.checkedAt));
  assert(Date.parse(prior.checkedAt) <= Date.parse(current.checkedAt));
  if (prior.asOf === current.asOf) {
    assert.equal(prior.validUntil, current.validUntil);
    assert.deepEqual(accepted, next, 'same edition changed');
    return;
  }
  const difference = Date.parse(current.asOf) - Date.parse(prior.validUntil);
  assert(difference >= 0 && difference < 5 * 86400000, 'missing an intervening FATF edition');
  for (const list of ['blacklist', 'greylist']) {
    assert(
      accepted[list].every((code) => next[list].includes(code)),
      'removed or reclassified jurisdiction'
    );
  }
}

module.exports = {
  checkedLists,
  checkOfacVersion,
  verifyContinuity,
  assigned: (code) => ASSIGNED_ISO2.has(code),
};
