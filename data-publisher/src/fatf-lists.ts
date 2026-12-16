import { createHash } from 'node:crypto';
import { safeAxiosGetRaw } from './safe-http';
import { COUNTRY_NAME_TO_ISO2 } from './countries';

// This module is also used by the independent read-only CLI. Keep it free
// of application config, dotenv, wallet, database and scheduler imports.
const INDEX = 'https://www.fatf-gafi.org/en/countries/black-and-grey-lists.html';
const CONTENT_INDEX = 'https://www.fatf-gafi.org/content/fatf-gafi/en/countries/black-and-grey-lists.html';
const TREASURY_PATH = '/government/publications/money-laundering-advisory-notice-high-risk-third-countries--2'
  + '/money-laundering-advisory-notice-high-risk-third-countries--2';
const TREASURY = 'https://www.gov.uk/api/content' + TREASURY_PATH;
const FIU = 'https://www.fiu.gov.ai/notices/fatf-and-fsrbs-updates';
const STATEMENTS = 'https://www.fatf-gafi.org/content/fatf-gafi/en/publications/High-risk-and-other-monitored-jurisdictions/';
// Stop before the next plenary begins, even if two sites still serve this issue.
// https://www.fatf-gafi.org/en/calendars/events.html
const VALID_UNTIL = '2027-02-22T00:00:00.000Z';

interface DocumentEvidence {
  url: string;
  date: string;
  sha256: string;
}

export interface FATFVerification {
  source: 'fatf-index' | 'hm-treasury+anguilla-fiu';
  asOf: string;
  checkedAt: string;
  validUntil: string;
  documents: DocumentEvidence[];
}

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
  verification?: FATFVerification;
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
export const SNAPSHOT_AS_OF = '2026-10-30';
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

function visibleArticle(html: string): string {
  return String(html || '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<(script|style|nav|footer)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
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
  const sections = visibleArticle(html).split(/<h2\b[^>]*>/i).slice(1);
  const matches = sections.filter(part => stripHtml(part.split(/<\/h2>/i)[0]).trim().startsWith(title));
  if (matches.length !== 1) return [`${label}: missing or ambiguous current-list section`];
  const [section] = matches;

  const entries = listEntries(section);
  const statement = `${title} - ${PUBLICATION_DATE}`;
  if (entries.filter(entry => entry === statement).length !== 1) {
    return [`${label}: statement date differs from ${SNAPSHOT_AS_OF}`];
  }

  return compareEntries(label, entries.filter(entry => entry !== statement), expected);
}

function listEntries(html: string): string[] {
  const items = [...html.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi)];
  if (items.length !== (html.match(/<li\b/gi) ?? []).length) return [];
  return items.map(match => stripHtml(match[1]).trim());
}

function compareEntries(label: string, entries: string[], expected: FATFCountry[]): string[] {
  const listed = entries.map(lookupIso2);
  const expectedCodes = new Set(expected.map(country => country.iso2));
  if (listed.length !== expectedCodes.size || new Set(listed).size !== expectedCodes.size ||
      listed.some(code => !code || !expectedCodes.has(code))) {
    return [`${label}: published jurisdictions differ from the dated snapshot`];
  }
  return [];
}

export function fatfSnapshot(): FATFCountry[] {
  return [...FATF_BLACKLIST, ...FATF_GREYLIST].map(row => ({ ...row }));
}

function ensureMatch(problems: string[]) {
  if (problems.length) throw new Error(problems.join('; '));
}

