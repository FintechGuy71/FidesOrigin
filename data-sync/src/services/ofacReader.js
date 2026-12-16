'use strict';

const { createHash } = require('node:crypto');
const sax = require('sax');
const { maxXmlBytes } = require('./ofacArchive');

function reader() {
  const xml = sax.parser(true, { strictEntities: true });
  const types = new Map();
  const addresses = new Set();
  let field, text = '';
  let depth = 0;
  let rootSeen = false;
  // SAX resets its error state at close. Surface end-of-stream errors immediately.
  xml.onerror = error => { throw error; };
  xml.ondoctype = () => { throw Error('Unexpected DOCTYPE in OFAC XML'); };
  xml.onopentag = ({ name, attributes }) => {
    if (!depth) {
      if (rootSeen) throw Error('Multiple roots in OFAC XML');
      rootSeen = true;
    }
    if (++depth > 128) throw Error('OFAC XML nesting limit exceeded');
    if (field) {
      if (name === 'Feature' || name === 'FeatureType') throw Error('Nested OFAC feature');
      text += ' ';
    } else if (name === 'FeatureType') {
      if (!attributes.ID || types.has(attributes.ID)) throw Error('Invalid or duplicate OFAC feature type');
      field = { name, id: attributes.ID };
    } else if (name === 'Feature') {
      // Never certify a partial list when the dictionary is incomplete or out of order.
      if (!types.has(attributes.FeatureTypeID)) throw Error('Unknown OFAC feature type');
      if (types.get(attributes.FeatureTypeID)) field = { name };
    }
  };
  xml.ontext = xml.oncdata = value => {
    if (!field) return;
    text += value;
    if (text.length > 128 * 1024) throw Error('OFAC feature exceeds text limit');
  };
  xml.onclosetag = name => {
    depth--;
    if (!field) return;
    if (field.name !== name) {
      text += ' ';
      return;
    }
    if (name === 'FeatureType') {
      types.set(field.id, text.trim().startsWith('Digital Currency Address'));
    } else {
      // The suffix prevents a 64-digit hash from being truncated to an address.
      for (const match of text.matchAll(/0x[a-fA-F0-9]{40}(?=0x|[^a-fA-F0-9]|$)/g)) {
        addresses.add(match[0].toLowerCase());
      }
    }
    field = null;
    text = '';
  };
  return {
    write: part => xml.write(part),
    finish() {
      xml.close();
      if (!rootSeen || depth !== 0 || field) throw Error('Missing or unclosed OFAC XML element');
      return [...addresses];
    },
  };
}

function extractEvmAddresses(xml) {
  const parser = reader();
  parser.write(xml);
  return parser.finish();
}

async function readOfacAddresses(stream, expectedDigest) {
  const parser = reader();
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
  if (expectedDigest && hash.digest('hex') !== expectedDigest) throw Error('OFAC XML digest changed');
  return parser.finish();
}

module.exports = { readOfacAddresses, extractEvmAddresses };
