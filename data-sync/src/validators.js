/**
 * @title Shared Validators
 * @notice Extracted from scheduler.js to break circular dependency
 *         (scheduler ↔ chainSyncer both need these functions)
 */

const net = require('net');
const { ValidationError } = require('./utils/errors');

/**
 * 内网 / 保留地址判定（SSRF 防护）。
 *
 * [FIX 2026-12-09 P2-15] 从 src/adapters/ofacAdapter.js 的 `_isPrivateIp` 抽到共享工具，
 * 供 resilientDownload.js 的重定向每一跳复用，避免两份判定漂移。
 * 语义与原实现逐字一致：非 IP（剩余域名）按危险处理（返回 true）。
 *
 * @param {string} ip
 * @returns {boolean}
 */
function isPrivateIp(ip) {
  if (typeof ip !== 'string') return false;
  const family = net.isIP(ip);
  if (family === 4) {
    const parts = ip.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n))) return true;
    const [a, b] = parts;
    return (
      a === 10 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      a === 127 ||
      (a === 169 && b === 254) || // link-local
      a === 0 ||
      (a === 100 && b >= 64 && b <= 127) || // CGNAT 100.64.0.0/10
      (a === 198 && (b === 18 || b === 19)) || // benchmarking 198.18.0.0/15
      a >= 224 // multicast / reserved（含 255.255.255.255）
    );
  }
  if (family === 6) {
    const lower = ip.toLowerCase();
    // IPv4-mapped / IPv4-compatible IPv6 必须先归一化为 IPv4 再判定，
    // 否则 ::ffff:127.0.0.1、::ffff:a9fe:a9fe 会被当成公网地址放行。
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(lower);
    if (mapped) return isPrivateIp(mapped[1]);
    const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower);
    if (mappedHex) {
      const hi = parseInt(mappedHex[1], 16);
      const lo = parseInt(mappedHex[2], 16);
      return isPrivateIp(`${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`);
    }
    // loopback ::1, ULA fc00::/7, link-local fe80::/10
    return (
      lower === '::1' ||
      /^fc/.test(lower) ||
      /^fd/.test(lower) ||
      /^fe[89ab]/.test(lower)
    );
  }
  // 非 IP（如剩余域名）按危险处理
  return true;
}

function validateEthereumAddress(address) {
  if (!address || typeof address !== 'string')
    throw new ValidationError('地址不能为空', 'address');
  if (!address.match(/^0x[a-fA-F0-9]{40}$/))
    throw new ValidationError('无效的以太坊地址格式', 'address');
  return address.toLowerCase();
}

function validateRiskScore(score) {
  const num = parseInt(score);
  if (isNaN(num) || num < 0 || num > 100)
    throw new ValidationError('风险评分必须在 0-100 之间', 'riskScore');
  return num;
}

function validateUrl(urlStr) {
  let parsed;
  try {
    parsed = new URL(urlStr);
  } catch (e) {
    throw new ValidationError(`无效的 URL: ${urlStr}`);
  }
  // [Fix] Allow HTTP in development/test environments
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new ValidationError(`仅允许 HTTP/HTTPS 协议: ${parsed.protocol}`);
  }
  if (parsed.protocol === 'http:' && process.env.NODE_ENV === 'production') {
    throw new ValidationError(`生产环境仅允许 HTTPS 协议: ${parsed.protocol}`);
  }

  // IPv6 字面量在 WHATWG URL 里带方括号（[::1]），归一化后再判定
  const hostname = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');

  // [FIX 2026-12-08 P3] 数值 IP 字面量绕过字符串黑名单：
  //   http://2130706433/  → 127.0.0.1
  //   http://0x7f000001/  → 127.0.0.1
  //   http://0177.0.0.1/  → 127.0.0.1
  if (/^\d+$/.test(hostname) || /^0x[0-9a-f]+$/.test(hostname) || /^\d+\.\d+$/.test(hostname)) {
    throw new ValidationError(`被阻止的主机名（数值 IP 字面量，潜在 SSRF）: ${hostname}`);
  }

  // [FIX 2026-12-08 P3] IPv4-mapped IPv6 字面量绕过字符串黑名单：
  //   http://[::ffff:127.0.0.1]/ → 127.0.0.1
  // 注意 WHATWG URL 会把 IPv4-mapped IPv6 归一化成十六进制形式（::ffff:7f00:1），
  // 两种写法都要能还原成 IPv4 再判定。
  let host = hostname;
  const mappedDotted = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(hostname);
  const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(hostname);
  if (mappedDotted) {
    host = mappedDotted[1];
  } else if (mappedHex) {
    const hi = parseInt(mappedHex[1], 16);
    const lo = parseInt(mappedHex[2], 16);
    host = `${hi >> 8}.${hi & 0xff}.${lo >> 8}.${lo & 0xff}`;
  }

  const blocked = [
    /^localhost$/i, /^127\./, /^10\./, /^172\.(1[6-9]|2[0-9]|3[01])\./,
    /^192\.168\./, /^169\.254\./, /^0\./, /^::1$/, /^fc00:/i,
    /^fd[0-9a-f]{2}:/i, /^fe80:/i, /^0:0:0:0:0:0:0:1$/, /^metadata$/i,
    /^metadata\.google\.internal$/i,
    // [Cross-check fix] CGNAT (100.64.0.0/10) and benchmarking (198.18.0.0/15)
    /^100\.(6[4-9]|[7-9][0-9]|1[0-2][0-7])\./,
    /^198\.(1[89])\./,
  ];
  if (blocked.some((p) => p.test(host)))
    throw new ValidationError(`被阻止的主机名（潜在 SSRF）: ${hostname}`);
  return parsed;
}

module.exports = {
  validateEthereumAddress,
  validateRiskScore,
  validateUrl,
  isPrivateIp,
};
