import { createHash } from 'node:crypto';
import { normalizeAddress } from './address-utils';
import { assignedCountry } from './countries';
import logger from './logger';
// [Audit 2026-12-07 #08 P3] 上游抓取走 SSRF 守卫（响应体上限 + 逐跳重定向复检）。
import { safeAxiosGetRaw } from './safe-http';

/**
 * A single crypto-related sanctions entry from OpenSanctions.
 */
export interface OpenSanctionsEntry {
  /** OpenSanctions entity ID (e.g. "us-ofac-sdn/xxxxx"). */
  id: string;
  /** Entity / person name. */
  name: string;
  /** Entity type (Person, Organization, Company, etc.). */
  type: string;
  /** Associated countries (ISO2 or full names). */
  countries: string[];
  /** At least one holder has no usable jurisdiction. Other countries remain risk evidence. */
  unresolvedHolder?: boolean;
  /** Crypto addresses linked to this entity. */
  cryptoAddresses: { currency: string; address: string }[];
  /** Sanctions programs (e.g. ["SDNTO", "IRAN"]). */
  sanctionsPrograms: string[];
  /** Data source identifier. */
  dataSource: string;
}

/** Primary download URL — FollowTheMoney JSON (entities.ftm.json). */
const FTM_URL = 'https://data.opensanctions.org/datasets/latest/us_ofac_sdn/entities.ftm.json';

/** Fallback — simple CSV (targets.simple.csv). */
const CSV_URL = 'https://data.opensanctions.org/datasets/latest/us_ofac_sdn/targets.simple.csv';

/** Request timeout (49MB file). */
const FETCH_TIMEOUT = 120_000;

/** Hard cap for the streamed FTM JSON download (bytes). */
const MAX_FTM_BYTES = 256 * 1024 * 1024;
const MAX_VERIFIED_BYTES = 100 * 1024 * 1024;
const MAX_EXPORT_AGE = 24 * 60 * 60 * 1000;
const INDEX_URL = 'https://data.opensanctions.org/datasets/latest/us_ofac_sdn/index.json';

/** Hard cap for the streamed CSV download (bytes). */
const MAX_CSV_BYTES = 256 * 1024 * 1024;

/**
 * Heuristic currency guess from a raw address string.
 *
 * [Audit 2026-12-07 #08 P3] The function used to live on the class and was
 * only ever handed an *already normalised* address. It is now a module-level
 * helper that accepts the raw value, so it returns BTC/ZEC/DASH/LTC correctly
 * when called directly.
 *
 * ⚠️ 本模块里的调用点仍然【全部】只会拿到 EVM 地址，因此非 EVM 分支在这些
 * 调用点上依旧不可达 —— 实测（探针 C）：
 *   extractCryptoFromFTM({cryptoAddress:['1A1zP1…']})  → []（BTC 地址被丢弃）
 *   extractCryptoFromFTM({cryptoAddress:['1A1z…', evm]}) → 只剩 evm，currency 'ETH'
 *   parseCryptoField('1A1z…;0x…;t1…')                 → 只剩 0x…，currency 'ETH'
 *   parseCryptoField('[{"address":"1A1z…","currency":"BTC"}]') → 只剩 0x…
 * 原因是每个调用点都先过 normalizeAddress()，而它只接受 /^0x[0-9a-f]{40}$/。
 * 结论：OpenSanctionsEntry.currency 实际上恒为 'ETH'，OFAC 名下的 BTC/XMR/LTC
 * 钱包被静默丢弃（上游自带的 currency 字段也一并丢失）。整条 FATF 链路
 * （fatf-scheduler / fatf-publisher）本来就只发布 0x 地址，所以链上无影响；
 * 若要真正支持多链，必须先放宽 normalizeAddress 并让下游按链分流。
 */
export function guessCurrency(rawAddress: string): string {
  const a = String(rawAddress || '').trim().toLowerCase();
  if (a.startsWith('0x') && a.length === 42) return 'ETH';
  if (a.startsWith('bc1') || a.startsWith('1') || a.startsWith('3')) return 'BTC';
  if (a.startsWith('t1')) return 'ZEC';
  if (a.startsWith('d') || a.startsWith('x')) return 'DASH';
  if (a.startsWith('l') || a.startsWith('m')) return 'LTC';
  return 'UNKNOWN';
}

