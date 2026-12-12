import {
  ethers,
  JsonRpcProvider,
  Wallet,
  AbstractSigner,
  TypedDataDomain,
  TypedDataField,
  Transaction,
  Signature,
  TransactionLike,
} from 'ethers';
import { config } from './config';
import logger from './logger';
import { assertPlaintextSignerAllowed } from './plaintext-signer-guard';

// ── Key Manager Interface ─────────────────────────────────────────────

export interface IKeyManager {
  getSigner(): Promise<AbstractSigner>;
  getAddress(): Promise<string>;
}

// ── KMS AbstractSigner (replaces dummy Wallet) ─────────────────────

/**
 * Custom AbstractSigner that routes all signing through AWS KMS.
 * Avoids creating a Wallet with a dummy all-zero private key.
 */
export class KMSAbstractSigner extends AbstractSigner {
  constructor(
    private kmsClient: KMSClientType,
    private address: string,
    provider: JsonRpcProvider,
    private chainId: number,
    private signFn: (msgHash: string) => Promise<string>
  ) {
    super(provider);
  }

  connect(provider: JsonRpcProvider): KMSAbstractSigner {
    return new KMSAbstractSigner(this.kmsClient, this.address, provider, this.chainId, this.signFn);
  }

  async getAddress(): Promise<string> {
    return this.address;
  }

  async signTransaction(tx: TransactionLike): Promise<string> {
    const populated = (await this.populateTransaction(tx)) as TransactionLike & {
      hash?: string;
    };

    // [FIX 2026-12-08 P0] ethers v6 的 AbstractSigner.populateTransaction() 必定注入
    // `from`（签名者地址），而 Transaction.from() 对未签名交易断言
    // "unsigned transaction cannot define '.from'" → 原实现在【任何链】上签名前就抛错，
    // AWS KMS 签名路径完全不可用。
    // ethers 自身的 Wallet.signTransaction() 同样是先删掉 from 再构造 Transaction，
    // 这里保持一致：剥离签名者专属字段（from / hash）。
    const unsignedTx = { ...populated } as Record<string, unknown>;
    delete unsignedTx.from;
    delete unsignedTx.hash;

    const txObj = Transaction.from(unsignedTx as TransactionLike);

    // [FIX 2026-12-08 P2] 非正的 chain id（0 或负数哨兵）无法做 EIP-155 绑定，
    // ethers 的 getNormalizedV 对 v < 35 直接抛 "invalid v" → 提前给出明确错误。
    const chainId: bigint = txObj.chainId;
    if (chainId <= 0n) {
      throw new Error(
        `Invalid chainId "${chainId}": EIP-155 chain ids must be a positive integer`
      );
    }

    const unsignedHash = txObj.unsignedHash;
    // 只对交易哈希签名；EIP-155 的 chain 绑定由 ethers 在序列化阶段依据
    // tx.chainId 重新计算。
    const flatSig = await this.signFn(unsignedHash);
    const sig = Signature.from(flatSig);
    txObj.signature = sig;

    // 防御性校验：恢复出的签名者必须与 KMS 公钥推导出的地址一致
    const recovered = txObj.from;
    if (recovered && recovered.toLowerCase() !== this.address.toLowerCase()) {
      throw new Error(
        `Signature recovery mismatch: recovered ${recovered}, expected ${this.address}`
      );
    }

    return txObj.serialized;
  }

  async signMessage(message: string | Uint8Array): Promise<string> {
    const msgHash = ethers.hashMessage(message);
    return this.signFn(msgHash);
  }

  async signTypedData(
    domain: TypedDataDomain,
    types: Record<string, Array<TypedDataField>>,
    value: Record<string, any>
  ): Promise<string> {
    const typedHash = ethers.TypedDataEncoder.hash(domain, types, value);
    return this.signFn(typedHash);
  }
}

// ── Local Plaintext Key Manager (dev only) ────────────────────────────

class LocalKeyManager implements IKeyManager {
  private wallet: Wallet;

