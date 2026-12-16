// All later editions in this file are synthetic. Never request an actual challenge page.
jest.mock('axios', () => ({ get: jest.fn() }));
const axios = require('axios');
const { collectWeeklyIssue } = require('../dist/src/weekly-issue');

beforeEach(() => {
  jest.resetAllMocks();
  jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2027-03-08T03:17:00Z'));
});
afterEach(() => jest.restoreAllMocks());

test('no automatic issue before the reviewed edition expires', async () => {
  Date.now.mockReturnValue(Date.parse('2027-02-21T23:59:59Z'));
  await expect(collectWeeklyIssue()).rejects.toThrow(/window/);
  expect(axios.get).not.toHaveBeenCalled();
});

const index = 'https://www.fatf-gafi.org/en/countries/black-and-grey-lists.html';
const treasuryPath = '/government/publications/money-laundering-advisory-notice-high-risk-third-countries--2'
  + '/money-laundering-advisory-notice-high-risk-third-countries--2';
const treasury = 'https://www.gov.uk/api/content' + treasuryPath;
const fiu = 'https://www.fiu.gov.ai/notices/fatf-and-fsrbs-updates';
const statementBase = 'https://www.fatf-gafi.org/content/fatf-gafi/en/publications/High-risk-and-other-monitored-jurisdictions/';
const blackTitle = 'High-Risk Jurisdictions subject to a Call for Action';
const greyTitle = 'Jurisdictions under Increased Monitoring';
const black = ["Democratic People's Republic of Korea", 'Iran', 'Myanmar'];
const grey = ['Angola', 'Bolivia', 'Bosnia and Herzegovina', 'Cameroon', 'Haiti', 'Iraq', 'Kenya',
  'Kuwait', 'Lao PDR', 'Lebanon', 'Nepal', 'Papua New Guinea', 'South Sudan', 'Syria', 'Venezuela',
  'Vietnam', 'Virgin Islands (UK)', 'Yemen', 'Algeria'];
const items = names => names.map(name => '<li>' + name + '</li>').join('');
const headings = names => names.map(name => '<p><span style="font-weight: 700;">' + name + '</span></p>').join('');

function publications(date = '26 February 2027', updated = '2027-03-01T12:00:00Z') {
  const period = date.slice(date.indexOf(' ') + 1);
  const slug = period.toLowerCase().replace(' ', '-');
  const link = (name, title) => `<a href="${statementBase}${name}-${slug}.html">${title} - ${date}</a>`;
  const call = link('call-for-action', blackTitle);
  const monitor = link('increased-monitoring', greyTitle);
  const summary = `<h2>${blackTitle} (i.e. "black list")</h2><ul><li>${call}</li></ul><ul>${items(black)}</ul>
    <h2>${greyTitle} (i.e. "grey list")</h2><ul><li>${monitor}</li></ul><ul>${items(grey)}</ul>`;
  const notice = {
    content_id: '3994501d-ff5d-4d22-925d-34f36dd33f41',
    base_path: treasuryPath,
    document_type: 'html_publication',
    title: 'Money Laundering Advisory Notice: ' + period,
    public_updated_at: updated,
    details: { body: `<h2 id="fatf-public-statement">FATF public statement</h2>
      <p>On ${date}, the FATF published the most recent update to its lists of jurisdictions.</p>
      <h4>${greyTitle}</h4><ul>${items([...grey].reverse())}</ul>
      <h4>${blackTitle}</h4><ul>${items(black)}</ul>
      <p>The following are also subject to financial sanctions measures</p><ul><li>Haiti</li></ul>` },
  };
  const republication = `<h2>FATF Public Statements - ${greyTitle} - ${date}</h2>
    ${headings([greyTitle, ...grey])}
    ${headings(['Jurisdictions No Longer subject to Increased Monitoring By The FATF'])}
    <p>${monitor}</p>
    <h2>FATF public statements on High-Risk Jurisdictions - ${date}</h2>
    <h2>Jurisdictions subject to a FATF call on its members and other jurisdictions to apply countermeasures</h2>
    ${headings(black.slice(0, 2))}
    <h2>Jurisdiction subject to a FATF call on its members and other jurisdictions to apply enhanced due diligence measures proportionate to the risks arising from the jurisdiction</h2>
    ${headings(black.slice(2))}
    <p>${call}</p>
    <h2>FATF Public Statements - Jurisdictions under Increased Monitoring - 30 October 2026</h2>`;
  return { [index]: summary.replaceAll('https://www.fatf-gafi.org/content/fatf-gafi', ''),
    [treasury]: JSON.stringify(notice), [fiu]: republication };
}

