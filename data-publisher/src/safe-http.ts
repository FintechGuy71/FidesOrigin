/**
 * SSRF-safe HTTP helpers — the single guard for every outbound upstream fetch.
 *
 * [Audit 2026-12-07 #08 P2] Before this module the guard lived inside
 * collector.ts and was therefore *not* applied by collectors-extended.ts
 * (fetchJSON / fetchElliptic used a raw axios.get) nor by ofac-fetcher.ts /
 * opensanctions-collector.ts / batch-collector.ts.
 *
 * Two defects of the original guard are fixed here:
 *
 *  1. The IPv6 patterns could never match. WHATWG URL.hostname keeps the
 *     brackets, so the loopback address is "[::1]" and the unique-local
 *     address is "[fc00::1]" — /^fc00:/ never matches. IPv6 link-local,
 *     unique-local and loopback traffic all passed the filter.
 *  2. Only the *first* redirect hop was validated. axios followed up to 5
 *     redirects without re-checking the target, so an allowed host could
 *     redirect to 169.254.169.254 (cloud metadata) or 127.0.0.1.
 *
 * The host classification below is now numeric (IPv4 octets / IPv6 groups)
 * instead of regex-on-prefix, so the alternative encodings of the same
 * address (decimal 2130706433, hex 0x7f000001, octal 017700000001,
 * "127.1", [::ffff:127.0.0.1]) are all rejected as well.
 */
import axios from 'axios';

const ALLOWED_PROTOCOLS = new Set(['https:', 'http:']);

/** Hard cap on a single upstream response body (bytes). */
export const MAX_RESPONSE_BYTES = 32 * 1024 * 1024;

/** Host names that always resolve to the local machine / the local network. */
const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'metadata.google.internal',
  'metadata.goog',
]);

const BLOCKED_HOST_SUFFIXES = ['.localhost', '.local', '.internal', '.localdomain'];

/** True when the four octets belong to a non-public range. */
function isPrivateIpv4(octets: number[]): boolean {
  const [a, b, c] = octets;
  if (a === 0) return true; // 0.0.0.0/8 — "this network"
  if (a === 10) return true; // 10.0.0.0/8
  if (a === 127) return true; // 127.0.0.0/8 — loopback
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 — link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
  if (a === 192 && b === 168) return true; // 192.168.0.0/16
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 — CGNAT
  if (a === 192 && b === 0 && c === 0) return true; // 192.0.0.0/24 — IETF protocol assignments
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 — benchmarking
  if (a >= 224) return true; // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved
  return false;
}

/**
 * Parse the IPv4 spellings a URL may carry.
 * Returns null when the host is not an IPv4 literal.
 */
