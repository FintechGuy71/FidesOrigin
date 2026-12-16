// Offline regression. Never request a challenge page in the test suite.
process.env.PUBLISHER_FATF_ONLY = 'true';
process.env.FATF_READ_ONLY = 'true';
process.env.DRY_RUN = 'true';
process.env.FATF_DRY_RUN = 'true';
process.env.RISK_REGISTRY_ADDRESS = '0x953f985f38f94d6159c0600d1f15D543895cE896';
process.env.FATF_RISK_REGISTRY_ADDRESS = process.env.RISK_REGISTRY_ADDRESS;
jest.mock('../dist/src/logger', () => ({ info: jest.fn(), warn: jest.fn() }));
jest.mock('axios', () => ({ get: jest.fn() }));
const axios = require('axios');
const logger = require('../dist/src/logger');
const { FATFCollector } = require('../dist/src/fatf-collector');
const { AddressEnricher } = require('../dist/src/address-enricher');
const { config } = require('../dist/src/config');

// FATF's consolidated country index links the two 30 October 2026 statements.
const index = 'https://www.fatf-gafi.org/en/countries/black-and-grey-lists.html';
const treasury = 'https://www.gov.uk/api/content/government/publications/money-laundering-advisory-notice-high-risk-third-countries--2/money-laundering-advisory-notice-high-risk-third-countries--2';
const fiu = 'https://www.fiu.gov.ai/notices/fatf-and-fsrbs-updates';
const black = ['KP', 'IR', 'MM'];
const grey = 'AO BO BA CM HT IQ KE KW LA LB NP PG SS SY VE VN VG YE'.split(' ');
const now = Date.parse('2026-12-16T05:15:12Z');
const response = (data, type = 'text/html') => ({
  status: 200, data, headers: { date: new Date(now).toUTCString(), 'content-type': type + '; charset=utf-8' },
});
beforeEach(() => {
  jest.resetAllMocks();
  jest.spyOn(Date, 'now').mockReturnValue(now);
});
afterEach(() => jest.restoreAllMocks());

test('an unconfirmed HTTP error yields the dated 3 + 18 snapshot, never an online verification', async () => {
  axios.get.mockRejectedValue(new Error('HTTP 403'));
  const rows = await new FATFCollector().collectOnline();
  expect(rows.filter(r => r.listType === 'blacklist').map(r => r.iso2)).toEqual(black);
  expect(rows.filter(r => r.listType === 'greylist').map(r => r.iso2)).toEqual(grey);
  expect(axios.get).toHaveBeenCalledTimes(1);
  expect(axios.get).toHaveBeenCalledWith(index, expect.objectContaining({ timeout: 15000 }));
  expect(config.fatf.blacklistUrl).toBe(index);
  expect(config.fatf.greylistUrl).toBe(index);
  expect(logger.info).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
    source: 'local-snapshot', onlineVerified: false, asOf: '2026-10-30',
  }));
});

test('strict mode stops on an unavailable page', async () => {
  axios.get.mockRejectedValue(new Error('HTTP 403'));
  await expect(new FATFCollector({ useFallback: false }).collectOnline()).rejects.toThrow(/403/);
});

test('the configured strict policy also applies to a standalone collector', async () => {
  const previous = config.fatf.useFallback;
  try {
    config.fatf.useFallback = false;
    axios.get.mockRejectedValue(new Error('HTTP 403'));
    await expect(new FATFCollector().collectOnline()).rejects.toThrow(/403/);
  } finally {
    config.fatf.useFallback = previous;
  }
});

const links = names => names.map(name =>
  `<li><a href="/en/countries/detail/${name}.html">${name}</a></li>`
).join('');
const summary = `
  <nav>${links(['China', 'Bulgaria'])}</nav>
  <h2>High-Risk Jurisdictions subject to a Call for Action (i.e. "black list")</h2>
  <p>Myanmar is mentioned in prose too.</p>
  <ul><li><a href="/announcements/1">High-Risk Jurisdictions subject to a Call for Action - 30 October 2026</a></li></ul>
  <ul>${links(['Democratic People&#39;s Republic of Korea', 'Iran', 'Myanmar'])}</ul>
  <h2>Jurisdictions under Increased Monitoring (i.e. "grey list")</h2>
  <ul><li><a href="/announcements/2">Jurisdictions under Increased Monitoring – 30 October 2026</a></li></ul>
  <ul>${links([
    'Angola', 'Bolivia', 'Bosnia and Herzegovina', 'Cameroon', 'Haiti', 'Iraq', 'Kenya', 'Kuwait',
    "Lao People's Democratic Republic", 'Lebanon', 'Nepal', 'Papua New Guinea', 'South Sudan',
    'Syria', 'Venezuela', 'Vietnam', 'Virgin Islands (UK)', 'Yemen',
  ])}</ul>
  <footer>${links(['Iran'])}</footer>`;

