import logger from './logger';
import { config } from './config';
// [Audit 2026-12-07 #08 P2] 抓取走 SSRF 守卫（响应体上限 + 逐跳重定向复检）。
import { safeAxiosGet } from './safe-http';
// [Audit 2026-12-07 #08 P2] 国名 → ISO2 映射统一到 ./countries。
import { COUNTRY_NAME_TO_ISO2 } from './countries';

/**
 * FATF country-level risk data.
 * A country on the FATF blacklist (Call for Action) or greylist (Increased Monitoring).
 */
export interface FATFCountry {
  country: string;
  iso2: string;
  riskTier: 'CRITICAL' | 'HIGH';
  reason: string;
  listType: 'blacklist' | 'greylist';
  /** Both sections and the publication dates matched in this collection. */
  onlineVerified?: boolean;
}

/**
 * Hardcoded FATF blacklist (Call for Action).
 * Source: https://www.fatf-gafi.org/en/publications/High-risk-and-other-monitored-jurisdictions/call-for-action-october-2026.html
 * These jurisdictions are subject to countermeasures or enhanced due diligence.
 */
const FATF_BLACKLIST: FATFCountry[] = [
  { country: 'DPRK', iso2: 'KP', riskTier: 'CRITICAL', reason: 'FATF Call for Action — Countermeasures', listType: 'blacklist' },
  { country: 'Iran', iso2: 'IR', riskTier: 'CRITICAL', reason: 'FATF Call for Action — Countermeasures', listType: 'blacklist' },
  { country: 'Myanmar', iso2: 'MM', riskTier: 'CRITICAL', reason: 'FATF Call for Action — Enhanced Due Diligence', listType: 'blacklist' },
];

/**
 * Hardcoded FATF greylist (Increased Monitoring).
 * Source: https://www.fatf-gafi.org/en/publications/High-risk-and-other-monitored-jurisdictions/increased-monitoring-october-2026.html
 * These jurisdictions are actively working with FATF on strategic deficiencies.
 */
const FATF_GREYLIST: FATFCountry[] = [
  { country: 'Angola', iso2: 'AO', riskTier: 'HIGH', reason: 'FATF Increased Monitoring', listType: 'greylist' },
  { country: 'Bolivia', iso2: 'BO', riskTier: 'HIGH', reason: 'FATF Increased Monitoring', listType: 'greylist' },
  { country: 'Bosnia and Herzegovina', iso2: 'BA', riskTier: 'HIGH', reason: 'FATF Increased Monitoring', listType: 'greylist' },
  { country: 'Cameroon', iso2: 'CM', riskTier: 'HIGH', reason: 'FATF Increased Monitoring', listType: 'greylist' },
  { country: 'Haiti', iso2: 'HT', riskTier: 'HIGH', reason: 'FATF Increased Monitoring', listType: 'greylist' },
  { country: 'Iraq', iso2: 'IQ', riskTier: 'HIGH', reason: 'FATF Increased Monitoring', listType: 'greylist' },
  { country: 'Kenya', iso2: 'KE', riskTier: 'HIGH', reason: 'FATF Increased Monitoring', listType: 'greylist' },
  { country: 'Kuwait', iso2: 'KW', riskTier: 'HIGH', reason: 'FATF Increased Monitoring', listType: 'greylist' },
  { country: 'Lao PDR', iso2: 'LA', riskTier: 'HIGH', reason: 'FATF Increased Monitoring', listType: 'greylist' },
  { country: 'Lebanon', iso2: 'LB', riskTier: 'HIGH', reason: 'FATF Increased Monitoring', listType: 'greylist' },
  { country: 'Nepal', iso2: 'NP', riskTier: 'HIGH', reason: 'FATF Increased Monitoring', listType: 'greylist' },
  { country: 'Papua New Guinea', iso2: 'PG', riskTier: 'HIGH', reason: 'FATF Increased Monitoring', listType: 'greylist' },
  { country: 'South Sudan', iso2: 'SS', riskTier: 'HIGH', reason: 'FATF Increased Monitoring', listType: 'greylist' },
  { country: 'Syria', iso2: 'SY', riskTier: 'HIGH', reason: 'FATF Increased Monitoring', listType: 'greylist' },
  { country: 'Venezuela', iso2: 'VE', riskTier: 'HIGH', reason: 'FATF Increased Monitoring', listType: 'greylist' },
  { country: 'Vietnam', iso2: 'VN', riskTier: 'HIGH', reason: 'FATF Increased Monitoring', listType: 'greylist' },
  { country: 'Virgin Islands (UK)', iso2: 'VG', riskTier: 'HIGH', reason: 'FATF Increased Monitoring', listType: 'greylist' },
  { country: 'Yemen', iso2: 'YE', riskTier: 'HIGH', reason: 'FATF Increased Monitoring', listType: 'greylist' },
];

