/**
 * KmsSigner.ts — Unified KMS Signer for FidesOrigin
 *
 * Provides a production-ready AWS KMS signer and a local development fallback
 * that conforms to the ethers v6 AbstractSigner interface.
 *
 * Architecture:
 *   ┌─────────────────┐     ┌──────────────────┐
 *   │   createSigner  │────▶│   KmsSigner      │
 *   │   (factory)     │     │  (AbstractSigner) │
 *   └─────────────────┘     └──────────────────┘
 *          │                        │
 *          ├─ KMS_PROVIDER=aws ────▶│─▶ AWS KMS (GetPublicKey + Sign)
 *          └─ KMS_PROVIDER=local ───▶│─▶ ethers.Wallet (dev only)
 *
 * Security:
 *   - Production: private key NEVER leaves AWS KMS
 *   - Local: 默认关闭。启用需要【双重显式 opt-in】：
 *       1) ALLOW_LOCAL_SIGNER=true（或 config/options 里的 allowLocalSigner: true）
 *       2) NODE_ENV 属于 {development, test}（未设置 / prod / staging 等一律按生产拒绝）
 *     守卫不依赖单次字符串比较，构建期内联 NODE_ENV 也无法绕过第 1 层。
 *   - s normalization (low-s) enforced to prevent malleability attacks
 *   - 扁平签名恒为 65 字节（v 只带 parity）；EIP-155 的 chain 绑定由 ethers 在
 *     交易序列化时依据 tx.chainId 计算
 *
 * @see https://docs.ethers.io/v6/api/providers/abstract-signer/
 */

import {
  AbstractSigner,
  Provider,
  Transaction,
  Signature,
  ethers,
  SigningKey,
  TransactionLike,
  TypedDataDomain,
  TypedDataField,
  Signer,
} from 'ethers';
import {
  KMSClient,
  GetPublicKeyCommand,
  SignCommand,
  SignCommandOutput,
} from '@aws-sdk/client-kms';

// ───────────────────────────────────────────────────────────────────────────
// 1. KMS Provider Type
// ───────────────────────────────────────────────────────────────────────────

export type KmsProvider = 'aws' | 'local';

export interface KmsSignerConfig {
  provider?: KmsProvider;           // 'aws' | 'local'（默认 'aws'：安全默认）
  awsKeyId?: string;                // AWS KMS Key ID (arn, alias, or raw key id)
  awsRegion?: string;              // AWS Region
  localPrivateKey?: string;        // Fallback: raw hex private key (dev only)
  providerInstance?: Provider;      // Ethers provider
  /** [P2] 没有 providerInstance 时，用该 RPC URL 现场创建 JsonRpcProvider */
  rpcUrl?: string;
  /** [P1] 允许使用明文私钥（仍要求 NODE_ENV ∈ {development, test}） */
  allowLocalSigner?: boolean;
}

// ───────────────────────────────────────────────────────────────────────────
// 2. AWS KMS Signer
// ───────────────────────────────────────────────────────────────────────────

export class KmsSigner extends AbstractSigner {
  private readonly _kmsClient: KMSClient;
  private readonly _keyId: string;
  private readonly _address: string;
  private readonly _chainId?: number;

  constructor(kmsClient: KMSClient, keyId: string, address: string, provider?: Provider, chainId?: number) {
    super(provider);
    this._kmsClient = kmsClient;
    this._keyId = keyId;
    this._address = address;
    this._chainId = chainId;
  }

  async getAddress(): Promise<string> {
    return this._address;
  }

  async signMessage(message: string | Uint8Array): Promise<string> {
    const msgHash = ethers.hashMessage(message);
    return this._kmsSign(msgHash);
  }