  constructor(privateKey: string, provider: JsonRpcProvider) {
    if (!privateKey.match(/^0x[0-9a-fA-F]{64}$/)) {
      throw new Error('Invalid private key format');
    }
    this.wallet = new Wallet(privateKey, provider);
    logger.info('[LocalKeyManager] Initialized', { address: this.wallet.address });
  }

  async getSigner(): Promise<Wallet> {
    return this.wallet;
  }

  async getAddress(): Promise<string> {
    return this.wallet.address;
  }
}

// ── AWS KMS Key Manager (production) ──────────────────────────────────

interface KMSClientType {
  send: (command: any) => Promise<any>;
}

// [FIX 2026-10-02] 导出以便单元测试其 DER/SPKI 解析（此前未导出 → 无法测试，
// 该文件三处解析 bug 因此长期潜伏，见 tests/kms-key-manager.test.js 头部说明）。
export class AWSKMSKeyManager implements IKeyManager {
  private keyId: string;
  private provider: JsonRpcProvider;
  private chainId: number;
  private cachedAddress?: string;
  private kmsClient?: KMSClientType;
  private publicKeyPromise?: Promise<Uint8Array>;

  constructor(
    keyId: string,
    provider: JsonRpcProvider,
    chainId: number,
    private region?: string
  ) {
    this.keyId = keyId;
    this.provider = provider;
    this.chainId = chainId;
    logger.info('[AWSKMSKeyManager] Initialized', {
      keyId: keyId.substring(0, 20) + '...',
      region: region || 'default',
    });
  }

  /**
   * Lazily initialize and cache the KMS client.
   */
  private async getKMSClient(): Promise<KMSClientType> {
    if (!this.kmsClient) {
      const { KMSClient } = await import('@aws-sdk/client-kms');
      this.kmsClient = new KMSClient({
        ...(this.region ? { region: this.region } : {}),
      });
    }
    return this.kmsClient;
  }

  /**
   * Lazily fetch and cache the public key from KMS.
   */
  private async getPublicKey(): Promise<Uint8Array> {
    if (!this.publicKeyPromise) {
      this.publicKeyPromise = (async () => {
        const client = await this.getKMSClient();
        const { GetPublicKeyCommand } = await import('@aws-sdk/client-kms');
        const response = await client.send(new GetPublicKeyCommand({ KeyId: this.keyId }));
        if (!response.PublicKey) {
          throw new Error('KMS public key not available');
        }
        return response.PublicKey as Uint8Array;
      })();
    }
    return this.publicKeyPromise;
  }

  async getSigner(): Promise<AbstractSigner> {
    // Fetch public key (cached after first call)
    const publicKey = await this.getPublicKey();
    const address = this.deriveAddress(publicKey);
    this.cachedAddress = address;

    // Cache the client for signing operations
    const cachedClient = await this.getKMSClient();

    // Use AbstractSigner instead of creating a dummy Wallet with all-zero private key
    const signer = new KMSAbstractSigner(
      cachedClient,
      address,
      this.provider,
      this.chainId,
      (msgHash: string) => this.kmsSign(cachedClient, msgHash, address)
    );

    return signer;
  }

  async getAddress(): Promise<string> {
    if (this.cachedAddress) return this.cachedAddress;
    const publicKey = await this.getPublicKey();
    this.cachedAddress = this.deriveAddress(publicKey);
    return this.cachedAddress;
  }

  /**
   * Send a sign request to KMS and return a flat RSV hex signature.
   */
  private async kmsSign(client: KMSClientType, msgHash: string, address: string): Promise<string> {
    const { SignCommand } = await import('@aws-sdk/client-kms');
    const response = await client.send(
      new SignCommand({
        KeyId: this.keyId,
        Message: Buffer.from(msgHash.slice(2), 'hex'),
        MessageType: 'DIGEST',
        SigningAlgorithm: 'ECDSA_SHA_256',
      })
    );

    if (!response.Signature) {
      throw new Error('KMS signing failed: no signature returned');
    }

    return this.derToRSV(Buffer.from(response.Signature), msgHash, address);
  }

