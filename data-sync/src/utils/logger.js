const winston = require('winston');
const DailyRotateFile = require('winston-daily-rotate-file');
const path = require('path');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');

/**
 * 结构化 JSON 日志系统
 * 支持日志轮转、敏感信息过滤、多级别输出
 *
 * 安全特性：
 * - 消息字符串和元数据双重脱敏（Critical 修复）
 * - 精确密钥模式匹配，避免误报/漏报（High 修复）
 * - 日志注入防护：控制字符/ANSI 转义（High 修复）
 * - 审计日志哈希链：篡改检测（High 修复）
 * - 审计日志外部转发：可选不可变存储（High 修复）
 */

// ==================== 配置校验 ====================
const VALID_LOG_LEVELS = new Set([
  'error', 'warn', 'info', 'http', 'verbose', 'debug', 'silly',
]);
const LOG_LEVEL = VALID_LOG_LEVELS.has(process.env.LOG_LEVEL)
  ? process.env.LOG_LEVEL
  : 'info';
const LOG_DIR = path.resolve(
  process.env.LOG_DIR || path.join(process.cwd(), 'logs')
);

// ==================== 敏感字段匹配（精确词边界，避免误报） ====================
// 不再使用 includes('key') 这类过宽匹配，避免 monkey/keyword 等误报
const SENSITIVE_FIELDS = [
  'password', 'passwd', 'pwd', 'secret', 'token', 'mnemonic',
  'authorization', 'cookie', 'credential', 'credentials',
  'apikey', 'api_key', 'privatekey', 'private_key', 'privkey',
  'accesstoken', 'access_token', 'refreshtoken', 'refresh_token',
  'idtoken', 'id_token', 'sessionid', 'session_id',
  'authtoken', 'auth_token', 'clientsecret', 'client_secret',
  'seedphrase', 'seed_phrase',
];

// 正则：key 转为 snake_case 后，检查是否包含敏感字段作为独立段
// 例如 apiKey → api_key → 匹配 api_key；monkey → monkey → 不匹配
const SENSITIVE_KEY_REGEX = new RegExp(
  '(?:^|_)(' + SENSITIVE_FIELDS.join('|') + ')(?:$|_)',
  'i'
);

function toSnakeCase(str) {
  return str.replace(/([A-Z])/g, '_$1').toLowerCase();
}

function isSensitiveKey(key) {
  return SENSITIVE_KEY_REGEX.test(toSnakeCase(key));
}

// ==================== 密钥模式 ====================
// [Audit-2026-12-07 P1 修复]
// 旧实现把「整串精确匹配」用的 AWS_SECRET 正则（/^[A-Za-z0-9/+=]{40}$/）直接转成
// 全局替换使用，并把任意 0x+64hex 一律当成 ETH 私钥，结果：
//   * Merkle Root / Chainlink requestId / txHash（0x+64hex）被脱敏成
//     [ETH_PRIVATE_KEY_REDACTED] → 审计链不再记录「哪个地址 / 哪个根」
//   * 恰好 40 字符的值（典型：git commit SHA-1）被脱敏成 [AWS_SECRET_REDACTED]
//   * 反过来，真正的密钥嵌在长文本里（"secret=xxxx"）反而不会被脱敏
// 现在拆成三类规则：
//   1) 形状型（格式唯一）：JWT / AKIA / Stripe / Slack / GitHub PAT / Google API
//      → 出现在文本中即可判定，可安全做子串替换
//   2) 上下文赋值型：secret_key = ... / PRIVATE_KEY: ...
//      → 只有带 key 前缀时才替换「值」部分
//   3) 0x 前缀的十六进制串（地址 / Merkle Root / requestId）：不按形状脱敏；
//      私钥只通过「敏感字段名」或「私钥上下文」脱敏

// 形状型：格式唯一 → 文本内子串替换也安全
const SHAPE_PATTERNS = [
  { name: 'JWT', re: /eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/ },
  { name: 'AWS_ACCESS_KEY', re: /AKIA[0-9A-Z]{16}/ },
  { name: 'STRIPE_KEY', re: /(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9]{20,}/ },
  { name: 'SLACK_TOKEN', re: /xox[abprs]-[A-Za-z0-9-]{10,}/ },
  { name: 'GITHUB_PAT', re: /(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,}/ },
  { name: 'GOOGLE_API', re: /AIza[0-9A-Za-z_-]{35}/ },
];

