import { FATFCountry } from './fatf-collector';
import { OpenSanctionsEntry } from './opensanctions-collector';
// [Audit 2026-12-07 #08 P2] 国名 → ISO2 映射统一到 ./countries。
import { assignedCountry } from './countries';
import logger from './logger';

/**
 * Minimal representation of an OFAC SDN entry containing crypto addresses.
 */
export interface OFACEntry {
  /** Entity name from SDN list. */
  name: string;
  /** Entity type (individual, organization, etc.). */
  type: string;
  /** ISO 3166-1 alpha-2 country code if known. */
  country?: string;
  /** List of cryptocurrency addresses associated with this entity. */
  cryptoAddresses: { currency?: string; address: string }[];
  /** Sanctions program (e.g. "IRAN", "DPRK"). */
  program?: string;
  /** Original data source. */
  source: string;
}

/**
 * Address-level jurisdiction enrichment result.
 * Combines OFAC sanctions data with FATF country risk tiers.
 */
export interface AddressJurisdiction {
  /** Blockchain address (lowercase, 0x-prefixed). */
  address: string;
  /** ISO 3166-1 alpha-2 country code if known. */
  iso2?: string;
  /** Data source (e.g. "OpenSanctions-OFAC-SDN"). */
  source: string;
  /** Sanctioned entity name. */
  entityName?: string;
  /** FATF list level for the associated country. */
  fatfLevel?: 'blacklist' | 'greylist' | 'none';
  /** Also required for a verified absence from both lists. */
  onlineVerified: boolean;
  /** Final boosted risk tier after FATF cross-check. */
  boostedTier?: 'CRITICAL' | 'HIGH' | 'MEDIUM';
}

/**
 * AddressEnricher — cross-references OFAC SDN address data with FATF country lists.
 *
 * - Address in FATF **blacklist** country → CRITICAL
 * - Address in FATF **greylist** country → HIGH
 * - Address in OFAC SDN but not in any FATF list → MEDIUM (default sanctions tier)
 */
export class AddressEnricher {
  /**
   * Enrich a list of OFAC / OpenSanctions entries with FATF jurisdiction data.
   *
   * @param ofacEntries — entries from OpenSanctionsCollector
   * @param fatfCountries — entries from FATFCollector
   * @returns Map<address, AddressJurisdiction>
   */
  enrich(
    ofacEntries: OpenSanctionsEntry[],
    fatfCountries: FATFCountry[],
  ): Map<string, AddressJurisdiction> {
    // Build FATF lookup: iso2 → FATFCountry
    const fatfMap = new Map<string, FATFCountry>();
    const onlineVerified = fatfCountries.length > 0 && fatfCountries.every(fc => fc.onlineVerified === true);
    for (const fc of fatfCountries) {
      fatfMap.set(fc.iso2.toUpperCase(), fc);
    }

    // A risk association can raise the screening tier. It cannot resolve competing
    // jurisdictions. Aggregate across holders and records before assigning a country.
    const groups = new Map<string, { entry: OpenSanctionsEntry; codes: Set<string>; unresolved: boolean }>();
    for (const entry of ofacEntries) {
      const codes = new Set<string>();
      for (const c of entry.countries ?? []) {
        const iso = assignedCountry(c);
        if (iso) codes.add(iso);
      }
      for (const ca of entry.cryptoAddresses) {
        if (typeof ca.address !== 'string') continue;
        const address = ca.address.toLowerCase().trim();
        if (!address) continue;
        const group = groups.get(address) ?? { entry, codes: new Set<string>(), unresolved: false };
        if (!codes.size || entry.unresolvedHolder) group.unresolved = true;
        if (group.entry.dataSource !== entry.dataSource) throw new Error('Conflicting jurisdiction sources');
        for (const code of codes) group.codes.add(code);
        groups.set(address, group);
      }
    }

    const result = new Map<string, AddressJurisdiction>();
    let boosted = 0, ambiguous = 0, missing = 0;
    for (const [address, { entry, codes, unresolved }] of groups) {
      let strongest: FATFCountry | undefined;
      for (const code of codes) {
        const match = fatfMap.get(code);
        if (match && (!strongest || this.tierRank(match.riskTier) > this.tierRank(strongest.riskTier))) {
          strongest = match;
        }
      }
      if (strongest) boosted++;
      if (codes.size > 1) ambiguous++;
      if (codes.size < 2 && unresolved) missing++;
      result.set(address, {
        address,
        iso2: !unresolved && codes.size === 1 ? [...codes][0] : undefined,
        source: entry.dataSource,
        entityName: entry.name,
        fatfLevel: strongest?.listType ?? 'none',
        onlineVerified,
        boostedTier: strongest?.riskTier ?? 'MEDIUM',
      });
    }

    logger.info('AddressEnricher: enrichment complete', {
      inputEntries: ofacEntries.length, outputAddresses: result.size,
      fatfBoosted: boosted, ambiguous, missing,
    });
    return result;
  }

  /**
   * Convert tier string to numeric rank for comparison.
   */
  private tierRank(tier: string): number {
    switch (tier) {
      case 'CRITICAL': return 4;
      case 'HIGH': return 3;
      case 'MEDIUM': return 2;
      default: return 1;
    }
  }
}


export default AddressEnricher;
