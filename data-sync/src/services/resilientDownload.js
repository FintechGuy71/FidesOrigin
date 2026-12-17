'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const net = require('net');
const dns = require('dns');
const crypto = require('crypto');
const { Transform } = require('stream');
const { pipeline } = require('stream/promises');
const { setTimeout: sleep } = require('node:timers/promises');
const { aborted } = require('node:util');
// [FIX 2026-12-09 P2-15] 重定向每一跳复用共享的 SSRF 判定（与 ofacAdapter 同一份实现）。
const { validateUrl, isPrivateIp } = require('../validators');
const ofac = require('./ofacArchive');

const DEFAULT_MAX_BYTES = 512 * 1024 * 1024;
// [FIX 2026-12-09 P2-13] 文本下载的内存上限：旧实现允许 512MB 文件被 readFileSync(..., 'utf8')
// 整体读入 JS 字符串（UTF-16 内存再翻倍 → 瞬时 1–1.5GB），CI / 容器容易 OOM。
const DEFAULT_MAX_TEXT_BYTES = 256 * 1024 * 1024;
const LOCK_STALE_MS = 60 * 60 * 1000;

class DownloadIntegrityError extends Error {}

function checkCompleteFile(response, start, downloaded, headLength) {
  const total = start + downloaded;
  const length = response.headers['content-length'];
  if (!downloaded || (length !== undefined && Number(length) !== downloaded) ||
      (headLength !== undefined && Number(headLength) !== total)) {
    throw new DownloadIntegrityError('Download length mismatch');
  }
  // Accept a 206 only if the response completes the requested file exactly.
  const expectedRange = response.statusCode === 206 ? `bytes ${start}-${total - 1}/${total}` : undefined;
  if (response.headers['content-range']?.toLowerCase() !== expectedRange) {
    throw new DownloadIntegrityError('Incomplete or invalid Content-Range');
  }
}

/**
 * [FIX 2026-12-09 P2-15] 判断 URL 的主机是否属于「内网 / 保留 / 被 SSRF 黑名单拦截」。
 * 先用 validateUrl 做主机名级判定（数值 IP 字面量、localhost、metadata 主机、私网段），
 * 再对非 IP 字面量的域名做 DNS 解析，逐个地址用 isPrivateIp 判定。
 *
 * @param {URL} url
 * @returns {Promise<boolean>}
 */
async function isInternalUrl(url, signal) {
  try {
    validateUrl(url.toString());
  } catch {
    return true;
  }
  const hostname = String(url.hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!hostname) return true;
  if (net.isIP(hostname)) return isPrivateIp(hostname);
  let records = [];
  try {
    // dns.lookup has no signal option. Stop waiting and never issue the next
    // HTTP request if the shared budget expires during redirect checks.
    const lookup = dns.promises.lookup(hostname, { all: true, verbatim: true });
    records = await (signal ? Promise.race([lookup, aborted(signal, url)]) : lookup);
  } catch {
    signal?.throwIfAborted();
    // 解析失败 → 交由后续真实请求自然失败；此处不额外拦截。
    return false;
  }
  signal?.throwIfAborted();
  for (const record of records) {
    if (record && isPrivateIp(record.address)) return true;
  }
  return false;
}

/**
 * [FIX 2026-12-09 P3-6] 解析 Retry-After（秒数或 HTTP-date）为毫秒；无法解析返回 null。
 */
function parseRetryAfterMs(value) {
  if (value === null || value === undefined || value === '') return null;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.floor(seconds * 1000);
  const date = Date.parse(String(value));
  if (Number.isNaN(date)) return null;
  return Math.max(0, date - Date.now());
}

/**
 * [FIX 2026-12-09 P2-15] 判定并跟随一次重定向。
 * 只要【起始 URL 是公网地址】，任何跳到内网 / 保留地址的重定向一律拒绝；
 * 起始 URL 本身就是内网（运维显式配置的内部镜像 / 本地测试）时不拦截，
 * 以免破坏既有的本地测试与内部部署形态。
 */
