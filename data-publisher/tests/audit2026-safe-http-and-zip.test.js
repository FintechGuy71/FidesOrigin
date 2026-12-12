'use strict';
/**
 * Regression tests - unit 08 (data-publisher collectors).
 *
 * Covers the security-critical modules that previously had ZERO test coverage:
 *   - src/safe-http.ts        (SSRF guard + per-redirect-hop revalidation)
 *   - src/ofac-fetcher.ts     (extractZipXmlEntry - ZIP entry selection + bomb cap)
 *   - src/collectors-extended.ts (resolveImportPath - local file confinement)
 *   - src/opensanctions-collector.ts (guessCurrency reachability)
 *   - src/riskTier.ts         (tier <-> score single source of truth)
 *
 * [Audit 2026-12-07 #08 P2/P3] Every expectation below was produced by a
 * runtime probe against the compiled sources, not by reading the code.
 */
process.env.RISK_REGISTRY_ADDRESS = '0x0000000000000000000000000000000000000001';
process.env.FATF_RISK_REGISTRY_ADDRESS = process.env.RISK_REGISTRY_ADDRESS;
process.env.PUBLISHER_PRIVATE_KEY = '0x' + '11'.repeat(32);

const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

const { assertSafeUrl, isPrivateHostname, redirectGuard } = require('../dist/src/safe-http');
const { extractZipXmlEntry } = require('../dist/src/ofac-fetcher');
const { resolveImportPath } = require('../dist/src/collectors-extended');
const { guessCurrency } = require('../dist/src/opensanctions-collector');
const { scoreToTier, tierToScoreFloor, nameToTier } = require('../dist/src/riskTier');

// ─── minimal ZIP writer (stored + deflated members) ────────────────────────
function buildZip(entries) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, 'utf8');
    const raw = Buffer.from(e.content, 'utf8');
    const stored = e.method === 0;
    const data = stored ? raw : zlib.deflateRawSync(raw);
    const declared = e.declaredUncompressed === undefined ? raw.length : e.declaredUncompressed;
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0, 6);
    lh.writeUInt16LE(stored ? 0 : 8, 8);
    lh.writeUInt32LE(0, 14);
    lh.writeUInt32LE(data.length, 18);
    lh.writeUInt32LE(declared, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    locals.push(Buffer.concat([lh, nameBuf, data]));
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0, 8);
    cd.writeUInt16LE(stored ? 0 : 8, 10);
    cd.writeUInt32LE(0, 16);
    cd.writeUInt32LE(data.length, 20);
    cd.writeUInt32LE(declared, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    centrals.push(Buffer.concat([cd, nameBuf]));
    offset += lh.length + nameBuf.length + data.length;
  }
  const cdBuf = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cdBuf, eocd]);
}

const SDN_XML = '<?xml version="1.0"?><sdnList><sdnEntry><sdnName>TEST</sdnName></sdnEntry></sdnList>';
const ADD_IDS_XML = '<?xml version="1.0"?><addList><add><uid>1</uid></add></addList>';

describe('safe-http: assertSafeUrl blocks every private/internal spelling', () => {
  const blocked = [
    'http://127.0.0.1/', 'http://127.1/', 'http://2130706433/',
    'http://0x7f000001/', 'http://017700000001/',
    'http://[::1]/', 'http://[::ffff:127.0.0.1]/',
    'http://[fc00::1]/', 'http://[fe80::1]/', 'http://[fd00::1]/',
    'http://10.0.0.1/', 'http://172.16.0.1/', 'http://172.31.255.255/',
    'http://192.168.1.1/', 'http://169.254.169.254/', 'http://100.64.0.1/',
    'http://localhost/', 'http://foo.local/', 'http://metadata.google.internal/',
  ];
  it.each(blocked)('blocks %s', (url) => {
    expect(() => assertSafeUrl(url)).toThrow();
  });

  const allowed = [
    'http://8.8.8.8/', 'https://data.opensanctions.org/',
    'http://172.32.0.1/', 'http://[2001:4860:4860::8888]/',
  ];
  it.each(allowed)('allows %s', (url) => {
    expect(() => assertSafeUrl(url)).not.toThrow();
  });

  it('blocks a non-HTTP scheme', () => {
    expect(() => assertSafeUrl('file:///etc/passwd')).toThrow(/Disallowed protocol/);
  });

  it('does NOT reject a legitimate path containing two consecutive dots', () => {
    // The removed `pathname.includes('..')` check rejected this URL.
    expect(() => assertSafeUrl('http://example.com/legit..name')).not.toThrow();
  });

  it('normalises real dot-segment traversal before the request is made', () => {
    // WHATWG URL resolution removes '..' segments, so no path check is needed.
    expect(new URL('http://example.com/../../x').pathname).toBe('/x');
    expect(() => assertSafeUrl('http://example.com/../../x')).not.toThrow();
  });
});