test('matches the dated official sections independently, excluding navigation and footer links', async () => {
  axios.get.mockResolvedValue(response(summary));
  const collector = new FATFCollector({ useFallback: false });
  await expect(collector.collectOnline()).resolves.toHaveLength(21);
  expect(logger.info).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
    source: 'verified-snapshot', onlineVerified: true, asOf: '2026-10-30',
  }));
});

test('enrichment carries the verification result even for a country outside the FATF lists', async () => {
  const entries = [{
    countries: ['BG'], dataSource: 'OpenSanctions-OFAC-SDN',
    cryptoAddresses: [{ address: '0x' + '11'.repeat(20) }],
  }];
  const collector = new FATFCollector();
  axios.get.mockResolvedValueOnce(response(summary)).mockRejectedValueOnce(new Error('HTTP 403'));
  for (const onlineVerified of [true, false]) {
    const countries = await collector.collectOnline();
    const matched = new AddressEnricher().enrich(entries, countries);
    expect([...matched.values()][0]).toMatchObject({ iso2: 'BG', fatfLevel: 'none', onlineVerified });
  }
});

test.each([
  [['NL','GB'], 'none', 'MEDIUM'],
  [['EE','RU'], 'none', 'MEDIUM'],
  [['IR','AE'], 'blacklist', 'CRITICAL'],
  [['KP','LA'], 'blacklist', 'CRITICAL'],
  [['KE','IQ'], 'greylist', 'HIGH'],
])('multiple countries %j keep the strongest risk signal without assigning a country', (countries, level, tier) => {
  const row = list => ({ countries: list, dataSource: 'OpenSanctions-OFAC-SDN',
    cryptoAddresses: [{ address: '0x' + 'ab'.repeat(20) }] });
  const lists = new FATFCollector().collect();
  for (const order of [countries, [...countries].reverse()]) {
    for (const entries of [[row(order)], order.map(c => row([c]))]) {
      const [entry] = new AddressEnricher().enrich(entries, lists).values();
      expect(entry).toMatchObject({ iso2: undefined, fatfLevel: level, boostedTier: tier });
    }
  }
});

test('an unresolved holder stays unresolved even if a separate record supplies a country', () => {
  const alias = { countries: ['IR'], dataSource: 'OpenSanctions-OFAC-SDN',
    cryptoAddresses: [{ address: '0x' + 'ab'.repeat(20) }] };
  for (const second of [{ ...alias, unresolvedHolder: true }, { ...alias, countries: [] }]) {
    for (const rows of [[alias, second], [second, alias]]) {
      const [entry] = new AddressEnricher().enrich(rows, new FATFCollector().collect()).values();
      expect(entry).toMatchObject({ iso2: undefined, fatfLevel: 'blacklist', boostedTier: 'CRITICAL' });
    }
  }
});

test('duplicate country aliases do not introduce an ambiguity', () => {
  const [entry] = new AddressEnricher().enrich([{
    countries: ['IR', 'ir', 'Iran'], dataSource: 'OpenSanctions-OFAC-SDN',
    cryptoAddresses: [{ address: '0x' + 'ab'.repeat(20) }],
  }], new FATFCollector().collect()).values();
  expect(entry).toMatchObject({ iso2: 'IR', fatfLevel: 'blacklist' });
});

test('country selection drops unknown and reserved codes without hiding a valid unlisted country', () => {
  const entries = [['zz', 'XX'], ['ZZ', 'US'], ['EU', 'IR']].map((countries, i) => ({
    countries, dataSource: 'OpenSanctions-OFAC-SDN', cryptoAddresses: [{ address: '0x' + String(i + 1).repeat(40) }],
  }));
  const matched = new AddressEnricher().enrich(entries, new FATFCollector().collect());
  expect([...matched.values()].map(entry => entry.iso2)).toEqual([undefined, 'US', 'IR']);
});

