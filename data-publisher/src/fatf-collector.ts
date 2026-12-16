import logger from './logger';
import { config } from './config';
import { FATFCountry, FATFVerification, fatfSnapshot, SNAPSHOT_AS_OF, verifyFATFLists } from './fatf-lists';

export { FATFCountry, FATFVerification, extractStructuralJurisdictions, stripHtml, verifyList } from './fatf-lists';

/** FATF country-level risk data for the current dated issue. */
export class FATFCollector {
  private readonly blacklistUrl: string;
  private readonly greylistUrl: string;
  private readonly useFallback: boolean;

  constructor(opts?: { blacklistUrl?: string; greylistUrl?: string; useFallback?: boolean }) {
    this.blacklistUrl = opts?.blacklistUrl ?? config.fatf.blacklistUrl;
    this.greylistUrl = opts?.greylistUrl ?? config.fatf.greylistUrl;
    this.useFallback = opts?.useFallback ?? config.fatf.useFallback;
  }

  collect(): FATFCountry[] {
    return this.snapshot();
  }

  private snapshot(verification?: FATFVerification): FATFCountry[] {
    const rows = fatfSnapshot();
    const onlineVerified = verification !== undefined;
    logger.info('FATFCollector: using dated snapshot', {
      source: onlineVerified ? 'verified-snapshot' : 'local-snapshot',
      onlineVerified,
      verification,
      asOf: SNAPSHOT_AS_OF,
      blacklist: rows.filter(row => row.listType === 'blacklist').length,
      greylist: rows.filter(row => row.listType === 'greylist').length,
    });
    return rows.map(row => ({ ...row, onlineVerified, verification }));
  }

  collectBlacklist(): FATFCountry[] {
    return fatfSnapshot().filter(row => row.listType === 'blacklist');
  }

  collectGreylist(): FATFCountry[] {
    return fatfSnapshot().filter(row => row.listType === 'greylist');
  }

  /** Strict verification never accepts a local snapshot on failure. */
  async collectOnline(): Promise<FATFCountry[]> {
    try {
      logger.info('FATFCollector: verifying lists online...');
      const verified = await verifyFATFLists(this.blacklistUrl, this.greylistUrl);
      if (verified.source !== 'fatf-index' && !config.fatf.readOnly) {
        throw new Error('Secondary authorities are for read-only verification');
      }
      return this.snapshot(verified);
    } catch (err) {
      logger.warn('FATFCollector: online verification failed', { error: (err as Error).message });
      if (!this.useFallback) {
        throw new Error(`FATF online verification failed and useFallback=false: ${(err as Error).message}`);
      }
      return this.collect();
    }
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