  async signTransaction(tx: TransactionLike): Promise<string> {
    const populated = (await this.populateTransaction(tx)) as TransactionLike & {
      hash?: string;
    };

    // [FIX 2026-12-08 P0] ethers v6 的 AbstractSigner.populateTransaction() 必然会
    // 注入 `from`（签名者地址），而 Transaction.from() 对未签名交易断言
    // "unsigned transaction cannot define '.from'" → 原实现在【任何链】上签名前就抛错，
    // KMS 签名路径完全不可用。
    // ethers 自己的 Wallet.signTransaction() 同样是先删掉 from 再构造 Transaction，
    // 这里保持一致：剥离签名者专属字段（from / hash）。
    const unsignedTx = { ...populated };
    delete unsignedTx.from;
    delete unsignedTx.hash;

    const txObj = Transaction.from(unsignedTx);

    // [FIX 2026-12-08 P2] 非正的 chain id（0 或负数哨兵）无法做 EIP-155 绑定，
    // ethers 的 getNormalizedV 对 v < 35 直接抛 "invalid v" → 提前给出明确错误。
    const chainId: bigint = txObj.chainId;
    // [AUDIT 2026-12-12] 原实现用 BigInt 字面量 `0n`。apps/web 的 tsconfig target 是
    //   ES2017（lib 含 esnext），TS2737 拒绝字面量并连带让 apps/web 的 typecheck 与
    //   Next.js build 失败。改用 BigInt() 构造函数——lib esnext 下可用，且不依赖 target。
    if (chainId <= BigInt(0)) {
      throw new Error(
        `Invalid chainId "${chainId}": EIP-155 chain ids must be a positive integer`
      );
    }

    const unsignedHash = txObj.unsignedHash;
    // 只对交易哈希签名；EIP-155 的 chain 绑定由 ethers 在序列化阶段依据
    // tx.chainId 重新计算（详见 _derToRSV 的注释）。
    const flatSig = await this._kmsSign(unsignedHash);
    const sig = Signature.from(flatSig);
    txObj.signature = sig;

    // 防御性校验：恢复出的签名者必须与 KMS 公钥推导出的地址一致
    const recovered = txObj.from;
    if (recovered && recovered.toLowerCase() !== this._address.toLowerCase()) {
      throw new Error(
        `Signature recovery mismatch: recovered ${recovered}, expected ${this._address}`
      );
    }

    return txObj.serialized;
  }

  async signTypedData(
    domain: TypedDataDomain,
    types: Record<string, TypedDataField[]>,
    value: Record<string, unknown>
  ): Promise<string> {
    const msgHash = ethers.TypedDataEncoder.hash(domain, types, value);
    return this._kmsSign(msgHash);
  }

  connect(provider: Provider): KmsSigner {
    return new KmsSigner(this._kmsClient, this._keyId, this._address, provider, this._chainId);
  }

  // ─── Internal: AWS KMS Sign + DER→RSV conversion ─────────────────────────

  private async _kmsSign(msgHash: string): Promise<string> {
    const response: SignCommandOutput = await (this._kmsClient as any).send(
      new SignCommand({
        KeyId: this._keyId,
        Message: Buffer.from(msgHash.slice(2), 'hex'),
        MessageType: 'DIGEST',
        SigningAlgorithm: 'ECDSA_SHA_256',
      })
    );

    if (!response.Signature) {
      throw new Error('KMS signing failed: no signature returned');
    }

    return this._derToRSV(Buffer.from(response.Signature), msgHash, this._address);
  }

