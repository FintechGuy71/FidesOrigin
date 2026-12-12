import { inflateRawSync } from 'zlib';
import { parseStringPromise } from 'xml2js';
import logger from './logger';
import { OFACEntry } from './address-enricher';
// [Audit 2026-12-07 #08 P2] 上游抓取统一走 SSRF 守卫（响应体上限 + 每一跳重定向复检）。
import { safeAxiosGetRaw } from './safe-http';
// [Audit 2026-12-07 #08 P2] 国名 → ISO2 映射统一到 ./countries（此前本文件
// 有一份 59 条的私有副本，与 address-enricher.ts 的 39 条副本已经漂移）。
import { countryNameToIso2 } from './countries';

/**
 * OFAC SDN Fetcher — downloads and parses the OFAC SDN XML feed.
 *
 * ## 302 Redirect Fix
 *
 * The canonical URL `https://www.treasury.gov/ofac/downloads/sdn.xml`
 * issues a 302 redirect.  We handle this by:
 *
 * 1. Following redirects (maxRedirects: 5).
 * 2. Providing fallback URLs that point to the same dataset.
 * 3. Supporting ZIP-compressed downloads (auto-decompress).
 */

// Primary and fallback URLs for OFAC SDN XML
const OFAC_SDN_URLS = [
  'https://www.treasury.gov/ofac/downloads/sdn.xml',
  'https://www.treasury.gov/ofac/downloads/sdn_advanced.xml',
];

const OFAC_FALLBACK_URLS = [
  'https://sanctionslistservice.ofac.treas.gov/api/PublicationPreview/exports/SDN_XML.ZIP',
];

/** Default HTTP timeout for OFAC downloads (30 s) */
const DEFAULT_TIMEOUT = 30000;

/** Maximum size of the decompressed content of an upstream ZIP (bytes). */
const MAX_ZIP_UNCOMPRESSED_BYTES = 64 * 1024 * 1024;

/** A single entry of a ZIP central directory. */
interface ZipEntry {
  name: string;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
  compressionMethod: number;
}

/**
 * Read the ZIP central directory.
 * The declared uncompressed sizes are what makes a decompression bomb
 * detectable before anything is inflated.
 */
function readZipCentralDirectory(buffer: Buffer): ZipEntry[] {
  const EOCD_SIGNATURE = 0x06054b50;
  const CENTRAL_SIGNATURE = 0x02014b50;

  let eocd = -1;
  const min = Math.max(0, buffer.length - 65557);
  for (let i = buffer.length - 22; i >= min; i--) {
    if (buffer.readUInt32LE(i) === EOCD_SIGNATURE) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('ZIP end-of-central-directory record not found');

  const entryCount = buffer.readUInt16LE(eocd + 10);
  let offset = buffer.readUInt32LE(eocd + 16);
  const entries: ZipEntry[] = [];

  for (let i = 0; i < entryCount; i++) {
    if (offset + 46 > buffer.length) throw new Error('ZIP central directory truncated');
    if (buffer.readUInt32LE(offset) !== CENTRAL_SIGNATURE) {
      throw new Error('Invalid ZIP central directory entry');
    }
    const compressionMethod = buffer.readUInt16LE(offset + 10);
    const compressedSize = buffer.readUInt32LE(offset + 20);
    const uncompressedSize = buffer.readUInt32LE(offset + 24);
    const nameLength = buffer.readUInt16LE(offset + 28);
    const extraLength = buffer.readUInt16LE(offset + 30);
    const commentLength = buffer.readUInt16LE(offset + 32);
    const localHeaderOffset = buffer.readUInt32LE(offset + 42);
    const name = buffer.subarray(offset + 46, offset + 46 + nameLength).toString('utf-8');
    entries.push({ name, compressedSize, uncompressedSize, localHeaderOffset, compressionMethod });
    offset += 46 + nameLength + extraLength + commentLength;
  }

  return entries;
}

/** Inflate the payload of a single ZIP entry, with a hard output cap. */
function readZipEntryData(buffer: Buffer, entry: ZipEntry): Buffer {
  const off = entry.localHeaderOffset;
  if (off + 30 > buffer.length || buffer.readUInt32LE(off) !== 0x04034b50) {
    throw new Error('Invalid ZIP local file header');
  }
  const nameLength = buffer.readUInt16LE(off + 26);
  const extraLength = buffer.readUInt16LE(off + 28);
  const dataStart = off + 30 + nameLength + extraLength;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > buffer.length) throw new Error('ZIP entry data truncated');

  const raw = buffer.subarray(dataStart, dataEnd);
  if (entry.compressionMethod === 0) return Buffer.from(raw);
  if (entry.compressionMethod === 8) {
    // maxOutputLength aborts the inflate before the bomb is materialised.
    return inflateRawSync(raw, { maxOutputLength: MAX_ZIP_UNCOMPRESSED_BYTES });
  }
  throw new Error(`Unsupported ZIP compression method: ${entry.compressionMethod}`);
}