/**
 * OpenSanctionsCollector — downloads structured OFAC SDN data from OpenSanctions.org
 * and extracts cryptocurrency wallet entries (~797 entities).
 *
 * Strategy:
 *  1. Try FollowTheMoney JSON (rich schema, reliable).
 *  2. Fall back to simple CSV.
 *  3. Filter to entities that have at least one crypto address.
 */
export class OpenSanctionsCollector {
  private ftmUrl: string;
  private csvUrl: string;
  private timeout: number;

  constructor(opts?: { ftmUrl?: string; csvUrl?: string; timeout?: number }) {
    this.ftmUrl = opts?.ftmUrl ?? FTM_URL;
    this.csvUrl = opts?.csvUrl ?? CSV_URL;
    this.timeout = opts?.timeout ?? FETCH_TIMEOUT;
  }

  /**
   * Download and parse the OFAC SDN dataset, returning only entries
   * that have at least one cryptocurrency address.
   */
  async collectCryptoAddresses(): Promise<OpenSanctionsEntry[]> {
    let entries: OpenSanctionsEntry[];

    try {
      entries = await this.collectFromFTM();
    } catch (ftmErr) {
      logger.warn('OpenSanctionsCollector: FTM JSON failed, falling back to CSV', { error: (ftmErr as Error).message });
      try {
        entries = await this.collectFromCSV();
      } catch (csvErr) {
        logger.error('OpenSanctionsCollector: both FTM and CSV sources failed', {
          ftmError: (ftmErr as Error).message,
          csvError: (csvErr as Error).message,
        });
        throw csvErr;
      }
    }

    logger.info('OpenSanctionsCollector: collection complete', {
      totalCryptoEntries: entries.length,
    });

    return entries;
  }

  /** Strict OFAC publication check. Never falls back to CSV or another URL. */
  async collectVerifiedFTM() {
    if (this.ftmUrl !== FTM_URL) throw new Error('Verified FTM requires the official OFAC source');
    const index = await this.verifiedIndex();
    const response = await safeAxiosGetRaw(index.url, {
      timeout: this.timeout, responseType: 'stream', maxRedirects: 0,
      maxContentLength: MAX_VERIFIED_BYTES,
    });
    const stream = response.data as import('node:stream').Readable;
    const sha1 = createHash('sha1');
    const sha256 = createHash('sha256');
    let bytes = 0;
    // HTTP Content-Length may describe compressed bytes. The published
    // size and checksum cover the complete decompressed file including LF.
    async function* verifiedLines() {
      const decoder = new TextDecoder('utf-8', { fatal: true });
      let tail = '';
      for await (const chunk of stream) {
        bytes += chunk.length;
        if (bytes > index.size) throw new Error('FTM exceeds published size');
        sha1.update(chunk);
        sha256.update(chunk);
        const lines = (tail + decoder.decode(chunk, { stream: true })).split('\n');
        tail = lines.pop()!;
        yield* lines;
      }
      tail += decoder.decode();
      if (tail) yield tail;
      if (bytes !== index.size || sha1.digest('hex') !== index.checksum) {
        throw new Error('FTM size or checksum mismatch');
      }
    }
    try {
      if (response.status !== 200) throw new Error('FTM requires HTTP 200');
      const entries = await this.parseFTM(verifiedLines(), index.entityCount);
      if (!entries.length) throw new Error('No crypto entries in verified FTM');
      const checkedAt = Date.now();
      if (checkedAt - index.exportedAt > MAX_EXPORT_AGE) throw new Error('Stale OFAC index');
      return { entries, evidence: {
        version: index.version, checksum: index.checksum, bytes, sha256: sha256.digest('hex'),
        checkedAt: new Date(checkedAt).toISOString(),
      } };
    } finally {
      stream.destroy();
    }
  }

