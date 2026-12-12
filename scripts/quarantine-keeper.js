const fs = require('fs');
const path = require('path');

// [P1-9 Fix] 依赖统一走 scripts/lib/deps.js 的回退解析：
// 仓库根没有 node_modules，ethers/dotenv 只存在于 apps/contracts/node_modules，
// 直接 require('ethers') 会 MODULE_NOT_FOUND —— keeper 从仓库根根本起不来，
// 定时巡检与 cron 看门狗因此从未真正运行过。
const { requireDep } = require('./lib/deps');
const { ethers } = requireDep('ethers');
// [P1-5 Fix] ASN.1 / 签名转换的规范实现（见 scripts/lib/asn1.js，有离线单元测试覆盖）
const asn1 = require('./lib/asn1');
const { assertExpectedChain, assertContractCode } = require('./lib/ops');

// Load environment variables
requireDep('dotenv').config({ path: path.join(__dirname, '..', '.env') });

/**
 * @title QuarantineKeeper
 * @notice 自动化隔离监控服务
 * @dev 监听 Transfer 事件，自动检测污染资金并触发隔离
 * 
 * 运行方式: node scripts/quarantine-keeper.js
 * 环境变量:
 *   - RPC_URL: 节点地址
 *   - PRIVATE_KEY: keeper 私钥（需有 QUARANTINE_ROLE）
 *   - WALLET_FACTORY: 智能钱包工厂地址（用于批量扫描）
 *   - FIDES_COMPLIANCE: FidesCompliance 合约地址
 *   - CHECK_INTERVAL: 扫描间隔（毫秒，默认 30000）
 */

// 配置
const CONFIG = {
    rpcUrl: process.env.RPC_URL || 'https://ethereum-sepolia-rpc.publicnode.com',
    privateKey: process.env.PRIVATE_KEY,
    // [M-04 Fix] Support KMS/Vault-derived private keys (preferred for production)
    kmsProvider: process.env.KMS_PROVIDER || '',        // e.g. 'aws', 'gcp', 'vault'
    kmsKeyId: process.env.KMS_KEY_ID || '',             // KMS key ID / Vault key name
    vaultAddr: process.env.VAULT_ADDR || '',            // Vault server address
    vaultToken: process.env.VAULT_TOKEN || '',          // Vault token (transient, not in code)
    vaultSecretPath: process.env.VAULT_SECRET_PATH || '', // Vault secret path
    checkInterval: parseInt(process.env.CHECK_INTERVAL) || 30000,
    batchInterval: parseInt(process.env.BATCH_INTERVAL) || 300000, // [L-06 Fix] separate batch interval (default 5min)
    batchSize: parseInt(process.env.BATCH_SIZE) || 50,
    maxPendingTx: parseInt(process.env.MAX_PENDING_TX) || 5,
    // 高风险阈值：与 scripts/init-db.sql 的 v_high_risk_addresses（risk_score >= 75）
    // 及 backend 风险分级保持一致，可按部署环境覆盖。
    highRiskScore: Number(process.env.HIGH_RISK_SCORE ?? 75),
};

// ABI 片段
const FIDES_COMPLIANCE_ABI = [
    'function isBlacklisted(address account) view returns (bool)',
    // FidesCompliance.getRiskProfile 返回三元组 (riskScore, isSanctioned, lastUpdated)，
    // 见 apps/contracts/contracts/FidesCompliance.sol:343-346。旧的 7 元组声明无法解码，
    // 会让每一次风险检查都抛错。
    'function getRiskProfile(address account) view returns (uint256 riskScore, bool isSanctioned, uint256 lastUpdated)',
    'function isWhitelisted(address account) view returns (bool)',
];

