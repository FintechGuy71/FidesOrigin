'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { Transform } = require('stream');
const { pipeline } = require('stream/promises');

const DEFAULT_MAX_BYTES = 512 * 1024 * 1024;
const LOCK_STALE_MS = 60 * 60 * 1000;

function assertUrl(value, allowHttp = false) {
  const url = new URL(value);
  if (url.protocol !== 'https:' && !(allowHttp && url.protocol === 'http:')) {
    throw new Error(`Unsupported download protocol: ${url.protocol}`);
  }
  return url;
}

function request(url, options, redirects = 0) {
  return new Promise((resolve, reject) => {
    const client = url.protocol === 'https:' ? https : http;
    const req = client.request(url, {
      method: options.method || 'GET',
      headers: { 'User-Agent': 'FidesOrigin-Sync/3.1', ...(options.headers || {}) },
    }, response => {
      if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
        response.resume();
        if (redirects >= 5) return reject(new Error('Too many download redirects'));
        if (!response.headers.location) return reject(new Error('Redirect without Location'));
        const next = assertUrl(new URL(response.headers.location, url).toString(), options.allowHttp);
        const nextOptions = { ...options, headers: { ...(options.headers || {}) } };
        if (next.origin !== url.origin) {
          // Origin includes scheme, host and port; HTTPS downgrade also strips credentials.
          for (const name of Object.keys(nextOptions.headers)) {
            if (['authorization', 'proxy-authorization', 'cookie', 'x-api-key'].includes(name.toLowerCase())) {
              delete nextOptions.headers[name];
            }
          }
        }
        return resolve(request(next, nextOptions, redirects + 1));
      }
      resolve(response);
    });
    req.setTimeout(options.inactivityMs || 60000, () => req.destroy(new Error('Download socket inactivity timeout')));
    req.on('error', reject);
    req.end();
  });
}

function digestFromHeader(value) {
  if (!value) return null;
  const text = String(value);
  const base64 = text.match(/sha-256=([A-Za-z0-9+/]+={0,2})/i);
  if (base64) return Buffer.from(base64[1], 'base64').toString('hex');
  const hexadecimal = text.match(/sha-256:?([a-f0-9]{64})/i);
  return hexadecimal ? hexadecimal[1].toLowerCase() : null;
}

async function sha256File(file) {
  const hash = crypto.createHash('sha256');
  await new Promise((resolve, reject) => {
    fs.createReadStream(file).on('data', chunk => hash.update(chunk)).on('end', resolve).on('error', reject);
  });
  return hash.digest('hex');
}

function acquireDestinationLock(destination) {
  const lockPath = `${destination}.lock`;
  try {
    return { fd: fs.openSync(lockPath, 'wx'), path: lockPath };
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const stat = fs.statSync(lockPath, { throwIfNoEntry: false });
    if (stat && Date.now() - stat.mtimeMs > LOCK_STALE_MS) {
      fs.rmSync(lockPath, { force: true });
      return { fd: fs.openSync(lockPath, 'wx'), path: lockPath };
    }
    throw new Error(`Another download is already writing ${path.basename(destination)}`);
  }
}

