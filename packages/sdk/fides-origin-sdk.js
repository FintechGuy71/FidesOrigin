// ============================================================================
// DEPRECATED — 遗留的手写 SDK，未被发布，也不导出任何东西。
// ----------------------------------------------------------------------------
// [Audit 2026-12-07 #18 P3] 本文件没有任何 module.exports / exports 语句
// （require('./fides-origin-sdk') 返回 {}），仓库里也没有任何地方引用它。
// 真正的发布入口是 dist/index.js（由 src/index.ts 经 tsup 构建）。
// 因此本文件只是一份【与发布 API 平行的第二实现】。
//
// [Audit 2026-12-07 复核] 原横幅列的三条语义错误已全部在本文件内修正，
// 横幅本身因此过时，改为如实描述当前状态：
//   * _parseDecision / _parseRiskTier 已按合约枚举逐值对齐
//     （Decision {ALLOW,BLOCK,FLAG,HOLD}；RiskTier 5 个成员含 CRITICAL=4）；
//   * validateTransfer 的 allowed 已改为 ALLOW || FLAG，与两个类型化 SDK 一致；
//   * _validateAmount 已改用 BigInt 精确校验整数 wei；
//   * abis.js 已由 hardhat 编译产物重新生成并逐条校验 selector / topicHash，
//     getRiskProfile 现在是合约真实的平铺 5 值返回，contractRegistry 映射已消失。
//
// 仍然成立、也是本文件必须标 DEPRECATED 的原因：它不导出任何东西、零引用、
// 未发布，却与已发布的类型化 SDK 构成平行实现 —— 读它当文档会误导。
// 正确做法是删除本文件与 abis.js。本机的删除命令被策略拒绝，因此此处按要求
// 标注 DEPRECATED：不要 import / require 本文件，也不要把它当作 API 文档。
// ============================================================================

// 修复：移除 hardhat 重型依赖污染，改为直接依赖 ethers
const { ethers } = require('ethers');

/**
 * @title FidesOrigin SDK
 * @notice JavaScript SDK for interacting with FidesOrigin Compliance Protocol
 * @dev 支持资产发行方和钱包运营方集成
 */
class FidesOriginSDK {
    /**
     * @param provider - ethers provider
     * @param contracts - 部署的合约地址
     * @param options - 可选配置
     */
    constructor(provider, contracts, options = {}) {
        if (!provider) {
            throw new Error('FidesOriginSDK: provider is required.');
        }
        if (!contracts) {
            throw new Error('FidesOriginSDK: contracts is required.');
        }

        // [Fix] 校验合约地址合法性
        const requiredContracts = ['complianceEngine', 'riskRegistry', 'policyEngine'];
        for (const name of requiredContracts) {
            const addr = contracts[name];
            if (!addr) {
                throw new Error(`FidesOriginSDK: contracts.${name} is required.`);
            }
            if (!ethers.isAddress || !ethers.isAddress(addr)) {
                throw new Error(`FidesOriginSDK: contracts.${name} is not a valid address: ${addr}`);
            }
        }

        this.provider = provider;
        this.contracts = contracts;
        this.options = options;

        // 事件监听器存储（业务层回调）
        this.eventListeners = new Map();

        // 修复：链上监听器初始化标记，防止重复绑定导致内存泄漏与回调指数级重复触发
        this.chainListenersSetup = new Set();

        // Load ABIs - 支持外部传入或默认加载
        this.abis = options.abis || require('./abis');
        this.signer = null;

        // 兼容性：检测 ethers 版本并保存可用 API
        this._ethersCompat = this._buildEthersCompat();

        // 初始化合约实例（若已传入 provider 可用）
        this._initContracts();
    }