  private async verifiedIndex() {
    const options = {
      timeout: this.timeout, responseType: 'text', maxContentLength: 1024 * 1024,
      maxRedirects: 0, headers: { 'Cache-Control': 'no-cache' },
    };
    let response = await safeAxiosGetRaw(INDEX_URL, {
      ...options, validateStatus: (status: number) => status === 200 || status === 307,
    });
    let location: string | undefined;
    if (response.status === 307) {
      const target = response.headers?.location;
      if (typeof target !== 'string' ||
          !/^https:\/\/data\.opensanctions\.org\/artifacts\/us_ofac_sdn\/\d{14}-[a-z0-9]{3}\/index\.json$/.test(target)) {
        throw new Error('Unexpected OFAC index redirect');
      }
      location = target;
      response = await safeAxiosGetRaw(target, options);
    }
    if (response.status !== 200) throw new Error('OFAC index requires HTTP 200');
    const index = JSON.parse(response.data);
    const version: string = index?.version;
    const base = `https://data.opensanctions.org/artifacts/us_ofac_sdn/${version}/`;
    if (index?.name !== 'us_ofac_sdn' || index.result !== 'success' ||
        typeof version !== 'string' || !/^\d{14}-[a-z0-9]{3}$/.test(version) ||
        index.index_url !== base + 'index.json' || (location && location !== index.index_url) ||
        !Number.isSafeInteger(index.entity_count) || index.entity_count <= 0 || !Array.isArray(index.resources)) {
      throw new Error('Unexpected OFAC dataset or version');
    }
    // OpenSanctions publishes UTC times without a zone suffix. Never
    // interpret them in the machine's local time zone.
    const utc = (value: string) => Date.parse(value.endsWith('Z') ? value : value + 'Z');
    const exportedAt = utc(index.last_export);
    const updatedAt = utc(index.updated_at);
    const now = Date.now();
    if (![exportedAt, updatedAt].every(time => time >= now - MAX_EXPORT_AGE && time <= now + 300_000) ||
        !version.startsWith(new Date(exportedAt).toISOString().slice(0, 19).replace(/\D/g, ''))) {
      throw new Error('Stale or inconsistent OFAC index date');
    }
    const files = index.resources.filter((resource: { name: string }) => resource?.name === 'entities.ftm.json');
    const file = files[0];
    if (files.length !== 1 || file.url !== base + 'entities.ftm.json' ||
        !Number.isSafeInteger(file.size) || file.size < 1 || file.size > MAX_VERIFIED_BYTES ||
        typeof file.checksum !== 'string' || !/^[a-f0-9]{40}$/.test(file.checksum)) {
      throw new Error('Invalid OFAC FTM resource');
    }
    return {
      version, exportedAt, entityCount: index.entity_count as number, url: file.url as string,
      checksum: file.checksum as string, size: file.size as number,
    };
  }

  /**
   * Parse FollowTheMoney JSON (streaming line-by-line).
   * The file is a JSON array of entity objects, ~49MB.
   * [P2-Fix] Uses streaming readline to avoid loading entire file into memory.
   */
  private async collectFromFTM(): Promise<OpenSanctionsEntry[]> {
    logger.info('OpenSanctionsCollector: fetching FTM JSON...', { url: this.ftmUrl });

    // [Audit 2026-12-07 #08 P3] 之前是裸 axios.get（无 SSRF 守卫、无体积上限）。
    // [2026-12-12] safe-http 的默认 maxContentLength 是 32 MiB，会在 ~49 MB 的 FTM 流中途掐断
    // （实测报 "maxContentLength size of 33554432 exceeded"），主路径必然失败并退回不含加密
    // 地址的 CSV，FATF 管线因此每次都 skipped。这里显式改用 MAX_FTM_BYTES；流式 byteCount 仍把关。
    const response = await safeAxiosGetRaw(this.ftmUrl, {
      timeout: this.timeout,
      responseType: 'stream',
      maxRedirects: 3,
      maxContentLength: MAX_FTM_BYTES,
    });

    const stream = response.data as import('stream').Readable;
    let byteCount = 0;
    const readline = await import('readline');
    const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
    async function* lines() {
      for await (const line of rl) {
        byteCount += Buffer.byteLength(line, 'utf8');
        if (byteCount > MAX_FTM_BYTES) {
          rl.close();
          stream.destroy();
          throw new Error(`OpenSanctions FTM download exceeded ${MAX_FTM_BYTES} bytes`);
        }
        yield line;
      }
    }
    const results = await this.parseFTM(lines());
    logger.info('OpenSanctionsCollector: FTM JSON streamed', {
      sizeMB: (byteCount / 1e6).toFixed(1),
      entriesParsed: results.length,
    });

    return results;
  }

