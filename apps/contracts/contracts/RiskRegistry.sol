// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts-upgradeable/access/AccessControlUpgradeable.sol";
import "@openzeppelin/contracts-upgradeable/proxy/utils/UUPSUpgradeable.sol";
import "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";
import "@openzeppelin/contracts-upgradeable/utils/ContextUpgradeable.sol";
import "@openzeppelin/contracts-upgradeable/utils/PausableUpgradeable.sol";
import "./utils/ReentrancyGuardUpgradeable.sol";

/**
 * @title RiskRegistry
 * @notice 风险档案注册表 — 存储所有地址的风险评估结果
 * @dev 基于 UUPS 代理模式，支持可升级
 * @dev VERSION: 2.1.0 - 安全修复版
 */
contract RiskRegistry is
    Initializable,
    AccessControlUpgradeable,
    PausableUpgradeable,
    ReentrancyGuardUpgradeable,
    UUPSUpgradeable
{
    bytes32 public constant ADMIN_ROLE = keccak256("ADMIN_ROLE");
    bytes32 public constant ORACLE_ROLE = keccak256("ORACLE_ROLE");
    bytes32 public constant COMPLIANCE_ENGINE_ROLE = keccak256("COMPLIANCE_ENGINE_ROLE");

    /// @notice 合约版本号
    string public constant VERSION = "2.1.0";

    // ============ Data Structures ============

    /**
     * @notice 风险档案结构
     * @dev 存储布局优化：按字段大小降序排列，减少存储槽占用
     */
    struct RiskProfile {
        uint256 riskScore;           // 32 bytes - Slot 0
        address addr;                // 20 bytes
        uint32 lastUpdated;          // 4 bytes
        uint8 riskTier;              // 1 byte
        uint8 sourceConfidence;      // 1 byte
        bool sanctioned;             // 1 byte
        bool exists;                 // 1 byte
        bytes32[] tags;              // 动态数组指针 - Slot 2
    }

    /// @notice 风险等级枚举
    enum RiskTier { UNKNOWN, LOW, MEDIUM, HIGH, CRITICAL }

    // ============ State Variables ============

    /// @notice 地址风险档案映射
    mapping(address => RiskProfile) public riskProfiles;

    /// @notice 高风险地址列表（快速查询）
    address[] public highRiskAddresses;

    /// @notice 制裁地址列表
    address[] public sanctionedAddresses;

    /// @notice 地址索引映射
    mapping(address => uint256) public highRiskIndex;
    mapping(address => uint256) public sanctionedIndex;

    /// @notice 全局统计
    uint256 public totalProfiles;
    uint256 public totalHighRisk;
    uint256 public totalSanctioned;
    uint256 public lastGlobalUpdate;

    /// @notice 更新间隔限制（防止频繁更新）
    uint256 public constant MIN_UPDATE_INTERVAL = 1 hours;

    /// @notice 最大标签数量
    uint256 public constant MAX_TAGS_PER_ADDRESS = 10;

    /// @notice 批量操作最大数量
    uint256 public constant BATCH_MAX_SIZE = 100;

    /// @notice 存储布局版本
    uint256 public storageLayoutVersion;

    /// @notice [P1-10 FIX] 本实现声明的存储布局版本号（编译期常量，不占用存储槽）
    /// @dev 链上门禁的「目标侧」标记：目标实现必须暴露 `STORAGE_LAYOUT_VERSION()` getter，
    ///      且其返回值必须等于代理自身存储中的 `storageLayoutVersion`（initialize 置为 1），
    ///      否则 `_authorizeUpgrade` 以 `StorageLayoutMismatch` 拒绝升级。
    /// @dev 为什么用 constant 而不是 state variable：state variable 的 getter 在「直接调用实现合约」
    ///      时读取的是实现合约自身的空存储（恒返回 0），无法充当布局标记；compile-time constant
    ///      在实现合约上与在代理上下文中读到的值完全一致，且不改变 UUPS 存储布局（不占槽）。
    uint256 public constant STORAGE_LAYOUT_VERSION = 1;

    /// @notice 升级延迟时间锁
    uint256 public upgradeTimelockDelay;
    mapping(bytes32 => uint256) public upgradeProposals;
    mapping(address => bytes32) public implementationToProposal;
    /// @notice [HIGH-5 FIX] 提案覆盖冷却期（防止 DOS：连续重置 timelock）
    uint256 public constant PROPOSAL_OVERWRITE_COOLDOWN = 1 days;
    mapping(address => uint256) public lastProposalOverwriteTime;

    /// @notice 链ID验证
    uint256 public chainId;

    // ============ Events ============

    event RiskProfileUpdated(
        address indexed addr,
        uint256 riskScore,
        RiskTier tier,
        bool isSanctioned
    );

    event RiskProfileRemoved(
        address indexed addr,
        uint256 riskScore,
        RiskTier tier,
        bool wasSanctioned,
        uint256 timestamp
    );
    event BatchUpdateSkipped(uint256 indexed index, address addr, string reason);
    event BatchUpdateCompleted(uint256 count, uint256 gasUsed);
    event AddressTagged(address indexed addr, bytes32 indexed tag);
    event AddressUntagged(address indexed addr, bytes32 indexed tag);
    event StorageLayoutUpgraded(uint256 oldVersion, uint256 newVersion);

    event RoleGrantedDetailed(
        bytes32 indexed role,
        address indexed account,
        address indexed sender,
        uint256 timestamp,
        string reason
    );
    event RoleRevokedDetailed(
        bytes32 indexed role,
        address indexed account,
        address indexed sender,
        uint256 timestamp,
        string reason
    );

    event UpgradeProposed(bytes32 indexed proposalId, address indexed newImplementation, uint256 executeAfter);
    event UpgradeExecuted(bytes32 indexed proposalId, address indexed newImplementation);

    event ZeroAddressRejected(string functionName, uint256 timestamp);

    event ContractPaused(address indexed account, uint256 timestamp);
    event ContractUnpaused(address indexed account, uint256 timestamp);

    // ============ Errors ============

    error ProfileNotFound(address addr);
    error UpdateTooFrequent(address addr);
    error InvalidRiskScore(uint256 score);
    error InvalidAddress();
    error BatchSizeExceeded(uint256 size, uint256 limit);
    error TagsLimitExceeded(uint256 count, uint256 limit);
    error StorageLayoutMismatch(uint256 expected, uint256 actual);
    error ChainIdMismatch(uint256 expected, uint256 actual);
    error InvalidContractAddress();
    error BatchTooLarge();
    error LengthMismatch();
    error InvalidRiskTier(uint8 tier);
    error TooEarly(uint256 when);

    // ============ Modifiers ============

    modifier validAddress(address addr) {
        // [M-01] Fix: removed emit before revert (event was never logged due to rollback)
        if (addr == address(0)) {
            revert InvalidAddress();
        }
        _;
    }

    modifier validRiskTier(RiskTier tier) {
        if (uint8(tier) > uint8(RiskTier.CRITICAL)) {
            revert InvalidRiskTier(uint8(tier));
        }
        _;
    }

    modifier validRiskScore(uint256 score) {
        if (score > 100) revert InvalidRiskScore(score);
        _;
    }

    // ============ Constructor ============

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    // ============ Initializer ============

    function initialize(address admin) public initializer {
        __Context_init();
        __AccessControl_init();
        __Pausable_init();
        __ReentrancyGuard_init();       // [H-03] Fix: use official ReentrancyGuardUpgradeable


        // P0-3: 零地址检查
        require(admin != address(0), "Invalid admin address");

        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(ADMIN_ROLE, admin);
        _grantRole(ORACLE_ROLE, admin);
        _grantRole(COMPLIANCE_ENGINE_ROLE, admin);

        storageLayoutVersion = 1;

        // P1-10: 初始化升级延迟
        upgradeTimelockDelay = 2 days;

        // P1-4: 记录链ID
        chainId = block.chainid;
    }

    // ============ Core Functions ============

    /**
     * @notice 更新单个地址风险档案
     * @param addr 目标地址
     * @param riskScore 风险分数 (0-100)
     * @param tier 风险等级
     * @param tags 标签数组
     * @param sanctioned 是否受制裁
     */
    function updateRiskProfile(
        address addr,
        uint8 riskScore,
        RiskTier tier,
        bytes32[] calldata tags,
        bool sanctioned
    ) external onlyRole(ORACLE_ROLE) validAddress(addr) validRiskScore(riskScore) validRiskTier(tier) whenNotPaused nonReentrant {
        // P1-8: 限制标签数量
        if (tags.length > MAX_TAGS_PER_ADDRESS) {
            revert TagsLimitExceeded(tags.length, MAX_TAGS_PER_ADDRESS);
        }

        _updateRiskProfileInternal(addr, riskScore, tier, sanctioned, tags, 100);

        emit RiskProfileUpdated(addr, riskScore, tier, sanctioned);
    }

    /**
     * @notice [L-6 FIX] 带置信度的风险档案更新
     * @dev 原实现将 sourceConfidence 硬编码为 100——所有数据源一律宣称
     *      100% 置信度，字段失去意义。预言机应以确认比例填充该字段
     *      （如 3/5 节点确认 → 60）。confidence 取值 0-100。
     */
    function updateRiskProfileWithConfidence(
        address addr,
        uint8 riskScore,
        RiskTier tier,
        bytes32[] calldata tags,
        bool sanctioned,
        uint8 confidence
    ) external onlyRole(ORACLE_ROLE) validAddress(addr) validRiskScore(riskScore) validRiskTier(tier) whenNotPaused nonReentrant {
        if (tags.length > MAX_TAGS_PER_ADDRESS) {
            revert TagsLimitExceeded(tags.length, MAX_TAGS_PER_ADDRESS);
        }
        if (confidence > 100) {
            revert InvalidRiskScore(confidence);
        }

        _updateRiskProfileInternal(addr, riskScore, tier, sanctioned, tags, confidence);

        emit RiskProfileUpdated(addr, riskScore, tier, sanctioned);
    }

    /**
     * @notice 批量更新风险档案
     * @dev [H-02] Fix: 增加 tags 参数，确保批量更新与单条更新数据一致
     */
    function batchUpdateRiskProfiles(
        address[] calldata addrs,
        uint8[] calldata riskScores,
        RiskTier[] calldata tiers,
        bool[] calldata sanctioned,
        bytes32[][] calldata tags
    ) external onlyRole(ORACLE_ROLE) whenNotPaused nonReentrant {
        uint256 count = addrs.length;
        if (count > BATCH_MAX_SIZE) revert BatchTooLarge();
        if (count != riskScores.length || count != tiers.length ||
            count != sanctioned.length || count != tags.length) {
            revert LengthMismatch();
        }

        uint256 successCount = 0;
        uint256 gasStart = gasleft();

        for (uint256 i = 0; i < count; i++) {
            if (addrs[i] == address(0)) {
                emit BatchUpdateSkipped(i, addrs[i], "Invalid address");
                continue;
            }
            if (riskScores[i] > 100) {
                emit BatchUpdateSkipped(i, addrs[i], "Invalid risk score");
                continue;
            }
            if (uint8(tiers[i]) > uint8(RiskTier.CRITICAL)) {
                emit BatchUpdateSkipped(i, addrs[i], "Invalid tier");
                continue;
            }
            if (tags[i].length > MAX_TAGS_PER_ADDRESS) {
                emit BatchUpdateSkipped(i, addrs[i], "Too many tags");
                continue;
            }

            // [F-16 FIX R2] 频率限制预检：_updateRiskProfileInternal 对 1 小时内
            // 已更新地址 revert UpdateTooFrequent，原实现会让整批回滚（运维 DoS）。
            // 在调用前预检并跳过（V2 已是 skip-and-continue 语义，V1 对齐）。
            // 注：零地址/分数/等级/标签数已在上方预检，内部唯一剩余 revert 源即频率限制。
            {
                RiskProfile storage existing = riskProfiles[addrs[i]];
                if (existing.exists && block.timestamp - existing.lastUpdated < MIN_UPDATE_INTERVAL) {
                    emit BatchUpdateSkipped(i, addrs[i], "Update too frequent");
                    continue;
                }
            }

            _updateRiskProfileInternal(addrs[i], riskScores[i], tiers[i], sanctioned[i], tags[i], 100);
            // [P0-2 FIX] 批量路径此前不发 RiskProfileUpdated —— subgraph 只订阅该事件，
            // 日更管道写入的档案零索引（链上实证：全历史仅 6 条单笔测试事件，
            // 而 121 个管道写入的档案无任何可索引事件）。与单笔路径对齐补发，
            // gas 每地址约 +1.5k，50 条/批可承受。无存储变更，UUPS 升级安全。
            emit RiskProfileUpdated(addrs[i], riskScores[i], tiers[i], sanctioned[i]);
            successCount++;
        }

        uint256 gasUsed = gasStart - gasleft();
        emit BatchUpdateCompleted(successCount, gasUsed);
    }

    /**
     * @dev 内部函数：更新风险档案（无权限检查，供批量调用）
     * @dev [H-01] Fix: 添加 MIN_UPDATE_INTERVAL 频率限制检查
     * @dev [H-02] Fix: 增加 tags 参数，清除旧标签并设置新标签
     * @dev [L-6 FIX] 增加 confidence 参数（默认路径传 100 保持向后兼容）
     */
    function _updateRiskProfileInternal(
        address addr,
        uint8 riskScore,
        RiskTier tier,
        bool sanctioned,
        bytes32[] memory tags,
        uint8 confidence
    ) internal {
        RiskProfile storage profile = riskProfiles[addr];

        // [H-01] Fix: 统一频率限制检查
        if (profile.exists && block.timestamp - profile.lastUpdated < MIN_UPDATE_INTERVAL) {
            revert UpdateTooFrequent(addr);
        }

        bool wasHighRisk = profile.riskScore >= 80;
        bool wasSanctioned = profile.sanctioned;
        bool wasNew = !profile.exists;

        profile.addr = addr;
        profile.riskScore = riskScore;
        profile.riskTier = uint8(tier);
        profile.sanctioned = sanctioned;
        profile.lastUpdated = uint32(block.timestamp);
        // [L-6 FIX] 置信度由调用方按数据实际质量填充
        profile.sourceConfidence = confidence;
        profile.exists = true;

        // [H-02] Fix: 清除旧标签并设置新标签
        delete profile.tags;
        for (uint256 i = 0; i < tags.length; i++) {
            profile.tags.push(tags[i]);
            // [AUDIT FIX 2026-09-18 R3-M8] 事件已声明但从未 emit →
            // subgraph handleAddressTagged 死订阅，RiskProfile.tags 恒 []。补发射。
            emit AddressTagged(addr, tags[i]);
        }

        // 更新高风险列表
        if (riskScore >= 80 && !wasHighRisk) {
            highRiskIndex[addr] = highRiskAddresses.length;
            highRiskAddresses.push(addr);
            totalHighRisk++;
        } else if (riskScore < 80 && wasHighRisk) {
            _removeHighRisk(addr);
        }

        // 更新制裁列表
        if (sanctioned && !wasSanctioned) {
            sanctionedIndex[addr] = sanctionedAddresses.length;
            sanctionedAddresses.push(addr);
            totalSanctioned++;
        } else if (!sanctioned && wasSanctioned) {
            _removeSanctioned(addr);
        }

        if (wasNew) {
            totalProfiles++;
        }

        lastGlobalUpdate = block.timestamp;
    }

    /**
     * @notice 移除风险档案
     * @dev [C-01] Fix: 显式清除 tags 数组元素存储槽
     */
    function removeRiskProfile(address addr)
        external
        onlyRole(ADMIN_ROLE)
        validAddress(addr)
        whenNotPaused
        nonReentrant
    {
        RiskProfile storage profile = riskProfiles[addr];
        if (!profile.exists) revert ProfileNotFound(addr);

        uint256 removedRiskScore = profile.riskScore;
        RiskTier removedTier = RiskTier(profile.riskTier);
        bool wasSanctioned = profile.sanctioned;

        if (profile.riskScore >= 80) {
            _removeHighRisk(addr);
        }
        if (profile.sanctioned) {
            _removeSanctioned(addr);
        }

        // [C-01] Fix: 显式清除 tags 数组元素存储槽
        uint256 tagsLen = profile.tags.length;
        for (uint256 i = 0; i < tagsLen; i++) {
            delete profile.tags[i];
        }
        delete profile.tags;

        // 清除索引映射中的残留数据
        delete highRiskIndex[addr];
        delete sanctionedIndex[addr];

        delete riskProfiles[addr];

        if (totalProfiles > 0) {
            totalProfiles--;
        }

        emit RiskProfileRemoved(addr, removedRiskScore, removedTier, wasSanctioned, block.timestamp);
    }

    // ============ Internal: Array Management ============

    /**
     * @dev [M-03] Fix: swap-and-pop 时正确更新被 swap 元素的索引
     */
    function _removeHighRisk(address addr) internal {
        uint256 index = highRiskIndex[addr];
        uint256 lastIndex = highRiskAddresses.length - 1;

        if (index != lastIndex) {
            address lastAddr = highRiskAddresses[lastIndex];
            highRiskAddresses[index] = lastAddr;
            highRiskIndex[lastAddr] = index; // 关键：更新被 swap 元素的索引
        }

        highRiskAddresses.pop();
        delete highRiskIndex[addr];

        if (totalHighRisk > 0) {
            totalHighRisk--;
        }
    }

    /**
     * @dev [M-03] Fix: swap-and-pop 时正确更新被 swap 元素的索引
     */
    function _removeSanctioned(address addr) internal {
        uint256 index = sanctionedIndex[addr];
        uint256 lastIndex = sanctionedAddresses.length - 1;

        if (index != lastIndex) {
            address lastAddr = sanctionedAddresses[lastIndex];
            sanctionedAddresses[index] = lastAddr;
            sanctionedIndex[lastAddr] = index; // 关键：更新被 swap 元素的索引
        }

        sanctionedAddresses.pop();
        delete sanctionedIndex[addr];

        if (totalSanctioned > 0) {
            totalSanctioned--;
        }
    }

    // ============ Admin Functions ============

    function pause() external onlyRole(ADMIN_ROLE) {
        _pause();
        emit ContractPaused(msg.sender, block.timestamp);
    }

    function unpause() external onlyRole(ADMIN_ROLE) {
        _unpause();
        emit ContractUnpaused(msg.sender, block.timestamp);
    }

    /**
     * @notice 授予角色（带审计日志）
     */
    function grantRoleWithReason(
        bytes32 role,
        address account,
        string calldata reason
    ) external onlyRole(getRoleAdmin(role)) {
        _grantRole(role, account);
        emit RoleGrantedDetailed(role, account, msg.sender, block.timestamp, reason);
    }

    /**
     * @notice 撤销角色（带审计日志）
     */
    function revokeRoleWithReason(
        bytes32 role,
        address account,
        string calldata reason
    ) external onlyRole(getRoleAdmin(role)) {
        _revokeRole(role, account);
        emit RoleRevokedDetailed(role, account, msg.sender, block.timestamp, reason);
    }

    // ============ Upgrade Functions ============

    /**
     * @notice 提案升级新实现
     * @dev [HIGH-5 FIX] 添加覆盖冷却期，防止 ADMIN 连续重置 timelock 导致 DOS
     */
    function proposeUpgrade(address newImplementation)
        external
        onlyRole(ADMIN_ROLE)
        validAddress(newImplementation)
        returns (bytes32 proposalId)
    {
        // [P1-4 FIX] 防升级到无代码地址（EOA）永久砖化 UUPS 代理：
        // OZ 的 Address.functionDelegateCall 不做 extcodesize 检查，升级到 EOA 成功后
        // 代理 fallback 向空地址 delegatecall → 返回空数据 → 所有函数不可调用。
        // validAddress 修饰符只拒绝 address(0)，此处补 code.length 校验。
        if (newImplementation.code.length == 0) revert InvalidAddress();
        // D1-AUDIT1-022 fix: include msg.sender and nonce for uniqueness
        proposalId = keccak256(abi.encodePacked(newImplementation, block.timestamp, msg.sender, block.number));
        uint256 executeAfter = block.timestamp + upgradeTimelockDelay;

        // [HIGH-5 FIX] 检查覆盖冷却期
        bytes32 existingProposalId = implementationToProposal[newImplementation];
        if (existingProposalId != bytes32(0) && upgradeProposals[existingProposalId] > block.timestamp) {
            // 已有未过期的提案，检查冷却期
            uint256 lastOverwrite = lastProposalOverwriteTime[newImplementation];
            if (lastOverwrite != 0 && block.timestamp < lastOverwrite + PROPOSAL_OVERWRITE_COOLDOWN) {
                revert TooEarly(lastOverwrite + PROPOSAL_OVERWRITE_COOLDOWN);
            }
            delete upgradeProposals[existingProposalId];
            lastProposalOverwriteTime[newImplementation] = block.timestamp;
        }

        upgradeProposals[proposalId] = executeAfter;
        implementationToProposal[newImplementation] = proposalId;

        emit UpgradeProposed(proposalId, newImplementation, executeAfter);
    }

    /**
     * @dev [I-04] Fix: UUPS 授权升级 — 仅 ADMIN_ROLE 可升级
     */
    function _authorizeUpgrade(address newImplementation) internal override onlyRole(ADMIN_ROLE) {
        // [P1-4 FIX] 提案与执行之间目标地址可能被 selfdestruct，执行时必须再次校验代码存在。
        if (newImplementation.code.length == 0) revert InvalidAddress();
        bytes32 proposalId = implementationToProposal[newImplementation];
        require(proposalId != bytes32(0), "No proposal for implementation");
        require(
            block.timestamp >= upgradeProposals[proposalId],
            "Timelock not expired"
        );

        // [P1-10 FIX] 存储布局兼容性「链上」门禁 —— 不可绕过，不再依赖 off-chain 的
        // upgrades.validateUpgrade（原实现只校验 目标有代码 / 有提案 / 时间锁到期 三项，
        // 任何 ADMIN_ROLE 持有者（含 Safe/timelock 交易）都能把代理换到布局不兼容的实现）。
        // 期望值 = 代理自身存储中的 storageLayoutVersion（initialize 置为 1）；
        // 目标实现必须暴露 STORAGE_LAYOUT_VERSION() getter 且返回值与之相等。
        //
        // 【Legacy 语义 —— 刻意的 fail-closed 选择】
        // 目标实现若未声明该 getter（加门禁之前的 V1、或 V2/V3 这类位打包的废弃实现），
        // staticcall 失败 → actual = 0 → 必然 != expected(1) → revert StorageLayoutMismatch(1, 0)。
        // 之所以不静默放行 constant-less 目标：V2/V3 未暴露任何可充当布局标记的值
        // （V2 的 `version` 是 state var，在实现合约上读自身空存储恒为 0；VERSION 是字符串），
        // 链上无法区分「legacy 但布局兼容的 V1」与「布局不兼容的 V2/V3」；
        // 若放行 constant-less 目标，V2/V3 会被一并放行 —— 因此必须 fail-closed。
        // 代价：仍在跑「加门禁之前的 V1 代码」的已部署代理不会被追溯保护，它必须先升级到
        // 带门禁的新 V1（门禁放行：新实现声明 1 == 期望 1），此后才持续受保护。
        // 期望值：代理存储里记录的布局版本（initialize 置为 1）。
        // 极端情况下代理存储未被初始化（storageLayoutVersion == 0）时，退回到本实现声明的
        // STORAGE_LAYOUT_VERSION —— 这样 expected 恒不为 0，"未声明布局标记" 的目标
        // (actual == 0) 永远无法通过门禁，fail-closed 语义不依赖代理状态。
        uint256 expected = storageLayoutVersion == 0 ? STORAGE_LAYOUT_VERSION : storageLayoutVersion;
        uint256 actual = _readStorageLayoutVersion(newImplementation);
        if (actual != expected) revert StorageLayoutMismatch(expected, actual);

        delete upgradeProposals[proposalId];
        delete implementationToProposal[newImplementation];

        emit UpgradeExecuted(proposalId, newImplementation);
    }

    /**
     * @notice [P1-10 FIX] 读取目标实现声明的存储布局版本号
     * @dev 使用 staticcall：目标实现无法在检查过程中修改任何状态。
     *      若目标实现未暴露 `STORAGE_LAYOUT_VERSION()` getter，调用会 revert 或返回空数据，
     *      此时返回 0（表示「未声明」）；由于期望值恒不为 0，0 永远不等于期望值 → fail-closed。
     * @dev 这里直接 staticcall 目标实现合约（不是 delegatecall）：实现合约上的 constant getter
     *      返回编译期常量，与调用上下文无关，因此结果可信、可被第三方独立复算。
     */
    function _readStorageLayoutVersion(address implementation) private view returns (uint256 version) {
        (bool success, bytes memory data) = implementation.staticcall(
            abi.encodeWithSignature("STORAGE_LAYOUT_VERSION()")
        );
        if (!success || data.length < 32) return 0;
        version = abi.decode(data, (uint256));
    }

    // ============ View Functions ============

    /**
     * @notice 获取高风险地址列表
     */
    function getHighRiskAddresses() external view returns (address[] memory) {
        return highRiskAddresses;
    }

    /**
     * @notice 获取制裁地址列表
     */
    function getSanctionedAddresses() external view returns (address[] memory) {
        return sanctionedAddresses;
    }

    /**
     * @notice 获取地址风险档案详情
     */
    function getProfile(address addr)
        external
        view
        returns (
            uint256 riskScore,
            address profileAddr,
            uint32 lastUpdated,
            uint8 riskTier,
            uint8 sourceConfidence,
            bool sanctioned,
            bool exists,
            bytes32[] memory tags
        )
    {
        RiskProfile storage profile = riskProfiles[addr];
        return (
            profile.riskScore,
            profile.addr,
            profile.lastUpdated,
            profile.riskTier,
            profile.sourceConfidence,
            profile.sanctioned,
            profile.exists,
            profile.tags
        );
    }

    /**
     * @notice M-08 FIX: 轻量版 getProfile，仅返回核心 4 个字段，节省 gas
     */
    function getProfileLight(address addr)
        external
        view
        returns (uint8 riskScore, uint8 riskTier, bool sanctioned, bool exists)
    {
        RiskProfile storage profile = riskProfiles[addr];
        return (
            uint8(profile.riskScore),
            profile.riskTier,
            profile.sanctioned,
            profile.exists
        );
    }

    /**
     * @notice 获取地址标签
     */
    function getTags(address addr) external view returns (bytes32[] memory) {
        return riskProfiles[addr].tags;
    }

    /**
     * @notice 检查地址是否为高风险
     */
    function isHighRisk(address addr) external view returns (bool) {
        return riskProfiles[addr].exists && riskProfiles[addr].riskScore >= 80;
    }

    /**
     * @notice 检查地址是否受制裁
     */
    function isSanctioned(address addr) external view returns (bool) {
        return riskProfiles[addr].exists && riskProfiles[addr].sanctioned;
    }

    /**
     * @notice 获取高风险地址数量
     */
    function highRiskAddressCount() external view returns (uint256) {
        return highRiskAddresses.length;
    }

    /**
     * @notice 获取制裁地址数量
     */
    function sanctionedAddressCount() external view returns (uint256) {
        return sanctionedAddresses.length;
    }

    /**
     * @notice 获取地址风险分数 (向后兼容 v0.2.1 ABI)
     */
    function getRiskScore(address addr) external view returns (uint8) {
        return uint8(riskProfiles[addr].riskScore);
    }

    /**
     * @notice 获取地址风险等级 (向后兼容 v0.2.1 ABI)
     */
    function getRiskTier(address addr) external view returns (RiskTier) {
        if (riskProfiles[addr].sanctioned) {
            return RiskTier.CRITICAL;
        }
        return RiskTier(riskProfiles[addr].riskTier);
    }

    /**
     * @notice 获取完整风险档案 (向后兼容 v0.2.1 ABI)
     */
    function getRiskProfile(address addr) external view returns (
        uint8 riskScore,
        RiskTier tier,
        bytes32[] memory tags,
        uint256 lastUpdated,
        bool sanctioned
    ) {
        RiskProfile storage profile = riskProfiles[addr];
        return (
            uint8(profile.riskScore),
            RiskTier(profile.riskTier),
            profile.tags,
            profile.lastUpdated,
            profile.sanctioned
        );
    }

    /**
     * @dev 存储间隙 — 为未来升级预留存储槽（P3-A: 调整为合理值）
     * ReentrancyGuardUpgradeable 占 1 槽 + 其 __gap[49]，PausableUpgradeable 占 1 槽
     * 本合约自身使用约 15 个存储槽，预留 50 槽用于未来扩展
     */
    uint256[47] private __gap;
}