test.each([
  ['outdated publication', summary.replace('30 October 2026', '19 June 2026')],
  ['newer publication', summary.replaceAll('30 October 2026', '20 February 2027')],
  ['unknown country', summary.replace(links(['Yemen']), links(['Yemen', 'Unknown']))],
  ['prose mention only', summary.replace(links(['Myanmar']), '')],
  ['challenge page', '<title>Access denied</title>'],
])('does not mark a %s as online verification', async (_, html) => {
  axios.get.mockResolvedValue(response(html));
  const collector = new FATFCollector({ useFallback: false });
  await expect(collector.collectOnline()).rejects.toThrow(/verification failed/);
  await expect(new FATFCollector().collectOnline()).resolves.toHaveLength(21);
  expect(logger.info).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
    source: 'local-snapshot', onlineVerified: false, asOf: '2026-10-30',
  }));
});

// Reduced wire formats of the two independent government publications.
const treasuryBody = {
  content_id: '3994501d-ff5d-4d22-925d-34f36dd33f41',
  base_path: new URL(treasury).pathname.slice('/api/content'.length),
  title: 'Money Laundering Advisory Notice: October 2026',
  document_type: 'html_publication',
  public_updated_at: '2026-11-11T12:29:00Z',
  details: { body: `
    <h2 id="fatf-public-statement">FATF public statement</h2>
    <p>On 30 October 2026, the FATF published the most recent update to its lists of jurisdictions.</p>
    <h4 id="jurisdictions-under-increased-monitoring">Jurisdictions under Increased Monitoring</h4>
    <ul><li>Angola</li><li>Bolivia</li><li>Bosnia and Herzegovina</li><li>British Virgin Islands</li>
    <li>Cameroon</li><li>Haiti</li><li>Iraq</li><li>Kenya</li><li>Kuwait</li><li>Lao PDR</li>
    <li>Lebanon</li><li>Nepal</li><li>Papua New Guinea</li><li>South Sudan</li><li>Syria</li>
    <li>Venezuela</li><li>Vietnam</li><li>Yemen</li></ul>
    <h4 id="high-risk-jurisdictions-subject-to-a-call-for-action">High-Risk Jurisdictions subject to a Call for Action</h4>
    <ul><li>Democratic People’s Republic of Korea</li><li>Iran</li><li>Myanmar</li></ul>
    <p>The following are also subject to financial sanctions measures</p>
    <ul><li>Haiti</li><li>Iran</li></ul>
    <h2 id="background-information">Background Information</h2>` },
};
const fiuLabel = name => `<p><span style="font-weight: 700;">${name}</span></p>`;
const statements = 'https://www.fatf-gafi.org/content/fatf-gafi/en/publications/High-risk-and-other-monitored-jurisdictions';
const fiuBody = `<h2><span>FATF Public Statements - J</span><span>urisdictions under Increased Monitoring </span>-  30 October 2026</h2>
  ${fiuLabel('Jurisdictions under Increased Monitoring')}
  <p>Historical mentions of Bulgaria and Monaco in prose.</p>
  ${['ANGOLA', 'BOLIVIA', 'BOSNIA AND HERZEGOVINA', 'CAMEROON', 'HAITI', 'IRAQ', 'KENYA', 'KUWAIT',
    'LAO PDR', 'LEBANON', 'NEPAL', 'PAPUA NEW GUINEA', 'SOUTH SUDAN', 'SYRIA', 'VENEZUELA',
    'VIETNAM', 'VIRGIN ISLANDS (UK)', 'YEMEN'].map(fiuLabel).join('')}
  ${fiuLabel('Jurisdictions No Longer subject to Increased Monitoring By The FATF')}
  ${['BULGARIA', 'CÔTE D&#39;IVOIRE', 'DEMOCRATIC REPUBLIC OF CONGO', 'MONACO'].map(fiuLabel).join('')}
  <p><a href="${statements}/increased-monitoring-october-2026.html">Jurisdictions under Increased Monitoring – 30 October 2026</a></p>
  <h2>FATF public statements on High-Risk Jurisdictions - 30 October 2026</h2>
  <h2>Jurisdictions subject to a FATF call on its members and other jurisdictions to apply countermeasures</h2>
  <h3>DEMOCRATIC PEOPLE&#39;S REPUBLIC OF KOREA (DPRK)</h3>${fiuLabel('IRAN')}
  <h2>Jurisdiction subject to a FATF call on its members and other jurisdictions to apply enhanced due diligence measures proportionate to the risks arising from the jurisdiction</h2>
  ${fiuLabel('MYANMAR')}
  <p><a href="${statements}/call-for-action-october-2026.html">High-Risk Jurisdictions subject to a Call for Action - 30 October 2026</a></p>
  <h2>FATF Public Statements - Jurisdictions under Increased Monitoring - 19 June 2026</h2>
  ${fiuLabel('MONACO')}`;
