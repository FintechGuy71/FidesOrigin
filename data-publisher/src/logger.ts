import winston from 'winston';
import { config } from './config';

const { combine, timestamp, json, errors } = winston.format;

// Redact sensitive fields from logs — recursively scan nested objects
const redactFormat = winston.format((info: any) => {
  // [Audit 2026-12-10 P1] `logger.error(err)` makes winston use the Error
  // instance itself as the record (create-logger.js:78: `const info = msg &&
  // msg.message && msg || { message: msg }`). `message` and `stack` are own
  // NON-enumerable properties on an Error, so `{ ...info }` dropped both and
  // the emitted record carried no error content at all. Copy them explicitly
  // and keep honouring LOG_INCLUDE_STACKS for the top-level stack.
  const source = info instanceof Error
    ? { ...info, message: info.message, name: info.name }
    : { ...info };
  const redacted = deepRedact(source);
  if (info instanceof Error) {
    redacted.stack = info.stack
      ? (shouldIncludeStacks() ? info.stack : '[STACK REDACTED]')
      : undefined;
  }
  
  // Redact embedded JSON in message strings
  if (redacted.message && typeof redacted.message === 'string') {
    for (const key of sensitiveKeys) {
      const regex = new RegExp(`"${key}":\\s*"[^"]*"`, 'gi');
      redacted.message = redacted.message.replace(regex, `"${key}": "***REDACTED***"`);
    }
  }
  
  // [Audit 2026-12-10 P1] deepRedact() rebuilds the record from Object.keys(),
  // which drops winston's triple-beam symbol properties. winston-transport
  // filters every record with `this.levels[level] >= this.levels[info[LEVEL]]`
  // (winston-transport/modern.js:80); with `Symbol.for('level')` gone that
  // comparison becomes `2 >= undefined` -> false and the record is silently
  // discarded. Measured on the real module: info/warn/error produced no stdout
  // output and logs/{error,combined}.log stayed at 0 bytes, while
  // `exception: true` records still arrived because that branch bypasses the
  // level filter. Re-attach the level symbol so records reach the transports.
  // `Symbol.for('splat')` is deliberately NOT copied: it carries the raw,
  // unredacted splat arguments.
  const levelSymbol = Symbol.for('level');
  const levelValue = info[levelSymbol] ?? redacted.level;
  if (levelValue !== undefined) {
    redacted[levelSymbol] = levelValue;
  }
  
  return redacted;
});

// [Audit 2026-12-08 P3] 'keyid' and 'vaultpath' were missing: the KMS key id
// is logged under the field name `keyId` and the Vault secret path under
// `path`, so neither matched the list and both landed in the log files.
const sensitiveKeys = ['privateKey', 'apiKey', 'secret', 'password', 'token', 'vaultToken', 'kmsKeyId', 'oraclePrivateKey', 'keyid', 'vaultpath'];

/**
 * [Audit 2026-12-08 P3] LOG_INCLUDE_STACKS=true keeps the real stack traces.
 * The documented flag used to be a no-op: the `if` block contained only
 * comments and every Error was replaced with '[STACK REDACTED]'.
 */
function shouldIncludeStacks(): boolean {
  return (process.env.LOG_INCLUDE_STACKS ?? '').trim().toLowerCase() === 'true';
}

function deepRedact(obj: any, seen = new WeakSet()): any {
  if (obj === null || obj === undefined) return obj;
  if (typeof obj !== 'object') return obj;
  if (seen.has(obj)) return '[Circular]';
  seen.add(obj);
  
  if (Array.isArray(obj)) {
    return obj.map(item => deepRedact(item, seen));
  }
  
  if (obj instanceof Date) return obj.toISOString();
  if (obj instanceof Error) {
    return {
      message: obj.message,
      name: obj.name,
      stack: obj.stack ? (shouldIncludeStacks() ? obj.stack : '[STACK REDACTED]') : undefined,
    };
  }
  // [Audit-Fix #24] Stack trace handling strategy:
  // - Error stacks are redacted in production to avoid leaking internal file paths and server configuration.
  // - In development mode, stacks are preserved for debugging (handled by the dev-format printf below).
  // - To override: set LOG_INCLUDE_STACKS=true in the environment to always include stack traces.
  if (obj instanceof Buffer || obj instanceof Uint8Array) return '[BINARY REDACTED]';
  
  const redacted: any = {};
  for (const key of Object.keys(obj)) {
    const lowerKey = key.toLowerCase();
    if (sensitiveKeys.some(sk => lowerKey.includes(sk.toLowerCase()))) {
      redacted[key] = '***REDACTED***';
    } else if (typeof obj[key] === 'object' && obj[key] !== null) {
      redacted[key] = deepRedact(obj[key], seen);
    } else {
      redacted[key] = obj[key];
    }
  }
  return redacted;
}

export const logger = winston.createLogger({
  level: config.logLevel,
  defaultMeta: { 
    service: 'fidesorigin-data-publisher',
    env: config.env,
    version: process.env.npm_package_version || '1.0.0',
  },
  format: combine(
    timestamp(),
    redactFormat(),
    errors({ stack: true }),
    json()
  ),
  transports: [
    new winston.transports.Console({
      format: config.env === 'development' 
        ? combine(
            timestamp({ format: 'YYYY-MM-DD HH:mm:ss' }),
            winston.format.colorize(),
            winston.format.printf(({ level, message, timestamp, service, ...rest }: any) => {
              const meta = Object.keys(rest).length > 0 ? JSON.stringify(rest) : '';
              return `${timestamp} [${level}] ${service}: ${message} ${meta}`;
            })
          )
        : undefined
    }),
    // File transport for production
    ...(config.env === 'production' ? [
      new winston.transports.File({ 
        filename: 'logs/error.log', 
        level: 'error',
        maxsize: 10 * 1024 * 1024, // 10MB
        maxFiles: 5,
      }),
      new winston.transports.File({ 
        filename: 'logs/combined.log',
        maxsize: 50 * 1024 * 1024, // 50MB
        maxFiles: 10,
      }),
    ] : []),
  ],
  exitOnError: false,
});

// Handle uncaught exceptions
logger.exceptions.handle(
  new winston.transports.Console(),
  ...(config.env === 'production' ? [new winston.transports.File({ filename: 'logs/exceptions.log' })] : [])
);

logger.rejections.handle(
  new winston.transports.Console(),
  ...(config.env === 'production' ? [new winston.transports.File({ filename: 'logs/rejections.log' })] : [])
);

export default logger;
