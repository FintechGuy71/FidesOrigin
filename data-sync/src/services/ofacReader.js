'use strict';

const { createHash } = require('node:crypto');
const sax = require('sax');
const { maxXmlBytes } = require('./ofacArchive');

function reader() {
  const xml = sax.parser(true, { strictEntities: true });
  const types = new Set();
  const addresses = new Set();
  let field, text = '';
  let depth = 0;
  xml.ondoctype = () => { throw Error('Unexpected DOCTYPE in OFAC XML'); };
  xml.onopentag = ({ name, attributes }) => {
    if (++depth > 128) throw Error('OFAC XML nesting limit exceeded');
    if (field) {
      if (name === 'Feature' || name === 'FeatureType') throw Error('Nested OFAC feature');
      text += ' ';
    } else if (name === 'FeatureType' && attributes.ID) {
      field = { name, id: attributes.ID };
    } else if (name === 'Feature' && types.has(attributes.FeatureTypeID)) {
      field = { name };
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
      if (text.trim().startsWith('Digital Currency Address')) types.add(field.id);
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
      if (depth !== 0 || field) throw Error('Unclosed OFAC XML element');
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