function serve(documents, headers = {}) {
  axios.get.mockImplementation(async url => {
    if (!documents[url]) throw new Error('Source unavailable');
    return { status: 200, data: documents[url], headers: {
      date: new Date(Date.now()).toUTCString(),
      'content-type': url === treasury ? 'application/json' : 'text/html',
      ...headers[url],
    } };
  });
}

test('a later verified issue adds a jurisdiction only to the weekly handoff and records all three authorities', async () => {
  serve(publications());
  const rows = await collectWeeklyIssue();
  expect(rows).toHaveLength(22);
  expect(rows.find(row => row.iso2 === 'DZ')).toMatchObject({ listType: 'greylist', riskTier: 'HIGH' });
  expect(rows.every(row => row.onlineVerified && row.verification === rows[0].verification)).toBe(true);
  expect(rows[0].verification).toEqual({
    asOf: '2027-02-26', checkedAt: '2027-03-08T03:17:00.000Z', validUntil: '2027-06-21T00:00:00.000Z',
    source: 'fatf-index+hm-treasury+anguilla-fiu',
    documents: [index, treasury, fiu].map(url => ({ url, date: 'Mon, 08 Mar 2027 03:17:00 GMT',
      sha256: expect.stringMatching(/^[0-9a-f]{64}$/) })),
    issue: {
      blacklist: ['IR', 'KP', 'MM'],
      greylist: 'AO BA BO CM DZ HT IQ KE KW LA LB NP PG SS SY VE VG VN YE'.split(' '),
      statements: { blacklist: statementBase + 'call-for-action-february-2027.html',
        greylist: statementBase + 'increased-monitoring-february-2027.html' },
    },
  });
});

const noLonger = headings(['Jurisdictions No Longer subject to Increased Monitoring By The FATF']);

test('a complete FIU monitoring statement can omit its empty removal section', async () => {
  const docs = publications();
  docs[fiu] = docs[fiu].replace(noLonger, '<p>The FATF continues to monitor progress.</p>');
  serve(docs);
  await expect(collectWeeklyIssue()).resolves.toHaveLength(22);
});

test.each([
  ['a named removal', noLonger + headings(['Monaco'])],
  ['an isolated extra country', '<p>Monaco</p>'],
  ['an unrecognised heading', '<h4>Further updates of 2027</h4>'],
  ['an unstructured note', '<div>Unverified additions</div>'],
  ['an unparsed label', '<p>Withdrawals 2027</p>'],
  ['a removal in prose', '<p>Monaco has been removed from the list.</p>'],
  ['a split removal phrase', '<p>A country is no lon<span>ger</span> listed.</p>'],
  ['a removal heading quoted in prose', '<p>For jurisdictions no longer subject to increased monitoring by the FATF.</p>'],
  ['a delisting', '<p>The FATF delisted another jurisdiction.</p>'],
])('rejects %s even without an explicit FIU removal table', async (_, section) => {
  const docs = publications();
  docs[fiu] = docs[fiu].replace(noLonger, section);
  serve(docs);
  await expect(collectWeeklyIssue()).rejects.toThrow();
});