// 钱包真实接口见 apps/contracts/contracts/examples/CompliantSmartWalletBase.sol：
//   quarantineAssets(address,uint256,string)      :811  onlyOperator
//   releaseQuarantinedAssets(address,uint256,bytes32) :873  onlyOperator
//   autoQuarantineEnabled :69 / quarantineThreshold :72 / frozenBalances :75 /
//   availableBalances :86 / operator :89 / fidesCompliance :38 / quarantineVault :41
// 旧声明里的 quarantineFunds(address,uint256,string) 与 getFundStatus(address) 在钱包上
// 并不存在（quarantineFunds 只在 QuarantineVault 上，且签名是 4 参数），调用必然 revert。
const WALLET_ABI = [
    'function quarantineAssets(address token, uint256 amount, string reason) returns (bytes32)',
    'function releaseQuarantinedAssets(address token, uint256 amount, bytes32 recordId)',
    'function fidesCompliance() view returns (address)',
    'function quarantineVault() view returns (address)',
    'function operator() view returns (address)',
    'function autoQuarantineEnabled() view returns (bool)',
    'function quarantineThreshold() view returns (uint256)',
    'function frozenBalances(address token) view returns (uint256)',
    'function availableBalances(address token) view returns (uint256)',
    'event Transfer(address indexed from, address indexed to, uint256 value)',
];

const ERC20_ABI = [
    'event Transfer(address indexed from, address indexed to, uint256 value)',
    'function balanceOf(address account) view returns (uint256)',
    'function decimals() view returns (uint8)',
    'function symbol() view returns (string)',
];

// 状态
const MAX_PROCESSED_TX = 50000; // [High Fix] Cap processedTx to prevent unbounded memory growth

class KeeperState {
    constructor() {
        this.processedTx = new Set(); // 已处理的 tx hash
        this.pendingTx = 0; // 待确认的交易数
        this.lastBlock = 0; // 上次扫描的区块
        this.stats = {
            totalChecked: 0,
            totalQuarantined: 0,
            totalSkipped: 0,
            errors: 0,
        };
        this.knownWallets = new Set(); // 已知的用户钱包
    }

    save() {
        const data = {
            processedTx: Array.from(this.processedTx),
            lastBlock: this.lastBlock,
            stats: this.stats,
            knownWallets: Array.from(this.knownWallets),
        };
        const statePath = path.join(__dirname, '.keeper-state.json');
        fs.writeFileSync(statePath, JSON.stringify(data, null, 2));
        // [M-05 Fix] restrict state file to owner-only (0o600) to prevent tampering
        try { fs.chmodSync(statePath, 0o600); } catch (_e) { /* ignore on Windows */ }
    }

    load() {
        try {
            const file = path.join(__dirname, '.keeper-state.json');
            if (!fs.existsSync(file)) return;
            const data = JSON.parse(fs.readFileSync(file, 'utf8'));
            this.processedTx = new Set(data.processedTx || []);
            this.lastBlock = data.lastBlock || 0;
            this.stats = data.stats || this.stats;
            this.knownWallets = new Set(data.knownWallets || []);
        } catch (e) {
            console.warn('Failed to load state:', e.message);
        }
    }
}

class QuarantineKeeper {
    constructor() {
        this.state = new KeeperState();
        this.provider = null;
        this.signer = null;
        this.fidesCompliance = null;
        this.batchScanLock = false; // [High Fix] Concurrency lock for batch scanning
    }