  /**
   * Derive Ethereum address from a KMS SPKI-encoded public key.
   *
   * KMS returns a DER-encoded SubjectPublicKeyInfo (SPKI):
   *   SubjectPublicKeyInfo ::= SEQUENCE {
   *     algorithm        AlgorithmIdentifier,
   *     subjectPublicKey BIT STRING
   *   }
   *
   * The BIT STRING contains the uncompressed EC point: 0x04 || x || y (65 bytes total).
   */
  private deriveAddress(publicKey: Uint8Array): string {
    const buf = Buffer.from(publicKey);
    let offset = 0;

    // Parse outer SEQUENCE
    if (buf[offset++] !== 0x30) {
      throw new Error('Invalid SPKI: expected SEQUENCE');
    }
    // [FIX 2026-10-02] 原为 `offset += this.readLength(...)`：readLength 返回【长度值】
    // （secp256k1 SPKI 外层为 86），而这里需要【长度字段占几字节】（1）。
    // 用错会让 offset 从 1 跳到 87 → 下一步 buf[87] 不是 0x30 →
    // 对任何合法 SPKI 都抛 'expected AlgorithmIdentifier SEQUENCE'，AWS KMS 完全不可用。
    offset += this.lengthSize(buf, offset); // skip SEQUENCE length field

    // Parse AlgorithmIdentifier SEQUENCE
    if (buf[offset++] !== 0x30) {
      throw new Error('Invalid SPKI: expected AlgorithmIdentifier SEQUENCE');
    }
    // [FIX 2026-10-02] 同型错误：这里必须同时跳过【长度字段】(1 字节) 与
    // 【长度所指的内容】(algoLen 字节)。原实现只加了长度值、漏掉长度字段本身，
    // 使 offset 少 1 → 落在 AlgorithmIdentifier 内容末字节 0x0a 而非 BIT STRING 的 0x03。
    const algoLen = this.readLength(buf, offset);
    offset += this.lengthSize(buf, offset);
    offset += algoLen;

    // Parse subjectPublicKey BIT STRING
    if (buf[offset++] !== 0x03) {
      throw new Error('Invalid SPKI: expected BIT STRING');
    }
    const bitStrLen = this.readLength(buf, offset);
    offset += this.lengthSize(buf, offset);
    const unusedBits = buf[offset++];
    if (unusedBits !== 0) {
      throw new Error('Invalid SPKI: unused bits in BIT STRING');
    }

    // The remaining bytes are the EC point
    const ecPoint = buf.subarray(offset, offset + bitStrLen - 1);
    if (ecPoint.length !== 65 || ecPoint[0] !== 0x04) {
      throw new Error(
        `Invalid EC point: expected 65 bytes starting with 0x04, got ${ecPoint.length} bytes starting with 0x${ecPoint[0]?.toString(16)}`
      );
    }

    // Exclude 0x04 prefix, hash with keccak256, take last 20 bytes
    const pubKeyNoPrefix = ecPoint.subarray(1);
    const hash = ethers.keccak256(pubKeyNoPrefix);
    return '0x' + hash.substring(26);
  }