test.each([
  ['invalid index section', index, ' (i.e. "grey list")', ' removed from monitoring'],
  ['index data attribute', index, '<a href=', '<a data-href='],
  ['two index destinations', index, '<a href=', '<a href="https://example.org" href='],
  ['stale index link', index, 'call-for-action-february', 'call-for-action-october'],
  ['index link with a query', index, '.html"', '.html?rev=old"'],
  ['another conflicting statement in the index', index, '<li>Algeria</li>',
    '<li>Algeria</li></ul><p><a href="/old">Jurisdictions under Increased Monitoring - 30 October 2026</a></p><ul>'],
  ['incomplete index', index, '<li>Algeria</li>', ''],
  ['incomplete FIU summary', fiu, headings(['Algeria']), ''],
  ['FIU data attribute', fiu, '<a href=', '<a data-href='],
  ['two FIU destinations', fiu, '<a href=', '<a href="https://example.org" href='],
  ['FIU stale link', fiu, 'increased-monitoring-february', 'increased-monitoring-october'],
  ['FIU conflicting link label', fiu, 'Action - 26 February 2027', 'Action - 30 October 2026'],
  ['FIU duplicate header', fiu, '<h2>', '<h2>Newer unknown edition</h2><h2>'],
  ['FIU new heading', fiu, 'Jurisdictions subject to a FATF call', 'Removed jurisdictions subject to a FATF call'],
  ['FIU inconsistent status', fiu, headings(['Iran']), headings(['Myanmar'])],
  ['unrelated notice', treasury, '3994501d', '00000000'],
  ['wrong notice title', treasury, 'Notice: February', 'Notice: January'],
  ['stale notice', treasury, '2027-03-01', '2027-02-25'],
  ['future notice', treasury, '2027-03-01', '2027-04-01'],
  ['a non-UTC publication time', treasury, '2027-03-01T12:00:00Z', '03/01/2027'],
  ['incomplete Treasury list', treasury, '<li>Algeria</li>', ''],
  ['mismatched notice section', treasury, 'Increased Monitoring', 'Countermeasures'],
  ['unexpected notice heading', treasury, '<p>The following', '<h4>Other additions</h4><p>The following'],
])('rejects %s', async (_, source, before, after) => {
  const docs = publications();
  expect(docs[source]).toContain(before);
  docs[source] = docs[source].replace(before, after);
  serve(docs);
  await expect(collectWeeklyIssue()).rejects.toThrow();
});

test.each([
  ['25 June 2027', '2027-06-25', '2027-10-18'],
  ['22 October 2027', '2027-10-22', '2028-02-14'],
  ['18 February 2028', '2028-02-18', '2028-06-19'],
  ['23 June 2028', '2028-06-23', '2028-10-23'],
])('supports a real statement date in the %s window only until the next plenary', async (date, iso, end) => {
  const published = iso + 'T08:30:00Z';
  Date.now.mockReturnValue(Date.parse(published));
  serve(publications(date, published));
  const rows = await collectWeeklyIssue();
  expect(rows[0].verification).toMatchObject({ asOf: iso, validUntil: end + 'T00:00:00.000Z' });
  Date.now.mockReturnValue(Date.parse(end));
  await expect(collectWeeklyIssue()).rejects.toThrow();
});

test.each([
  ['30 October 2026', '2027-02-22T03:17:00Z'],
  ['21 February 2027', '2027-02-23T03:17:00Z'],
  ['27 February 2027', '2027-03-08T03:17:00Z'],
  ['26 February 2027', '2027-02-25T23:59:59Z'],
  ['26 February 2027', '2027-06-21T00:00:00Z'],
])('an old, future or out-of-window release dated %s cannot roll over at %s', async (date, checkedAt) => {
  Date.now.mockReturnValue(Date.parse(checkedAt));
  serve(publications(date, checkedAt));
  await expect(collectWeeklyIssue()).rejects.toThrow();
});

test.each([
  ['unassigned code', 'Algeria', 'ZZ'],
  ['unknown label', 'Algeria', 'Exampleland'],
  ['duplicate', 'Algeria', 'Yemen'],
  ['overlap', 'Algeria', 'Iran'],
  ['replacement of a reviewed classification', 'Cameroon', 'Monaco'],
])('unanimous documents cannot authorize %s', async (_, from, to) => {
  const docs = publications();
  for (const source of Object.keys(docs)) docs[source] = docs[source].replaceAll(from, to);
  serve(docs);
  await expect(collectWeeklyIssue()).rejects.toThrow();
});