    /**
     * 构建 ethers v5/v6 兼容性工具集
     */
    _buildEthersCompat() {
        const isAddrFn =
            typeof ethers.isAddress === 'function'
                ? ethers.isAddress.bind(ethers)
                : (ethers.utils && typeof ethers.utils.isAddress === 'function')
                    ? ethers.utils.isAddress.bind(ethers.utils)
                    : null;

        const encodeBytes32 =
            typeof ethers.encodeBytes32String === 'function'
                ? ethers.encodeBytes32String.bind(ethers)
                : (ethers.utils && typeof ethers.utils.formatBytes32String === 'function')
                    ? ethers.utils.formatBytes32String.bind(ethers.utils)
                    : null;

        const decodeBytes32 =
            typeof ethers.decodeBytes32String === 'function'
                ? ethers.decodeBytes32String.bind(ethers)
                : (ethers.utils && typeof ethers.utils.parseBytes32String === 'function')
                    ? ethers.utils.parseBytes32String.bind(ethers.utils)
                    : null;

        return { isAddress: isAddrFn, encodeBytes32, decodeBytes32 };
    }

    /**
     * 安全地把字符串编码为 bytes32，兼容 ethers v5 / v6
     */
    _toBytes32(str) {
        if (this._ethersCompat.encodeBytes32) {
            return this._ethersCompat.encodeBytes32(str);
        }
        throw new Error(
            'FidesOriginSDK: 当前 ethers 版本不支持 encodeBytes32String / formatBytes32String'
        );
    }

    /**
     * 初始化合约实例
     */
    _initContracts() {
        const providerOrSigner = this.signer || this.provider;

        this.complianceEngine = new ethers.Contract(
            this.contracts.complianceEngine,
            this.abis.ComplianceEngine,
            providerOrSigner
        );

        this.riskRegistry = new ethers.Contract(
            this.contracts.riskRegistry,
            this.abis.RiskRegistry,
            providerOrSigner
        );

        this.policyEngine = new ethers.Contract(
            this.contracts.policyEngine,
            this.abis.PolicyEngine,
            providerOrSigner
        );
    }

    /**
     * 连接到合约实例（绑定 signer 或更换 provider）
     */
    connect(signerOrProvider) {
        // 更严谨的 Signer/Provider 判断逻辑
        if (
            signerOrProvider &&
            (signerOrProvider._isSigner ||
                typeof signerOrProvider.signMessage === 'function' ||
                typeof signerOrProvider.signTransaction === 'function')
        ) {
            this.signer = signerOrProvider;
            this.provider = this.signer.provider || this.provider;
        } else {
            this.provider = signerOrProvider;
            this.signer = null;
        }

        // 修复 [MUST_FIX]：在重新初始化合约实例之前，清理旧合约实例的事件监听器，防止幽灵订阅
        if (this.complianceEngine && typeof this.complianceEngine.removeAllListeners === 'function') {
            this.complianceEngine.removeAllListeners();
        }
        if (this.riskRegistry && typeof this.riskRegistry.removeAllListeners === 'function') {
            this.riskRegistry.removeAllListeners();
        }
        if (this.policyEngine && typeof this.policyEngine.removeAllListeners === 'function') {
            this.policyEngine.removeAllListeners();
        }

        // 重新初始化合约实例，绑定新的 signer/provider
        this._initContracts();

        // 修复：重新连接后清理旧的链上监听器绑定记录
        // 业务层 listener 已存于 eventListeners，连接后需要重新绑定到底层
        this.chainListenersSetup.clear();
        for (const eventName of this.eventListeners.keys()) {
            this._setupChainListener(eventName);
        }

        return this;
    }

    /**
     * 完整销毁实例，释放所有资源（推荐在 SPA / 频繁创建场景下调用）
     */
    async destroy() {
        try {
            if (typeof this.complianceEngine.removeAllListeners === 'function') {
                this.complianceEngine.removeAllListeners();
            }
            if (typeof this.riskRegistry.removeAllListeners === 'function') {
                this.riskRegistry.removeAllListeners();
            }
            if (typeof this.policyEngine.removeAllListeners === 'function') {
                this.policyEngine.removeAllListeners();
            }
        } catch (_) {
            // 忽略解绑过程中的异常
        }
        this.eventListeners.clear();
        this.chainListenersSetup.clear();
    }