  /**
   * Convert DER-encoded ECDSA signature to Ethereum flat RSV signature.
   *
   * DER signature format:
   *   ECDSA-Sig-Value ::= SEQUENCE {
   *     r  INTEGER,
   *     s  INTEGER
   *   }
   *
   * We try both canonical v values (27/28) and EIP-155 chain-specific v values.
   */
  private derToRSV(derSig: Buffer, msgHash: string, address: string): string {
    let offset = 0;

    // Verify SEQUENCE tag
    if (derSig[offset++] !== 0x30) {
      throw new Error('Invalid DER signature: expected SEQUENCE');
    }
    // [FIX 2026-10-02] 与 deriveAddress 同型错误：readLength 返回【长度值】（DER 签名
    // 外层约 68~72），而这里需要跳过的是【长度字段本身】(1 字节)。原实现会让 offset
    // 直接跳到 69+，下一步既不是 0x02 也可能越界 → 任何合法 DER 签名都解析失败，
    // 即 AWS KMS 的签名路径同样完全不可用。
    offset += this.lengthSize(derSig, offset); // skip SEQUENCE length field

    // Parse r INTEGER
    if (derSig[offset++] !== 0x02) {
      throw new Error('Invalid DER signature: expected INTEGER for r');
    }
    const rLen = this.readLength(derSig, offset);
    offset += this.lengthSize(derSig, offset);
    // [FIX 2026-10-02] 补畸形 DER 防护（与 packages/shared KmsSigner 的 R3-L15 对齐）：
    // 长度越界直接拒绝，不再让 subarray 静默截断（截断会导致 r/s 错位且 offset 失步，
    // 产出格式合法但值错误的签名）。
    // 注意校验必须用【内容起始 offset】而非跳过前导零后的 rStart —— rLen 是 DER 声明的
    // 内容长度，已包含那个可选的 0x00 前导字节；先 rStart++ 再判会把前导零计两次，
    // 对 s 位于末尾且需要前导零（s 高位为 1，概率约 50%）的合法签名误报越界。
    if (offset + rLen > derSig.length) {
      throw new Error('Invalid DER signature: r exceeds buffer');
    }
    // Skip leading zero byte in INTEGER if present (for positive numbers)
    let rStart = offset;
    if (derSig[rStart] === 0x00 && rLen > 32) {
      rStart++;
    }
    const r = derSig.subarray(rStart, rStart + Math.min(rLen, 32));
    offset += rLen;

    // Parse s INTEGER
    if (derSig[offset++] !== 0x02) {
      throw new Error('Invalid DER signature: expected INTEGER for s');
    }
    const sLen = this.readLength(derSig, offset);
    offset += this.lengthSize(derSig, offset);
    // [FIX 2026-10-02] 同 r：先按声明长度校验，再跳过可选前导零。
    if (offset + sLen > derSig.length) {
      throw new Error('Invalid DER signature: s exceeds buffer');
    }
    let sStart = offset;
    if (derSig[sStart] === 0x00 && sLen > 32) {
      sStart++;
    }
    const s = derSig.subarray(sStart, sStart + Math.min(sLen, 32));
    offset += sLen;

    const rHex = '0x' + r.toString('hex').padStart(64, '0');
    const sHex = '0x' + s.toString('hex').padStart(64, '0');

    // Normalize s to low-s (BIP-0062) to prevent signature malleability
    const sNormalized = this.normalizeS(sHex);

    // Determine recovery ID — parity only (v = 27/28).
    // [FIX 2026-12-08 P0] 与 packages/shared KmsSigner 对齐：扁平签名只携带 parity，
    // 长度恒为 32 + 32 + 1 = 65 字节。EIP-155 的 v 是变长大整数（chainId ≥ 111 时
    // baseV ≥ 257），拼进扁平签名会得到 66/68 字节 → ethers 的 Signature.from 抛
    // "invalid raw signature length"，签名在 Sepolia/Hardhat/Polygon 等链上全部失败。
    // EIP-155 的 chain 绑定由 ethers 在交易序列化阶段依据 tx.chainId 重新计算。
    for (let v = 27; v <= 28; v++) {
      try {
        const pubKey = ethers.SigningKey.recoverPublicKey(msgHash, { r: rHex, s: sNormalized, v });
        const recoveredAddr = '0x' + ethers.keccak256('0x' + pubKey.slice(4)).slice(26);
        if (recoveredAddr.toLowerCase() === address.toLowerCase()) {
          return rHex + sNormalized.slice(2) + v.toString(16).padStart(2, '0');
        }
      } catch {
        // try next v
      }
    }

    throw new Error('Unable to determine signature recovery ID — address mismatch');
  }

