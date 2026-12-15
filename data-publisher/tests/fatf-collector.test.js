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
const black = ['KP', 'IR', 'MM'];
const grey = 'AO BO BA CM HT IQ KE KW LA LB NP PG SS SY VE VN VG YE'.split(' ');
beforeEach(() => jest.clearAllMocks());

test('one HTTP 403 yields the dated 3 + 18 snapshot, never an online verification', async () => {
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
  axios.get.mockResolvedValue({ data: summary });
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
  axios.get.mockResolvedValueOnce({ data: summary }).mockRejectedValueOnce(new Error('HTTP 403'));
  for (const onlineVerified of [true, false]) {
    const countries = await collector.collectOnline();
    const matched = new AddressEnricher().enrich(entries, countries);
    expect([...matched.values()][0]).toMatchObject({ iso2: 'BG', fatfLevel: 'none', onlineVerified });
  }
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
  axios.get.mockResolvedValue({ data: html });
  const collector = new FATFCollector({ useFallback: false });
  await expect(collector.collectOnline()).rejects.toThrow(/verification failed/);
  await expect(new FATFCollector().collectOnline()).resolves.toHaveLength(21);
  expect(logger.info).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
    source: 'local-snapshot', onlineVerified: false, asOf: '2026-10-30',
  }));
});