async function downloadWithResume(sourceUrl, destination, options = {}) {
  const allowHttp = options.allowHttp === true;
  let url = assertUrl(sourceUrl, allowHttp);
  const attempts = options.attempts === undefined ? 3 : options.attempts;
  const maxBytes = options.maxBytes === undefined ? DEFAULT_MAX_BYTES : options.maxBytes;
  if (!Number.isSafeInteger(attempts) || attempts < 1) throw new Error('attempts must be a positive integer');
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) throw new Error('maxBytes must be a positive integer');

  const part = `${destination}.part`;
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  const lock = acquireDestinationLock(destination);
  try {
    let expectedDigest = options.expectedSha256 ? String(options.expectedSha256).toLowerCase() : null;
    if (expectedDigest && !/^[a-f0-9]{64}$/.test(expectedDigest)) throw new Error('expectedSha256 must be a SHA-256 hex digest');

    if (!expectedDigest && options.verifyDigest !== false) {
      try {
        const head = await request(url, { method: 'HEAD', allowHttp, inactivityMs: options.inactivityMs });
        head.resume();
        if (head.statusCode < 200 || head.statusCode >= 300) throw new Error(`HEAD failed with HTTP ${head.statusCode}`);
        expectedDigest = digestFromHeader(head.headers.digest);
      } catch { /* GET Digest remains an optional verification source */ }
    }

    const partMeta = `${part}.json`;
    if (fs.existsSync(part)) {
      let reusable = false;
      try {
        const meta = JSON.parse(fs.readFileSync(partMeta, 'utf8'));
        reusable = meta.sourceUrl === sourceUrl && (!expectedDigest || meta.expectedDigest === expectedDigest);
      } catch { /* legacy/invalid partial files are discarded */ }
      if (!reusable) {
        fs.unlinkSync(part);
        fs.rmSync(partMeta, { force: true });
      }
    }

    let lastError;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      const offset = fs.existsSync(part) ? fs.statSync(part).size : 0;
      try {
        const headers = {
          ...(options.headers || {}),
          ...(offset > 0 ? { Range: `bytes=${offset}-` } : {}),
        };
        const response = await request(url, { method: 'GET', headers, allowHttp, inactivityMs: options.inactivityMs });
        if (response.statusCode === 416 && offset > 0) {
          response.resume();
          fs.unlinkSync(part);
          throw new Error('Server rejected resume range; retrying from zero');
        }
        if (![200, 206].includes(response.statusCode)) {
          response.resume();
          throw new Error(`Download failed with HTTP ${response.statusCode}`);
        }
        const append = response.statusCode === 206 && offset > 0;
        const declaredLength = Number(response.headers['content-length']);
        if (Number.isFinite(declaredLength) && declaredLength >= 0 && declaredLength + (append ? offset : 0) > maxBytes) {
          response.resume();
          throw new Error(`Download exceeds ${maxBytes} byte limit`);
        }
        const responseDigest = digestFromHeader(response.headers.digest);
        if (options.requireDigest && !responseDigest && !expectedDigest) {
          response.resume();
          throw new Error(`SHA-256 Digest is required for ${path.basename(destination)}`);
        }
        if (responseDigest && expectedDigest && responseDigest.toLowerCase() !== expectedDigest.toLowerCase()) {
          response.resume();
          throw new Error(`Digest changed between HEAD and GET for ${path.basename(destination)}`);
        }

        let downloaded = 0;
        const limiter = new Transform({
          transform(chunk, _encoding, callback) {
            downloaded += chunk.length;
            if (downloaded + (append ? offset : 0) > maxBytes) {
              callback(new Error(`Download exceeds ${maxBytes} byte limit`));
            } else {
              callback(null, chunk);
            }
          },
        });
        const timer = setTimeout(() => response.destroy(new Error('Download total duration timeout')), options.maxDurationMs || 15 * 60 * 1000);
        const output = fs.createWriteStream(part, { flags: append ? 'a' : 'w' });
        await pipeline(response, limiter, output).finally(() => clearTimeout(timer));

        const sha256 = await sha256File(part);
        const authoritativeDigest = responseDigest || expectedDigest;
        if (authoritativeDigest && sha256.toLowerCase() !== authoritativeDigest.toLowerCase()) {
          throw new Error(`SHA-256 mismatch for ${path.basename(destination)}`);
        }
        fs.renameSync(part, destination);
        const metadata = {
          sourceUrl,
          destination,
          size: fs.statSync(destination).size,
          sha256,
          digestVerified: Boolean(authoritativeDigest),
          resumed: offset > 0,
          fetchedAt: new Date().toISOString(),
        };
        fs.writeFileSync(`${destination}.meta.json`, JSON.stringify(metadata, null, 2));
        return metadata;
      } catch (error) {
        lastError = error;
        if (fs.existsSync(part)) {
          fs.writeFileSync(partMeta, JSON.stringify({ sourceUrl, expectedDigest, updatedAt: new Date().toISOString() }));
        }
        if (attempt < attempts) {
          await new Promise(resolve => setTimeout(resolve, Math.min(5000, attempt * 1000)));
        }
      }
    }
    throw lastError;
  } finally {
    fs.closeSync(lock.fd);
    fs.rmSync(lock.path, { force: true });
  }
}

async function downloadTextWithResume(sourceUrl, destination, options = {}) {
  const metadata = await downloadWithResume(sourceUrl, destination, options);
  return { text: fs.readFileSync(destination, 'utf8'), metadata };
}

module.exports = { downloadWithResume, downloadTextWithResume, sha256File, digestFromHeader };