  /**
   * Normalize s to low-s value (BIP-0062) to prevent signature malleability.
   */
  private normalizeS(sHex: string): string {
    const s = BigInt(sHex);
    const n = BigInt('0xFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFEBAAEDCE6AF48A03BBFD25E8CD0364141'); // secp256k1 order
    const halfN = n / BigInt(2);
    if (s > halfN) {
      const normalized = n - s;
      return '0x' + normalized.toString(16).padStart(64, '0');
    }
    return sHex;
  }

  /**
   * Read ASN.1 length field and return the content length.
   */
  private readLength(buf: Buffer, offset: number): number {
    const firstByte = buf[offset];
    if ((firstByte & 0x80) === 0) {
      return firstByte;
    }
    const numBytes = firstByte & 0x7f;
    let length = 0;
    for (let i = 0; i < numBytes; i++) {
      length = (length << 8) | buf[offset + 1 + i];
    }
    return length;
  }

  /**
   * Return the number of bytes used by the ASN.1 length field.
   */
  private lengthSize(buf: Buffer, offset: number): number {
    const firstByte = buf[offset];
    if ((firstByte & 0x80) === 0) {
      return 1;
    }
    return 1 + (firstByte & 0x7f);
  }
}

// ── HashiCorp Vault Key Manager (optional fallback) ───────────────────

class VaultKeyManager implements IKeyManager {
  private vaultAddr: string;
  private secretPath: string;
  private keyName: string;
  private provider: JsonRpcProvider;
  private token?: string;
  private cachedAddress?: string;
  private cachedSigner?: AbstractSigner;

  constructor(vaultConfig: VaultConfig, provider: JsonRpcProvider) {
    this.vaultAddr = vaultConfig.addr;
    this.secretPath = vaultConfig.secretPath;
    this.keyName = vaultConfig.keyName;
    this.token = vaultConfig.token;
    this.provider = provider;
    logger.info('[VaultKeyManager] Initialized', { addr: this.vaultAddr, path: this.secretPath });
  }

  async getSigner(): Promise<AbstractSigner> {
    if (this.cachedSigner) return this.cachedSigner;

    try {
      // [Security Fix] VaultKeyManager fetches plaintext private key from Vault secrets engine.
      // This loads the key into process memory, which partially defeats Vault's protection.
      // For true HSM-level security, use Vault's transit engine with a custom AbstractSigner
      // instead of the secrets engine. This is documented as a known limitation.
      const privateKey = await this.fetchKey();
      const wallet = new Wallet(privateKey, this.provider);
      this.cachedAddress = wallet.address;

      // Best-effort cleanup: clear the private key string reference
      // NOTE: Strings are immutable in JS, so the value may still exist in memory until GC.
      // For production, migrate to Vault transit engine.
      // [Audit-Fix #31] Buffer.fill(0) only zeroes the buffer's backing memory; it does NOT
      // guarantee the original string is wiped from the JS heap. Consider using a Uint8Array
      // throughout the key lifecycle to ensure deterministic zeroing. V8's GC may also compact
      // or move strings, leaving copies in old-generation memory.
      try {
        const buf = Buffer.from(privateKey);
        buf.fill(0);
      } catch {
        /* ignore cleanup errors */
      }

      logger.warn(
        '[VaultKeyManager] ⚠️ Signer created with secrets engine — private key was loaded into memory. ' +
          'For production, use Vault transit engine or AWS KMS.'
      );

      this.cachedSigner = wallet;
      return wallet;
    } catch (error) {
      logger.error('Failed to initialize Vault signer', { error: (error as Error).message });
      throw new Error('Vault signer initialization failed: ' + (error as Error).message);
    }
  }

  async getAddress(): Promise<string> {
    if (this.cachedAddress) return this.cachedAddress;
    const signer = await this.getSigner();
    return await signer.getAddress();
  }

