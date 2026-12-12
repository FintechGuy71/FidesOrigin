/**
 * Country name → ISO 3166-1 alpha-2 mapping — the single source of truth.
 *
 * [Audit 2026-12-07 #08 P2] Two divergent copies of this map existed:
 * address-enricher.ts (39 entries) and ofac-fetcher.ts (59 entries). A country
 * known to one but not the other silently produced a non-ISO2 "country" value
 * on the OFAC path, so the FATF cross-reference missed the jurisdiction.
 *
 * The map below is the union of both copies. It is intentionally limited to
 * the jurisdictions that appear in the FATF lists and in the OFAC SDN feed;
 * for a complete mapping install `i18n-iso-countries`.
 */

/** Country name (lower-cased) → ISO 3166-1 alpha-2. */
export const COUNTRY_NAME_TO_ISO2: Record<string, string> = {
  'north korea': 'KP',
  'dprk': 'KP',
  "democratic people's republic of korea": 'KP',
  "korea, democratic people's republic of": 'KP',
  'iran': 'IR',
  'iran (islamic republic of)': 'IR',
  'myanmar': 'MM',
  'burma': 'MM',
  'algeria': 'DZ',
  'angola': 'AO',
  'bolivia': 'BO',
  'bolivia, plurinational state of': 'BO',
  'bosnia and herzegovina': 'BA',
  'bulgaria': 'BG',
  'cameroon': 'CM',
  "cote d'ivoire": 'CI',
  "côte d'ivoire": 'CI',
  'ivory coast': 'CI',
  'ivoire': 'CI',
  'congo, democratic republic of the': 'CD',
  'democratic republic of the congo': 'CD',
  'dr congo': 'CD',
  'haiti': 'HT',
  'iraq': 'IQ',
  'kenya': 'KE',
  'kuwait': 'KW',
  'lao pdr': 'LA',
  'laos': 'LA',
  "lao people's democratic republic": 'LA',
  'lebanon': 'LB',
  'monaco': 'MC',
  'namibia': 'NA',
  'nepal': 'NP',
  'papua new guinea': 'PG',
  'south sudan': 'SS',
  'syria': 'SY',
  'syrian arab republic': 'SY',
  'venezuela': 'VE',
  'venezuela, bolivarian republic of': 'VE',
  'vietnam': 'VN',
  'virgin islands (uk)': 'VG',
  'virgin islands (british)': 'VG',
  'british virgin islands': 'VG',
  'virgin islands, british': 'VG',
  'yemen': 'YE',
  'russia': 'RU',
  'russian federation': 'RU',
  'cuba': 'CU',
  'sudan': 'SD',
  'libya': 'LY',
  'zimbabwe': 'ZW',
  'afghanistan': 'AF',
  'pakistan': 'PK',
  'china': 'CN',
  "people's republic of china": 'CN',
  'uae': 'AE',
  'united arab emirates': 'AE',
  'turkey': 'TR',
  'türkiye': 'TR',
};

/**
 * Convert a country name to its ISO 3166-1 alpha-2 code.
 * Returns undefined when the name is unknown — callers must not fall back to
 * the raw string, because a non-ISO2 value would silently bypass the FATF
 * jurisdiction lookup.
 */
export function countryNameToIso2(name: string | undefined | null): string | undefined {
  if (typeof name !== 'string') return undefined;
  const key = name.trim().toLowerCase();
  if (!key) return undefined;
  const direct = COUNTRY_NAME_TO_ISO2[key];
  if (direct) return direct;
  // Strip a trailing ", <qualifier>" (e.g. "Venezuela, bolivarian republic of").
  const base = key.split(',')[0].trim();
  return COUNTRY_NAME_TO_ISO2[base];
}

/**
 * Convert a country name to ISO2, falling back to the input when it already
 * is a two-letter code.
 */
export function normalizeCountryName(name: string): string {
  const trimmed = String(name || '').trim();
  if (/^[A-Za-z]{2}$/.test(trimmed)) return trimmed.toUpperCase();
  return countryNameToIso2(trimmed) ?? trimmed;
}

export default { COUNTRY_NAME_TO_ISO2, countryNameToIso2, normalizeCountryName };