// 整串精确匹配型：子串匹配误报率高（助记词）
const EXACT_PATTERNS = [
  { name: 'MNEMONIC_12', re: /^([a-z]{3,8}\s){11}[a-z]{3,8}$/i },
  { name: 'MNEMONIC_24', re: /^([a-z]{3,8}\s){23}[a-z]{3,8}$/i },
];

// 上下文赋值型：必须带 key 前缀才算密钥（只替换「值」部分，保留 key 名）
const CONTEXT_PATTERNS = [
  {
    name: 'SECRET_VALUE',
    re: /((?:private[_\s-]?key|priv[_\s-]?key|secret[_\s-]?key|secret[_\s-]?access[_\s-]?key|aws[_\s-]?secret[_\s-]?access[_\s-]?key|client[_\s-]?secret|api[_\s-]?key|apikey|access[_\s-]?key|mnemonic|seed[_\s-]?phrase|passphrase|password|passwd|token|secret)\s*["']?\s*[=:]\s*["']?)([^\s"',;]{6,})/gi,
  },
  // 私钥的空格写法：'private key 0x...' / '私钥 0x...'
  {
    name: 'ETH_PRIVATE_KEY',
    re: /((?:private[_\s-]?key|priv[_\s-]?key|私钥)\s+)((?:0x)?[a-fA-F0-9]{64})\b/gi,
  },
];

// 哈希 / 标识符字段：其值是 Merkle Root、requestId、txHash 等，
// 不能按形状当成私钥脱敏
const HASH_CONTEXT_KEYS = new Set([
  'merkleroot', 'merkle_root', 'merkleroothex', 'oldroot', 'newroot',
  'root', 'roots', 'requestid', 'request_id', 'txhash', 'tx_hash',
  'hash', 'hashes', 'blockhash', 'block_hash', 'commitment',
  'proof', 'leaf', 'leaves',
]);

// AWS Secret（40 字符 base64 风格）
const AWS_SECRET_RE = /^[A-Za-z0-9/+=]{40}$/;
// 纯十六进制串：与 git commit SHA-1 无法区分 → 不按形状脱敏
const HEX_ONLY_RE = /^[0-9a-fA-F]+$/;
// 0x 前缀的十六进制串：地址 / Merkle Root / requestId
const HEX_PREFIXED_RE = /^0x[0-9a-fA-F]+$/i;
// ETH 私钥形状
const ETH_PRIVATE_KEY_RE = /^0x[a-fA-F0-9]{64}$/;

/**
 * 扫描字符串是否匹配已知密钥模式（整串精确匹配）
 * @param {string} str
 * @param {{allowHexPrivateKey?: boolean}} options - allowHexPrivateKey=true 时
 *        才把 0x+64hex 当作 ETH 私钥（调用方已知该值不是哈希/标识符时）
 */
function scanSecretExact(str, options = {}) {
  const { allowHexPrivateKey = false } = options;
  if (typeof str !== 'string' || str.length === 0) return null;

  for (const { name, re } of EXACT_PATTERNS) {
    if (re.test(str)) return `[${name}_REDACTED]`;
  }

  // AWS Secret：纯十六进制串（git SHA-1）与 0x 前缀串一律排除
  if (
    AWS_SECRET_RE.test(str) &&
    !HEX_ONLY_RE.test(str) &&
    !HEX_PREFIXED_RE.test(str)
  ) {
    return '[AWS_SECRET_REDACTED]';
  }

  if (allowHexPrivateKey && ETH_PRIVATE_KEY_RE.test(str)) {
    return '[ETH_PRIVATE_KEY_REDACTED]';
  }

  return null;
}

/**
 * 扫描字符串中的嵌入式密钥（子串匹配 + 上下文匹配）
 */