    async init() {
        console.log('🚀 QuarantineKeeper initializing...');
        
        // 加载状态
        this.state.load();
        
        // 连接网络
        this.provider = new ethers.JsonRpcProvider(CONFIG.rpcUrl);
        const network = await this.provider.getNetwork();
        console.log(`🔗 Connected to ${network.name} (chainId: ${network.chainId})`);

        // [P2 Fix] 只记录链 id 不够：必须在任何写操作前断言链，否则 RPC_URL 配错就会把
        // 测试网操作变成主网操作。默认 Sepolia，可用 EXPECTED_CHAIN_ID 覆盖。
        await assertExpectedChain(this.provider);
        
        // [M-04 Fix] Resolve signer: prefer KMS/Vault, fallback to plaintext env var (dev only)
        if (CONFIG.kmsProvider && CONFIG.kmsKeyId) {
            console.log(`🔐 Using KMS provider: ${CONFIG.kmsProvider}, keyId: ${CONFIG.kmsKeyId}`);
            this.signer = await this._resolveKMSSigner(CONFIG.kmsProvider, CONFIG.kmsKeyId);
        } else if (CONFIG.vaultAddr && CONFIG.vaultToken && CONFIG.vaultSecretPath) {
            console.log(`🔐 Using HashiCorp Vault: ${CONFIG.vaultAddr}, path: ${CONFIG.vaultSecretPath}`);
            this.signer = await this._resolveVaultSigner(CONFIG.vaultAddr, CONFIG.vaultToken, CONFIG.vaultSecretPath);
        } else if (CONFIG.privateKey) {
            console.warn('⚠️  WARNING: Using plaintext PRIVATE_KEY from environment variable. ' +
                         'This is acceptable for dev/test ONLY. For production, use KMS or Vault.');
            this.signer = new ethers.Wallet(CONFIG.privateKey, this.provider);
        } else {
            throw new Error(
                'No signing key available. Set one of:\n' +
                '  - KMS_PROVIDER + KMS_KEY_ID (production preferred)\n' +
                '  - VAULT_ADDR + VAULT_TOKEN + VAULT_SECRET_PATH (production preferred)\n' +
                '  - PRIVATE_KEY (dev/test only)'
            );
        }
        console.log(`🔑 Keeper address: ${this.signer.address}`);
        
        // 检查余额
        const balance = await this.provider.getBalance(this.signer.address);
        console.log(`💰 Balance: ${ethers.formatEther(balance)} ETH`);
        
        // 初始化合规引擎
        const fidesAddress = process.env.FIDES_COMPLIANCE;
        if (!fidesAddress) {
            // 没有合规合约就无法判定污染；继续运行只会让每次风险检查都失败，
            // 或（配合旧的 fail-closed 分支）把每一笔入账都当成污染资金。
            throw new Error('FIDES_COMPLIANCE is required: the keeper cannot assess risk without it.');
        }
        this.fidesCompliance = new ethers.Contract(fidesAddress, FIDES_COMPLIANCE_ABI, this.provider);
        console.log(`📋 FidesCompliance: ${fidesAddress}`);
        // [P2 Fix] 地址格式合法不代表那里有合约；无代码时后续每次风险检查都会以不透明 revert 失败。
        await assertContractCode(this.provider, fidesAddress, 'FIDES_COMPLIANCE');
        
        // 获取当前区块
        const currentBlock = await this.provider.getBlockNumber();
        if (this.state.lastBlock === 0) {
            this.state.lastBlock = currentBlock - 100; // 从100个区块前开始
        }
        console.log(`📦 Starting from block ${this.state.lastBlock}, current: ${currentBlock}`);
        
        console.log('✅ Keeper ready\n');
    }

    /**
     * [M-04 Fix] Resolve AWS/GCP KMS signer
     * Supports AWS KMS (production-ready). GCP stub with clear integration guide.
     */
    async _resolveKMSSigner(provider, keyId) {
        if (provider === 'aws') {
            try {
                const { KMSClient, GetPublicKeyCommand, SignCommand } = require('@aws-sdk/client-kms');
                const region = process.env.AWS_REGION || 'us-east-1';
                const kmsClient = new KMSClient({ region });

                // Fetch public key to derive Ethereum address
                const pubKeyResponse = await kmsClient.send(new GetPublicKeyCommand({ KeyId: keyId }));
                const publicKey = Buffer.from(pubKeyResponse.PublicKey);
                const address = this._deriveAddressFromPublicKey(publicKey);

                // Build a minimal signer that delegates to KMS
                const signer = {
                    provider: this.provider,
                    address: address,
                    getAddress: async () => address,
                    signMessage: async (message) => {
                        const msgHash = ethers.hashMessage(message);
                        return this._kmsSign(kmsClient, keyId, msgHash, address);
                    },
                    signTransaction: async (tx) => {
                        // [P1-5 Fix] 原实现是 `ethers.Transaction.from(tx).populate()`：
                        //   1) ethers v6 的 Transaction 根本没有 populate() 方法 —— 必然 TypeError；
                        //   2) 即使有，得到的也不是「已填充」的交易，
                        //      其 unsignedHash / serialized 都不可用。
                        // 现在自己补齐 nonce / chainId / 手续费 / gasLimit，
                        // 再用 Transaction.from({ ..., signature }) 构造**已签名**交易
                        // （signature 走构造入参，而不是给实例属性赋值）。
                        const populated = await this._populateTransaction(tx);
                        const unsignedHash = populated.unsignedHash;
                        const flatSig = await this._kmsSign(kmsClient, keyId, unsignedHash, address);
                        const signed = ethers.Transaction.from({
                            ...populated,
                            signature: ethers.Signature.from(flatSig),
                        });
                        return signed.serialized;
                    },
                    sendTransaction: async (tx) => {
                        const serialized = await signer.signTransaction(tx);
                        return this.provider.broadcastTransaction(serialized);
                    },
                };
                console.log(`   AWS KMS signer ready: ${address.substring(0, 10)}...`);
                return signer;
            } catch (err) {
                if (err.code === 'MODULE_NOT_FOUND') {
                    throw new Error(
                        '@aws-sdk/client-kms is not installed. Install it with: npm install @aws-sdk/client-kms'
                    );
                }
                throw new Error(`AWS KMS signer resolution failed: ${err.message}`);
            }
        }

        if (provider === 'gcp') {
            throw new Error(
                'GCP KMS signer not yet implemented in quarantine-keeper.\n' +
                'To enable:\n' +
                '  1. npm install @google-cloud/kms\n' +
                '  2. Use KeyManagementServiceClient to fetch public key and sign digests\n' +
                '  3. Convert GCP ASN.1 signatures to flat RSV (see _kmsSign for DER→RSV logic)\n' +
                '  4. Return a signer object with getAddress, signMessage, signTransaction, sendTransaction'
            );
        }

        throw new Error(`Unsupported KMS provider: ${provider}. Supported: aws, gcp`);
    }