describe('safe-http: isPrivateHostname on raw (non-URL) hosts', () => {
  it('classifies the bracketed and unbracketed loopback forms as private', () => {
    expect(isPrivateHostname('::1')).toBe(true);
    expect(isPrivateHostname('[::1]')).toBe(true);
    expect(isPrivateHostname('::ffff:7f00:1')).toBe(true);
    expect(isPrivateHostname('fc00::1')).toBe(true);
    expect(isPrivateHostname('fe80::1')).toBe(true);
  });

  it('documents the fail-open gap that assertSafeUrl never reaches', () => {
    // These two spellings are NOT recognised when handed to isPrivateHostname
    // directly. assertSafeUrl is unaffected because WHATWG URL normalises both
    // to a canonical form (127.0.0.1 / [::ffff:7f00:1]) before the check runs.
    expect(isPrivateHostname('127.1')).toBe(false);
    expect(isPrivateHostname('::ffff:127.0.0.1')).toBe(false);
    expect(new URL('http://127.1/').hostname).toBe('127.0.0.1');
    expect(new URL('http://[::ffff:127.0.0.1]/').hostname).toBe('[::ffff:7f00:1]');
  });
});

describe('safe-http: redirectGuard revalidates every hop and fails closed', () => {
  it('rejects a redirect to the cloud metadata endpoint', () => {
    expect(() => redirectGuard({ href: 'http://169.254.169.254/latest/meta-data/' })).toThrow();
  });

  it('rejects a redirect to an IPv6 loopback', () => {
    expect(() => redirectGuard({ href: 'http://[::1]/' })).toThrow();
  });

  it('allows a redirect to a public host', () => {
    expect(() => redirectGuard({ href: 'https://example.com/x' })).not.toThrow();
  });

  it('validates the hostname when no href is supplied', () => {
    expect(() => redirectGuard({ hostname: '127.0.0.1', protocol: 'http:', port: 80, path: '/' })).toThrow();
  });

  it('fails closed when the redirect target cannot be determined', () => {
    // Previously `if (!hostname) return;` silently allowed the hop.
    expect(() => redirectGuard({})).toThrow(/could not be determined/);
  });
});

describe('ofac-fetcher: extractZipXmlEntry', () => {
  it('reads a single-entry archive', () => {
    const zip = buildZip([{ name: 'sdn.xml', content: SDN_XML, method: 0 }]);
    expect(extractZipXmlEntry(zip)).toContain('<sdnList>');
  });

  it('prefers sdn.xml even when another .xml member comes first', () => {
    // The old implementation returned the FIRST .xml member, which produced a
    // <addList> payload; parseOFACSdnXml then yielded 0 entries with no error.
    const zip = buildZip([
      { name: 'add_ids.xml', content: ADD_IDS_XML, method: 0 },
      { name: 'sdn.xml', content: SDN_XML, method: 8 },
    ]);
    const xml = extractZipXmlEntry(zip);
    expect(xml).toContain('<sdnList>');
    expect(xml).not.toContain('<addList>');
  });

  it('falls back to sdn_advanced.xml when sdn.xml is absent', () => {
    const zip = buildZip([
      { name: 'add_ids.xml', content: ADD_IDS_XML, method: 0 },
      { name: 'sdn_advanced.xml', content: SDN_XML, method: 8 },
    ]);
    expect(extractZipXmlEntry(zip)).toContain('<sdnList>');
  });

  it('rejects an archive containing a path-traversal entry', () => {
    const zip = buildZip([
      { name: '../evil.xml', content: SDN_XML, method: 0 },
      { name: 'sdn.xml', content: SDN_XML, method: 0 },
    ]);
    expect(() => extractZipXmlEntry(zip)).toThrow(/Unsafe ZIP entry path/);
  });

  it('rejects an absolute entry path', () => {
    const zip = buildZip([
      { name: '/etc/x.xml', content: SDN_XML, method: 0 },
      { name: 'sdn.xml', content: SDN_XML, method: 0 },
    ]);
    expect(() => extractZipXmlEntry(zip)).toThrow(/Unsafe ZIP entry path/);
  });

  it('rejects a decompression bomb on the declared uncompressed size', () => {
    const zip = buildZip([
      { name: 'sdn.xml', content: SDN_XML, method: 0, declaredUncompressed: 200 * 1024 * 1024 },
    ]);
    expect(() => extractZipXmlEntry(zip)).toThrow(/above the .* byte limit/);
  });
});

