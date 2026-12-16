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
const CALENDAR = 'https://www.fatf-gafi.org/en/calendars/events.html';
const STATEMENTS = 'https://www.fatf-gafi.org/content/fatf-gafi/en/publications/High-risk-and-other-monitored-jurisdictions/';
// Stop before the next plenary begins, even if two sites still serve this issue.
// https://www.fatf-gafi.org/en/calendars/events.html
export const VALID_UNTIL = '2027-02-22T00:00:00.000Z';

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

export interface WeeklyVerification extends Omit<FATFVerification, 'source'> {
  source: 'fatf-index+hm-treasury+anguilla-fiu';
  issue: {
    blacklist: string[];
    greylist: string[];
    statements: { blacklist: string; greylist: string };
  };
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
  verification?: FATFVerification | WeeklyVerification;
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
export function publication(asOf: string) {
  const label = new Date(asOf).toLocaleDateString('en-GB', {
    day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC',
  });
  const period = label.slice(label.indexOf(' ') + 1);
  const slug = period.toLowerCase().replace(' ', '-');
  return { date: label.toLowerCase(), period, statements: {
    blacklist: `${STATEMENTS}call-for-action-${slug}.html`,
    greylist: `${STATEMENTS}increased-monitoring-${slug}.html`,
  } };
}
const PUBLICATION_DATE = publication(SNAPSHOT_AS_OF).date;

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

export function visibleArticle(html: string): string {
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

export function listEntries(html: string): string[] {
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
export function checkTreasury(data: string, asOf = SNAPSHOT_AS_OF,
  blacklist = FATF_BLACKLIST, greylist = FATF_GREYLIST): void {
  const { date, period } = publication(asOf);
  const notice = JSON.parse(data);
  const updated = Date.parse(notice?.public_updated_at);
  const utcTimestamp = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|\+00:00)$/;
  if (notice?.content_id !== '3994501d-ff5d-4d22-925d-34f36dd33f41' ||
      notice.base_path !== TREASURY_PATH || notice.document_type !== 'html_publication' ||
      !(updated >= Date.parse(asOf) && updated <= Date.now()) ||
      (asOf !== SNAPSHOT_AS_OF && (!utcTimestamp.test(notice.public_updated_at) ||
        new Date(updated).toISOString().slice(0, 19) !== notice.public_updated_at.slice(0, 19))) ||
      typeof notice.details?.body !== 'string' ||
      notice.title !== 'Money Laundering Advisory Notice: ' + period) {
    throw new Error('HM Treasury: unexpected notice');
  }
  const sections = visibleArticle(notice.details.body).split('<h2 id="fatf-public-statement">');
  const section = sections[1]?.split('<h2')[0];
  const introduction = `fatf public statement on ${date}, the fatf published the most recent update to its lists`;
  if (sections.length !== 2 || !stripHtml(section).trim().startsWith(introduction)) {
    throw new Error('HM Treasury: missing or different FATF statement date');
  }
  const [lists] = section.split('<p>The following are also subject to financial sanctions measures');
  const groups = [...lists.matchAll(/<h4\b[^>]*>(.*?)<\/h4>\s*<ul>([\s\S]*?)<\/ul>/gi)];
  if (groups.length !== 2 || lists.match(/<ul\b/gi)?.length !== 2 ||
      (asOf !== SNAPSHOT_AS_OF && lists.match(/<h[1-6]\b/gi)?.length !== 2) ||
      stripHtml(groups[0][1]) !== 'jurisdictions under increased monitoring' ||
      stripHtml(groups[1][1]) !== 'high-risk jurisdictions subject to a call for action') {
    throw new Error('HM Treasury: unexpected FATF list headings');
  }
  ensureMatch([
    ...compareEntries('HM Treasury greylist', listEntries(groups[0][2]), greylist),
    ...compareEntries('HM Treasury blacklist', listEntries(groups[1][2]), blacklist),
  ]);
}

export function statementLink(body: string, url: string, title: string, date: string, index = false): boolean {
  const links = [...body.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)]
    .filter(([, attrs, label]) => attrs.includes('/High-risk-and-other-monitored-jurisdictions/') ||
      stripHtml(label).trim().startsWith(title));
  if (links.length !== 1 || stripHtml(links[0][2]).trim() !== title + ' - ' + date) return false;
  // Only a single real href is evidence, never a data attribute or a second destination.
  const attrs = links[0][1];
  const attribute = /\s+([\w:-]+)\s*=\s*("[^"]*"|'[^']*')/g;
  const href = [...attrs.matchAll(attribute)].filter(match => match[1].toLowerCase() === 'href');
  if (attrs.replace(attribute, '').trim() || href.length !== 1) return false;
  const destination = href[0][2].slice(1, -1);
  if (!index) return destination === url;
  const short = url.replace('/content/fatf-gafi', '');
  return [url, short, new URL(url).pathname, new URL(short).pathname].includes(destination);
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

const REMOVED = 'jurisdictions no longer subject to increased monitoring by the fatf';

// A later issue without any removals may omit the empty section entirely.
// Keep every heading for comparison with the two other lists and reject
// unparsed material, removal prose or a missing end-of-statement link.
function checkMonitoringBody(body: string, headings: string[], date: string): void {
  const paragraph = /<(p|h[3-6]|li)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  const end = 'jurisdictions under increased monitoring - ' + date;
  const text = stripHtml(body.replace(/<\/?span\b[^>]*>/gi, '')).trim();
  const prose = headings.includes(REMOVED) ? text.replace(REMOVED, '') : text;
  if (!text.endsWith(end) || stripHtml(body.replace(paragraph, '')).trim() ||
      /\b(no longer|remov\w*|de[- ]?list\w*|withdraw\w*|exits?|exited|dropped|taken off)\b/i.test(prose)) {
    throw new Error('Anguilla FIU: ambiguous monitoring statement');
  }
  for (const [, , content] of body.matchAll(paragraph)) {
    const label = stripHtml(content).trim();
    if (label && !headings.includes(label) && label !== end && !/[.!?:]$/.test(label)) {
      throw new Error('Anguilla FIU: unknown monitoring heading');
    }
  }
}

// Anguilla FIU republishes the two complete statements above older editions.
// The current issue uses bold paragraph headings plus an h3 for DPRK. The
// first heading splits "Jurisdictions" across adjacent inline span elements.
export function fiuSections(html: string, asOf: string) {
  const { date, statements } = publication(asOf);
  const [grey, black, countermeasures, enhanced] = visibleArticle(html)
    .split(/<h2\b[^>]*>/i, 5).slice(1).map(section => {
      const [heading, body] = section.split(/<\/h2>/i);
      const title = stripHtml(heading.replace(/<\/?span\b[^>]*>/gi, '')).trim();
      return { title, body };
    });
  if (grey?.title !== `fatf public statements - jurisdictions under increased monitoring - ${date}` ||
      black?.title !== `fatf public statements on high-risk jurisdictions - ${date}` ||
      !countermeasures?.title.endsWith('apply countermeasures') ||
      !enhanced?.title.includes('apply enhanced due diligence measures') ||
      !statementLink(grey.body, statements.greylist, 'jurisdictions under increased monitoring', date) ||
      !statementLink(enhanced.body, statements.blacklist, 'high-risk jurisdictions subject to a call for action', date)) {
    throw new Error('Anguilla FIU: missing or different current FATF statements');
  }
  const monitored = fiuHeadings(grey.body);
  const removed = monitored.indexOf(REMOVED);
  if (asOf !== SNAPSHOT_AS_OF) {
    const call = ' subject to a fatf call on its members and other jurisdictions to apply ';
    if (countermeasures.title !== 'jurisdictions' + call + 'countermeasures' ||
        enhanced.title !== 'jurisdiction' + call + 'enhanced due diligence measures proportionate to the risks arising from the jurisdiction') {
      throw new Error('Anguilla FIU: unknown high-risk statement sections');
    }
    checkMonitoringBody(grey.body, monitored, date);
  }
  if (monitored[0] !== 'jurisdictions under increased monitoring' ||
      (removed < 1 && asOf === SNAPSHOT_AS_OF) || fiuHeadings(black.body).length) {
    throw new Error('Anguilla FIU: unexpected jurisdiction sections');
  }
  return { greylist: monitored.slice(1, removed < 0 ? undefined : removed),
    removed: removed < 0 ? [] : monitored.slice(removed + 1),
    countermeasures: fiuHeadings(countermeasures.body), enhanced: fiuHeadings(enhanced.body) };
}

function checkFIU(html: string): void {
  const sections = fiuSections(html, SNAPSHOT_AS_OF);
  if (sections.removed.some(name => fatfSnapshot().some(row => row.iso2 === lookupIso2(name)))) {
    throw new Error('Anguilla FIU: unexpected jurisdiction sections');
  }
  ensureMatch([
    ...compareEntries('Anguilla FIU greylist', sections.greylist, FATF_GREYLIST),
    ...compareEntries('Anguilla FIU countermeasures', sections.countermeasures, FATF_BLACKLIST.slice(0, 2)),
    ...compareEntries('Anguilla FIU enhanced diligence', sections.enhanced, FATF_BLACKLIST.slice(2)),
  ]);
}

async function fetchDocument(url: string) {
  const { status, data, headers } = await safeAxiosGetRaw(url, {
    timeout: 15000, responseType: 'text', maxRedirects: 0, maxContentLength: 2 * 1024 * 1024,
    headers: { 'Cache-Control': 'no-cache' },
  });
  const expectedType = url === TREASURY ? 'application/json' : 'text/html';
  if (status !== 200 || headers['cf-mitigated'] === 'challenge' || typeof data !== 'string' ||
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

// Keep the transport private. A later edition has exactly one fixed primary
// index and both republications. Any failure, including a challenge, stops it.
export async function weeklyDocuments(includeCalendar: boolean) {
  const index = await fetchDocument(INDEX);
  const [treasury, fiu, calendar] = await Promise.all([
    fetchDocument(TREASURY), fetchDocument(FIU), includeCalendar ? fetchDocument(CALENDAR) : undefined,
  ]);
  return { index, treasury, fiu, calendar };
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