const challenge = Object.assign(new Error('Request failed with status code 403'), {
  response: { status: 403, headers: { 'cf-mitigated': 'challenge' } },
});
function publicAuthorities(uk = response(JSON.stringify(treasuryBody), 'application/json'), ai = response(fiuBody)) {
  axios.get.mockImplementation(async url => {
    if (url === index) throw challenge;
    if (url === treasury) return uk;
    if (url === fiu) return ai;
    throw new Error('Unrecognized source');
  });
}

test('dual-source verification cannot authorize the legacy publisher', async () => {
  publicAuthorities();
  const previous = config.fatf.readOnly;
  try {
    config.fatf.readOnly = false;
    await expect(new FATFCollector({ useFallback: false }).collectOnline()).rejects.toThrow(/read.only/i);
    const rows = await new FATFCollector({ useFallback: true }).collectOnline();
    expect(rows.every(row => row.onlineVerified === false)).toBe(true);
  } finally {
    config.fatf.readOnly = previous;
  }
});

test('official 403 requires both dated public authorities to independently confirm the complete lists', async () => {
  publicAuthorities();
  const rows = await new FATFCollector({ useFallback: false }).collectOnline();
  expect(rows.map(r => r.iso2)).toEqual([...black, ...grey]);
  expect(rows.every(r => r.onlineVerified && r.verification === rows[0].verification)).toBe(true);
  expect(rows[0].verification).toMatchObject({
    source: 'hm-treasury+anguilla-fiu', asOf: '2026-10-30', checkedAt: new Date(now).toISOString(),
    validUntil: '2027-02-22T00:00:00.000Z',
    documents: [treasury, fiu].map(url => ({ url, sha256: expect.stringMatching(/^[a-f0-9]{64}$/) })),
  });
});

test.each(['2026-10-29T23:59:59Z', '2027-02-22T00:00:00Z'])(
  'the dated edition cannot be verified outside its review window at %s', async instant => {
    Date.now.mockReturnValue(Date.parse(instant));
    axios.get.mockResolvedValue(response(summary));
    await expect(new FATFCollector({ useFallback: false }).collectOnline()).rejects.toThrow(/review window/);
    const rows = await new FATFCollector().collectOnline();
    expect(rows.every(row => !row.onlineVerified && !row.verification)).toBe(true);
    expect(axios.get).not.toHaveBeenCalled();
  },
);

test.each([
  ['stale server date', { date: 'Wed, 16 Dec 2026 04:45:12 GMT' }],
  ['future server date', { date: 'Wed, 16 Dec 2026 05:28:12 GMT' }],
  ['missing server date', { date: undefined }],
  ['stale cache', { age: '3600' }],
  ['invalid cache age', { age: 'unknown' }],
  ['wrong content type', { 'content-type': 'application/octet-stream' }],
])('rejects a %s even if the country list matches', async (_, headers) => {
  const ai = response(fiuBody);
  Object.assign(ai.headers, headers);
  publicAuthorities(undefined, ai);
  const rows = await new FATFCollector().collectOnline();
  expect(rows.some(row => row.onlineVerified)).toBe(false);
  await expect(new FATFCollector({ useFallback: false }).collectOnline()).rejects.toThrow(/verification failed/);
});

test('a partial response never attests to a complete list', async () => {
  axios.get.mockResolvedValue({ ...response(summary), status: 206 });
  expect((await new FATFCollector().collectOnline()).some(row => row.onlineVerified)).toBe(false);
});

test.each([
  ['custom host', 'https://example.com/lists'],
  ['HTTP downgrade', index.replace('https:', 'http:')],
  ['alternate query', index + '?date=2026-10-30'],
])('an unapproved source (%s) cannot verify or trigger any fetch', async (_, url) => {
  axios.get.mockResolvedValue(response(summary));
  const options = { blacklistUrl: url, greylistUrl: url };
  expect((await new FATFCollector(options).collectOnline()).some(row => row.onlineVerified)).toBe(false);
  await expect(new FATFCollector({ ...options, useFallback: false }).collectOnline()).rejects.toThrow(/source/);
  expect(axios.get).not.toHaveBeenCalled();
});