  private async parseFTM(lines: AsyncIterable<string>, expectedCount?: number): Promise<OpenSanctionsEntry[]> {
    const results: OpenSanctionsEntry[] = [];
    // [2026-12-12] us_ofac_sdn 的 FTM 导出不含 properties.cryptoAddress；加密地址是独立的
    // CryptoWallet 实体（properties.publicKey + currency + holder）。先流式收集钱包与 holder，
    // 流结束后再统一解析成 entry（holder 提供名称 / 国家 / 制裁项目）。
    const holders = new Map<string, { name: string; type: string; countries: string[]; programs: string[] }>();
    const wallets: { id: string; address: string; holderIds: string[] }[] = [];
    const seenIds = new Set<string>();
    let count = 0;
    for await (const line of lines) {
      const trimmed = line.trim();
      if (expectedCount === undefined && (!trimmed || trimmed === '[' || trimmed === ']')) continue;
      try {
        const entity = JSON.parse(expectedCount === undefined ? trimmed.replace(/,$/, '') : trimmed);
        if (expectedCount !== undefined && (!entity || typeof entity.id !== 'string' || !entity.id ||
            typeof entity.schema !== 'string' || !entity.schema || !entity.properties ||
            typeof entity.properties !== 'object' || Array.isArray(entity.properties))) {
          throw new Error('Invalid FTM entity');
        }
        if (expectedCount !== undefined) {
          if (seenIds.has(entity.id)) throw new Error('Duplicate FTM entity');
          seenIds.add(entity.id);
        }
        if (entity && typeof entity === 'object') {
          const entProps = entity.properties ?? {};
          if (entity.schema === 'CryptoWallet') {
            const keys = entProps.publicKey ?? [];
            const holderIds = entProps.holder ?? [];
            if (!Array.isArray(keys) || !Array.isArray(holderIds) ||
                [...keys, ...holderIds].some(v => typeof v !== 'string' || !v.trim())) {
              throw new Error('Invalid wallet references');
            }
            const unique = new Set<string>();
            for (const key of keys.length ? keys : [entity.caption ?? '']) {
              const addr = normalizeAddress(key);
              if (addr) unique.add(addr);
            }
            for (const address of unique) wallets.push({ id: entity.id ?? '', address, holderIds });
          } else if (
            typeof entity.id === 'string' &&
            (entity.schema === 'Person' ||
              entity.schema === 'Organization' ||
              entity.schema === 'Company' ||
              entity.schema === 'LegalEntity')
          ) {
            holders.set(entity.id, {
              name: entity.caption ?? 'Unknown',
              type: entity.schema,
              countries: this.extractCountriesFromFTM(entity),
              programs: this.extractProgramsFromFTM(entity),
            });
          }

          const cryptoAddresses = this.extractCryptoFromFTM(entity);
          if (cryptoAddresses.length > 0) {
            results.push({
              id: entity.id ?? '',
              name: this.firstValue(entity, ['name', 'caption', 'summary']) ?? 'Unknown',
              type: entity.schema ?? entity.type ?? 'Unknown',
              countries: this.extractCountriesFromFTM(entity),
              cryptoAddresses,
              sanctionsPrograms: this.extractProgramsFromFTM(entity),
              dataSource: 'OpenSanctions-OFAC-SDN',
            });
          }
        }
        count++;
      } catch {
        // Only the legacy importer tolerates non-JSON fragments.
        if (expectedCount !== undefined) throw new Error(`Malformed FTM entity at line ${count + 1}`);
      }
    }
    if (expectedCount !== undefined && count !== expectedCount) throw new Error('FTM entity count mismatch');

    for (const w of wallets) {
      const linked = [...new Set(w.holderIds)].map(id => holders.get(id));
      const h = linked.length === 1 ? linked[0] : undefined;
      results.push({
        id: w.id,
        name: h?.name ?? 'Unknown',
        type: h?.type ?? 'CryptoWallet',
        countries: [...new Set(linked.flatMap(holder => holder?.countries ?? []))],
        unresolvedHolder: linked.length === 0 || linked.some(holder => !holder?.countries.some(assignedCountry)),
        cryptoAddresses: [{ currency: this.guessCurrency(w.address), address: w.address }],
        sanctionsPrograms: [...new Set(linked.flatMap(holder => holder?.programs ?? []))],
        dataSource: 'OpenSanctions-OFAC-SDN',
      });
    }

    return results;
  }