function parseIpv4(host: string): number[] | null {
  const dotted = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (dotted) {
    const parts = dotted.slice(1).map((p) => Number(p));
    if (parts.some((p) => p > 255)) return null;
    return parts;
  }
  // Single-integer forms: decimal (2130706433), hex (0x7f000001), octal (017700000001).
  let value: number | null = null;
  if (/^\d+$/.test(host)) {
    value = host.length > 1 && host.startsWith('0') ? parseInt(host, 8) : Number(host);
  } else if (/^0x[0-9a-f]+$/.test(host)) {
    value = parseInt(host.slice(2), 16);
  }
  if (value === null || !Number.isFinite(value) || value < 0 || value > 0xffffffff) return null;
  return [(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255];
}

/** Expand an IPv6 literal into its eight 16-bit groups. */
function parseIpv6Groups(host: string): number[] | null {
  const h = host.split('%')[0].toLowerCase();
  if (!h.includes(':')) return null;

  const dblIdx = h.indexOf('::');
  let headParts: string[];
  let tailParts: string[];
  if (dblIdx >= 0) {
    if (h.indexOf('::', dblIdx + 1) >= 0) return null;
    const before = h.slice(0, dblIdx);
    const after = h.slice(dblIdx + 2);
    headParts = before === '' ? [] : before.split(':');
    tailParts = after === '' ? [] : after.split(':');
  } else {
    headParts = h.split(':');
    tailParts = [];
  }

  const toGroups = (parts: string[]): number[] | null => {
    const out: number[] = [];
    for (const p of parts) {
      if (!/^[0-9a-f]{1,4}$/.test(p)) return null;
      out.push(parseInt(p, 16));
    }
    return out;
  };

  const head = toGroups(headParts);
  const tail = toGroups(tailParts);
  if (!head || !tail) return null;

  if (dblIdx >= 0) {
    const fill = 8 - head.length - tail.length;
    if (fill < 0) return null;
    return [...head, ...new Array<number>(fill).fill(0), ...tail];
  }
  if (head.length !== 8) return null;
  return head;
}

/** True when the IPv6 groups belong to a non-public range. */
function isPrivateIpv6(groups: number[]): boolean {
  if (groups.every((g) => g === 0)) return true; // :: — unspecified
  if (groups.slice(0, 7).every((g) => g === 0) && groups[7] === 1) return true; // ::1 — loopback
  // ::ffff:a.b.c.d — IPv4-mapped
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
    const octets = [groups[6] >> 8, groups[6] & 255, groups[7] >> 8, groups[7] & 255];
    return isPrivateIpv4(octets);
  }
  // ::a.b.c.d — IPv4-compatible
  if (groups.slice(0, 6).every((g) => g === 0)) {
    const octets = [groups[6] >> 8, groups[6] & 255, groups[7] >> 8, groups[7] & 255];
    return isPrivateIpv4(octets) || octets.every((o) => o === 0);
  }
  if ((groups[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 — unique local
  if ((groups[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 — link local
  if ((groups[0] & 0xff00) === 0xff00) return true; // ff00::/8 — multicast
  return false;
}

/**
 * True when the hostname points at the local machine, the local network or
 * a cloud metadata endpoint.
 */
export function isPrivateHostname(hostname: string): boolean {
  const host = String(hostname || '').trim().toLowerCase();
  if (!host) return true;
  // WHATWG keeps the brackets for IPv6 literals: "[::1]" → "::1".
  const bare = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;

  if (BLOCKED_HOSTNAMES.has(bare)) return true;
  if (BLOCKED_HOST_SUFFIXES.some((suffix) => bare.endsWith(suffix))) return true;

  const v4 = parseIpv4(bare);
  if (v4) return isPrivateIpv4(v4);

  const v6 = parseIpv6Groups(bare);
  if (v6) return isPrivateIpv6(v6);

  return false;
}

/**
 * Validate a URL before it is requested.
 * Throws when the URL is malformed, uses a non-HTTP(S) scheme, points at a
 * private/internal host or contains a path-traversal segment.
 */
export function assertSafeUrl(url: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`Invalid URL: ${url}`);
  }

  if (!ALLOWED_PROTOCOLS.has(parsed.protocol)) {
    throw new Error(`Disallowed protocol: ${parsed.protocol}`);
  }

  if (isPrivateHostname(parsed.hostname)) {
    throw new Error(`Private/internal host blocked: ${parsed.hostname}`);
  }

  // [Audit 2026-12-07 #08 P2] 这里原本还有一条 `parsed.pathname.includes('..')`
  // 的「路径穿越」检查，实测证明它既无效又有害，已删除：
  //   - 真穿越被 WHATWG URL 解析器归一化掉了：
  //       http://h/../../x      → pathname '/x'      → 不拦
  //       http://h/a/../b       → pathname '/b'      → 不拦
  //       http://h/%2e%2e/%2e%2e/x → pathname '/x'   → 不拦
  //     请求发出去时路径里已经没有 '..'，所以这条检查保护不到任何东西。
  //   - 反而会误拒合法 URL：
  //       http://h/legit..name   → pathname '/legit..name' → 被拦
  //     上游文件名里带两个连续点就会让整个数据源静默失效。
  // SSRF 的防护点在主机（上面那条），路径由 URL 解析器归一化，无需再查。
}

/**
 * axios `beforeRedirect` hook: re-validate every redirect hop.
 * Without it only the first URL was checked and a permitted host could
 * redirect to the cloud metadata service.
 */
export function redirectGuard(options: any): void {
  const href = typeof options?.href === 'string' ? options.href : undefined;
  if (href) {
    assertSafeUrl(href);
    return;
  }
  const hostname = options?.hostname;
  // [Audit 2026-12-07 #08 P2] 原实现在这里 `return` —— 拿不到跳转目标时静默放行。
  // 实测 redirectGuard({}) 不抛错：一旦 axios / follow-redirects 改了传给钩子的
  // options 形状（既无 href 也无 hostname），整条重定向复检会无声失效。
  // 这里必须 fail closed：目标不可知就不跟随。
  if (!hostname) {
    throw new Error('Redirect target could not be determined; refusing to follow the redirect');
  }
  const protocol = options?.protocol ?? 'https:';
  const port = options?.port ? `:${options.port}` : '';
  const path = options?.path ?? '/';
  assertSafeUrl(`${protocol}//${hostname}${port}${path}`);
}

/** Defaults every upstream GET must use. */
function withSafeDefaults(config: any = {}): any {
  return {
    maxRedirects: 5,
    maxContentLength: MAX_RESPONSE_BYTES,
    maxBodyLength: MAX_RESPONSE_BYTES,
    beforeRedirect: redirectGuard,
    validateStatus: (status: number) => status >= 200 && status < 300,
    ...config,
  };
}

/**
 * Safe axios GET: validates the URL (and every redirect hop) before the
 * request is made and caps the response size.
 */
export async function safeAxiosGet<T = any>(url: string, config?: any): Promise<T> {
  assertSafeUrl(url);
  const response = await axios.get(url, withSafeDefaults(config));
  return response.data;
}

/**
 * Safe axios GET that returns the raw response (used for streamed bodies).
 */
export async function safeAxiosGetRaw(url: string, config?: any): Promise<any> {
  assertSafeUrl(url);
  return axios.get(url, withSafeDefaults(config));
}

export default { assertSafeUrl, isPrivateHostname, redirectGuard, safeAxiosGet, safeAxiosGetRaw, MAX_RESPONSE_BYTES };