    /**
     * [M-04 Fix] Resolve HashiCorp Vault signer
     * Fetches the private key from Vault at runtime (never stored in env or code).
     */
    async _resolveVaultSigner(vaultAddr, vaultToken, secretPath) {
        try {
            const vault = require('node-vault')({ apiVersion: 'v1', endpoint: vaultAddr });
            vault.token = vaultToken;

            // Read the secret from Vault (e.g., secret/data/ethereum/keeper)
            const secret = await vault.read(secretPath);
            const privateKey = secret.data?.data?.privateKey || secret.data?.privateKey;

            if (!privateKey) {
                throw new Error(
                    `No private key found at Vault path: ${secretPath}. ` +
                    'Expected structure: { "privateKey": "0x..." } or { "data": { "privateKey": "0x..." } }'
                );
            }

            // Validate the private key
            const wallet = new ethers.Wallet(privateKey, this.provider);
            console.log(`   Vault signer ready: ${wallet.address.substring(0, 10)}...`);
            return wallet;
        } catch (err) {
            if (err.code === 'MODULE_NOT_FOUND') {
                throw new Error(
                    'node-vault is not installed. Install it with: npm install node-vault'
                );
            }
            throw new Error(`Vault signer resolution failed: ${err.message}`);
        }
    }

    /**
     * Derive Ethereum address from SPKI public key (shared helper)
     *
     * [P1-5 Fix] 原实现读完外层 SEQUENCE 的长度后，用「内容长度」推进游标，
     * 于是越过 AlgorithmIdentifier，对真实的 AWS KMS P-256 公钥（91 字节 SPKI）
     * 必然抛 "Invalid AlgorithmIdentifier" —— KMS 签名路径完全不可用。
     * 现在统一交给 scripts/lib/asn1.js 的规范实现（有离线单元测试覆盖）。
     */
    _deriveAddressFromPublicKey(publicKey) {
        return this._deriveAddressFromSPKI(Buffer.from(publicKey));
    }

    _deriveAddressFromSPKI(buf) {
        const pubKey = asn1.parseSpkiPublicKey(buf);
        return asn1.ethereumAddressFromPublicKey(pubKey);
    }

    _readAsn1Length(buf, offset) {
        return asn1.readLength(buf, offset);
    }

    _asn1LengthSize(buf, offset) {
        return asn1.lengthSize(buf, offset);
    }

    /**
     * Sign a hash using AWS KMS and convert DER signature to flat RSV
     */
    async _kmsSign(kmsClient, keyId, msgHash, address) {
        const { SignCommand } = require('@aws-sdk/client-kms');
        const response = await kmsClient.send(new SignCommand({
            KeyId: keyId,
            Message: Buffer.from(msgHash.slice(2), 'hex'),
            MessageType: 'DIGEST',
            SigningAlgorithm: 'ECDSA_SHA_256',
        }));

        if (!response.Signature) {
            throw new Error('KMS signing failed: no signature returned');
        }

        return this._derToRSV(Buffer.from(response.Signature), msgHash, address);
    }

