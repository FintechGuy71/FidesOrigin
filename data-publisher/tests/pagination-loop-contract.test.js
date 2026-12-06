process.env.RISK_REGISTRY_ADDRESS = '0x0000000000000000000000000000000000000001';
process.env.FATF_RISK_REGISTRY_ADDRESS = process.env.RISK_REGISTRY_ADDRESS;
process.env.PUBLISHER_PRIVATE_KEY = '0x' + '11'.repeat(32);

const axios = require('axios');
const { DataCollector } = require('../dist/src/collector');

describe('OpenSanctions pagination loop', () => {
  afterEach(() => jest.restoreAllMocks());

  const config = {
    id: 'open-sanctions',
    name: 'OpenSanctions',
    type: 'opensanctions',
    endpoint: 'https://api.example.com/',
    enabled: true,
    timeout: 1000,
    retryCount: 0,
    rateLimit: 1,
  };

  it('terminates on a repeated full page instead of looping forever', async () => {
    const results = Array.from({ length: 1000 }, () => ({ id: 'same-page' }));
    const get = jest.spyOn(axios, 'get').mockResolvedValue({ data: { results } });
    const collector = new DataCollector([]);
    await expect(collector.fetchOpenSanctions(config)).rejects.toThrow('duplicate page');
    expect(get).toHaveBeenCalledTimes(2);
  });

  it('rejects malformed page payloads before iterating', async () => {
    jest.spyOn(axios, 'get').mockResolvedValue({ data: { results: { invalid: true } } });
    const collector = new DataCollector([]);
    await expect(collector.fetchOpenSanctions(config)).rejects.toThrow('Invalid OpenSanctions page payload');
  });
});