  /**
   * Convert DER-encoded ECDSA signature to a flat 65-byte RSV hex string.
   * Handles s-normalization (low-s) and recovery-id detection.
   *
   * [FIX 2026-12-08 P0] 原实现把 EIP-155 的 `v = 35 + 2*chainId (+0/1)` 直接拼进
   * 扁平签名。EIP-155 的 v 是变长大整数：chainId ≥ 111 时 baseV ≥ 257，需要 2~4 字节，
   * 而扁平签名（r||s||v）里 v 只能占 1 字节 → 产出 66/68 字节的 hex，
   * ethers 的 Signature.from() 直接抛 "invalid raw signature length"，
   * 于是 signMessage / signTransaction 在 Sepolia(11155111)、Hardhat(31337)、
   * Polygon(137)、Arbitrum(42161)、Base(8453) 等链上全部失败（chainId=1 恰好
   * 落在 1 字节内，才掩盖了问题）。
   *
   * 正确做法（与 ethers 自身的 Wallet 一致）：扁平签名只携带 recovery parity
   * （v = 27/28，恒为 65 字节）；EIP-155 的 chain 绑定由 ethers 在交易序列化时
   * 依据 tx.chainId 重新计算（ethers transaction.ts → _serializeLegacy →
   * Signature.getChainIdV(chainId, sig.v)）；typed tx 则把 chainId 放进 payload，
   * 同样自带链绑定。
   */
  private _derToRSV(derSig: Buffer, msgHash: string, address: string): string {
    let offset = 0;

    // SEQUENCE
    if (derSig[offset++] !== 0x30) {
      throw new Error('Invalid DER signature: expected SEQUENCE');
    }
    // [FIX 2026-10-02] 与 _deriveAddressFromPublicKey 同型错误：_readDerLength 返回
    // 【长度值】（DER 签名外层约 68~72），而这里要跳过的是【长度字段本身】(1 字节)。
    // 原实现使 offset 从 1 跳到 69+ → 下一步不是 0x02 → 任何合法 DER 签名都解析失败，
    // 即 AWS KMS 签名路径完全不可用。下方 r/s 两处用的就是正确的 _derLengthSize。
    offset += this._derLengthSize(derSig, offset);

    // INTEGER r
    if (derSig[offset++] !== 0x02) {
      throw new Error('Invalid DER signature: expected INTEGER for r');
    }
    const rLen = this._readDerLength(derSig, offset);
    offset += this._derLengthSize(derSig, offset);
    // [AUDIT FIX 2026-09-18 R3-L15] 畸形 DER 防护：长度越界/超长直接拒绝，
    // 不再静默截断（截断会导致 r/s 错位且 offset 失步）。
    // [FIX 2026-10-02] 越界检查必须用【内容起始 offset】而非【跳过前导零后的 rStart】：
    // rLen 是 DER 声明的内容长度，本身已包含那个可选的 0x00 前导字节。
    // 原实现先 `rStart++` 再判 `rStart + rLen`，等于把前导零计了两次 → 对合法签名
    // 误报 "exceeds buffer"。r 因为后面还有 s 占位通常不会触发，但 s 位于末尾时
    // 只要 s 需要前导零（s 高位为 1，实测概率约 50%）就必然差 1 字节而误拒。
    if (offset + rLen > derSig.length) {
      throw new Error('Invalid DER signature: r exceeds buffer');
    }
    let rStart = offset;
    if (derSig[rStart] === 0x00 && rLen > 32) rStart++;
    const r = derSig.subarray(rStart, rStart + Math.min(rLen, 32));
    offset += rLen;

    // INTEGER s
    if (derSig[offset++] !== 0x02) {
      throw new Error('Invalid DER signature: expected INTEGER for s');
    }
    const sLen = this._readDerLength(derSig, offset);
    offset += this._derLengthSize(derSig, offset);
    // [FIX 2026-10-02] 同 r：先按声明长度校验，再跳过可选前导零。
    if (offset + sLen > derSig.length) {
      throw new Error('Invalid DER signature: s exceeds buffer');
    }
    let sStart = offset;
    if (derSig[sStart] === 0x00 && sLen > 32) sStart++;
    const s = derSig.subarray(sStart, sStart + Math.min(sLen, 32));

    const rHex = '0x' + r.toString('hex').padStart(64, '0');
    const sHex = '0x' + s.toString('hex').padStart(64, '0');

    // s-normalization: enforce low-s (BIP-62 / EIP-2)
    const secp256k1N = BigInt('0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141');
    const halfN = secp256k1N / BigInt(2);
    const sVal = BigInt(sHex);
    const sNormalized =
      sVal > halfN
        ? '0x' + (secp256k1N - sVal).toString(16).padStart(64, '0')
        : sHex;

    // Recovery ID 穷举：只取 parity（27/28），保证输出恒为 65 字节扁平签名。
    // （EIP-155 的 v 由 ethers 在交易序列化阶段依据 tx.chainId 计算，见上方注释）
    const vCandidates: number[] = [27, 28];

    for (const v of vCandidates) {
      try {
        const pubKey = SigningKey.recoverPublicKey(msgHash, {
          r: rHex,
          s: sNormalized,
          v,
        });
        const recovered =
          '0x' + ethers.keccak256('0x' + pubKey.slice(4)).slice(26);
        if (recovered.toLowerCase() === address.toLowerCase()) {
          // [FIX 2026-12-08 P0] v 恒为 1 字节的 parity（27/28）→
          // 扁平签名长度恒为 32 + 32 + 1 = 65 字节，ethers 的 Signature.from 可解析。
          // （旧实现此处拼的是 EIP-155 的 v=35+2*chainId，chainId ≥ 111 时是 3~4 字节，
          //   拼出的签名长达 66/68 字节 → Signature.from 抛 "invalid raw signature length"。）
          const vHex = v.toString(16).padStart(2, '0');
          return rHex + sNormalized.slice(2) + vHex;
        }
      } catch {
        // try next v
      }
    }
    throw new Error('Unable to determine signature recovery ID');
  }