    /**
     * 把 KMS 返回的 DER 签名转成 65 字节扁平签名（r || s || v）。
     *
     * [P1-5 Fix] 原实现用「内容长度」推进游标（与 SPKI 同一个错误），
     * 解不出 r/s。现在统一交给 scripts/lib/asn1.js：显式跳过长度八位组，
     * s 归一化为低值（EIP-2），恢复 id 通过尝试 27/28 并比对恢复出的地址确定
     * （KMS 的 ECDSA 签名不带恢复位）。
     */
    _derToRSV(derSig, msgHash, address) {
        return asn1.derToFlatSignature(derSig, msgHash, address);
    }

    /**
     * 补齐一笔交易的必填字段，返回可签名的 ethers.Transaction。
     *
     * [P1-5 Fix] ethers v6 里 populateTransaction() 是 AbstractSigner 的方法，
     * 且返回对象的形态不适合在这里直接改写，因此自己补齐
     * nonce / chainId / 手续费 / gasLimit，再用 Transaction.from() 构造。
     *
     * @param {object} tx
     * @returns {Promise<object>} ethers.Transaction 实例
     */
    async _populateTransaction(tx) {
        const network = await this.provider.getNetwork();
        const request = { ...tx };

        request.chainId = tx.chainId !== undefined && tx.chainId !== null
            ? tx.chainId
            : network.chainId;
        request.nonce = tx.nonce !== undefined && tx.nonce !== null
            ? tx.nonce
            : await this.provider.getTransactionCount(this.address, 'pending');

        const feeData = await this.provider.getFeeData();
        const hasEip1559 = tx.maxFeePerGas !== undefined && tx.maxFeePerGas !== null;

        if (hasEip1559 || tx.type === 2) {
            request.type = 2;
            request.maxPriorityFeePerGas = tx.maxPriorityFeePerGas !== undefined && tx.maxPriorityFeePerGas !== null
                ? tx.maxPriorityFeePerGas
                : (feeData.maxPriorityFeePerGas !== undefined ? feeData.maxPriorityFeePerGas : 0);
            request.maxFeePerGas = tx.maxFeePerGas !== undefined && tx.maxFeePerGas !== null
                ? tx.maxFeePerGas
                : (feeData.maxFeePerGas !== undefined ? feeData.maxFeePerGas : 0);
            delete request.gasPrice;
        } else {
            request.type = tx.type !== undefined && tx.type !== null ? tx.type : 0;
            request.gasPrice = tx.gasPrice !== undefined && tx.gasPrice !== null
                ? tx.gasPrice
                : feeData.gasPrice;
            delete request.maxFeePerGas;
            delete request.maxPriorityFeePerGas;
        }

        request.gasLimit = tx.gasLimit !== undefined && tx.gasLimit !== null
            ? tx.gasLimit
            : await this.provider.estimateGas({ ...request, from: this.address });

        return ethers.Transaction.from(request);
    }

    /**
     * 检查地址风险等级
     */
    async checkRisk(address) {
        try {
            const [isBlacklisted, profile] = await Promise.all([
                this.fidesCompliance.isBlacklisted(address),
                this.fidesCompliance.getRiskProfile(address),
            ]);

            const riskScore = Number(profile.riskScore);
            return {
                isBlacklisted,
                // FidesCompliance.isBlacklisted() 已按 maxRiskScoreForBlock 判定阻断；
                // 这里用独立阈值识别「高风险但未达阻断线」的发送方。
                isHighRisk: riskScore >= CONFIG.highRiskScore,
                riskScore,
                isSanctioned: profile.isSanctioned,
            };
        } catch (e) {
            // [High Fix] Fail-closed: if risk check fails, treat as high risk rather than safe
            console.error(`⛔ Critical: Risk check failed for ${address}:`, e.message);
            throw new Error(`Risk assessment unavailable for ${address}: ${e.message}`);
        }
    }

