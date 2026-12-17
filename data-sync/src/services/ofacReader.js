'use strict';

const { createHash } = require('node:crypto');
const sax = require('sax');
const { maxXmlBytes } = require('./ofacArchive');

function reader(facts, requirePublication = false) {
  const xml = sax.parser(true, { strictEntities: true });
  const types = new Map();
  const addresses = new Set();
  let field, text = '';
  let depth = 0;
  let partyId = null, profileId = null;
  const code = value => /^[A-Za-z0-9_.:-]{1,80}$/.test(value ?? '') ? value : null;
  let rootSeen = false;
  let issue, part, issuedOn;
  function rejectPublication() { throw Error('Invalid OFAC publication date or envelope'); }
  // SAX resets its error state at close. Surface end-of-stream errors immediately.
  xml.onerror = error => { throw error; };
  xml.ondoctype = () => { throw Error('Unexpected DOCTYPE in OFAC XML'); };
  xml.onopentag = ({ name, attributes }) => {
    if (!depth) {
      if (rootSeen) throw Error('Multiple roots in OFAC XML');
      if (requirePublication && name !== 'Sanctions') rejectPublication();
      rootSeen = true;
    }
    if (++depth > 128) throw Error('OFAC XML nesting limit exceeded');
    if (requirePublication && depth === 2 && name === 'DateOfIssue') {
      if (issuedOn || attributes.CalendarTypeID !== '1') rejectPublication();
      issue = {};
    } else if (issue) {
      if (depth !== 3 || !['Year', 'Month', 'Day'].includes(name) || Object.hasOwn(issue, name)) rejectPublication();
      part = name;
      issue[part] = '';
    }
    if (name === 'DistinctParty') partyId = code(attributes.FixedRef ?? attributes.ID);
    if (name === 'Profile') profileId = code(attributes.ID);
    if (field) {
      if (name === 'Feature' || name === 'FeatureType') throw Error('Nested OFAC feature');
      text += ' ';
    } else if (name === 'FeatureType') {
      if (!attributes.ID || types.has(attributes.ID)) throw Error('Invalid or duplicate OFAC feature type');
      field = { name, id: attributes.ID };
    } else if (name === 'Feature') {
      // Never certify a partial list when the dictionary is incomplete or out of order.
      if (!types.has(attributes.FeatureTypeID)) throw Error('Unknown OFAC feature type');
      const currency = types.get(attributes.FeatureTypeID);
      if (currency) field = {
        name, record_id: partyId ?? profileId, profile_id: profileId,
        feature_id: code(attributes.ID), feature_type: code(attributes.FeatureTypeID),
        asset: currency.asset, effective_at: null,
      };
    }
  };
  xml.ontext = xml.oncdata = value => {
    if (issue && part) {
      issue[part] += value;
      if (issue[part].length > 32) rejectPublication();
    } else if (issue && value.trim()) rejectPublication();
    if (!field) return;
    text += value;
    if (text.length > 128 * 1024) throw Error('OFAC feature exceeds text limit');
  };
  xml.onclosetag = name => {
    depth--;
    if (issue && depth === 2) part = null;
    if (issue && depth === 1) {
      const date = [issue.Year, issue.Month, issue.Day].map(v => v?.trim().padStart(2, '0')).join('-');
      if (!/^\d{4}-\d\d-\d\d$/.test(date) || !Number.isFinite(Date.parse(date)) ||
          !new Date(date).toISOString().startsWith(date) || Date.parse(date) > Date.now()) rejectPublication();
      issuedOn = date;
      issue = null;
    }
    if (name === 'DistinctParty') partyId = null;
    if (name === 'Profile') profileId = null;
    if (!field) return;
    if (field.name !== name) {
      text += ' ';
      return;
    }
    if (name === 'FeatureType') {
      const label = text.trim();
      types.set(field.id, label.startsWith('Digital Currency Address')
        ? { asset: /^Digital Currency Address\s*-\s*([A-Z0-9]{2,16})$/.exec(label)?.[1] ?? null }
        : null);
    } else {
      // The suffix prevents a 64-digit hash from being truncated to an address.
      for (const match of text.matchAll(/0x[a-fA-F0-9]{40}(?=0x|[^a-fA-F0-9]|$)/g)) {
        const address = match[0].toLowerCase();
        addresses.add(address);
        if (facts) {
          const links = facts[address] ??= [];
          if (links.at(-1) !== field) links.push(field);
        }
      }
    }
    field = null;
    text = '';
  };
  return {
    get issuedOn() { return issuedOn; },
    write: part => xml.write(part),
    finish() {
      xml.close();
      if (!rootSeen || depth !== 0 || field) throw Error('Missing or unclosed OFAC XML element');
      if (requirePublication && !issuedOn) rejectPublication();
      return [...addresses];
    },
  };
}

function extractEvmAddresses(xml) {
  const parser = reader();
  parser.write(xml);
  return parser.finish();
}

async function readOfacEvidence(stream, expectedDigest, { requirePublication = false } = {}) {
  const facts = {};
  const parser = reader(facts, requirePublication);
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const hash = createHash('sha256');
  let bytes = 0;
  for await (const chunk of stream) {
    bytes += chunk.length;
    if (bytes > maxXmlBytes) throw Error('OFAC XML exceeds byte limit');
    hash.update(chunk);
    parser.write(decoder.decode(chunk, { stream: true }));
  }
  parser.write(decoder.decode());
  const sha256 = hash.digest('hex');
  if (expectedDigest && sha256 !== expectedDigest) throw Error('OFAC XML digest changed');
  return { addresses: parser.finish(), facts, sha256, issuedOn: parser.issuedOn };
}

async function readOfacAddresses(stream, expectedDigest) {
  return (await readOfacEvidence(stream, expectedDigest)).addresses;
}

module.exports = { readOfacEvidence, readOfacAddresses, extractEvmAddresses };