  /**
   * Fallback: parse the simple CSV format using csv-parser (streaming).
   */
  private async collectFromCSV(): Promise<OpenSanctionsEntry[]> {
    const fs = await import('fs');
    const path = await import('path');
    const os = await import('os');
    // Dynamic import of csv-parser (ESM interop)
    const csvParser = (await import('csv-parser')).default;

    logger.info('OpenSanctionsCollector: fetching CSV fallback...', { url: this.csvUrl });

    // [Audit 2026-12-07 #08 P3] 之前用 responseType:'text' 把整个响应体读进内存，
    // 并用可预测的文件名 opensanctions-${Date.now()}.csv 落盘：
    // 同一毫秒内并发的运行会互相覆盖，攻击者也可以预先创建同名文件做符号链接劫持。
    // 现在：流式下载 → 以 'wx' 模式创建随机名临时文件 → 边写边统计字节数。
    const { pipeline } = await import('stream/promises');
    const { randomUUID } = await import('crypto');
    const { Transform } = await import('stream');

    const response = await safeAxiosGetRaw(this.csvUrl, {
      timeout: this.timeout,
      responseType: 'stream',
      maxRedirects: 3,
    });

    const tmpFile = path.join(os.tmpdir(), `opensanctions-${randomUUID()}.csv`);
    let byteCount = 0;
    const limiter = new Transform({
      transform(chunk: Buffer, _encoding: string, callback: (err?: Error | null, data?: Buffer) => void) {
        byteCount += chunk.length;
        if (byteCount > MAX_CSV_BYTES) {
          callback(new Error(`OpenSanctions CSV download exceeded ${MAX_CSV_BYTES} bytes`));
          return;
        }
        callback(null, chunk);
      },
    });

    try {
      await pipeline(
        response.data as import('stream').Readable,
        limiter,
        // 'wx' fails when the file already exists — no symlink/overwrite attack.
        fs.createWriteStream(tmpFile, { flags: 'wx' }),
      );
    } catch (err) {
      fs.unlink(tmpFile, () => {});
      throw err;
    }

    return new Promise<OpenSanctionsEntry[]>((resolve, reject) => {
      const results: OpenSanctionsEntry[] = [];
      fs.createReadStream(tmpFile)
        .pipe(csvParser())
        .on('data', (row: Record<string, string>) => {
          // In targets.simple.csv:
          // columns: id, caption, schema, countries, topics, ...
          const cryptoRaw =
            row['crypto_address'] ||
            row['digital_currency_address'] ||
            row['wallets'] ||
            row['address'] ||
            '';

          const cryptoAddresses = this.parseCryptoField(cryptoRaw);
          if (cryptoAddresses.length === 0) return;

          const countries = (row['countries'] || row['country'] || '')
            .split(';')
            .map(c => c.trim())
            .filter(Boolean);

          results.push({
            id: row['id'] || '',
            name: row['caption'] || row['name'] || 'Unknown',
            type: row['schema'] || row['type'] || 'Unknown',
            countries,
            cryptoAddresses,
            sanctionsPrograms: (row['topics'] || '').split(';').map(t => t.trim()).filter(Boolean),
            dataSource: 'OpenSanctions-OFAC-SDN-CSV',
          });
        })
        .on('end', () => {
          // Cleanup temp file
          fs.unlink(tmpFile, () => {});
          resolve(results);
        })
        .on('error', (err: Error) => {
          fs.unlink(tmpFile, () => {});
          reject(err);
        });
    });
  }

  // ─── FTM helpers ───