    /**
     * 扫描单个钱包的污染资金
     */
    async scanWallet(walletAddress, tokenAddresses) {
        const wallet = new ethers.Contract(walletAddress, WALLET_ABI, this.provider);
        
        // 检查自动隔离是否启用
        const enabled = await wallet.autoQuarantineEnabled();
        if (!enabled) {
            console.log(`⏸️ Auto-quarantine disabled for ${walletAddress}`);
            return [];
        }
        
        // quarantineAssets / releaseQuarantinedAssets 都是 onlyOperator（:172）。
        // 签名者不是 operator 时每一笔隔离交易都会 revert —— 这才是「自动隔离永远不生效」
        // 的真实运行期配置错误，必须显式告警。
        const operator = await wallet.operator();
        if (operator.toLowerCase() !== this.signer.address.toLowerCase()) {
            console.error(
                `❌ Keeper ${this.signer.address} is not the operator of ${walletAddress} ` +
                `(operator=${operator}); quarantineAssets() would always revert. ` +
                'Call setOperator(keeper) on the wallet.'
            );
            this.state.stats.errors++;
            return [];
        }

        const threshold = await wallet.quarantineThreshold();
        console.log(`   auto-quarantine threshold: ${threshold}`);

        // 钱包合约没有暴露「待隔离风险金额」这类状态：frozenBalances 是**已经**隔离的金额，
        // availableBalances 是可用余额，二者都不是 pendingRisk。旧实现读取不存在的
        // getFundStatus()，每次调用都抛错，批量巡检因此完全失效。污染资金的判定只能来自
        // Transfer 事件 + 发送方风险（startPollingListener）；批量巡检退化为配置校验，
        // 不伪造隔离金额。
        for (const tokenAddress of tokenAddresses) {
            const [frozen, available] = await Promise.all([
                wallet.frozenBalances(tokenAddress),
                wallet.availableBalances(tokenAddress),
            ]);
            console.log(
                `   ${walletAddress} token=${tokenAddress} frozen=${frozen} available=${available}`
            );
        }

        return [];
    }

    /**
     * 执行隔离
     */
    async executeQuarantine(walletAddress, token, amount) {
        if (this.state.pendingTx >= CONFIG.maxPendingTx) {
            console.log(`⏳ Too many pending transactions (${this.state.pendingTx}), waiting...`);
            return false;
        }
        
        try {
            const wallet = new ethers.Contract(walletAddress, WALLET_ABI, this.signer);

            // [P2 Fix] 广播前确认两个目标地址上确有合约代码，避免把注定 revert 的交易发出去。
            await assertContractCode(this.provider, walletAddress, 'wallet');
            await assertContractCode(this.provider, token, 'token');
            
            // 获取代币信息
            const tokenContract = new ethers.Contract(token, ERC20_ABI, this.provider);
            const [symbol, decimals] = await Promise.all([
                tokenContract.symbol(),
                tokenContract.decimals(),
            ]);
            
            console.log(`🚨 QUARANTINING ${ethers.formatUnits(amount, decimals)} ${symbol}`);
            console.log(`   Wallet: ${walletAddress}`);
            console.log(`   Token:  ${token}`);
            
            // 构建原因
            const reason = `Auto-quarantine: contaminated funds detected at ${new Date().toISOString()}`;
            
            // 发送交易
            // [P2 Fix] gasLimit 从环境变量读取，默认 500000
            const gasLimit = parseInt(process.env.GAS_LIMIT) || 500000;
            // 钱包上的隔离入口是 quarantineAssets（:811，onlyOperator）；
            // quarantineFunds(address,uint256,string) 在钱包上不存在。
            const tx = await wallet.quarantineAssets(token, amount, reason, {
                gasLimit,
            });
            
            this.state.pendingTx++;
            console.log(`   TX: ${tx.hash}`);
            
            // 等待确认（不阻塞）
            tx.wait().then((receipt) => {
                this.state.pendingTx--;
                if (receipt.status === 1) {
                    console.log(`   ✅ Confirmed in block ${receipt.blockNumber}`);
                    this.state.stats.totalQuarantined++;
                } else {
                    console.log(`   ❌ Failed`);
                    this.state.stats.errors++;
                }
            }).catch((e) => {
                this.state.pendingTx--;
                console.error(`   ❌ Error:`, e.message);
                this.state.stats.errors++;
            });
            
            return true;
        } catch (e) {
            console.error(`❌ Quarantine failed:`, e.message);
            this.state.stats.errors++;
            return false;
        }
    }