  private _readDerLength(buf: Buffer, offset: number): number {
    const firstByte = buf[offset];
    if ((firstByte & 0x80) === 0) return firstByte;
    const numBytes = firstByte & 0x7f;
    let length = 0;
    for (let i = 0; i < numBytes; i++) {
      length = (length << 8) | buf[offset + 1 + i];
    }
    return length;
  }

  private _derLengthSize(buf: Buffer, offset: number): number {
    const firstByte = buf[offset];
    if ((firstByte & 0x80) === 0) return 1;
    return 1 + (firstByte & 0x7f);
  }

  // ─── Static: derive Ethereum address from AWS KMS public key ─────────────

  static async deriveAddress(
    kmsClient: KMSClient,
    keyId: string
  ): Promise<string> {
    const response = await (kmsClient as any).send(
      new GetPublicKeyCommand({ KeyId: keyId })
    );
    if (!response.PublicKey) {
      throw new Error('KMS GetPublicKey returned no public key');
    }
    return this._deriveAddressFromPublicKey(
      Buffer.from(response.PublicKey)
    );
  }

  static _deriveAddressFromPublicKey(publicKey: Buffer): string {
    const buf = publicKey;
    let offset = 0;

    // Parse outer SEQUENCE
    if (buf[offset++] !== 0x30) {
      throw new Error('Invalid SPKI: expected SEQUENCE');
    }
    // [FIX 2026-10-02] 此处原为 `offset += this._readAsn1Length(buf, offset)`，
    // 但 _readAsn1Length 返回的是【长度值】（secp256k1 SPKI 外层为 86），
    // 而这里需要的是【长度字段本身占几字节】（1 字节，即 0x56 这个 tag）。
    // 用错导致 offset 从 1 跳到 87，下一步 buf[87] 不是 0x30 →
    // 对任何合法 SPKI 都抛 'Invalid SPKI: expected AlgorithmIdentifier SEQUENCE'，
    // 即 AWS KMS 模式（createSigner provider:'aws'）在生产完全不可用。
    // 该 bug 此前被 it.skip 的测试掩盖（KmsSigner.test.ts 第 4/5 节）。
    // 正确写法与下方 AlgorithmIdentifier / BIT STRING 两处保持一致，用 _asn1LengthSize。
    offset += this._asn1LengthSize(buf, offset);

    // Parse AlgorithmIdentifier SEQUENCE
    if (buf[offset++] !== 0x30) {
      throw new Error('Invalid SPKI: expected AlgorithmIdentifier SEQUENCE');
    }
    const algoLen = this._readAsn1Length(buf, offset);
    offset += this._asn1LengthSize(buf, offset);
    offset += algoLen;

    // Parse subjectPublicKey BIT STRING
    if (buf[offset++] !== 0x03) {
      throw new Error('Invalid SPKI: expected BIT STRING');
    }
    const bitStrLen = this._readAsn1Length(buf, offset);
    offset += this._asn1LengthSize(buf, offset);
    const unusedBits = buf[offset++];
    if (unusedBits !== 0) {
      throw new Error('Invalid SPKI: unused bits in BIT STRING');
    }

    const ecPoint = buf.subarray(offset, offset + bitStrLen - 1);
    if (ecPoint.length !== 65 || ecPoint[0] !== 0x04) {
      throw new Error(
        `Invalid EC point: expected 65 bytes starting with 0x04, got ${ecPoint.length} bytes`
      );
    }

    const pubKeyNoPrefix = ecPoint.subarray(1);
    // [FIX 2026-10-02] realm-safe 归一化：ethers 的 _getBytes 用 realm-local
    // `value instanceof Uint8Array` 判定，跨 realm 的 Buffer 会得到 false 并抛
    // INVALID_ARGUMENT（实测：vitest 的 vm 隔离环境里 `buf.subarray() instanceof Uint8Array`
    // 为 false，尽管其原型链确实是 Uint8Array）。worker_threads / 部分打包器同样会踩到。
    // `new Uint8Array(view)` 按 length+索引复制元素，不依赖 instanceof，故跨 realm 安全；
    // 纯 Node 生产路径行为不变（此前恰好能通过是因为同 realm）。
    const hash = ethers.keccak256(new Uint8Array(pubKeyNoPrefix));
    return '0x' + hash.substring(26);
  }