test('a challenge on a later edition cannot fall back to republications', async () => {
  serve(publications());
  axios.get.mockRejectedValueOnce(Object.assign(new Error('Forbidden'), {
    response: { status: 403, headers: { 'cf-mitigated': 'challenge' } },
  }));
  await expect(collectWeeklyIssue()).rejects.toThrow('Forbidden');
  expect(axios.get).toHaveBeenCalledTimes(1);
});

test.each([index, treasury, fiu])('a missing or stale online source stops the release at %s', async source => {
  const docs = publications();
  serve(docs, { [source]: { age: '901' } });
  await expect(collectWeeklyIssue()).rejects.toThrow();
  serve(docs, { [source]: { date: 'Mon, 08 Mar 2027 03:01:59 GMT' } });
  await expect(collectWeeklyIssue()).rejects.toThrow();
  delete docs[source];
  await expect(collectWeeklyIssue()).rejects.toThrow();
});

test('the original publisher remains on the reviewed publication and expires without fetching a later issue', async () => {
  const { verifyFATFLists, fatfSnapshot } = require('../dist/src/fatf-lists');
  serve(publications());
  await expect(verifyFATFLists()).rejects.toThrow(/review window/);
  expect(axios.get).not.toHaveBeenCalled();
  await expect(collectWeeklyIssue()).resolves.toHaveLength(22);
  expect(fatfSnapshot()).toHaveLength(21);
  expect(fatfSnapshot().some(row => row.iso2 === 'DZ')).toBe(false);
});

const calendar = 'https://www.fatf-gafi.org/en/calendars/events.html';
// Reduced visible headings and labelled fields from the event calendar.
// The two 2028 headings actually show older years. Only fields carry dates.
function event(start, end, heading = 'FATF Plenary and Working Group meetings',
  meeting = 'FATF Plenary and Working Group Meetings', owner = 'FATF') {
  return `<h3>${heading}</h3><dl>
    <dt>Start date</dt><dd>${start} 00:00</dd><dt>End date</dt><dd>${end} 00:00</dd>
    <dt>Meeting</dt><dd>${meeting}</dd><dt>FATF/FSRB/Other</dt><dd>${owner}</dd></dl>`;
}
const first = event('2028-10-23', '2028-10-27', 'FATF Plenary and Working Group Meetings, Singapore');
const next = event('2029-02-19', '2029-02-23', 'FATF Plenary - Feb 2029',
  'FATF Plenary and Working Group meetings, Paris, France');
const page = events => '<h1>Event Calendar</h1>' + events + '<footer>Discover</footer>';
const future = events => ({ ...publications('27 October 2028', '2028-10-30T11:00:00Z'),
  [calendar]: page(events) });