  /**
   * Extract crypto addresses from a FollowTheMoney entity.
   * FTM stores them under `properties.cryptoAddress` or `properties.cryptoWallet`.
   * Validates Ethereum address format before inclusion.
   */
  private extractCryptoFromFTM(ent: any): { currency: string; address: string }[] {
    const result: { currency: string; address: string }[] = [];
    const props = ent.properties ?? {};

    // Format 1: properties.cryptoAddress = [{ value: "0x...", ... }]
    const cryptoProp = props.cryptoAddress ?? props.cryptoWallet ?? props['properties.cryptoAddress'];
    if (Array.isArray(cryptoProp)) {
      for (const item of cryptoProp) {
        const addr = typeof item === 'string' ? item : item?.value ?? item?.address ?? '';
        const norm = normalizeAddress(addr);
        if (norm) {
          result.push({ currency: this.guessCurrency(addr), address: norm });
        }
      }
    } else if (typeof cryptoProp === 'string' && cryptoProp) {
      const norm = normalizeAddress(cryptoProp);
      if (norm) {
        result.push({ currency: this.guessCurrency(cryptoProp), address: norm });
      }
    }

    // Format 2: nested crypto wallets array
    const wallets = ent.cryptoWallets ?? props.cryptoWallets;
    if (Array.isArray(wallets)) {
      for (const w of wallets) {
        const addr = w?.address ?? w?.value ?? '';
        const norm = normalizeAddress(addr);
        if (norm) {
          result.push({ currency: w?.currency ?? this.guessCurrency(addr), address: norm });
        }
      }
    }

    return result;
  }

  /**
   * Extract country codes from FTM entity.
   */
  private extractCountriesFromFTM(ent: any): string[] {
    const props = ent.properties ?? {};
    const countries: string[] = [];

    for (const field of [props.country, props.countries, props.nationality, ent.contextCountry, ent.country]) {
      for (const c of Array.isArray(field) ? field : [field]) {
        const val = typeof c === 'string' ? c : c?.value ?? c?.code;
        if (typeof val === 'string' && val.trim()) countries.push(val.trim());
      }
    }

    return [...new Set(countries)];
  }

  /**
   * Extract sanctions program identifiers from FTM entity.
   */
  private extractProgramsFromFTM(ent: any): string[] {
    const props = ent.properties ?? {};
    const programs: string[] = [];

    const progProp = props.program ?? props.sanctionsProgram ?? props.topics;
    if (Array.isArray(progProp)) {
      for (const p of progProp) {
        const val = typeof p === 'string' ? p : p?.value ?? '';
        if (val) programs.push(val.trim());
      }
    } else if (typeof progProp === 'string' && progProp) {
      programs.push(progProp.trim());
    }

    return [...new Set(programs)];
  }

  /**
   * Heuristic currency guess from address format.
   * [Audit 2026-12-07 #08 P3] Delegates to the module-level helper. Note that
   * every caller only reaches this after normalizeAddress() has accepted the
   * value, so in practice only the ETH branch fires here — see the note on the
   * module-level guessCurrency.
   */
  private guessCurrency(address: string): string {
    return guessCurrency(address);
  }

  /**
   * Parse a raw crypto field from the CSV format.
   * Validates all extracted addresses.
   */
  private parseCryptoField(raw: string): { currency: string; address: string }[] {
    const trimmed = raw.trim();
    if (!trimmed) return [];

    const results: { currency: string; address: string }[] = [];
    const seen = new Set<string>();

    // Try JSON parse
    if (trimmed.startsWith('[')) {
      try {
        const arr = JSON.parse(trimmed) as any[];
        for (const item of arr) {
          let addr: string | undefined;
          if (typeof item === 'string') {
            addr = normalizeAddress(item);
          } else if (item?.address) {
            addr = normalizeAddress(item.address);
          }
          if (addr && !seen.has(addr)) {
            seen.add(addr);
            results.push({ currency: item?.currency ?? this.guessCurrency(addr), address: addr });
          }
        }
        return results;
      } catch {
        // fall through to semicolon split
      }
    }

    // Semicolon or pipe separated
    for (const part of trimmed.split(/[;|]/)) {
      const addr = normalizeAddress(part);
      if (addr && !seen.has(addr)) {
        seen.add(addr);
        results.push({ currency: this.guessCurrency(addr), address: addr });
      }
    }

    return results;
  }

  /**
   * Get the first non-empty value from an object by trying multiple keys.
   */
  private firstValue(obj: any, keys: string[]): string | undefined {
    for (const k of keys) {
      const v = obj[k];
      if (typeof v === 'string' && v.trim()) return v.trim();
      if (Array.isArray(v) && v.length > 0) {
        const first = v[0];
        if (typeof first === 'string') return first.trim();
        if (first?.value) return String(first.value).trim();
      }
    }
    return undefined;
  }
}

export default OpenSanctionsCollector;