/**
 * Extract the XML payload from an OFAC SDN ZIP archive.
 *
 * [Audit 2026-12-07 #08 P2] The previous implementation called
 * zlib.unzipSync(buffer), which inflates *every* entry with no output limit
 * (a decompression bomb can exhaust the process memory) and returned only the
 * first entry (the OFAC archive does not guarantee that the XML comes first).
 * The central directory is now read first: path-traversal entries are
 * rejected, the declared uncompressed total is capped, and the .xml entry is
 * inflated on its own.
 */
export function extractZipXmlEntry(buffer: Buffer): string {
  const entries = readZipCentralDirectory(buffer);
  if (entries.length === 0) throw new Error('ZIP archive contains no entries');

  for (const entry of entries) {
    const name = entry.name.replace(/\\/g, '/');
    if (name.startsWith('/') || name.includes('../')) {
      throw new Error(`Unsafe ZIP entry path rejected: ${entry.name}`);
    }
  }

  const declaredTotal = entries.reduce((sum, e) => sum + e.uncompressedSize, 0);
  if (declaredTotal > MAX_ZIP_UNCOMPRESSED_BYTES) {
    throw new Error(
      `ZIP declares ${declaredTotal} uncompressed bytes, above the ${MAX_ZIP_UNCOMPRESSED_BYTES} byte limit`
    );
  }

  // [Audit 2026-12-07 #08 P2] 原实现取「第一个 .xml 条目」。OFAC 的 SDN_XML.ZIP
  // 通常含多个成员（sdn.xml / sdn_advanced.xml / add_ids.xml …），成员顺序不保证。
  // 实测：当 add_ids.xml 排在前面时 extractZipXmlEntry 返回的是 <addList>，
  // parseOFACSdnXml 随后解析出 0 个条目且【不报错】—— 整个 OFAC 源静默归零。
  // 现在按名字优先级挑选：sdn.xml > sdn_advanced.xml > 任意 .xml > 任意非空条目。
  const baseName = (n: string): string =>
    n.replace(/\\/g, '/').split('/').pop()?.toLowerCase() ?? '';
  const xmlEntries = entries.filter((e) => baseName(e.name).endsWith('.xml'));
  const xmlEntry =
    xmlEntries.find((e) => baseName(e.name) === 'sdn.xml') ??
    xmlEntries.find((e) => baseName(e.name) === 'sdn_advanced.xml') ??
    xmlEntries[0] ??
    entries.find((e) => e.uncompressedSize > 0);
  if (!xmlEntry) throw new Error('ZIP archive contains no usable entry');

  return readZipEntryData(buffer, xmlEntry).toString('utf-8');
}

/**
 * Fetch the raw OFAC SDN XML, following redirects and trying fallbacks.
 *
 * @returns The XML string
 */