describe('collectors-extended: resolveImportPath confines local imports', () => {
  let root;
  let importDir;

  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'f08-import-'));
    importDir = path.join(root, 'data');
    fs.mkdirSync(importDir);
    fs.writeFileSync(path.join(importDir, 'ok.csv'), 'address,score\n');
    fs.writeFileSync(path.join(root, 'outside.csv'), 'address,score\n');
  });

  it('resolves a file inside the import directory', async () => {
    const resolved = await resolveImportPath('ok.csv', importDir);
    expect(path.resolve(resolved)).toBe(path.resolve(path.join(importDir, 'ok.csv')));
  });

  it('rejects a relative traversal out of the import directory', async () => {
    await expect(resolveImportPath('../outside.csv', importDir)).rejects.toThrow(/outside the import directory/);
  });

  it('never resolves to a real file outside the import directory', async () => {
    const candidates = ['/etc/passwd', 'file:///etc/passwd', path.join(root, 'outside.csv')];
    for (const endpoint of candidates) {
      const resolved = await resolveImportPath(endpoint, importDir);
      expect(path.resolve(resolved).startsWith(path.resolve(importDir))).toBe(true);
    }
  });

  it('rejects an empty endpoint', async () => {
    await expect(resolveImportPath('', importDir)).rejects.toThrow(/empty/);
  });
});

describe('opensanctions-collector: guessCurrency', () => {
  it('classifies raw addresses of several chains', () => {
    expect(guessCurrency('0x' + 'd'.repeat(40))).toBe('ETH');
    expect(guessCurrency('1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa')).toBe('BTC');
    expect(guessCurrency('bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4')).toBe('BTC');
    expect(guessCurrency('t1KqYqYqYqYqYqYqYqYqYqYqYqYqYqYqYqY')).toBe('ZEC');
    expect(guessCurrency('zzzz')).toBe('UNKNOWN');
  });
});

describe('riskTier: tier <-> score single source of truth', () => {
  it('maps scores to tiers at the 30/50/80/95 thresholds', () => {
    expect(scoreToTier(0)).toBe(0);
    expect(scoreToTier(29)).toBe(0);
    expect(scoreToTier(30)).toBe(1);
    expect(scoreToTier(49)).toBe(1);
    expect(scoreToTier(50)).toBe(2);
    expect(scoreToTier(79)).toBe(2);
    expect(scoreToTier(80)).toBe(3);
    expect(scoreToTier(94)).toBe(3);
    expect(scoreToTier(95)).toBe(4);
    expect(scoreToTier(100)).toBe(4);
    expect(scoreToTier(NaN)).toBe(0);
    expect(scoreToTier(-5)).toBe(0);
  });

  it('exposes a floor per tier that scoreToTier agrees with', () => {
    for (const tier of [0, 1, 2, 3, 4]) {
      expect(scoreToTier(tierToScoreFloor(tier))).toBe(tier);
    }
  });

  it('resolves tier names case-insensitively and rejects unknown ones', () => {
    expect(nameToTier('CRITICAL')).toBe(4);
    expect(nameToTier('critical')).toBe(4);
    expect(nameToTier(' high ')).toBe(3);
    expect(nameToTier('MEDIUM')).toBe(2);
    expect(() => nameToTier('BOGUS')).toThrow(/Unknown risk tier name/);
    expect(() => nameToTier('0')).toThrow(/Unknown risk tier name/);
  });
});