function scanSecretInText(str, options = {}) {
  if (typeof str !== 'string' || str.length === 0) return str;
  const { allowHexPrivateKey = false } = options;

  // 1) 整串精确匹配
  const exact = scanSecretExact(str, { allowHexPrivateKey });
  if (exact) return exact;

  let result = str;

  // 2) 上下文赋值型：只替换「值」，保留 key 名
  for (const { name, re } of CONTEXT_PATTERNS) {
    const flags = re.flags.includes('g') ? re.flags : `${re.flags}g`;
    const globalRe = new RegExp(re.source, flags);
    result = result.replace(globalRe, (match, prefix) => `${prefix}[${name}_REDACTED]`);
  }

  // 3) 形状型：文本内子串替换
  for (const { name, re } of SHAPE_PATTERNS) {
    result = result.replace(new RegExp(re.source, 'g'), `[${name}_REDACTED]`);
  }

  return result;
}

// ==================== 日志注入防护 ====================
/**
 * 转义控制字符和 ANSI 转义序列，防止日志注入
 * 将 \r\n \x1b[2J 等控制字符转为可见的 \uXXXX 表示
 */
function sanitizeForLog(s) {
  if (s === null || s === undefined) return String(s);
  return String(s).replace(
    /[\u0000-\u001F\u007F-\u009F]/g,
    (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`
  );
}

// ==================== 递归脱敏 ====================
/**
 * 递归脱敏对象：敏感字段值替换为 [REDACTED]，字符串值扫描密钥模式
 */
function redactObject(obj, depth = 0) {
  if (depth > 5) return '[MAX_DEPTH]';
  if (obj === null || obj === undefined) return obj;

  if (typeof obj === 'string') {
    // 对字符串值进行密钥模式扫描（精确匹配 + 嵌入式扫描）
    return scanSecretInText(obj);
  }
  if (typeof obj === 'number' || typeof obj === 'boolean') return obj;
  if (typeof obj === 'bigint') return obj.toString();
  if (typeof obj === 'function') return '[FUNCTION]';
  if (typeof obj === 'symbol') return '[SYMBOL]';
  if (obj instanceof Date) return obj.toISOString();
  if (obj instanceof Error) {
    return redactObject(
      { message: obj.message, name: obj.name, stack: obj.stack, code: obj.code },
      depth
    );
  }
  if (obj instanceof RegExp) return obj.toString();
  if (Buffer.isBuffer(obj) || obj instanceof Uint8Array) {
    return `[Buffer:${obj.length}bytes]`;
  }

  if (Array.isArray(obj)) {
    return obj.map((item) => redactObject(item, depth + 1));
  }

  if (typeof obj === 'object') {
    const result = {};
    for (const [key, value] of Object.entries(obj)) {
      const lowerKey = key.toLowerCase();
      if (isSensitiveKey(key)) {
        // 敏感字段：直接脱敏
        result[key] = '[REDACTED]';
      } else if (
        (lowerKey === 'merkleroot' || lowerKey === 'merkle_root') &&
        typeof value === 'string'
      ) {
        // Merkle Root 截断显示（保留可辨识的前缀）
        result[key] =
          value.length > 20 ? value.slice(0, 20) + '...' : value;
      } else if (typeof value === 'string') {
        // [Audit-2026-12-07 P1 修复] 按字段语义决定是否允许「形状型私钥」判定：
        // merkleRoot / requestId / txHash 这类哈希标识符字段里的 0x+64hex 不是私钥，
        // 按形状脱敏会把审计链里的「哪个根 / 哪个 requestId」抹掉。
        const allowHexPrivateKey = !HASH_CONTEXT_KEYS.has(lowerKey);
        result[key] = scanSecretInText(value, { allowHexPrivateKey });
      } else {
        result[key] = redactObject(value, depth + 1);
      }
    }
    return result;
  }

  return obj;
}

// ==================== 审计日志哈希链（篡改检测） ====================
// [P3 修复] 旧实现把链头放在模块级变量里、每次进程启动都从 genesis 常量重来：
// 重启后第一条审计的 prevHash 与磁盘上最后一条的 hash 接不上，等于链条从头开始；
// 且没有任何校验入口。现在把链头落盘到状态文件并在启动时恢复。
const AUDIT_CHAIN_STATE_FILE = path.join(LOG_DIR, 'audit-chain-head.json');
const AUDIT_GENESIS_HASH = crypto
  .createHash('sha256')
  .update('fidesorigin-audit-genesis')
  .digest('hex');

function readAuditChainHead() {
  try {
    const parsed = JSON.parse(fs.readFileSync(AUDIT_CHAIN_STATE_FILE, 'utf8'));
    if (parsed && typeof parsed.hash === 'string' && /^[0-9a-f]{64}$/.test(parsed.hash)) {
      return parsed.hash;
    }
  } catch (_) {
    // 首次启动 / 文件不可读 → 回落到 genesis
  }
  return null;
}

function writeAuditChainHead(hash) {
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    fs.writeFileSync(
      AUDIT_CHAIN_STATE_FILE,
      JSON.stringify({ hash, updatedAt: new Date().toISOString() }),
      { mode: 0o600 }
    );
  } catch (_) {
    // 落盘失败不得阻断审计写入本身
  }
}

let auditHashChain = readAuditChainHead() || AUDIT_GENESIS_HASH;

function computeAuditHash(entry) {
  const data = JSON.stringify(entry) + auditHashChain;
  return crypto.createHash('sha256').update(data).digest('hex');
}

/**
 * [P3 修复] 校验一段审计条目序列的哈希链是否自洽。
 * 按 audit() 写入时的字段顺序重建 canonical 对象再重算，避免 winston 合并
 * level/message/timestamp 后键序变化导致的误判。
 * @param {Array<object>} entries 按写入顺序排列的审计条目
 * @returns {{ok: boolean, count?: number, head?: string, index?: number, reason?: string}}
 */
function verifyAuditChain(entries) {
  if (!Array.isArray(entries)) {
    throw new Error('verifyAuditChain: entries must be an array');
  }
  let prev = null;
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (!e || typeof e !== 'object') {
      return { ok: false, index: i, reason: 'entry is not an object' };
    }
    if (prev !== null && e.prevHash !== prev) {
      return { ok: false, index: i, reason: 'prevHash does not link to previous entry' };
    }
    const canonical = {
      audit: e.audit,
      action: e.action,
      details: e.details,
      auditTimestamp: e.auditTimestamp,
      prevHash: e.prevHash,
    };
    const expected = crypto
      .createHash('sha256')
      .update(JSON.stringify(canonical) + e.prevHash)
      .digest('hex');
    if (expected !== e.hash) {
      return { ok: false, index: i, reason: 'hash mismatch' };
    }
    prev = e.hash;
  }
  return { ok: true, count: entries.length, head: prev };
}

// ==================== Logger 创建 ====================
function createLogger(label = 'app') {
  const isProduction = process.env.NODE_ENV === 'production';

  const transports = [
    // 控制台输出（开发环境彩色，生产环境结构化）
    new winston.transports.Console({
      level: LOG_LEVEL,
      format: winston.format.combine(
        winston.format.timestamp({ format: 'YYYY-MM-DD HH:mm:ss.SSS' }),
        winston.format.colorize({ all: !isProduction }),
        winston.format.printf(
          ({ level, message, timestamp, label: l, ...meta }) => {
            const metaStr =
              Object.keys(meta).length > 0 ? ' ' + JSON.stringify(meta) : '';
            // [High 修复] 对所有用户可控字段进行控制字符转义
            return `${timestamp} [${sanitizeForLog(
              l || label
            )}] ${level}: ${sanitizeForLog(message)}${metaStr}`;
          }
        )
      ),
    }),
  ];

  // 文件输出（生产环境启用）
  if (isProduction || process.env.ENABLE_FILE_LOG === 'true') {
    // 应用日志 - 按天轮转
    transports.push(
      new DailyRotateFile({
        filename: path.join(LOG_DIR, 'app-%DATE%.log'),
        datePattern: 'YYYY-MM-DD',
        zippedArchive: true,
        maxSize: '50m',
        maxFiles: '30d',
        level: LOG_LEVEL,
        format: winston.format.combine(
          winston.format.timestamp(),
          winston.format.json()
        ),
      })
    );

    // 错误日志 - 单独文件
    transports.push(
      new DailyRotateFile({
        filename: path.join(LOG_DIR, 'error-%DATE%.log'),
        datePattern: 'YYYY-MM-DD',
        zippedArchive: true,
        maxSize: '50m',
        maxFiles: '60d',
        level: 'error',
        format: winston.format.combine(
          winston.format.timestamp(),
          winston.format.json()
        ),
      })
    );

    // 审计日志 - 单独文件（保留90天）
    // [High 修复] 部署侧应配合 chattr +a 实现真正的 append-only
    transports.push(
      new DailyRotateFile({
        filename: path.join(LOG_DIR, 'audit-%DATE%.log'),
        datePattern: 'YYYY-MM-DD',
        zippedArchive: true,
        maxSize: '100m',
        maxFiles: '90d',
        level: 'info',
        format: winston.format.combine(
          winston.format.timestamp(),
          winston.format.json()
        ),
      })
    );

    // [High 修复] 审计日志外部转发到不可变存储（可选）
    // 配置 AUDIT_SERVER_HOST 后启用，提供 WORM/SIEM 级别的防篡改保障
    if (process.env.AUDIT_SERVER_HOST) {
      transports.push(
        new winston.transports.Http({
          host: process.env.AUDIT_SERVER_HOST,
          port: parseInt(process.env.AUDIT_SERVER_PORT) || 443,
          path: process.env.AUDIT_SERVER_PATH || '/audit/events',
          ssl: process.env.AUDIT_SERVER_SSL !== 'false',
          level: 'info',
          timeout: 5000,  // [Fix] 5秒超时，防止永久挂起
          headers: {
            'Authorization': process.env.AUDIT_SERVER_AUTH || '',  // [Fix] 身份认证
            'Content-Type': 'application/json',
          },
          format: winston.format.combine(
            winston.format.timestamp(),
            winston.format.json()
          ),
        })
      );
    }
  }

  const logger = winston.createLogger({
    defaultMeta: { label, pid: process.pid, hostname: os.hostname() },
    transports,
    exitOnError: false,
  });

  // [Critical 修复] 包装方法：消息字符串和元数据均脱敏
  const wrap = (level) => (message, meta = {}) => {
    // 对 message 字符串进行脱敏（此前完全绕过）
    let safeMessage;
    if (typeof message === 'string') {
      safeMessage = sanitizeForLog(scanSecretInText(message));
    } else if (message instanceof Error) {
      safeMessage = sanitizeForLog(
        scanSecretInText(message.message || String(message))
      );
    } else {
      safeMessage = sanitizeForLog(String(message));
    }
    const safeMeta = redactObject(meta);
    logger.log(level, safeMessage, safeMeta);
  };

  return {
    debug: wrap('debug'),
    info: wrap('info'),
    warn: wrap('warn'),
    error: wrap('error'),

    // [High 修复] 审计日志：带哈希链 + 消息/动作脱敏
    audit: (action, details = {}) => {
      const safeAction = sanitizeForLog(
        scanSecretInText(String(action))
      );
      const safeDetails = redactObject(details);

      // 构建带哈希链的审计条目
      const entry = {
        audit: true,
        action: safeAction,
        details: safeDetails,
        // 用 auditTimestamp 而非 timestamp：winston 的 format.timestamp() 会覆盖
        // 同名元数据字段，日志里就再也拿不回写入时的原始时间戳，链校验会失配。
        auditTimestamp: new Date().toISOString(),
        prevHash: auditHashChain,
      };
      entry.hash = computeAuditHash(entry);
      auditHashChain = entry.hash;
      writeAuditChainHead(auditHashChain);

      logger.log(
        'info',
        sanitizeForLog(`[AUDIT] ${safeAction}`),
        entry
      );
    },

    // 原始 logger（用于高级用法，调用方需自行脱敏）
    raw: logger,
  };
}

// 全局默认 logger
const defaultLogger = createLogger('datasync');

module.exports = {
  createLogger,
  defaultLogger,
  redactObject,
  sanitizeForLog,
  verifyAuditChain,
};