export async function fetchOFACXml(timeout: number = DEFAULT_TIMEOUT): Promise<string> {
  // Try primary URLs first
  for (const url of OFAC_SDN_URLS) {
    try {
      logger.info(`OFAC Fetcher: fetching from ${url}`);
      // [Audit 2026-12-07 #08 P2] 之前是裸 axios.get：没有响应体上限，
      // 重定向目标不复检 SSRF。safeAxiosGetRaw 补上 32 MiB 上限并逐跳校验。
      const response = await safeAxiosGetRaw(url, {
        timeout,
        responseType: 'text',
        maxRedirects: 5,          // ← Fix: follow 302 redirects
        decompress: true,
        headers: {
          'User-Agent': 'FidesOrigin-DataPublisher/1.0',
          'Accept': 'application/xml, text/xml, */*',
        },
        validateStatus: (status: number) => status < 400,
      });

      if (typeof response.data === 'string' && response.data.length > 1000) {
        logger.info(`OFAC Fetcher: received ${response.data.length} bytes from ${url}`);
        return response.data;
      }
    } catch (err) {
      logger.warn(`OFAC Fetcher: primary URL failed: ${url}`, {
        error: (err as Error).message,
      });
    }
  }

  // Try fallback URLs (may be ZIP-compressed)
  for (const url of OFAC_FALLBACK_URLS) {
    try {
      logger.info(`OFAC Fetcher: trying fallback ${url}`);
      const response = await safeAxiosGetRaw(url, {
        timeout,
        responseType: 'arraybuffer',
        maxRedirects: 5,
        decompress: true,
        headers: {
          'User-Agent': 'FidesOrigin-DataPublisher/1.0',
          'Accept-Encoding': 'gzip, deflate',
        },
        validateStatus: (status: number) => status < 400,
      });

      // If we got a buffer, try to decode as UTF-8 XML
      const buffer = Buffer.from(response.data);

      // Check if it's actually XML (not ZIP)
      const head = buffer.slice(0, 5).toString('ascii');
      if (head.startsWith('<?xml') || head.startsWith('<sdn')) {
        const xml = buffer.toString('utf-8');
        logger.info(`OFAC Fetcher: received ${xml.length} bytes from fallback ${url}`);
        return xml;
      }

      // If it's a ZIP, decompress using zlib
      // [Audit-Fix #16] Implemented ZIP decompression for OFAC SDN ZIP downloads.
      // The fallback URL (sanctionslistservice.ofac.treas.gov) serves a ZIP file.
      if (head.startsWith('PK')) {
        try {
          // [Audit 2026-12-07 #08 P2] 见 extractZipXmlEntry：解压输出有上限、
          // 只取 .xml 条目、拒绝路径穿越条目。
          const xml = extractZipXmlEntry(buffer);
          // [Audit 2026-12-07 #08 P2] 只认 <sdnList> 根元素。ZIP 里若既没有 sdn.xml
          // 也没有 sdn_advanced.xml，退化到「任意 .xml」时可能拿到 add_ids.xml 之类的
          // 非 SDN 文档，parseOFACSdnXml 会解析出 0 条且不报错。宁可在这里判失败，
          // 让调用方继续走下一个 URL 并在全部失败时抛错，也不要静默返回空列表。
          const hasSdnListRoot = xml.includes('<sdnList');
          if (xml.length > 1000 && hasSdnListRoot) {
            logger.info(`OFAC Fetcher: decompressed ZIP → ${xml.length} bytes from ${url}`);
            return xml;
          }
          logger.warn(
            `OFAC Fetcher: ZIP payload rejected (${xml.length} bytes, sdnList root: ${hasSdnListRoot})`
          );
        } catch (zipErr) {
          logger.warn(`OFAC Fetcher: ZIP decompression failed: ${(zipErr as Error).message}`);
        }
      } else {
        logger.warn(`OFAC Fetcher: received unknown compressed format from ${url}, head=${head}`);
      }
    } catch (err) {
      logger.warn(`OFAC Fetcher: fallback URL failed: ${url}`, {
        error: (err as Error).message,
      });
    }
  }

  throw new Error('OFAC SDN XML could not be fetched from any source (all URLs failed)');
}

