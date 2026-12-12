'use strict';
/**
 * Regression tests - unit 08 (data-publisher collectors), P1 finding:
 *   - P1-6: the OpenSanctions pagination must detect ANY repeated page and the
 *           abort must not be swallowed by collectAll.
 *
 * [Audit 2026-12-08] The old detector compared every page only with the
 * immediately previous one, so an upstream alternating between two distinct
 * pages (A/B/A/B) was never flagged and the loop ran into the 1000 page cap.
 */
process.env.RISK_REGISTRY_ADDRESS = '0x0000000000000000000000000000000000000001';
process.env.FATF_RISK_REGISTRY_ADDRESS = process.env.RISK_REGISTRY_ADDRESS;
process.env.PUBLISHER_PRIVATE_KEY = '0x' + '11'.repeat(32);

const axios = require('axios');
const { DataCollector } = require('../dist/src/collector');
const { JobScheduler } = require('../dist/src/scheduler');

const SOURCE_CONFIG = {
  id: 'opensanctions',
  name: 'OpenSanctions',
  type: 'opensanctions',
  endpoint: 'https://api.example.com/',
  enabled: true,
  timeout: 1000,
  retryCount: 0,
  rateLimit: 1,
};

// A full page (1000 entries) is required to make the pagination advance.
function page(prefix) {
  return Array.from({ length: 1000 }, function (_, i) { return { id: prefix + '-' + i }; });
}

describe('audit2026 P1-6: the OpenSanctions pagination must abort on any repeated page', () => {
  afterEach(() => jest.restoreAllMocks());

  it('aborts when the upstream alternates between two pages (A/B/A)', async () => {
    const get = jest.spyOn(axios, 'get')
      .mockResolvedValueOnce({ data: { results: page('a') } })
      .mockResolvedValueOnce({ data: { results: page('b') } })
      .mockResolvedValueOnce({ data: { results: page('a') } });

    const collector = new DataCollector([]);
    await expect(collector.fetchOpenSanctions(SOURCE_CONFIG)).rejects.toThrow('duplicate page');
    // The old detector only compared with the previous page, so A/B/A was
    // never flagged and the loop ran into the 1000 page safety bound.
    expect(get).toHaveBeenCalledTimes(3);
  });

  it('aborts when a page repeats after several distinct pages', async () => {
    const get = jest.spyOn(axios, 'get')
      .mockResolvedValueOnce({ data: { results: page('a') } })
      .mockResolvedValueOnce({ data: { results: page('b') } })
      .mockResolvedValueOnce({ data: { results: page('c') } })
      .mockResolvedValueOnce({ data: { results: page('a') } });

    const collector = new DataCollector([]);
    await expect(collector.fetchOpenSanctions(SOURCE_CONFIG)).rejects.toThrow('duplicate page');
    expect(get).toHaveBeenCalledTimes(4);
  });

  it('exposes the per-source failure instead of degrading to partial data', async () => {
    jest.spyOn(axios, 'get').mockRejectedValue(new Error('upstream unavailable'));
    const collector = new DataCollector([Object.assign({}, SOURCE_CONFIG, { retryCount: 1 })]);
    const results = await collector.collectAll();

    expect(results).toEqual([]);
    const errors = collector.getCollectionErrors();
    expect(Object.keys(errors)).toContain('opensanctions');
    expect(errors['opensanctions']).toMatch(/Failed to collect/);
  });

  it('fails the sync job when a source failed, instead of publishing partial data', async () => {
    const collector = {
      collectAll: jest.fn(async () => [{ address: '0x1111111111111111111111111111111111111111' }]),
      getCollectionErrors: jest.fn(() => ({
        opensanctions: 'Failed to collect from OpenSanctions: duplicate page',
      })),
    };
    const processor = { process: jest.fn(() => []) };
    const publisher = {
      publish: jest.fn(async () => []),
      estimateGasCost: jest.fn(async () => ({ eth: '0' })),
    };
    const scheduler = new JobScheduler(collector, processor, publisher);

    const job = await scheduler.runFullSync();
    expect(job.status).toBe('failed');
    expect(job.errors.join(' ')).toMatch(/duplicate page/);
    expect(publisher.publish).not.toHaveBeenCalled();
  });
});