async function followRedirect(url, next, nextOptions, redirects, initialPublic) {
  let publicStart = initialPublic;
  if (publicStart === null) publicStart = !(await isInternalUrl(url, nextOptions.signal));
  if (publicStart && await isInternalUrl(next, nextOptions.signal)) {
    throw new Error(`Blocked redirect to internal/private address: ${next.hostname}`);
  }
  return request(next, nextOptions, redirects + 1, publicStart);
}

function assertUrl(value, allowHttp = false) {
  const url = new URL(value);
  if (url.protocol !== 'https:' && !(allowHttp && url.protocol === 'http:')) {
    throw new Error(`Unsupported download protocol: ${url.protocol}`);
  }
  return url;
}

function discardResponse(response, signal) {
  // Rejected OFAC bodies must not continue downloading after the next attempt starts.
  if (signal) response.destroy();
  else response.resume();
}

function request(url, options, redirects = 0, initialPublic = null) {
  return new Promise((resolve, reject) => {
    options.signal?.throwIfAborted();
    const client = url.protocol === 'https:' ? https : http;
    const req = client.request(url, {
      signal: options.signal,
      method: options.method || 'GET',
      headers: { 'User-Agent': 'FidesOrigin-Sync/3.1', ...(options.headers || {}) },
    }, response => {
      if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
        discardResponse(response, options.signal);
        if (redirects >= 5) return reject(new Error('Too many download redirects'));
        if (!response.headers.location) return reject(new Error('Redirect without Location'));
        let next;
        try {
          next = assertUrl(new URL(response.headers.location, url).toString(), options.allowHttp);
          if (options.allowRedirect && !options.allowRedirect(next.href, url.href)) throw Error();
        } catch {
          return reject(new DownloadIntegrityError('Rejected download redirect'));
        }
        const nextOptions = { ...options, headers: { ...(options.headers || {}) } };
        if (next.origin !== url.origin) {
          // Origin includes scheme, host and port; HTTPS downgrade also strips credentials.
          for (const name of Object.keys(nextOptions.headers)) {
            if (['authorization', 'proxy-authorization', 'cookie', 'x-api-key'].includes(name.toLowerCase())) {
              delete nextOptions.headers[name];
            }
          }
        }
        // [FIX 2026-12-09 P2-15] 旧实现每一跳只校验协议（assertUrl），从不复查目标主机：
        // 上游返回 302 指向 169.254.169.254 / 127.0.0.1 / 内网服务时，下载器会替运维访问内网
        // 并把响应体落盘（SSRF 面）。现在每一跳都重新判定目标地址。
        return resolve(followRedirect(url, next, nextOptions, redirects, initialPublic));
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
  const fields = String(value).split(',').map(v => v.trim()).filter(v => /^sha-256/i.test(v));
  if (fields.length !== 1) return null;
  const base64 = fields[0].match(/^sha-256=([A-Za-z0-9+/]{43}=)$/i);
  if (base64) {
    const bytes = Buffer.from(base64[1], 'base64');
    return bytes.toString('base64') === base64[1] ? bytes.toString('hex') : null;
  }
  // The SLS XML endpoint emits the hex value directly after the algorithm name.
  const hexadecimal = fields[0].match(/^sha-256:?([a-f0-9]{64})$/i);
  return hexadecimal ? hexadecimal[1].toLowerCase() : null;
}

function advertisedDigest(value) {
  const digest = digestFromHeader(value);
  if (!digest && /(?:^|,)\s*sha-256/i.test(value ?? '')) {
    throw new DownloadIntegrityError('Ambiguous or malformed SHA-256 digest');
  }
  return digest;
}

async function sha256File(file, signal) {
  const hash = crypto.createHash('sha256');
  await new Promise((resolve, reject) => {
    fs.createReadStream(file, { signal }).on('data', chunk => hash.update(chunk)).on('end', resolve).on('error', reject);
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
      // [FIX 2026-12-09 P3-8] 旧实现是「判定陈旧 → rmSync → 再 openSync('wx')」，三步之间没有原子性：
      // 两个进程可以同时判定陈旧、都执行 rmSync、都成功重建 → 两个下载进程同时写同一个 destination，
      // .part 互相覆盖，产物可能损坏。
      // 现在用 rename 做原子接管：rename 是原子的，只有一个进程能把陈旧锁挪到自己的临时名，
      // 另一个进程会得到 ENOENT 并直接判定「抢不到」；同时在删除前二次确认 mtime 未变。
      const observedMtimeMs = stat.mtimeMs;
      const takeoverPath = `${lockPath}.stale-${process.pid}-${Date.now()}`;
      try {
        fs.renameSync(lockPath, takeoverPath);
      } catch {
        // 另一个进程已经先一步接管（或锁被重新创建）→ 按「抢不到」处理。
        throw new Error(`Another download is already writing ${path.basename(destination)}`);
      }
      const moved = fs.statSync(takeoverPath, { throwIfNoEntry: false });
      if (!moved || moved.mtimeMs !== observedMtimeMs) {
        // 抢到的不是我们判定陈旧的那把锁 → 放回去，不碰它。
        try { fs.renameSync(takeoverPath, lockPath); } catch { /* 锁已被别人处理 */ }
        throw new Error(`Another download is already writing ${path.basename(destination)}`);
      }
      fs.rmSync(takeoverPath, { force: true });
      try {
        return { fd: fs.openSync(lockPath, 'wx'), path: lockPath };
      } catch (recreateError) {
        if (recreateError.code !== 'EEXIST') throw recreateError;
        throw new Error(`Another download is already writing ${path.basename(destination)}`);
      }
    }
    throw new Error(`Another download is already writing ${path.basename(destination)}`);
  }
}

function storeDownload(destination, details) {
  const part = `${destination}.part`;
  const partMeta = `${part}.json`;
  // [FIX 2026-12-09 P3-9] rename 跨文件系统会抛 EXDEV（destination 指向符号链接 /
  // bind mount 指向别处时）。旧实现直接失败 → 进入重试循环，.part 被反复重下。
  try {
    fs.renameSync(part, destination);
  } catch (renameError) {
    if (!renameError || renameError.code !== 'EXDEV') throw renameError;
    fs.copyFileSync(part, destination);
    fs.rmSync(part, { force: true });
  }
  // [FIX 2026-12-09 P3-7] 成功后清理断点元数据：旧实现只把 part rename 成 destination，
  // `${destination}.part.json` 永远留在磁盘上（只有「断点不可复用」分支才会删它）。
  fs.rmSync(partMeta, { force: true });
  const metadata = {
    ...details,
    destination,
    size: fs.statSync(destination).size,
    fetchedAt: new Date().toISOString(),
  };
  fs.writeFileSync(`${destination}.meta.json`, JSON.stringify(metadata, null, 2));
  return metadata;
}

async function downloadWithResume(sourceUrl, destination, options = {}) {
  const allowHttp = options.allowHttp === true;
  let url = assertUrl(sourceUrl, allowHttp);
  const attempts = options.attempts === undefined ? 3 : options.attempts;
  const requestedBytes = options.maxBytes === undefined ? DEFAULT_MAX_BYTES : options.maxBytes;
  if (!Number.isSafeInteger(attempts) || attempts < 1) throw new Error('attempts must be a positive integer');
  if (!Number.isSafeInteger(requestedBytes) || requestedBytes <= 0) throw new Error('maxBytes must be a positive integer');
  // Enforce the text cap before replacing a verified file, including on resume.
  const maxBytes = Math.min(requestedBytes, sourceUrl === ofac.xmlUrl ? ofac.maxXmlBytes : Infinity,
    Number.isSafeInteger(options.maxTextBytes) && options.maxTextBytes > 0 ? options.maxTextBytes : Infinity);
  const limitError = `Download exceeds ${maxBytes} byte limit` + (options.maxTextBytes ? ` (maxTextBytes=${options.maxTextBytes})` : '');

  const part = `${destination}.part`;
  // One budget for OFAC, including custom mirrors. Other feeds retain per-GET limits.
  const durationMs = options.maxDurationMs || 15 * 60 * 1000;
  const signal = sourceUrl === ofac.xmlUrl || options.sharedDeadline
    ? AbortSignal.timeout(durationMs) : undefined;
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  const lock = acquireDestinationLock(destination);
  try {
    let headLength, headTag, headModified;
    let expectedDigest = options.expectedSha256 ? String(options.expectedSha256).toLowerCase() : null;
    if (expectedDigest && !/^[a-f0-9]{64}$/.test(expectedDigest)) throw new Error('expectedSha256 must be a SHA-256 hex digest');

    if (!expectedDigest && options.verifyDigest !== false) {
      try {
        const head = await request(url, { method: 'HEAD', allowHttp, inactivityMs: options.inactivityMs,
          allowRedirect: options.allowRedirect, signal });
        head.resume();
        if (head.statusCode < 200 || head.statusCode >= 300) throw new Error(`HEAD failed with HTTP ${head.statusCode}`);
        if (head.statusCode === 200) {
          headLength = head.headers['content-length'];
          headTag = head.headers.etag;
          headModified = head.headers['last-modified'];
        }
        expectedDigest = advertisedDigest(head.headers.digest);
      } catch (error) {
        if (error instanceof DownloadIntegrityError) throw error;
        signal?.throwIfAborted(); // GET Digest remains an option only within the same budget.
      }
    }

    // A "latest" CSV can point to a different release between requests.
    // Only resume if we can check the reconstructed file against a full digest.
    const canResume = !options.requireCompleteFile || /^[a-f0-9]{64}$/.test(expectedDigest);
    const IntegrityError = options.requireCompleteFile ? DownloadIntegrityError : Error;
    const partMeta = `${part}.json`;
    if (fs.existsSync(part)) {
      let reusable = false;
      try {
        const meta = JSON.parse(fs.readFileSync(partMeta, 'utf8'));
        reusable = canResume && fs.statSync(part).size <= maxBytes && meta.sourceUrl === sourceUrl &&
          (!expectedDigest || meta.expectedDigest === expectedDigest);
      } catch { /* legacy/invalid partial files are discarded */ }
      if (!reusable) {
        fs.unlinkSync(part);
        fs.rmSync(partMeta, { force: true });
      }
    }

    // Only the standard OFAC feed can use its matching ZIP. Respect partial
    // transfers, alternate endpoints, caller-supplied headers and digest overrides.
    if (sourceUrl === ofac.xmlUrl && options.requireDigest === true &&
        !options.headers && !options.expectedSha256 && !fs.existsSync(part) && /^[a-f0-9]{64}$/.test(expectedDigest)) {
      let verified = false;
      try {
        await ofac.downloadArchive(request, expectedDigest, { ...options, signal }, maxBytes, part);
        verified = true;
      } catch (error) {
        signal?.throwIfAborted();
        if (fs.existsSync(part)) throw error;
        console.warn('[resilientDownload] OFAC archive unavailable or unverified, retrying the XML directly');
      }
      if (verified) {
        signal.throwIfAborted();
        return storeDownload(destination, {
          sourceUrl, archiveUrl: ofac.archiveUrl, sha256: expectedDigest,
          lastModified: headModified && Number.isFinite(Date.parse(headModified))
            ? new Date(headModified).toISOString() : null,
          digestVerified: true, digestSource: 'xml-head', resumed: false,
        });
      }
    }

    let lastError, interruptedBody;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      const offset = canResume && fs.existsSync(part) ? fs.statSync(part).size : 0;
      // [FIX 2026-12-09 P3-6] 记录本轮响应的 Retry-After，供 catch 分支决定退避时长。
      let retryAfterHeader = null;
      try {
        const headers = {
          ...(options.headers || {}),
          ...(offset > 0 ? { Range: `bytes=${offset}-` } : {}),
        };
        const response = await request(url, { method: 'GET', headers, allowHttp, inactivityMs: options.inactivityMs,
          allowRedirect: options.allowRedirect, signal });
        retryAfterHeader = response.headers['retry-after'] || null;
        if (response.statusCode === 416 && offset > 0) {
          discardResponse(response, signal);
          fs.unlinkSync(part);
          throw new Error('Server rejected resume range; retrying from zero');
        }
        if (![200, 206].includes(response.statusCode)) {
          discardResponse(response, signal);
          throw new Error(`Download failed with HTTP ${response.statusCode}`);
        }
        const append = response.statusCode === 206 && offset > 0;
        const tag = response.headers.etag;
        const modified = response.headers['last-modified'];
        if (options.compareValidators &&
            ((headTag && tag && headTag !== tag) || (headModified && modified && headModified !== modified))) {
          discardResponse(response, signal);
          throw new DownloadIntegrityError('CSV representation changed between HEAD and GET');
        }
        const declaredLength = Number(response.headers['content-length']);
        if (Number.isFinite(declaredLength) && declaredLength >= 0 && declaredLength + (append ? offset : 0) > maxBytes) {
          discardResponse(response, signal);
          throw new IntegrityError(limitError);
        }
        let responseDigest;
        try {
          responseDigest = advertisedDigest(response.headers.digest);
        } catch (error) {
          discardResponse(response, signal);
          throw error;
        }
        // [FIX 2026-12-09 P2-14] requireDigest 仍为显式 opt-in（默认值不改）。
        // [实测 2026-12-10] HMT（UK Sanctions List，daily-sync.js:396）与 OpenSanctions（:509）
        // 两个生产调用点均未传 requireDigest；经代理对两个端点发 HEAD 与 GET 实测，
        // **两者都不返回 `Digest` 头** —— HMT 200 / 50,578,597 B；OpenSanctions 307 → 版本化产物
        // 206 / 85,103,757 B，只有 ETag 与 x-goog-hash: md5（无标准 Digest）。
        // 因此把默认改为强制会让制裁数据抓取整体失败 —— 该风险远大于残留的完整性缺口。
        // 这里关闭的是「静默」这一半：无摘要时显式告警，metadata 给出 digestSource，
        // 并提供 DOWNLOAD_REQUIRE_DIGEST=true 让运维全局打开强制校验。
        const requireDigest = options.requireDigest === undefined
          ? process.env.DOWNLOAD_REQUIRE_DIGEST === 'true'
          : Boolean(options.requireDigest);
        if (requireDigest && !responseDigest && !expectedDigest) {
          discardResponse(response, signal);
          throw new IntegrityError(`SHA-256 Digest is required for ${path.basename(destination)}`);
        }
        if (!responseDigest && !expectedDigest) {
          console.warn(
            `[resilientDownload] ⚠️ ${path.basename(destination)}: 上游未提供 Digest 头且未指定 expectedSha256，` +
            '未核实上游 SHA-256（metadata.digestVerified=false）'
          );
        }
        if (responseDigest && expectedDigest && responseDigest.toLowerCase() !== expectedDigest.toLowerCase()) {
          discardResponse(response, signal);
          throw new IntegrityError(`Digest changed between HEAD and GET for ${path.basename(destination)}`);
        }

        let downloaded = 0;
        const limiter = new Transform({
          transform(chunk, _encoding, callback) {
            downloaded += chunk.length;
            if (downloaded + (append ? offset : 0) > maxBytes) {
              callback(new IntegrityError(limitError));
            } else {
              callback(null, chunk);
            }
          },
        });
        const timer = signal ? undefined : setTimeout(() => response.destroy(new Error('Download total duration timeout')), durationMs);
        const output = fs.createWriteStream(part, { flags: append ? 'a' : 'w' });
        try {
          await pipeline(response, limiter, output, { signal });
        } catch (error) {
          // Node aborts a short Content-Length body before the byte checks below.
          // Allow a clean retry, but never downgrade a truncated CSV to an outage.
          if (options.requireCompleteFile && response.complete === false) {
            interruptedBody = new DownloadIntegrityError('Interrupted download body', { cause: error });
          }
          throw error;
        } finally {
          clearTimeout(timer);
        }

        if (options.requireCompleteFile) checkCompleteFile(response, append ? offset : 0, downloaded, headLength);
        const sha256 = await sha256File(part, signal);
        signal?.throwIfAborted();
        const authoritativeDigest = responseDigest || expectedDigest;
        if (authoritativeDigest && sha256.toLowerCase() !== authoritativeDigest.toLowerCase()) {
          throw new IntegrityError(`SHA-256 mismatch for ${path.basename(destination)}`);
        }
        return storeDownload(destination, {
          sourceUrl, sha256,
          ...(sourceUrl === ofac.xmlUrl ? {
            // Use the same SLS metadata for ZIP and XML. A redirected
            // object's Last-Modified differs from the publication's.
            lastModified: headModified && Number.isFinite(Date.parse(headModified))
              ? new Date(headModified).toISOString() : null,
          } : {}),
          ...(options.compareValidators ? {
            etagMatched: Boolean(tag && headTag === tag),
            lengthChecked: headLength != null || Number.isFinite(declaredLength) || response.statusCode === 206,
            lastModified: modified && Number.isFinite(Date.parse(modified))
              ? new Date(modified).toISOString() : null,
          } : {}),
          digestVerified: Boolean(authoritativeDigest),
          digestSource: responseDigest ? 'response-digest' : (expectedDigest ? 'head-or-expected-digest' : null),
          resumed: offset > 0,
        });
      } catch (error) {
        if (error instanceof DownloadIntegrityError) {
          fs.rmSync(part, { force: true });
          fs.rmSync(partMeta, { force: true });
          throw error;
        }
        lastError = error;
        if (fs.existsSync(part)) {
          fs.writeFileSync(partMeta, JSON.stringify({ sourceUrl, expectedDigest, updatedAt: new Date().toISOString() }));
        }
        signal?.throwIfAborted();
        if (attempt < attempts) {
          // [FIX 2026-12-09 P3-6] 旧实现退避是线性的（1s / 2s / 3s）且完全忽略 Retry-After：
          // 对 429 / 503 的源，每轮只等 1–3 秒就重试，很容易在限流窗口内连续失败三次直接放弃。
          // 现在：优先采用响应头 Retry-After（秒或 HTTP-date），否则指数退避 + 抖动。
          const retryAfterMs = parseRetryAfterMs(retryAfterHeader);
          const exponential = Math.min(60000, 1000 * Math.pow(2, attempt));
          const jitter = Math.floor(Math.random() * 500);
          const waitMs = retryAfterMs !== null ? Math.min(retryAfterMs, 120000) : exponential + jitter;
          await sleep(waitMs, undefined, { signal });
        }
      }
    }
    throw interruptedBody ?? lastError;
  } catch (error) {
    signal?.throwIfAborted();
    throw error;
  } finally {
    fs.closeSync(lock.fd);
    fs.rmSync(lock.path, { force: true });
  }
}

async function downloadTextWithResume(sourceUrl, destination, options = {}) {
  // [FIX 2026-12-09 P2-13] 旧实现无条件 readFileSync(..., 'utf8')：
  // 512MB 上限的文件会被整体读成 JS 字符串（UTF-16 内存再翻倍），期间与磁盘文件并存 →
  // 瞬时 1–1.5GB，CI / 容器容易 OOM；也让下载阶段的 maxBytes 限流只保护磁盘、不保护内存。
  // 调用方（daily-sync.js）确实需要字符串（text.split / text.match），
  // 因此改为显式上限 + fail-loud：超过 maxTextBytes 直接抛错，而不是静默 OOM。
  const requestedTextBytes = Number.isSafeInteger(options.maxTextBytes) && options.maxTextBytes > 0
    ? options.maxTextBytes : DEFAULT_MAX_TEXT_BYTES;
  const maxTextBytes = sourceUrl === ofac.xmlUrl ? Math.min(requestedTextBytes, ofac.maxXmlBytes) : requestedTextBytes;
  const metadata = await downloadWithResume(sourceUrl, destination, { ...options, maxTextBytes });
  const size = fs.statSync(destination).size;
  if (size > maxTextBytes) {
    throw new Error(
      `Refusing to load ${path.basename(destination)} (${size} bytes) into memory as text: ` +
      `exceeds maxTextBytes=${maxTextBytes}. Raise options.maxTextBytes or consume the file as a stream.`
    );
  }
  return { text: fs.readFileSync(destination, 'utf8'), metadata };
}

module.exports = { downloadWithResume, downloadTextWithResume, sha256File, digestFromHeader, DownloadIntegrityError };
