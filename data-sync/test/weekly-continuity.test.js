'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { verifyContinuity } = require('../src/weeklyIssue');

function issue(asOf, validUntil, month) {
  const base =
    'https://www.fatf-gafi.org/content/fatf-gafi/en/publications/High-risk-and-other-monitored-jurisdictions/';
  return {
    asOf,
    validUntil: validUntil + 'T00:00:00.000Z',
    checkedAt: asOf + 'T15:00:00.000Z',
    source: 'fatf-index+hm-treasury+anguilla-fiu',
    documents: [
      'https://www.fatf-gafi.org/en/countries/black-and-grey-lists.html',
      'https://www.gov.uk/api/content/government/publications/money-laundering-advisory-notice-high-risk-third-countries--2/money-laundering-advisory-notice-high-risk-third-countries--2',
      'https://www.fiu.gov.ai/notices/fatf-and-fsrbs-updates',
    ].map((url) => ({ url })),
    issue: {
      blacklist: ['IR', 'KP', 'MM'],
      greylist: 'AO BA BO CM DZ HT IQ KE KW LA LB NP PG SS SY VE VG VN YE'.split(' '),
      statements: {
        blacklist: base + 'call-for-action-' + month + '-2027.html',
        greylist: base + 'increased-monitoring-' + month + '-2027.html',
      },
    },
  };
}
const february = issue('2027-02-26', '2027-06-21', 'february');
const june = issue('2027-06-25', '2027-10-18', 'june');
const october = issue('2027-10-22', '2028-02-14', 'october');
test('link editions including jurisdictions added after the original reviewed issue', () => {
  verifyContinuity(february, june);
  const added = structuredClone(june);
  added.issue.greylist.push('ZA');
  verifyContinuity(february, added);
  verifyContinuity(june, june);
  assert.throws(() => verifyContinuity(june, added));
  assert.throws(() => verifyContinuity(february, october));
  assert.throws(() => verifyContinuity(null, june));
  assert.throws(() => verifyContinuity(june, february));
  const changed = structuredClone(june);
  changed.issue.greylist.splice(changed.issue.greylist.indexOf('DZ'), 1);
  assert.throws(() => verifyContinuity(february, changed));
  changed.issue.blacklist.unshift('DZ');
  assert.throws(() => verifyContinuity(february, changed));
});
