'use strict';
/**
 * Regression tests - 2026-12-12.
 *
 * 1. The FTM export is ~49 MB, but safeAxiosGetRaw defaults maxContentLength to
 *    MAX_RESPONSE_BYTES (32 MiB). Without an explicit override axios aborts the
 *    stream ("maxContentLength size of 33554432 exceeded").
 * 2. The us_ofac_sdn FTM export carries no properties.cryptoAddress at all —
 *    crypto addresses are separate CryptoWallet entities
 *    (properties.publicKey + currency + holder). Without that branch the FATF
 *    pipeline collects 0 entries and is skipped on every run.
 */
process.env.RISK_REGISTRY_ADDRESS = '0x0000000000000000000000000000000000000001';
process.env.FATF_RISK_REGISTRY_ADDRESS = process.env.RISK_REGISTRY_ADDRESS;
process.env.PUBLISHER_PRIVATE_KEY = '0x' + '11'.repeat(32);

const axios = require('axios');
const { Readable } = require('stream');
const { OpenSanctionsCollector } = require('../dist/src/opensanctions-collector');

const MAX_FTM_BYTES = 256 * 1024 * 1024;
const EVM = '0x' + 'ab'.repeat(20);

describe('2026-12-12: OpenSanctions FTM collection', () => {
  afterEach(() => jest.restoreAllMocks());

  it('passes maxContentLength = MAX_FTM_BYTES to the FTM request', async () => {
    let captured = null;
    jest.spyOn(axios, 'get').mockImplementation(async (url, cfg) => {
      captured = cfg;
      return { data: Readable.from([Buffer.from('[]\n')]) };
    });

    const collector = new OpenSanctionsCollector();
    const entries = await collector.collectCryptoAddresses();

    expect(entries).toEqual([]);
    expect(captured).toBeTruthy();
    expect(captured.maxContentLength).toBe(MAX_FTM_BYTES);
    expect(captured.responseType).toBe('stream');
  });

  it('collects CryptoWallet entities and resolves name/countries from the holder', async () => {
    const lines = [
      JSON.stringify({ id: 'NK-1', caption: 'Holder One', schema: 'Person', properties: { country: ['ir'], programId: ['US-NARCO'] } }),
      JSON.stringify({ id: 'ofac-w1', caption: EVM, schema: 'CryptoWallet', properties: { currency: ['USDT'], publicKey: [EVM], holder: ['NK-1'] } }),
      JSON.stringify({ id: 'ofac-w2', caption: 'bc1qnotevm', schema: 'CryptoWallet', properties: { currency: ['XBT'], publicKey: ['bc1qnotevm'], holder: ['NK-1'] } }),
      JSON.stringify({ id: 'ofac-w3', caption: EVM.replace(/ab/g, 'cd'), schema: 'CryptoWallet', properties: { currency: ['ETH'], publicKey: [EVM.replace(/ab/g, 'cd')], holder: ['NK-missing'] } }),
    ].join('\n');

    jest.spyOn(axios, 'get').mockImplementation(async () => ({ data: Readable.from([Buffer.from(lines + '\n')]) }));

    const collector = new OpenSanctionsCollector();
    const entries = await collector.collectCryptoAddresses();

    // Non-EVM wallets are dropped by normalizeAddress (documented module invariant).
    expect(entries).toHaveLength(2);
    const withHolder = entries.find(e => e.id === 'ofac-w1');
    expect(withHolder.name).toBe('Holder One');
    expect(withHolder.cryptoAddresses[0].address).toBe(EVM);
    expect(withHolder.countries.join(',').toLowerCase()).toContain('ir');
    const orphan = entries.find(e => e.id === 'ofac-w3');
    expect(orphan.name).toBe('Unknown');
    expect(orphan.countries).toEqual([]);
  });
});