// HM Treasury's current advisory contains a third list for financial
// sanctions. Only the first list under each FATF heading is in scope.
function checkTreasury(data: string): void {
  const notice = JSON.parse(data);
  const updated = Date.parse(notice?.public_updated_at);
  if (notice?.content_id !== '3994501d-ff5d-4d22-925d-34f36dd33f41' ||
      notice.base_path !== TREASURY_PATH || notice.document_type !== 'html_publication' ||
      !(updated >= Date.parse(SNAPSHOT_AS_OF) && updated <= Date.now()) ||
      typeof notice.details?.body !== 'string' ||
      notice.title !== 'Money Laundering Advisory Notice: October 2026') {
    throw new Error('HM Treasury: unexpected notice');
  }
  const sections = visibleArticle(notice.details.body).split('<h2 id="fatf-public-statement">');
  const section = sections[1]?.split('<h2')[0];
  const introduction = `fatf public statement on ${PUBLICATION_DATE}, the fatf published the most recent update to its lists`;
  if (sections.length !== 2 || !stripHtml(section).trim().startsWith(introduction)) {
    throw new Error('HM Treasury: missing or different FATF statement date');
  }
  const [lists] = section.split('<p>The following are also subject to financial sanctions measures');
  const groups = [...lists.matchAll(/<h4\b[^>]*>(.*?)<\/h4>\s*<ul>([\s\S]*?)<\/ul>/gi)];
  if (groups.length !== 2 || lists.match(/<ul\b/gi)?.length !== 2 ||
      stripHtml(groups[0][1]) !== 'jurisdictions under increased monitoring' ||
      stripHtml(groups[1][1]) !== 'high-risk jurisdictions subject to a call for action') {
    throw new Error('HM Treasury: unexpected FATF list headings');
  }
  ensureMatch([
    ...compareEntries('HM Treasury greylist', listEntries(groups[0][2]), FATF_GREYLIST),
    ...compareEntries('HM Treasury blacklist', listEntries(groups[1][2]), FATF_BLACKLIST),
  ]);
}

