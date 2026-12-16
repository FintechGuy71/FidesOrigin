import { deepStrictEqual, ok } from 'node:assert/strict';
import { COUNTRY_NAME_TO_ISO2, isAssignedIso2 } from './countries';
import {
  FATFCountry, WeeklyVerification, VALID_UNTIL, checkTreasury, fatfSnapshot, fiuSections,
  listEntries, publication, statementLink, stripHtml, visibleArticle, weeklyDocuments,
} from './fatf-lists';

// https://www.fatf-gafi.org/en/calendars/events.html (reviewed 2026-12-16).
// These bound possible publication dates. They do not establish an issue date.
// From the final start onward both the current and next plenary must be
// present in a fresh official calendar. Never infer a date from the cadence.
const plenaries = [
  [VALID_UNTIL.slice(0, 10), '2027-02-26'],
  ['2027-06-21', '2027-06-25'],
  ['2027-10-18', '2027-10-22'],
  ['2028-02-14', '2028-02-18'],
  ['2028-06-19', '2028-06-23'],
  ['2028-10-23', '2028-10-27'],
];

const day = 86_400_000;

// The October 2025 and February 2026 headings on the published calendar
// actually describe 2028 events. Use the labelled start/end fields only.
function onlinePlenaries(html: string): string[][] {
  const article = visibleArticle(html);
  const titles = [...article.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi)];
  ok(titles.length === 1 && stripHtml(titles[0][1]).trim() === 'event calendar', 'Unexpected FATF calendar');
  const calendar = article.split(/<\/h1>/i)[1].split(/<\/main>|<h6\b/i)[0];
  const events = calendar.split(/<h3\b[^>]*>/i).slice(1);
  ok(events.length > 1 && events.length === stripHtml(calendar).match(/\bstart date\b/g)?.length,
    'Unexpected FATF event structure');
  const dates: string[][] = [];
  for (const event of events) {
    const [heading, body] = event.split(/<\/h3>/i);
    const title = stripHtml(heading).trim();
    const fields = stripHtml(body).trim();
    const record = fields.match(/^(?:(?:feb(?:ruary)?|jun(?:e)?|oct(?:ober)?) \d{4} )?start date (\d{4}-\d\d-\d\d) 00:00 end date (\d{4}-\d\d-\d\d) 00:00 meeting (.+?) fatf\/fsrb\/other ([a-z -]+)$/);
    ok(record, 'Unrecognised FATF calendar fields');
    const [, start, end, meeting, organiser] = record;
    if (!title.includes('fatf plenary') && !meeting.includes('fatf plenary') &&
        !(organiser === 'fatf' && (title + ' ' + meeting).includes('plenary'))) continue;
    ok(organiser === 'fatf' && /^fatf plenary\b/.test(title) &&
      /^fatf plenary and working group meetings(?:, [\p{L} ,.()'-]+)?$/u.test(meeting) &&
      !/cancel|postpon|reschedul|tentative/.test(title + ' ' + meeting), 'Ambiguous FATF plenary');
    const monday = new Date(start);
    ok(/^\d{4}-(02|06|10)-\d\d$/.test(start) && monday.getUTCDay() === 1 &&
      monday.toISOString().slice(0, 10) === start && end.slice(0, 7) === start.slice(0, 7) &&
      new Date(monday.getTime() + 4 * day).toISOString().slice(0, 10) === end, 'Invalid plenary dates');
    const pinned = plenaries.find(([known]) => known.slice(0, 7) === start.slice(0, 7));
    if (pinned) deepStrictEqual([start, end], pinned, 'Reviewed plenary dates changed');
    const prior = dates.at(-1);
    if (prior) {
      const previous = new Date(prior[0]);
      const gap = (monday.getTime() - previous.getTime()) / day;
      ok(monday.getUTCMonth() === (previous.getUTCMonth() + 4) % 12 &&
        gap >= 98 && gap <= 140, 'Missing, duplicate or out-of-order FATF plenary');
    }
    dates.push([start, end]);
  }
  return dates;
}

function jurisdiction(name: string): string {
  const code = COUNTRY_NAME_TO_ISO2[name];
  ok(isAssignedIso2(code), 'Unknown FATF jurisdiction');
  return code;
}

const titles = {
  blacklist: 'high-risk jurisdictions subject to a call for action',
  greylist: 'jurisdictions under increased monitoring',
};

function readSection(sections: string[], listType: FATFCountry['listType'], [start, end]: string[]) {
  const title = titles[listType];
  const matches = sections.filter(s => stripHtml(s.split(/<\/h2>/i)[0]).trim().startsWith(title));
  ok(matches.length === 1, 'Missing or ambiguous current FATF section');
  const heading = stripHtml(matches[0].split(/<\/h2>/i)[0]).trim().replace(/&quot;|[“”]/g, '"');
  const name = listType === 'blacklist' ? 'black' : 'grey';
  ok(heading === title || heading === title + ' (i.e. "' + name + ' list")', 'Unexpected FATF heading');
  const [statement, ...names] = listEntries(matches[0]);
  ok(names.length > 0 && statement.startsWith(title + ' - '), 'Missing FATF statement');
  // Only accept a date actually printed by the index, in canonical English.
  const issued = Date.parse(statement.slice(title.length + 3) + ' 00:00:00 GMT');
  ok(issued >= Date.parse(start) && issued <= Date.parse(end) && issued <= Date.now(),
    'Unexpected FATF publication date');
  const asOf = new Date(issued).toISOString().slice(0, 10);
  const { date, statements } = publication(asOf);
  ok(statement === title + ' - ' + date, 'Invalid FATF statement date');
  const entry = matches[0].match(/<li\b[^>]*>([\s\S]*?)<\/li>/i)?.[1] ?? '';
  ok(statementLink(entry, statements[listType], title, date, true) &&
    statementLink(matches[0], statements[listType], title, date, true),
    'Unexpected official FATF statement link');
  const rows = names.map((country): FATFCountry => ({
    country, iso2: jurisdiction(country), listType,
    riskTier: listType === 'blacklist' ? 'CRITICAL' : 'HIGH', reason: title,
  }));
  return { asOf, rows, codes: rows.map(row => row.iso2).sort() };
}

/** Only the GitHub weekly input reader may opt into later issues. */
export async function collectWeeklyIssue(): Promise<FATFCountry[]> {
  const now = Date.now();
  ok(now >= Date.parse(VALID_UNTIL), 'Outside FATF publication window');
  const needsCalendar = now >= Date.parse(plenaries[plenaries.length - 1][0]);
  const { index, treasury, fiu, calendar } = await weeklyDocuments(needsCalendar);
  const windows = calendar ? onlinePlenaries(calendar.data) : plenaries;
  const current = windows.findIndex(([start], i) => now >= Date.parse(start) &&
    i + 1 < windows.length && now < Date.parse(windows[i + 1][0]));
  if (current < 0) throw new Error('No reviewed FATF publication window');
  const validUntil = new Date(windows[current + 1][0]).toISOString();
  const sections = visibleArticle(index.data).split(/<h2\b[^>]*>/i).slice(1);
  const black = readSection(sections, 'blacklist', windows[current]);
  const grey = readSection(sections, 'greylist', windows[current]);
  const asOf = black.asOf;
  ok(asOf === grey.asOf, 'Mixed FATF statement dates');
  const rows = [...black.rows, ...grey.rows];
  ok(new Set(rows.map(row => row.iso2)).size === rows.length, 'Duplicate FATF jurisdiction');
  ok(fatfSnapshot().every(approved =>
    rows.some(row => row.iso2 === approved.iso2 && row.listType === approved.listType)),
    'A reviewed FATF classification changed');

  checkTreasury(treasury.data, asOf, black.rows, grey.rows);
  const copy = fiuSections(fiu.data, asOf);
  const countermeasures = copy.countermeasures.map(jurisdiction);
  const enhanced = copy.enhanced.map(jurisdiction);
  ok(!copy.removed.length && countermeasures.includes('KP') && countermeasures.includes('IR') &&
    enhanced.includes('MM'), 'Removed or reclassified FIU jurisdiction');
  deepStrictEqual([...countermeasures, ...enhanced].sort(), black.codes, 'FIU blacklist differs');
  deepStrictEqual(copy.greylist.map(jurisdiction).sort(), grey.codes, 'FIU greylist differs');

  const checked = Date.now();
  ok(checked >= Date.parse(asOf) && checked < Date.parse(validUntil), 'FATF publication window expired');
  const verification: WeeklyVerification = {
    source: 'fatf-index+hm-treasury+anguilla-fiu', asOf, validUntil,
    checkedAt: new Date(checked).toISOString(),
    documents: [index.evidence, treasury.evidence, fiu.evidence, ...(calendar ? [calendar.evidence] : [])],
    issue: { blacklist: black.codes, greylist: grey.codes, statements: publication(asOf).statements },
  };
  return rows.map(row => ({ ...row, onlineVerified: true, verification }));
}