  private static _readAsn1Length(buf: Buffer, offset: number): number {
    const firstByte = buf[offset];
    if ((firstByte & 0x80) === 0) return firstByte;
    const numBytes = firstByte & 0x7f;
    let length = 0;
    for (let i = 0; i < numBytes; i++) {
      length = (length << 8) | buf[offset + 1 + i];
    }
    return length;
  }

  private static _asn1LengthSize(buf: Buffer, offset: number): number {
    const firstByte = buf[offset];
    if ((firstByte & 0x80) === 0) return 1;
    return 1 + (firstByte & 0x7f);
  }
}

// ───────────────────────────────────────────────────────────────────────────
// 3. Local Development Fallback (ethers.Wallet)
// ───────────────────────────────────────────────────────────────────────────

export class LocalSigner extends ethers.Wallet {
  private readonly _pk: string;

  constructor(privateKey: string, provider?: Provider) {
    super(privateKey, provider);
    this._pk = privateKey;
  }

  connect(provider: Provider): LocalSigner {
    return new LocalSigner(this._pk, provider);
  }
}

// ───────────────────────────────────────────────────────────────────────────
// 4. Factory: createSigner()
// ───────────────────────────────────────────────────────────────────────────

/**
 * 明文私钥 signer 的显式 opt-in 环境变量。
 * 这一层与 NODE_ENV 判定相互独立：构建期内联 NODE_ENV 无法绕过它。
 */
export const ALLOW_LOCAL_SIGNER_ENV = 'ALLOW_LOCAL_SIGNER';

/** 归一化 NODE_ENV（trim + 小写），避免 'Production ' / 'PROD' 之类的绕过 */
function _normalizeNodeEnv(): string {
  return (process.env.NODE_ENV ?? '').trim().toLowerCase();
}

/**
 * 是否属于「生产类」环境。
 * 只有 development / test 视为非生产；未设置、prod、staging 等一律按生产对待（fail-closed）。
 */
function _isProductionLikeEnv(): boolean {
  const env = _normalizeNodeEnv();
  return env !== 'development' && env !== 'test';
}

/**
 * 明文私钥守卫：必须同时满足
 *   1) NODE_ENV ∈ {development, test}（其余一律按生产对待）
 *   2) 显式 opt-in：ALLOW_LOCAL_SIGNER=true，或调用方传入 allowLocalSigner: true
 */
function _assertPlaintextSignerAllowed(context: string, optIn: boolean): void {
  if (_isProductionLikeEnv()) {
    throw new Error(
      `${context} is forbidden in production (or any non-development environment): ` +
        `plaintext private keys require NODE_ENV="development" or "test" ` +
        `(current NODE_ENV="${process.env.NODE_ENV ?? ''}"). ` +
        `Use KMS_PROVIDER=aws with AWS_KMS_KEY_ID instead.`
    );
  }
  if (!optIn && process.env[ALLOW_LOCAL_SIGNER_ENV] !== 'true') {
    throw new Error(
      `${context} requires explicit opt-in: set ${ALLOW_LOCAL_SIGNER_ENV}=true ` +
        `(or pass allowLocalSigner: true) to sign with a plaintext private key.`
    );
  }
}