test('a current index and an old or conflicting index cannot be mixed', async () => {
  axios.get.mockResolvedValue(response(summary + summary.replaceAll('30 October 2026', '20 February 2027')));
  const rows = await new FATFCollector().collectOnline();
  expect(rows.some(row => row.onlineVerified)).toBe(false);
  expect(axios.get).toHaveBeenCalledTimes(1);
});

test('a conflict returned by FATF takes priority over either government source', async () => {
  publicAuthorities();
  axios.get.mockResolvedValueOnce(response(summary.replace(links(['Yemen']), links(['Bulgaria']))));
  await expect(new FATFCollector({ useFallback: false }).collectOnline()).rejects.toThrow(/differ/);
  expect(axios.get).toHaveBeenCalledTimes(1);
});

test.each([
  ['different notice', { ...treasuryBody, content_id: 'unknown' }],
  ['newer notice', { ...treasuryBody, title: 'Money Laundering Advisory Notice: February 2027' }],
  ['future update', { ...treasuryBody, public_updated_at: '2027-02-26T12:00:00Z' }],
  ['old update', { ...treasuryBody, public_updated_at: '2026-06-19T12:00:00Z' }],
  ['missing statement', { ...treasuryBody, details: {} }],
  ...[
    ['first list missing a member', '<li>Haiti</li>', ''],
    ['extra labelled jurisdiction', '<li>Yemen</li>', '<li>Yemen</li><li class="new">Algeria</li>'],
    ['conflicting blacklist', '<li>Myanmar</li>', '<li>Bulgaria</li>'],
    ['duplicate jurisdiction', '<li>Iran</li>', '<li>Iran</li><li>Iran</li>'],
    ['different statement date', '30 October 2026', '19 June 2026'],
    ['duplicate statement section', 'Background Information', 'Background Information</h2><h2 id="fatf-public-statement">'],
  ].map(([label, from, to]) => [label, {
    ...treasuryBody, details: { body: treasuryBody.details.body.replace(from, to) },
  }]),
])('the FIU alone cannot verify an HM Treasury %s', async (_, body) => {
  publicAuthorities(response(JSON.stringify(body), 'application/json'));
  expect((await new FATFCollector().collectOnline()).some(row => row.onlineVerified)).toBe(false);
  await expect(new FATFCollector({ useFallback: false }).collectOnline()).rejects.toThrow(/verification failed/);
});

test.each([
  ['old monitoring date', '30 October 2026', '19 June 2026'],
  ['newer leading issue', '<h2>', '<h2>FATF public statements - February 2027</h2><h2>'],
  ['old call date', 'High-Risk Jurisdictions - 30 October 2026', 'High-Risk Jurisdictions - 19 June 2026'],
  ['stale statement URL', 'call-for-action-october-2026', 'call-for-action-june-2026'],
  ['conflicting link text', 'for Action - 30 October 2026', 'for Action - 19 June 2026'],
  ['changed country', fiuLabel('IRAN'), fiuLabel('MONACO')],
  ['misclassified action', fiuLabel('MYANMAR'), fiuLabel('IRAN') + fiuLabel('MYANMAR')],
  ['prose mention only', fiuLabel('KENYA'), '<p>Kenya is mentioned in a note.</p>'],
  ['extra country', fiuLabel('IRAQ'), fiuLabel('IRAQ') + fiuLabel('UNKNOWN')],
  ['extra unstyled heading', fiuLabel('IRAQ'), fiuLabel('IRAQ') + '<p>Algeria</p>'],
  ['contradictory removal', fiuLabel('BULGARIA'), fiuLabel('BULGARIA') + fiuLabel('VIETNAM')],
  ['missing removal boundary', 'Jurisdictions No Longer', 'Jurisdictions'],
  ['commented entry', fiuLabel('KUWAIT'), '<!--' + fiuLabel('KUWAIT') + '-->'],
])('HM Treasury alone cannot verify the FIU statement with %s', async (_, before, after) => {
  const changed = fiuBody.replace(before, after);
  expect(changed).not.toEqual(fiuBody);
  publicAuthorities(undefined, response(changed));
  expect((await new FATFCollector().collectOnline()).some(row => row.onlineVerified)).toBe(false);
  await expect(new FATFCollector({ useFallback: false }).collectOnline()).rejects.toThrow(/verification failed/);
});
