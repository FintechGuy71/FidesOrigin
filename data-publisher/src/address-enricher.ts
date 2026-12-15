import { FATFCountry } from './fatf-collector';
import { OpenSanctionsEntry } from './opensanctions-collector';
// [Audit 2026-12-07 #08 P2] 国名 → ISO2 映射统一到 ./countries。
import { countryNameToIso2, isAssignedIso2 } from './countries';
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

    const result = new Map<string, AddressJurisdiction>();
    let boosted = 0;

    for (const entry of ofacEntries) {
      // Determine the primary country for this entity
      // [Audit 2026-12-07 #08 P2] FATF 相关度现在参与选择（见 pickPrimaryCountry）。
      const iso2 = this.pickPrimaryCountry(entry.countries, fatfMap);

      let fatfLevel: 'blacklist' | 'greylist' | 'none' = 'none';
      let boostedTier: 'CRITICAL' | 'HIGH' | 'MEDIUM' = 'MEDIUM'; // default OFAC sanctions tier

      if (iso2) {
        const fc = fatfMap.get(iso2.toUpperCase());
        if (fc) {
          fatfLevel = fc.listType;
          boostedTier = fc.riskTier; // CRITICAL for blacklist, HIGH for greylist
          boosted++;
        }
      }

      // Emit one entry per crypto address
      for (const ca of entry.cryptoAddresses) {
        if (!ca.address || typeof ca.address !== 'string') continue;
        const addr = ca.address.toLowerCase().trim();
        if (!addr) continue;

        // If address already in result, keep the higher risk
        const existing = result.get(addr);
        const newTier = this.tierRank(boostedTier);
        if (existing && existing.boostedTier && this.tierRank(existing.boostedTier) >= newTier) {
          continue; // existing is equal or higher
        }

        result.set(addr, {
          address: addr,
          iso2,
          source: entry.dataSource,
          entityName: entry.name,
          fatfLevel,
          onlineVerified,
          boostedTier,
        });
      }
    }

    logger.info('AddressEnricher: enrichment complete', {
      inputEntries: ofacEntries.length,
      outputAddresses: result.size,
      fatfBoosted: boosted,
    });

    return result;
  }

  /**
   * Pick the most likely primary country from a list.
   *
   * [Audit 2026-12-07 #08 P2] The previous implementation returned the *first*
   * two-letter country code it found. A sanctioned entity usually carries
   * several countries (jurisdiction of incorporation, nationality, address),
   * and the order in the OpenSanctions payload has nothing to do with FATF
   * relevance — so an entity registered in a blacklisted jurisdiction but
   * listed with another country first was never FATF-boosted.
   *
   * The candidates are now ranked by FATF relevance (blacklist > greylist >
   * not listed) and the original order is used as the tie-breaker.
   */
  private pickPrimaryCountry(
    countries: string[],
    fatfMap: Map<string, FATFCountry>,
  ): string | undefined {
    if (!countries || countries.length === 0) return undefined;

    const candidates: string[] = [];
    for (const c of countries) {
      const trimmed = (c || '').trim();
      if (!trimmed) continue;
      const iso2 = /^[A-Za-z]{2}$/.test(trimmed)
        ? trimmed.toUpperCase()
        : countryNameToIso2(trimmed);
      if (isAssignedIso2(iso2)) candidates.push(iso2);
    }
    if (candidates.length === 0) return undefined;

    const rank = (iso2: string): number => {
      const listType = fatfMap.get(iso2)?.listType;
      if (listType === 'blacklist') return 0;
      if (listType === 'greylist') return 1;
      return 2;
    };

    let best = candidates[0];
    let bestRank = rank(best);
    for (const iso2 of candidates) {
      const r = rank(iso2);
      if (r < bestRank) {
        best = iso2;
        bestRank = r;
      }
    }
    return best;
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