// Both statements were issued on this date. Do not derive it from the clock.
const SNAPSHOT_AS_OF = '2026-10-30';
const PUBLICATION_DATE = new Date(SNAPSHOT_AS_OF).toLocaleDateString('en-GB', {
  day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC',
}).toLowerCase();

/** Strip HTML tags and collapse whitespace. */
export function stripHtml(html: string): string {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;|&#160;/gi, ' ')
    .replace(/&apos;|&#39;|&#x27;|&#8217;|&rsquo;|’/gi, "'")
    .replace(/&ndash;|&mdash;|&#8211;|[–—]/gi, '-')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

/**
 * Resolve a jurisdiction cell to its ISO2 code.
 * A two-letter code is only accepted when the page prints it in upper case,
 * so ordinary English words ("of", "in") are never mistaken for a country.
 */
function lookupIso2(text: string): string | undefined {
  const mapped = COUNTRY_NAME_TO_ISO2[text];
  if (mapped) return mapped;
  if (/^[A-Z]{2}$/.test(text)) return text.toUpperCase();
  return undefined;
}

/**
 * Extract the jurisdictions a FATF page lists.
 *
 * [Audit 2026-12-07 #08 P2] Only *structural* elements are inspected
 * (strong/b/td/th/li/h2-h5). Prose mentions of a country (e.g. "as Iran
 * explained ...") are therefore not mistaken for a listed jurisdiction,
 * while an actual list entry is.
 */
export function extractStructuralJurisdictions(html: string): string[] {
  const found: string[] = [];
  const elementRe = /<(strong|b|td|th|li|h2|h3|h4|h5)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  let match: RegExpExecArray | null;
  while ((match = elementRe.exec(String(html || ''))) !== null) {
    const raw = match[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    if (!raw) continue;
    const iso2 = lookupIso2(raw.toLowerCase()) ?? lookupIso2(raw);
    if (iso2) found.push(iso2);
  }
  return found;
}

/**
 * Compare a fetched FATF page against the built-in list.
 * Returns a list of human-readable problems; empty means "still current".
 */
export function verifyList(
  label: string,
  html: string,
  expected: FATFCountry[],
): string[] {
  // Only inspect the named section of FATF's current index. Dated articles
  // also mention removed jurisdictions and cannot establish current status.
  const title = label === 'blacklist'
    ? 'high-risk jurisdictions subject to a call for action'
    : 'jurisdictions under increased monitoring';
  const sections = String(html || '')
    .replace(/<(script|style|nav|footer)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .split(/<h2\b[^>]*>/i).slice(1);
  const section = sections.find(part => stripHtml(part.split(/<\/h2>/i)[0]).trim().startsWith(title));
  if (!section) return [`${label}: missing current-list section`];

  const entries = [...section.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)]
    .map(match => stripHtml(match[1]).trim()).filter(Boolean);
  const statement = `${title} - ${PUBLICATION_DATE}`;
  if (!entries.includes(statement)) return [`${label}: statement date differs from ${SNAPSHOT_AS_OF}`];

  const listed = entries.filter(entry => entry !== statement).map(lookupIso2);
  const expectedCodes = new Set(expected.map(country => country.iso2));
  if (listed.length !== expectedCodes.size || new Set(listed).size !== expectedCodes.size ||
      listed.some(code => !code || !expectedCodes.has(code))) {
    return [`${label}: published jurisdictions differ from the dated snapshot`];
  }
  return [];
}

/**
 * FATFCollector — returns country-level FATF risk data.
 *
 * FATF updates its lists 3× per year (Feb / Jun / Oct plenaries).
 * We ship hardcoded data and optionally verify against the FATF website.
 */
export class FATFCollector {
  private blacklistUrl: string;
  private greylistUrl: string;
  private useFallback: boolean;

  constructor(opts?: { blacklistUrl?: string; greylistUrl?: string; useFallback?: boolean }) {
    this.blacklistUrl = opts?.blacklistUrl ?? config.fatf.blacklistUrl;
    this.greylistUrl = opts?.greylistUrl ?? config.fatf.greylistUrl;
    this.useFallback = opts?.useFallback ?? config.fatf.useFallback;
  }

  /**
   * Return hardcoded blacklist + greylist.
   * This is the primary method — FATF only changes 3× per year.
   */
  collect(): FATFCountry[] {
    return this.snapshot(false);
  }

  private snapshot(onlineVerified: boolean): FATFCountry[] {
    logger.info('FATFCollector: using dated snapshot', {
      source: onlineVerified ? 'verified-snapshot' : 'local-snapshot',
      onlineVerified,
      asOf: SNAPSHOT_AS_OF,
      blacklist: FATF_BLACKLIST.length,
      greylist: FATF_GREYLIST.length,
    });
    return [...FATF_BLACKLIST, ...FATF_GREYLIST].map(row => ({ ...row, onlineVerified }));
  }

  /**
   * Return only the blacklist (Call for Action).
   */
  collectBlacklist(): FATFCountry[] {
    return FATF_BLACKLIST.map(row => ({ ...row }));
  }

  /**
   * Return only the greylist (Increased Monitoring).
   */
  collectGreylist(): FATFCountry[] {
    return FATF_GREYLIST.map(row => ({ ...row }));
  }

  /**
   * Fetch the FATF pages and verify the hardcoded list is still current.
   *
   * [Audit 2026-12-07 #08 P2] The previous implementation only checked
   * whether the two pages contained the substrings "DPRK" and "Algeria".
   * That is not a list check: it cannot notice a jurisdiction being *added*
   * (the exact case the verification exists for) and it cannot notice one
   * being removed. The pages are now parsed and compared in both directions.
   *
   * The mismatch branch is also fail-closed now: with useFallback=false the
   * collector throws instead of returning a possibly outdated built-in list.
   *
   * @returns FATFCountry[] — verified or fallback list
   */
  async collectOnline(): Promise<FATFCountry[]> {
    let blackHtml: string;
    let greyHtml: string;

    try {
      logger.info('FATFCollector: verifying lists online...');
      const fetch = (url: string) => safeAxiosGet<string>(url, { timeout: 15000, responseType: 'text' });
      blackHtml = await fetch(this.blacklistUrl);
      greyHtml = this.greylistUrl === this.blacklistUrl ? blackHtml : await fetch(this.greylistUrl);
    } catch (err) {
      logger.warn('FATFCollector: failed to fetch one or both FATF pages', { error: (err as Error).message });
      if (!this.useFallback) {
        throw new Error(
          `FATF online verification failed and useFallback=false: ${(err as Error).message}`
        );
      }
      return this.collect();
    }

    const problems = [
      ...verifyList('blacklist', blackHtml, FATF_BLACKLIST),
      ...verifyList('greylist', greyHtml, FATF_GREYLIST),
    ];

    if (problems.length === 0) return this.snapshot(true);

    logger.warn('FATFCollector: online content mismatch — FATF lists may have changed.', { problems });

    // [Audit 2026-12-07 #08 P2] 名单对不上时 fail closed：
    // useFallback=false 表示「不要用可能过期的内置名单」，
    // 之前这条分支只打了一条 warning 就照样返回内置名单。
    if (!this.useFallback) {
      throw new Error(
        'FATF online verification failed and useFallback=false: ' + problems.join('; ')
      );
    }

    return this.collect();
  }

  /**
   * Build a quick lookup Map keyed by ISO2 code.
   */
  toMap(countries?: FATFCountry[]): Map<string, FATFCountry> {
    const list = countries ?? this.collect();
    const map = new Map<string, FATFCountry>();
    for (const c of list) {
      map.set(c.iso2, c);
    }
    return map;
  }
}

export default FATFCollector;