function statementLink(body: string, slug: string, title: string): boolean {
  const links = [...body.matchAll(/<a\b[^>]*\bhref="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)]
    .filter(m => m[1].startsWith(STATEMENTS));
  return links.length === 1 && links[0][1] === `${STATEMENTS}${slug}-october-2026.html` &&
    stripHtml(links[0][2]).trim() === `${title} - ${PUBLICATION_DATE}`;
}

function fiuHeadings(body: string): string[] {
  const labels: string[] = [];
  for (const [, tag, content] of body.matchAll(/<(p|h[3-6]|li)\b[^>]*>([\s\S]*?)<\/\1>/gi)) {
    const label = stripHtml(content).trim().replace(/ \(dprk\)$/, '');
    // Include other standalone names even if their styling changes.
    if (/^h/i.test(tag) || /font-weight:\s*700\b|<(?:strong|b)\b/i.test(content) ||
        /^[\p{Letter}()&' -]+$/u.test(label)) labels.push(label);
  }
  return labels;
}

// Anguilla FIU republishes the two complete statements above older editions.
// The current issue uses bold paragraph headings plus an h3 for DPRK. The
// first heading splits "Jurisdictions" across adjacent inline span elements.
function checkFIU(html: string): void {
  const [grey, black, countermeasures, enhanced] = visibleArticle(html)
    .split(/<h2\b[^>]*>/i, 5).slice(1).map(section => {
      const [heading, body] = section.split(/<\/h2>/i);
      const title = stripHtml(heading.replace(/<\/?span\b[^>]*>/gi, '')).trim();
      return { title, body };
    });
  if (grey?.title !== `fatf public statements - jurisdictions under increased monitoring - ${PUBLICATION_DATE}` ||
      black?.title !== `fatf public statements on high-risk jurisdictions - ${PUBLICATION_DATE}` ||
      !countermeasures?.title.endsWith('apply countermeasures') ||
      !enhanced?.title.includes('apply enhanced due diligence measures') ||
      !statementLink(grey.body, 'increased-monitoring', 'jurisdictions under increased monitoring') ||
      !statementLink(enhanced.body, 'call-for-action', 'high-risk jurisdictions subject to a call for action')) {
    throw new Error('Anguilla FIU: missing or different current FATF statements');
  }
  const monitored = fiuHeadings(grey.body);
  const removed = monitored.indexOf('jurisdictions no longer subject to increased monitoring by the fatf');
  if (monitored[0] !== 'jurisdictions under increased monitoring' || removed < 1 || fiuHeadings(black.body).length ||
      monitored.slice(removed + 1).some(name => fatfSnapshot().some(row => row.iso2 === lookupIso2(name)))) {
    throw new Error('Anguilla FIU: unexpected jurisdiction sections');
  }
  ensureMatch([
    ...compareEntries('Anguilla FIU greylist', monitored.slice(1, removed), FATF_GREYLIST),
    ...compareEntries('Anguilla FIU countermeasures', fiuHeadings(countermeasures.body), FATF_BLACKLIST.slice(0, 2)),
    ...compareEntries('Anguilla FIU enhanced diligence', fiuHeadings(enhanced.body), FATF_BLACKLIST.slice(2)),
  ]);
}

async function fetchDocument(url: string) {
  const { status, data, headers } = await safeAxiosGetRaw(url, {
    timeout: 15000, responseType: 'text', maxRedirects: 0, maxContentLength: 2 * 1024 * 1024,
    headers: { 'Cache-Control': 'no-cache' },
  });
  const expectedType = url === TREASURY ? 'application/json' : 'text/html';
  if (status !== 200 || typeof data !== 'string' ||
      headers['content-type']?.split(';')[0].trim().toLowerCase() !== expectedType) {
    throw new Error(`Invalid FATF response from ${new URL(url).hostname}`);
  }
  // HTTP Date and Age are independent of the statement's issue date.
  const time = Date.parse(headers.date);
  const secondsOld = (Date.now() - time) / 1000;
  const age = headers.age ?? '0';
  if (!Number.isFinite(time) || new Date(time).toUTCString() !== headers.date ||
      secondsOld < -300 || secondsOld > 900 || !/^\d+$/.test(age) || Number(age) > 900) {
    throw new Error(`Unusable FATF response time from ${new URL(url).hostname}`);
  }
  const evidence: DocumentEvidence = {
    url, date: headers.date, sha256: createHash('sha256').update(data).digest('hex'),
  };
  return { data, evidence };
}

function checkReviewWindow(): string {
  const now = Date.now();
  if (!(now >= Date.parse(SNAPSHOT_AS_OF) && now < Date.parse(VALID_UNTIL))) {
    throw new Error('FATF statement outside its review window');
  }
  return new Date(now).toISOString();
}

export async function verifyFATFLists(blacklistUrl = INDEX, greylistUrl = INDEX): Promise<FATFVerification> {
  checkReviewWindow();
  if (blacklistUrl !== greylistUrl || ![INDEX, CONTENT_INDEX].includes(blacklistUrl)) {
    throw new Error('FATF verification requires one trusted current-index source');
  }
  let source: FATFVerification['source'] = 'fatf-index';
  let documents: DocumentEvidence[];
  try {
    const index = await fetchDocument(blacklistUrl);
    ensureMatch([
      ...verifyList('blacklist', index.data, FATF_BLACKLIST),
      ...verifyList('greylist', index.data, FATF_GREYLIST),
    ]);
    documents = [index.evidence];
  } catch (err) {
    const response = (err as { response?: { status: number; headers?: Record<string, string> } }).response;
    if (response?.status !== 403 || response.headers?.['cf-mitigated'] !== 'challenge') throw err;
    const [treasury, fiu] = await Promise.all([fetchDocument(TREASURY), fetchDocument(FIU)]);
    checkTreasury(treasury.data);
    checkFIU(fiu.data);
    source = 'hm-treasury+anguilla-fiu';
    documents = [treasury.evidence, fiu.evidence];
  }
  return { source, asOf: SNAPSHOT_AS_OF, checkedAt: checkReviewWindow(), validUntil: VALID_UNTIL, documents };
}