    /**
     * 轮询监听 Transfer 事件（兼容免费 RPC）
     */
    async startPollingListener(tokenAddresses, walletAddresses) {
        console.log('👂 Starting polling listener...');
        
        const walletSet = new Set(walletAddresses.map(w => w.toLowerCase()));
        
        // 每 30 秒轮询一次
        // [P2 Fix] setInterval 回调使用锁防止并发执行
        const pollLock = { locked: false };
        setInterval(async () => {
            if (pollLock.locked) {
                console.log('⏭️ Polling skipped: previous scan still running');
                return;
            }
            pollLock.locked = true;
            let pendingRetry = false;
            try {
                const currentBlock = await this.provider.getBlockNumber();
                const fromBlock = Math.max(this.state.lastBlock, currentBlock - 10); // 最近 10 个区块
                
                if (fromBlock >= currentBlock) return;
                
                for (const tokenAddress of tokenAddresses) {
                    const token = new ethers.Contract(tokenAddress, ERC20_ABI, this.provider);
                    
                    // 使用 getLogs 查询 Transfer 事件
                    const filter = {
                        address: tokenAddress,
                        fromBlock,
                        toBlock: currentBlock,
                        topics: [
                            ethers.id('Transfer(address,address,uint256)'),
                            null, // any from
                            null, // any to
                        ],
                    };
                    
                    const logs = await this.provider.getLogs(filter);
                    
                    for (const log of logs) {
                        const parsed = token.interface.parseLog(log);
                        const from = parsed.args[0];
                        const to = parsed.args[1];
                        const value = parsed.args[2];
                        
                        // 检查是否是向我们监控的钱包转账
                        if (!walletSet.has(to.toLowerCase())) continue;
                        
                        // 检查是否已处理
                        const txHash = log.transactionHash;
                        if (this.state.processedTx.has(txHash)) continue;

                        this.state.stats.totalChecked++;

                        // 检查发送方风险。
                        // 风险检查失败（RPC 抖动、节点限流、ABI 不匹配）时**不隔离**：旧实现把
                        // 失败当成「黑名单 + 高风险」，等于任何一次节点故障都会冻结所有普通用户
                        // 的入账。正确做法是保留该 tx 未处理，下一轮重新扫描。
                        let risk;
                        try {
                            risk = await this.checkRisk(from);
                        } catch (riskErr) {
                            console.error(
                                `⚠️ Risk check failed for ${from} (tx ${txHash}): ${riskErr.message}. ` +
                                'Skipping this transfer; it stays unprocessed and will be retried.'
                            );
                            this.state.stats.errors++;
                            pendingRetry = true;
                            continue;
                        }

                        // 只有在风险判定成功后才标记为已处理，避免瞬时故障永久丢事件。
                        this.state.processedTx.add(txHash);
                        // [High Fix] Prune old entries when set exceeds cap
                        if (this.state.processedTx.size > MAX_PROCESSED_TX) {
                            const toRemove = this.state.processedTx.size - MAX_PROCESSED_TX;
                            const iter = this.state.processedTx.values();
                            for (let i = 0; i < toRemove; i++) {
                                const val = iter.next().value;
                                this.state.processedTx.delete(val);
                            }
                        }

                        if (risk.isBlacklisted || risk.isHighRisk) {
                            console.log(`\n🚨 CONTAMINATED TRANSFER DETECTED!`);
                            console.log(`   From: ${from} ${risk.isBlacklisted ? '[BLACKLIST]' : '[HIGH RISK]'}`);
                            console.log(`   To:   ${to}`);
                            console.log(`   Amount: ${ethers.formatUnits(value, 18)}`);
                            console.log(`   TX:   ${txHash}`);
                            
                            // 触发隔离
                            await this.executeQuarantine(to, tokenAddress, value);
                        }
                    }
                }
                
                // 有事件因风险检查失败而未处理时，不推进 lastBlock，下一轮重扫同一区间；
                // 否则该笔转账会被永久跳过（lastBlock 已越过它的区块）。
                this.state.lastBlock = pendingRetry ? fromBlock : currentBlock + 1;
                
            } catch (e) {
                console.warn('⚠️ Polling error:', e.message);
            } finally {
                pollLock.locked = false;
            }
        }, CONFIG.checkInterval);
        
        console.log(`   Polling every ${CONFIG.checkInterval}ms`);
    }