    // ==================== Asset Issuer Functions ====================

    /**
     * 地址参数安全校验
     */
    _validateAddress(address, paramName = 'address') {
        const isValid = this._ethersCompat.isAddress
            ? this._ethersCompat.isAddress(address)
            : false;
        if (!isValid) {
            throw new Error(
                `Invalid address provided for ${paramName}: ${address}`
            );
        }
    }

    /**
     * 数值参数安全校验
     */
    _validateAmount(amount, paramName = 'amount') {
        if (amount === null || amount === undefined) {
            throw new Error(`Invalid ${paramName}: value is required`);
        }
        // [Audit 2026-12-07 #18 P3] 金额是 wei 量级：Number(amount) 在 2^53
        // （约 0.009 ETH）以上就会丢精度，而且非整数也会被放行 —— 这个校验
        // 既不精确也不做边界检查。改用 BigInt 精确校验整数 wei。
        let value;
        try {
            value = BigInt(amount);
        } catch {
            throw new Error(
                `Invalid ${paramName}: must be an integer amount in wei, got ${amount}`
            );
        }
        if (value < 0n) {
            throw new Error(
                `Invalid ${paramName}: must be a non-negative integer, got ${amount}`
            );
        }
    }

    /**
     * 统一封装合约调用异常，避免底层错误/堆栈泄露
     */
    _wrapCallError(action, err) {
        const reason = err && (err.reason || err.shortMessage);
        return new Error(
            `FidesOriginSDK ${action} 失败: ${reason || '未知错误'}`
        );
    }

    _parseDecision(decision) {
        // [Audit 2026-12-07 #18 P2] 合约枚举是
        // Decision { ALLOW, BLOCK, FLAG, HOLD }（IAssetCompliance.sol:12-17），
        // value 2 是 FLAG（标记：记录可疑但放行），此前误写成 'REVIEW'。
        const decisions = {
            0: 'ALLOW',
            1: 'BLOCK',
            2: 'FLAG',
            3: 'HOLD',
        };
        return Object.prototype.hasOwnProperty.call(decisions, decision)
            ? decisions[decision]
            : 'UNKNOWN';
    }

    _parseRiskTier(tier) {
        // [Audit 2026-12-07 #18 P2] 合约枚举是
        // RiskTier { UNKNOWN, LOW, MEDIUM, HIGH, CRITICAL }
        // （IAssetCompliance.sol:20-26），共 5 个成员。
        // 此前少一个成员且整体错位：0 被写成 'LOW'（未评级地址被当成安全），
        // 4（CRITICAL）反而落到 'UNKNOWN'。
        const tiers = {
            0: 'UNKNOWN',
            1: 'LOW',
            2: 'MEDIUM',
            3: 'HIGH',
            4: 'CRITICAL',
        };
        return Object.prototype.hasOwnProperty.call(tiers, tier)
            ? tiers[tier]
            : 'UNKNOWN';
    }

    _setupChainListener(eventName) {
        if (this.chainListenersSetup.has(eventName)) {
            return;
        }
        const contracts = ['complianceEngine', 'riskRegistry', 'policyEngine'];
        for (const name of contracts) {
            const contract = this[name];
            if (!contract || typeof contract.on !== 'function') {
                continue;
            }
            contract.on(eventName, (...args) => {
                const callbacks = this.eventListeners.get(eventName);
                if (!callbacks) return;
                for (const cb of callbacks) {
                    try {
                        cb(...args);
                    } catch (err) {
                        console.error(`FidesOriginSDK: event listener error for ${eventName}:`, err);
                    }
                }
            });
        }
        this.chainListenersSetup.add(eventName);
    }