  private async fetchKey(): Promise<string> {
    const url = `${this.vaultAddr}/v1/${this.secretPath}`;
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (this.token) headers['X-Vault-Token'] = this.token;

    const resp = await fetch(url, { headers });
    if (!resp.ok) {
      throw new Error(`Vault fetch failed: ${resp.status} ${resp.statusText}`);
    }
    const data: any = await resp.json();
    const key = data.data?.data?.[this.keyName] ?? data.data?.[this.keyName];
    if (!key || !key.match(/^0x[0-9a-fA-F]{64}$/)) {
      throw new Error(`Invalid or missing key in Vault at ${this.secretPath}/${this.keyName}`);
    }
    return key;
  }
}

export interface VaultConfig {
  addr: string;
  secretPath: string;
  keyName: string;
  token?: string;
}

// ── Key Manager Factory ───────────────────────────────────────────────

export async function createKeyManager(provider: JsonRpcProvider): Promise<IKeyManager> {
  const { publisher } = config;

  // [Audit 2026-12-08 P1] Fail closed on a misconfigured KMS.
  //
  // The old implementation required kmsProvider AND kmsKeyId to match for
  // every branch, so KMS_PROVIDER=aws with a missing/renamed KMS_KEY_ID (or a
  // typo'd provider name) silently fell through to the plaintext key: a
  // managed key was downgraded to a raw private key that only produced a
  // WARN log line. A named KMS provider is now an error unless its
  // companion settings are present — the publisher never degrades to
  // plaintext behind the operator's back.
  const kmsProvider = publisher.kmsProvider as string | undefined;
  if (kmsProvider) {
    switch (kmsProvider) {
      case 'aws':
        if (!publisher.kmsKeyId) {
          throw new Error(
            'KMS_PROVIDER=aws requires KMS_KEY_ID (or AWS_KMS_KEY_ID). ' +
              'Refusing to fall back to a plaintext private key.'
          );
        }
        return new AWSKMSKeyManager(
          publisher.kmsKeyId,
          provider,
          publisher.chainId,
          publisher.awsRegion
        );
      case 'vault':
        if (!publisher.vault) {
          throw new Error(
            'KMS_PROVIDER=vault requires VAULT_ADDR / VAULT_SECRET_PATH / VAULT_KEY_NAME. ' +
              'Refusing to fall back to a plaintext private key.'
          );
        }
        return new VaultKeyManager(publisher.vault, provider);
      case 'azure':
        throw new Error(
          'KMS_PROVIDER=azure is not implemented in data-publisher. ' +
            'Use KMS_PROVIDER=aws or KMS_PROVIDER=vault.'
        );
      default:
        throw new Error(
          `Unsupported KMS_PROVIDER "${kmsProvider}". Supported providers: aws, vault. ` +
            'Refusing to fall back to a plaintext private key.'
        );
    }
  }

  // Plaintext (dev/test only) — double explicit opt-in, never degrades.
  if (publisher.privateKey) {
    // [FIX 2026-12-08] 双重显式 opt-in（与 packages/shared/src/kms/KmsSigner.ts 对齐）：
    //   1) NODE_ENV ∈ {development, test}（未设置 / prod / staging 一律按生产处理）
    //   2) ALLOW_LOCAL_SIGNER=true（或调用方传 allowLocalSigner: true）
    // 守卫 fail-closed：不降级、不静默回退到其它 signer。
    assertPlaintextSignerAllowed('PUBLISHER_PRIVATE_KEY');
    logger.warn('[DEV ONLY] Using plaintext private key');
    return new LocalKeyManager(publisher.privateKey, provider);
  }

  throw new Error(
    'No key manager configured. Set one of:\n' +
      '  - KMS_PROVIDER=aws + KMS_KEY_ID\n' +
      '  - KMS_PROVIDER=vault + VAULT_ADDR + VAULT_SECRET_PATH + VAULT_KEY_NAME\n' +
      '  - PUBLISHER_PRIVATE_KEY (dev only)'
  );
}