export async function createSigner(
  config?: KmsSignerConfig
): Promise<Signer> {
  // [FIX 2026-12-08 P2] 原实现两个分支都是 undefined，等价于直接丢弃 provider：
  //   → signTransaction 抛 ethers 的 "missing provider (operation=populateTransaction)"
  //   → chainId 永远取不到，EIP-155 绑定无从谈起。
  // 现在支持两种来源：显式 providerInstance，或用 rpcUrl 现场建一个 JsonRpcProvider。
  const provider =
    config?.providerInstance ??
    (config?.rpcUrl ? new ethers.JsonRpcProvider(config.rpcUrl) : undefined);

  // [FIX 2026-12-08 P1] 默认值由 'local' 改为 'aws'：明文私钥不再是【默认】签名方式。
  // 空字符串的 KMS_PROVIDER（docker-compose 里常见）按未设置处理。
  const envProvider = (process.env.KMS_PROVIDER ?? '').trim();
  const kmsProvider: KmsProvider =
    config?.provider ?? (envProvider ? (envProvider as KmsProvider) : 'aws');

  // ─── AWS KMS Mode ──────────────────────────────────────────────────────
  if (kmsProvider === 'aws') {
    const keyId = config?.awsKeyId ?? process.env.AWS_KMS_KEY_ID;
    const region = config?.awsRegion ?? process.env.AWS_REGION ?? 'us-east-1';

    if (!keyId) {
      throw new Error(
        'KMS_PROVIDER=aws requires AWS_KMS_KEY_ID (or config.awsKeyId)'
      );
    }

    // [FIX 2026-12-08 P2] 没有 provider 就无法 populateTransaction（ethers 会抛
    // "missing provider"），也拿不到 chain id —— 立即失败，而不是等到签名时才报错。
    if (!provider) {
      throw new Error(
        'KMS_PROVIDER=aws requires a provider: pass config.providerInstance ' +
          '(e.g. new ethers.JsonRpcProvider(rpcUrl, chainId)) or config.rpcUrl'
      );
    }

    const kmsClient = new KMSClient({ region });
    const address = await KmsSigner.deriveAddress(kmsClient, keyId);
    // Derive chainId from provider if available
    let chainId: number | undefined;
    if (provider) {
      try {
        const network = await provider.getNetwork();
        chainId = Number(network.chainId);
      } catch { /* ignore */ }
    }
    return new KmsSigner(kmsClient, keyId, address, provider, chainId);
  }

  // ─── Local Mode ────────────────────────────────────────────────────────
  if (kmsProvider === 'local') {
    // [FIX 2026-12-08 P1] 生产守卫不再是单次 `NODE_ENV === 'production'` 字符串比较：
    //   - NODE_ENV 未设置 / 'prod' / 'Production' / 'production ' 一律按生产对待（fail-closed）；
    //   - 还需要显式 opt-in（ALLOW_LOCAL_SIGNER=true 或 allowLocalSigner: true），
    //     这一层不依赖 NODE_ENV，因此构建期内联 NODE_ENV 也绕不过去。
    _assertPlaintextSignerAllowed('KMS_PROVIDER=local', config?.allowLocalSigner === true);

    const privateKey =
      config?.localPrivateKey ??
      process.env.SYNC_PRIVATE_KEY ??
      process.env.PRIVATE_KEY;

    // [MEDIUM Fix #11] 安全建议：避免通过环境变量传递私钥明文
    // 环境变量在 /proc/<pid>/environ 中可见，且可能被日志记录。
    // 推荐使用 PRIVATE_KEY_FILE 环境变量指向文件路径，从文件读取私钥。
    // 示例：export PRIVATE_KEY_FILE=/run/secrets/private_key
    if (process.env.PRIVATE_KEY) {
      // 仅警告但不阻止使用（向后兼容）
      console.warn(
        '[Security Warning] PRIVATE_KEY is set as environment variable. ' +
        'Consider using PRIVATE_KEY_FILE instead to avoid exposing the key in /proc/environ or process logs.'
      );
    }
    // [MEDIUM Fix #11] 支持 PRIVATE_KEY_FILE 作为更安全的替代方案
    let privateKeyFromFile: string | null = null;
    if (process.env.PRIVATE_KEY_FILE && typeof window === 'undefined') {
      try {
        // 动态导入fs模块，避免浏览器构建时解析
        const fs = require('fs');
        privateKeyFromFile = fs.readFileSync(process.env.PRIVATE_KEY_FILE, 'utf-8').trim();
      } catch (e) {
        throw new Error(
          `Failed to read private key from PRIVATE_KEY_FILE: ${process.env.PRIVATE_KEY_FILE}. Error: ${(e as Error).message}`
        );
      }
    }
    const finalPrivateKey = privateKeyFromFile ?? privateKey;

    if (!finalPrivateKey) {
      throw new Error(
        'KMS_PROVIDER=local requires a private key via ' +
        'config.localPrivateKey, SYNC_PRIVATE_KEY, PRIVATE_KEY, or PRIVATE_KEY_FILE'
      );
    }

    return new LocalSigner(finalPrivateKey, provider);
  }

  throw new Error(
    `Unknown KMS_PROVIDER: "${kmsProvider}". Expected "aws" or "local".`
  );
}

// Convenience: synchronous factory that returns a local Wallet immediately
// (for backwards compatibility with code that expects a synchronous signer)
export function createLocalSigner(
  privateKey: string,
  provider?: Provider,
  options?: { allowLocalSigner?: boolean }
): LocalSigner {
  // [FIX 2026-12-08 P1] 与 createSigner 的 local 分支共用同一套守卫。
  _assertPlaintextSignerAllowed('createLocalSigner', options?.allowLocalSigner === true);
  return new LocalSigner(privateKey, provider);
}