    /**
     * 检查转账是否合规
     * @param from - 发送方地址
     * @param to - 接收方地址
     * @param amount - 转账金额
     * @param assetContract - 资产合约地址
     */
    async validateTransfer(from, to, amount, assetContract) {
        this._validateAddress(from, 'from');
        this._validateAddress(to, 'to');
        this._validateAddress(assetContract, 'assetContract');
        this._validateAmount(amount, 'amount');

        try {
            const [decision, reason] = await this.complianceEngine.validateTransfer(
                from,
                to,
                amount,
                assetContract
            );

            return {
                // [Audit 2026-12-07 #18 P2] 合约对 FLAG 的定义是
                // 「标记（记录可疑但放行）」，因此 FLAG 与 ALLOW 一样算放行。
                // 此前只认 ALLOW → 合法但被标记的转账被两个类型化 SDK
                // （packages/sdk/on-chain、packages/on-chain-sdk）放行、却被本文件
                // 判为禁止，两个 SDK 对同一份合约给出相反答案。
                allowed: Number(decision) === 0 || Number(decision) === 2, // ALLOW || FLAG
                decision: this._parseDecision(decision),
                decisionCode: Number(decision),
                reason: reason,
                blocked: Number(decision) === 1, // Decision.BLOCK = 1
                held: Number(decision) === 3, // Decision.HOLD = 3
            };
        } catch (err) {
            console.error('FidesOrigin SDK: validateTransfer failed', err);
            return {
                allowed: false,
                decision: 'ERROR',
                decisionCode: -1,
                // 修复：使用 ethers 的 reason/shortMessage，避免直接暴露内部 Error
                reason: err.reason || err.shortMessage || 'SDK validation error',
                blocked: true,
                held: false,
                // 修复：移除 error: err，防止底层内部错误信息泄露
            };
        }
    }

    /**
     * 获取地址风险信息
     */
    async getAddressRisk(address) {
        this._validateAddress(address, 'address');

        try {
            const profile = await this.complianceEngine.getAddressRisk(address);

            return {
                riskScore: profile.riskScore,
                tier: this._parseRiskTier(profile.tier),
                tierCode: profile.tier,
                tags: profile.tags,
                lastUpdated: new Date(Number(profile.lastUpdated) * 1000),
                isSanctioned: profile.isSanctioned,
            };
        } catch (err) {
            throw this._wrapCallError('getAddressRisk', err);
        }
    }

    /**
     * 检查地址是否在制裁名单
     */
    async isSanctioned(address) {
        this._validateAddress(address, 'address');
        try {
            return await this.complianceEngine.isSanctioned(address);
        } catch (err) {
            throw this._wrapCallError('isSanctioned', err);
        }
    }

    /**
     * 获取发行方策略配置
     */
    async getIssuerPolicy(issuerAddress) {
        this._validateAddress(issuerAddress, 'issuerAddress');

        try {
            const policy = await this.complianceEngine.getIssuerPolicy(issuerAddress);

            return {
                maxTxAmount: policy.maxTxAmount.toString(),
                dailyLimit: policy.dailyLimit.toString(),
                allowMediumRisk: policy.allowMediumRisk,
                allowHighRisk: policy.allowHighRisk,
                blockMixer: policy.blockMixer,
                requireDestinationKYC: policy.requireDestinationKYC,
                cooldownPeriod: policy.cooldownPeriod.toString(),
            };
        } catch (err) {
            throw this._wrapCallError('getIssuerPolicy', err);
        }
    }

    /**
     * 设置发行方策略
     */
    async setIssuerPolicy(issuerAddress, policy) {
        this._validateAddress(issuerAddress, 'issuerAddress');
        if (!policy || typeof policy !== 'object') {
            throw new Error('Invalid policy: expected object');
        }

        try {
            const tx = await this.policyEngine.setIssuerPolicy(issuerAddress, policy);
            return await tx.wait();
        } catch (err) {
            throw this._wrapCallError('setIssuerPolicy', err);
        }
    }

    /**
     * 获取地址日累计转账额
     */
    async getDailySpent(address, asset) {
        this._validateAddress(address, 'address');
        this._validateAddress(asset, 'asset');

        try {
            const spent = await this.complianceEngine.getDailySpent(address, asset);
            return spent.toString();
        } catch (err) {
            throw this._wrapCallError('getDailySpent', err);
        }
    }
}