test('after the pinned schedule, only a verified calendar can set a new boundary', async () => {
  Date.now.mockReturnValue(Date.parse('2028-11-06T03:17:00Z'));
  const prior = event('2028-02-14', '2028-02-18', 'FATF Plenary - Oct- 2025')
    + event('2028-06-19', '2028-06-23', 'FATF Plenary - Feb 2026');
  const other = event('2028-12-12', '2028-12-15', 'MONEYVAL Working Groups and Plenary meetings',
    'MONEYVAL 72th Working Groups and Plenary meetings, Strasbourg, France', 'MONEYVAL');
  serve(future(prior + first + other + next));
  const rows = await collectWeeklyIssue();
  const v = rows[0].verification;
  expect(v.asOf).toBe('2028-10-27');
  expect(v.validUntil).toBe('2029-02-19T00:00:00.000Z');
  expect(v.documents.map(doc => doc.url)).toEqual([index, treasury, fiu, calendar]);
  expect(v.documents[3]).toMatchObject({ date: 'Mon, 06 Nov 2028 03:17:00 GMT',
    sha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
});

test.each([
  ['2029-02-19', '2029-02-23', '23 February 2029', '2029-06-18', '2029-06-22'],
  ['2029-06-18', '2029-06-22', '22 June 2029', '2029-10-15', '2029-10-19'],
  ['2040-10-15', '2040-10-19', '19 October 2040', '2041-02-18', '2041-02-22'],
])('continues from %s only to the next verified date', async (start, end, date, cutoff, last) => {
  const issued = end + 'T12:00:00Z';
  Date.now.mockReturnValue(Date.parse(issued));
  serve({ ...publications(date, issued), [calendar]: page(event(start, end) + event(cutoff, last)) });
  const [row] = await collectWeeklyIssue();
  expect(row.verification).toMatchObject({ asOf: end, validUntil: cutoff + 'T00:00:00.000Z' });
  expect(row.verification.documents).toHaveLength(4);
  Date.now.mockReturnValue(Date.parse(cutoff));
  await expect(collectWeeklyIssue()).rejects.toThrow();
});

test.each([
  ['missing next plenary', first],
  ['missing current plenary', next + event('2029-06-18', '2029-06-22')],
  ['duplicate plenary', first + next + next],
  ['different dates for the same cycle', first + next + event('2029-02-26', '2029-03-02')],
  ['out-of-order dates', next + first],
  ['skipped February', first + event('2029-06-18', '2029-06-22')],
  ['non-plenary month', first + event('2029-01-29', '2029-02-02')],
  ['altered known October date', event('2028-10-16', '2028-10-20') + next],
  ['Tuesday start', first + event('2029-02-20', '2029-02-24')],
  ['wrong Friday', first + event('2029-02-19', '2029-02-22')],
  ['month overflow', first + event('2029-02-26', '2029-03-02')],
  ['unparseable day', first + event('2029-02-32', '2029-02-36')],
  ['a non-midnight start', first + next.replace('00:00', '03:00')],
  ['renamed field', first + next.replace('Start date', 'Proposed starting day')],
  ['duplicate field', first + next.replace('Start date', 'Start date Start date')],
  ['untrusted organiser', first + next.replace('>FATF<', '>MONEYVAL<')],
  ['different meeting', first + next.replace('FATF Plenary and Working Group meetings', 'Meeting of experts')],
  ['postponement', first + next.replace('Feb 2029', 'Feb 2029 (postponed)')],
  ['commented event', first + '<!--' + next + '-->'],
  ['hidden event', first + '<script>' + next + '</script>'],
  ['different meeting in a prior heading', first + next.replace('FATF Plenary - Feb 2029', 'MONEYVAL meeting')],
])('calendar verification stops on %s', async (_, events) => {
  Date.now.mockReturnValue(Date.parse('2028-11-06T03:17:00Z'));
  serve(future(events));
  await expect(collectWeeklyIssue()).rejects.toThrow();
});

test('the opening Monday of a new plenary cannot use the previous release even with the next date known', async () => {
  Date.now.mockReturnValue(Date.parse('2029-02-19T00:00:00Z'));
  serve(future(first + next + event('2029-06-18', '2029-06-22')));
  await expect(collectWeeklyIssue()).rejects.toThrow(/publication date/);
});

test('the calendar cannot continue on a stale response, a challenge, or a missing document', async () => {
  Date.now.mockReturnValue(Date.parse('2028-11-06T03:17:00Z'));
  const docs = future(first + next);
  serve(docs, { [calendar]: { age: '901' } });
  await expect(collectWeeklyIssue()).rejects.toThrow();
  serve(docs, { [calendar]: { 'cf-mitigated': 'challenge' } });
  await expect(collectWeeklyIssue()).rejects.toThrow();
  serve({ ...docs, [calendar]: '<h1>Waiting for verification</h1>' });
  await expect(collectWeeklyIssue()).rejects.toThrow();
  delete docs[calendar];
  serve(docs);
  await expect(collectWeeklyIssue()).rejects.toThrow();
});

test('the closing June 2028 edition never extends past the reviewed October start', async () => {
  const docs = { ...publications('23 June 2028', '2028-07-01T11:00:00Z'),
    [calendar]: page(first + next) };
  Date.now.mockReturnValue(Date.parse('2028-10-22T23:59:59Z'));
  serve(docs);
  const [old] = await collectWeeklyIssue();
  expect(old.verification.validUntil).toBe('2028-10-23T00:00:00.000Z');
  expect(old.verification.documents).toHaveLength(3);
  Date.now.mockReturnValue(Date.parse('2028-10-23T00:00:00Z'));
  await expect(collectWeeklyIssue()).rejects.toThrow();
});
