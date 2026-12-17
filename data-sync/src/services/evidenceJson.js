'use strict';

// JSON.parse keeps the last value of repeated keys. Count object separators
// in bounded JSON input, then compare with all surviving own keys. Escaped and
// plain spellings of the same key are the same field after decoding.
function parseEvidenceJson(text) {
  let members = 0;
  const result = JSON.parse(text, (_, value) => {
    if (value && typeof value === 'object' && !Array.isArray(value)) members += Object.keys(value).length;
    return value;
  });
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    if (quoted && text[i] === '\\') i++;
    else if (text[i] === '"') quoted = !quoted;
    else if (!quoted && text[i] === ':') members--;
  }
  if (members !== 0) throw Error('Duplicate evidence field');
  return result;
}

module.exports = { parseEvidenceJson };