/**
 * Parse OFAC SDN XML and extract entries with crypto addresses.
 *
 * The SDN XML structure:
 * ```xml
 * <sdnList>
 *   <sdnEntry>
 *     <sdnType>Entity</sdnType>
 *     <sdnName>LAZARUS GROUP</sdnName>
 *     <programList>
 *       <program>DPRK2</program>
 *     </programList>
 *     <addressList>
 *       <address>
 *         <country>North Korea</country>
 *       </address>
 *     </addressList>
 *     <idList>
 *       <id>
 *         <idType>Digital Currency Address - ETH</idType>
 *         <idNumber>0xabc...</idNumber>
 *       </id>
 *     </idList>
 *   </sdnEntry>
 * </sdnList>
 * ```
 *
 * @param xml The raw SDN XML string
 * @returns Parsed OFAC entries that have at least one crypto address
 */
export async function parseOFACSdnXml(xml: string): Promise<OFACEntry[]> {
  const parsed = await parseStringPromise(xml, { explicitArray: false });
  const sdnEntries = parsed?.sdnList?.sdnEntry || [];
  const entries = Array.isArray(sdnEntries) ? sdnEntries : [sdnEntries];

  const results: OFACEntry[] = [];

  for (const entry of entries) {
    const name: string = entry.sdnName || entry.firstName || 'Unknown';
    const type: string = entry.sdnType || 'unknown';

    // Extract country from addressList
    let country: string | undefined;
    const addressList = entry.addressList?.address;
    if (addressList) {
      const addrObj = Array.isArray(addressList) ? addressList[0] : addressList;
      if (addrObj?.country) {
        country = normalizeCountryName(addrObj.country);
      }
    }

    // Extract programs
    const programs: string[] = [];
    const programList = entry.programList?.program;
    if (programList) {
      if (Array.isArray(programList)) {
        programs.push(...programList);
      } else {
        programs.push(programList);
      }
    }

    // Extract digital currency addresses from idList
    const cryptoAddresses: Array<{ address: string; currency?: string }> = [];
    const idList = entry.idList?.id;
    if (idList) {
      const ids = Array.isArray(idList) ? idList : [idList];
      for (const id of ids) {
        const idType: string = id.idType || '';
        const idNumber: string = id.idNumber || '';

        // Match "Digital Currency Address - <CCY>"
        if (idType.toLowerCase().includes('digital currency address')) {
          const address = idNumber.trim();
          // Validate Ethereum address format
          if (address.match(/^0x[0-9a-fA-F]{40}$/)) {
            const currencyMatch = idType.match(/- (\w+)$/);
            cryptoAddresses.push({
              address,
              currency: currencyMatch ? currencyMatch[1] : undefined,
            });
          }
        }
      }
    }

    // Only include entries that have at least one crypto address
    if (cryptoAddresses.length > 0) {
      results.push({ name, type, country, program: programs.join(','), cryptoAddresses, source: 'OFAC_SDN_XML' });
    }
  }

  logger.info(`OFAC SDN parsed: ${entries.length} total entries, ${results.length} with crypto addresses`);

  return results;
}

/**
 * Fetch and parse OFAC SDN in one call.
 * Convenience wrapper.
 */
export async function fetchAndParseOFAC(timeout?: number): Promise<OFACEntry[]> {
  const xml = await fetchOFACXml(timeout);
  return parseOFACSdnXml(xml);
}

/**
 * Normalize country names from OFAC to ISO2 codes.
 * OFAC uses full country names; we need ISO2 for FATF matching.
 */
function normalizeCountryName(name: string): string {
  // [Audit 2026-12-07 #08 P2] 私有国名表已删除，统一使用 ./countries 的单一映射
  // （此前本文件有一份 59 条副本、address-enricher.ts 有一份 39 条副本，两份已经漂移）。
  return countryNameToIso2(name) ?? name; // Return ISO2 if known, else original name
}

export default { fetchOFACXml, parseOFACSdnXml, fetchAndParseOFAC };