    /**
     * 批量扫描模式（定时巡检）
     */
    async runBatchScan(walletAddresses, tokenAddresses) {
        // [High Fix] Prevent concurrent batch scans
        if (this.batchScanLock) {
            console.log('⏭️ Batch scan skipped: previous scan still running');
            return;
        }
        this.batchScanLock = true;

        try {
            console.log(`\n🔍 Batch scan started (${walletAddresses.length} wallets, ${tokenAddresses.length} tokens)`);
            
            for (const walletAddress of walletAddresses) {
                try {
                    const toQuarantine = await this.scanWallet(walletAddress, tokenAddresses);
                    
                    for (const item of toQuarantine) {
                        await this.executeQuarantine(item.wallet, item.token, item.amount);
                    }
                } catch (e) {
                    console.error(`❌ Error scanning ${walletAddress}:`, e.message);
                }
            }
            
            console.log('✅ Batch scan complete\n');
        } finally {
            this.batchScanLock = false;
        }
    }

    /**
     * 打印统计
     */
    printStats() {
        console.log('\n📊 Keeper Statistics');
        console.log('═══════════════════════════════════════');
        console.log(`Total checked:    ${this.state.stats.totalChecked}`);
        console.log(`Total quarantined: ${this.state.stats.totalQuarantined}`);
        console.log(`Total skipped:    ${this.state.stats.totalSkipped}`);
        console.log(`Errors:           ${this.state.stats.errors}`);
        console.log(`Pending TX:       ${this.state.pendingTx}`);
        console.log(`Processed TX:     ${this.state.processedTx.size}`);
        console.log(`Known wallets:    ${this.state.knownWallets.size}`);
        console.log('═══════════════════════════════════════\n');
    }

    /**
     * 主循环
     */
    async run() {
        // 示例：从环境变量或文件加载监控列表
        const walletList = process.env.WALLET_LIST ? process.env.WALLET_LIST.split(',') : [];
        const tokenList = process.env.TOKEN_LIST ? process.env.TOKEN_LIST.split(',') : [];
        
        if (walletList.length === 0 || tokenList.length === 0) {
            console.log('⚠️ No wallets/tokens configured. Set WALLET_LIST and TOKEN_LIST env vars.');
            console.log('   Example: WALLET_LIST=0x123...,0x456... TOKEN_LIST=0xabc...,0xdef...');
        }
        
        // 启动轮询监听（兼容免费 RPC）
        if (walletList.length > 0) {
            await this.startPollingListener(tokenList, walletList.map(w => w.toLowerCase()));
        }
        
        // 定时扫描（批量模式）
        console.log(`⏰ Batch scan interval: ${CONFIG.batchInterval}ms (poll: ${CONFIG.checkInterval}ms)`);
        
        setInterval(() => {
            if (walletList.length > 0) {
                void this.runBatchScan(walletList, tokenList).catch(e => {
                    console.error('❌ Batch scan failed:', e.message);
                });
            }
            try {
                this.printStats();
                this.state.save();
            } catch (e) {
                console.error('❌ Keeper state save failed:', e.message);
            }
        }, CONFIG.batchInterval);

        // 初始扫描
        if (walletList.length > 0) {
            await this.runBatchScan(walletList, tokenList);
        }

        // 定期保存状态
        setInterval(() => {
            try {
                this.state.save();
                console.log('💾 State saved');
            } catch (e) {
                console.error('❌ Keeper state save failed:', e.message);
            }
        }, 60000);
        
        console.log('🤖 Keeper running. Press Ctrl+C to stop.\n');
    }
}

// 启动
async function main() {
    const keeper = new QuarantineKeeper();
    
    try {
        await keeper.init();
        await keeper.run();
    } catch (e) {
        console.error('💥 Fatal error:', e);
        process.exit(1);
    }
    
    // 优雅退出
    process.on('SIGINT', () => {
        console.log('\n👋 Shutting down...');
        keeper.state.save();
        process.exit(0);
    });
}

main();
