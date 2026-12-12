// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts-upgradeable/access/AccessControlUpgradeable.sol";
import "@openzeppelin/contracts-upgradeable/utils/PausableUpgradeable.sol";
import "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";
import "@openzeppelin/contracts-upgradeable/proxy/utils/UUPSUpgradeable.sol";
import "@openzeppelin/contracts-upgradeable/utils/ContextUpgradeable.sol";
import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "./utils/ReentrancyGuardUpgradeable.sol";
import "./interfaces/IPreTransactionGuard.sol";
import "./interfaces/IAssetCompliance.sol";
import "./interfaces/IComplianceEngine.sol";
import "./interfaces/IFidesCompliance.sol";
import "./ComplianceEngine.sol";
import "./RiskRegistry.sol";
import "./PolicyEngine.sol";

/**
 * @title FidesCompliance
 * @notice FidesOrigin 主合规合约 — 面向用户的统一接口 (UUPS Upgradeable)
 * @dev 所有业务合约应调用此合约进行合规检查
 * @dev VERSION: 2.1.0 - R2 审计修复版（与 VERSION 常量保持一致）
 *      R2 修复: Guard 真实 intent + 主路径接入 / 白名单生效 / 阈值时间锁 / 评估语义统一
 */
contract FidesCompliance is Initializable, AccessControlUpgradeable, PausableUpgradeable, UUPSUpgradeable, ReentrancyGuardUpgradeable, IFidesCompliance {
    
    bytes32 public constant ADMIN_ROLE = keccak256("ADMIN_ROLE");
    bytes32 public constant OPERATOR_ROLE = keccak256("OPERATOR_ROLE");
    
    /// @notice I-17 NOTE: DEFAULT_ADMIN_ROLE 是 OpenZeppelin 内置的超级管理员角色。
    ///         部署完成后，应将其转移给 FidesOriginTimelock 合约，
    ///         以实现去中心化管理和防止单点权力集中。
    ///         转移命令: `grantRole(DEFAULT_ADMIN_ROLE, timelockAddress)` 然后 `renounceRole(DEFAULT_ADMIN_ROLE, deployer)`
    
    /// @notice 合约版本号
    string public constant VERSION = "2.1.0";

    /// @notice MEV 保护最大 deadline 时长
    uint256 public constant MAX_DEADLINE_DURATION = 5 minutes;
    // I-02 FIX: Unified MAX_BATCH_SIZE to 100 for consistency across contracts
    uint256 public constant MAX_BATCH_SIZE = 100;
    /// @notice 关键地址变更时间锁
    uint256 public constant SETTER_DELAY = 48 hours;
    /// @notice 紧急冷却最大值
    uint256 public constant MAX_EMERGENCY_COOLDOWN = 7 days;
    /// @notice 紧急模式最小持续时间
    uint256 public constant MIN_EMERGENCY_DURATION = 1 hours;
    
    // ============ State Variables ============
    
    ComplianceEngine public complianceEngine;
    RiskRegistry public riskRegistry;
    PolicyEngine public policyEngine;
    // [M-6 FIX] 移除 quarantineVault 死引用：该状态变量仅被两步 setter 赋值，
    // 无任何业务逻辑调用（"隔离"路径只发事件不动资金）。QuarantineVault 由
    // keeper（QUARANTINE_ROLE 持有者）独立运营，与本合约无关。

    /// @notice 合规配置
    uint256 public minRiskScoreForQuarantine;
    uint256 public maxRiskScoreForBlock;
    // [L-7 FIX] 移除 minUpdateInterval 死配置（全仓库无读取方，setter 无校验无时间锁）
    
    /// @notice 交易统计
    uint256 public totalTransactionsChecked;
    uint256 public totalTransactionsBlocked;
    uint256 public totalTransactionsQuarantined;
    uint256 public totalTransactionsAllowed;
    
    /// @notice 地址统计
    mapping(address => uint256) public addressTransactionCount;
    mapping(address => uint256) public addressLastCheckTime;
    
    /// @notice 紧急模式
    bool public emergencyMode;
    uint256 public emergencyCooldown;
    uint256 public lastEmergencyTime;

    /// @notice V2.1: PreTransactionGuard 集成
    IPreTransactionGuard public guard;
    bool public guardEnabled;
    uint256 public totalGuardChecks;
    uint256 public totalGuardBlocked;

    /// @notice 两步确认 pending 地址
    address public pendingComplianceEngine;
    address public pendingRiskRegistry;
    address public pendingPolicyEngine;
    // [M-6 FIX] 移除 pendingQuarantineVault（死引用两步 setter 的一部分）
    mapping(bytes32 => uint256) public pendingSetTime;

    /// @notice 白名单集合（用于 IFidesCompliance.isWhitelisted）
    mapping(address => bool) private _whitelist;

    /// @notice [M-5 FIX] 白名单两步状态（proposed account => proposed status）
    struct PendingWhitelist {
        address account;
        bool status;
        uint256 proposedAt;
    }
    PendingWhitelist private _pendingWhitelist;

    /// @notice 升级提案映射（P0 FIX: 添加升级时间锁）
    mapping(bytes32 => uint256) public upgradeProposals;
    /// @notice H-02 FIX: 实现地址到提案ID的映射
    mapping(address => bytes32) public implementationToProposal;
    /// @notice H-02 FIX: 提案ID到实现地址的映射（用于 cancel 时双向清理）
    mapping(bytes32 => address) public proposalToImplementation;

    /// @notice 风险资料更新时间
    mapping(address => uint256) private _riskProfileLastUpdated;
    
    // ============ Events ============
    
    event TransactionChecked(
        address indexed from,
        address indexed to,
        uint256 indexed amount,
        address token,
        bool allowed,
        uint256 riskScore,
        uint256 timestamp,
        uint256 blockNumber
    );
    
    event TransactionBlocked(
        address indexed from,
        address indexed to,
        uint256 indexed amount,
        address token,
        string reason,
        uint256 timestamp,
        uint256 blockNumber
    );
    
    event TransactionQuarantined(
        address indexed from,
        address indexed to,
        uint256 indexed amount,
        address token,
        bytes32 quarantineId,
        uint256 timestamp,
        uint256 blockNumber
    );
    
    event EmergencyModeActivated(uint256 timestamp, uint256 blockNumber);
    event EmergencyModeDeactivated(uint256 timestamp, uint256 blockNumber);
    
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
    
    event ZeroAddressRejected(string functionName, uint256 timestamp);
    event ContractPaused(address indexed account, uint256 timestamp);
    event ContractUnpaused(address indexed account, uint256 timestamp);

    // M-02: 配置变更审计事件
    event ComplianceEngineUpdated(address indexed oldEngine, address indexed newEngine, address indexed admin, uint256 timestamp);
    event RiskRegistryUpdated(address indexed oldRegistry, address indexed newRegistry, address indexed admin, uint256 timestamp);
    event PolicyEngineUpdated(address indexed oldEngine, address indexed newEngine, address indexed admin, uint256 timestamp);
    // [M-6 FIX] QuarantineVaultUpdated / QuarantineVaultProposed 事件已随死引用一并移除
    event RiskThresholdUpdated(string indexed paramName, uint256 oldValue, uint256 newValue, address indexed admin, uint256 timestamp);
    event EmergencyCooldownUpdated(uint256 oldValue, uint256 newValue, address indexed admin, uint256 timestamp);
    event EmergencyCooldownRemaining(uint256 remaining);
    event GuardCheck(address indexed from, address indexed to, uint8 action, uint256 riskScore);
    event GuardBlocked(address indexed from, address indexed to, string reason);
    event GuardSet(address indexed guard);
    event GuardEnabled(bool enabled);

    // M-05: 两步确认事件
    event ComplianceEngineProposed(address indexed proposed, address indexed proposer, uint256 timestamp);
    event RiskRegistryProposed(address indexed proposed, address indexed proposer, uint256 timestamp);
    event PolicyEngineProposed(address indexed proposed, address indexed proposer, uint256 timestamp);
    // [M-6 FIX] QuarantineVaultProposed 事件已移除（随死引用）

    event WhitelistUpdated(address indexed account, bool status, address indexed admin, uint256 timestamp);
    // [AUDIT FIX 2026-09-18 R3-M9] 提案与生效分离：原提案时即 emit 同签名
    // WhitelistUpdated → subgraph 把"提案"记成"已生效"，审计台账失真。
    event WhitelistProposed(address indexed account, bool status, address indexed admin, uint256 timestamp);
    event UpgradeProposed(bytes32 indexed proposalId, address indexed newImplementation, uint256 executeAfter);
    event UpgradeExecuted(bytes32 indexed proposalId, address indexed newImplementation);
    
    // ============ Errors ============
    
    error InvalidAddress();
    error EngineNotSet();
    error EmergencyModeActive();
    error EmergencyCooldownActive();
    error AlreadyInEmergencyMode();
    error TransactionBlockedError(string reason);
    error TransactionQuarantinedError(bytes32 quarantineId);
    error DeadlineExpired(uint256 deadline, uint256 currentTime);
    error BatchTooLarge(uint256 size, uint256 maxSize);
    error NothingPending();
    error TooEarly(uint256 availableAt);
    error InvalidCooldown(uint256 cooldown);
    error AlreadyInEmergency();
    error RiskRegistryNotSet();
    /// @notice [L-3 FIX] 显式未授权错误（替代静默 (false,0) 返回）
    error UnauthorizedCaller(address caller);
    /// @notice [M-5 FIX] 白名单两步化状态
    error WhitelistProposalNotFound();
    
    // ============ Constructor & Initializer ============

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    function initialize(
        address _complianceEngine,
        address _riskRegistry,
        address _policyEngine
    ) external initializer {
        __Context_init();
        __AccessControl_init();
        __Pausable_init();
        __ReentrancyGuard_init();

        require(_complianceEngine != address(0), "Invalid compliance engine");
        require(_riskRegistry != address(0), "Invalid risk registry");
        require(_policyEngine != address(0), "Invalid policy engine");

        // [NICE_TO_HAVE] 验证依赖地址为真实合约
        require(_complianceEngine.code.length > 0, "Compliance engine not a contract");
        require(_riskRegistry.code.length > 0, "Risk registry not a contract");
        require(_policyEngine.code.length > 0, "Policy engine not a contract");

        complianceEngine = ComplianceEngine(_complianceEngine);
        riskRegistry = RiskRegistry(_riskRegistry);
        policyEngine = PolicyEngine(_policyEngine);
        // [M-6 FIX] 不再接线 quarantineVault（死引用，见状态变量注释）

        // 初始化默认值
        minRiskScoreForQuarantine = 80;
        maxRiskScoreForBlock = 95;
        emergencyCooldown = 24 hours;

        // L-05: 设置角色管理关系
        _setRoleAdmin(ADMIN_ROLE, ADMIN_ROLE);          // ADMIN 自管理
        _setRoleAdmin(OPERATOR_ROLE, ADMIN_ROLE);        // OPERATOR 由 ADMIN 管理
        _grantRole(DEFAULT_ADMIN_ROLE, msg.sender);
        _grantRole(ADMIN_ROLE, msg.sender);
        _grantRole(OPERATOR_ROLE, msg.sender);

        // [S-06] DEFAULT_ADMIN_ROLE 作为 ADMIN_ROLE 的 fallback 保留，
        // 但仅授予部署者。ADMIN_ROLE 自管理，满足业务需要。
    }

    /**
     * @notice UUPS 升级授权 — 仅 ADMIN_ROLE 可执行升级
     * @dev P0 FIX: 添加升级时间锁校验（48小时延迟）
     */
    function _authorizeUpgrade(address newImplementation) internal override onlyRole(ADMIN_ROLE) {
        // H-02 FIX: proposalId 需与 proposeUpgrade 中一致，包含 block.timestamp
        // 由于 timestamp 已包含在哈希中，我们需要通过遍历或额外存储来匹配。
        // 这里采用 implementationToProposal 映射来避免遍历。
        bytes32 proposalId = implementationToProposal[newImplementation];
        require(proposalId != bytes32(0), "No upgrade proposal");
        uint256 executeAfter = upgradeProposals[proposalId];
        require(executeAfter != 0, "No upgrade proposal");
        require(block.timestamp >= executeAfter, "Upgrade timelock active");
        delete upgradeProposals[proposalId];
        delete implementationToProposal[newImplementation];
        // [L-02 FIX R2] 执行后同步清理反向映射（原仅在 cancel 中清理，造成存储残留）
        delete proposalToImplementation[proposalId];
        emit UpgradeExecuted(proposalId, newImplementation);
    }

    /**
     * @notice 提议合约升级
     * @dev P0 FIX: 升级前必须提议并等待 SETTER_DELAY（48小时）
     * @param newImplementation 新实现合约地址
     */
    function proposeUpgrade(address newImplementation) external onlyRole(ADMIN_ROLE) {
        require(newImplementation != address(0), "Zero address");
        require(newImplementation.code.length > 0, "Not a contract");
        // H-02 FIX: 加入 block.timestamp 防止 proposalId 碰撞
        bytes32 proposalId = keccak256(abi.encode(newImplementation, block.chainid, block.timestamp, address(this)));
        upgradeProposals[proposalId] = block.timestamp + SETTER_DELAY;
        implementationToProposal[newImplementation] = proposalId;
        proposalToImplementation[proposalId] = newImplementation;
        emit UpgradeProposed(proposalId, newImplementation, upgradeProposals[proposalId]);
    }

    /**
     * @notice 取消升级提案
     * @param proposalId 升级提案ID
     */
    function cancelUpgrade(bytes32 proposalId) external onlyRole(ADMIN_ROLE) {
        require(upgradeProposals[proposalId] != 0, "No such proposal");
        // H-02 FIX: 双向清理映射
        address impl = proposalToImplementation[proposalId];
        if (impl != address(0)) {
            delete implementationToProposal[impl];
        }
        delete proposalToImplementation[proposalId];
        delete upgradeProposals[proposalId];
    }

    // ============ IFidesCompliance Interface Implementation ============

    /**
     * @notice 检查地址是否在黑名单（受制裁或风险分数达到阻断阈值）
     * 
     */
    function isBlacklisted(address account) external view returns (bool) {
        // [S-07] Fail-Closed: 当 riskRegistry 为零地址时，应 revert 而非 return false
        if (account == address(0)) revert InvalidAddress();
        if (address(riskRegistry) == address(0)) revert RiskRegistryNotSet();
        
        if (riskRegistry.isSanctioned(account)) {
            return true;
        }
        (uint256 score, , , , , , ,) = riskRegistry.getProfile(account);
        return score >= maxRiskScoreForBlock;
    }

    /**
     * @notice 检查地址是否在白名单
     * 
     */
    function isWhitelisted(address account) external view returns (bool) {
        return _whitelist[account];
    }

    /**
     * @notice 获取地址风险资料
     * 
     */
    function getRiskProfile(address account)
        external
        view
        returns (uint256 riskScore, bool isSanctioned, uint256 lastUpdated)
    {
        // [L-07 FIX R2] 与 isBlacklisted 统一 fail-closed 行为：非法输入直接 revert
        // （原实现对零地址返回 (100, false, 0)，分数满分但 sanctioned=false，语义不自洽）
        if (account == address(0)) revert InvalidAddress();
        if (address(riskRegistry) == address(0)) revert RiskRegistryNotSet();
        riskScore = _getRiskScore(account);
        isSanctioned = riskRegistry.isSanctioned(account);
        /* [AUDIT FIX 2026-09-18 R3-L4] 原读 _riskProfileLastUpdated——该映射唯一的
           写入点是"本次检查时间"（L600），把检查时间谎报为档案更新时间。
           改从 RiskRegistry 读真实档案更新时间；检查时间请用 addressLastCheckTime。 */
        (, , lastUpdated, , , , ,) = riskRegistry.getProfile(account);
        return (riskScore, isSanctioned, lastUpdated);
    }

    /**
     * @notice M-03 FIX: 预览交易合规性（纯 view，无副作用）
     * @dev [L-3 FIX] 非法输入/紧急模式/未授权改为显式 revert（自定义错误），
     *      不再返回 (false, 0) 静默失败——调用方无法区分"高风险阻断"与"参数错误"。
     */
    function previewTransaction(
        address from,
        address to,
        uint256 amount,
        address token,
        uint256 deadline
    ) external view virtual returns (bool allowed, uint256 riskScore) {
        if (msg.sender != from && !hasRole(OPERATOR_ROLE, msg.sender)) {
            revert UnauthorizedCaller(msg.sender);
        }
        if (from == address(0) || to == address(0)) {
            revert InvalidAddress();
        }
        if (deadline > 0 && block.timestamp > deadline) {
            revert DeadlineExpired(deadline, block.timestamp);
        }
        if (emergencyMode) {
            revert EmergencyModeActive();
        }

        // V2.1: Guard 预检（F-03 FIX R2: 携带真实交易参数）
        if (guardEnabled && address(guard) != address(0)) {
            IPreTransactionGuard.RiskAssessment memory result = guard.assessTransaction(
                _buildIntent(from, to, amount, token)
            );
            if (result.action == IPreTransactionGuard.Action.BLOCK) {
                return (false, 100);
            }
        }

        if (address(riskRegistry) == address(0)) {
            revert RiskRegistryNotSet();
        }

        // [F-06 FIX R2] 白名单短路（不豁免制裁，见下方检查）
        bool whitelistedParty = _isWhitelistedParty(from, to);

        uint256 fromRiskScore = _getRiskScore(from);
        uint256 toRiskScore = _getRiskScore(to);
        riskScore = fromRiskScore > toRiskScore ? fromRiskScore : toRiskScore;

        bool fromSanctioned = riskRegistry.isSanctioned(from);
        bool toSanctioned = riskRegistry.isSanctioned(to);

        if (fromSanctioned || toSanctioned) {
            return (false, riskScore);
        }
        if (!whitelistedParty && riskScore >= maxRiskScoreForBlock) {
            return (false, riskScore);
        }

        if (!whitelistedParty && address(complianceEngine) != address(0)) {
            (IAssetCompliance.Decision decision, ) = complianceEngine.validateTransfer(
                from, to, amount, token
            );
            if (decision == IAssetCompliance.Decision.BLOCK) {
                return (false, riskScore);
            }
            if (decision == IAssetCompliance.Decision.HOLD) {
                return (false, riskScore);
            }
        }

        // [F-06] 白名单交易方直接放行
        if (whitelistedParty) {
            return (true, riskScore);
        }

        allowed = riskScore < minRiskScoreForQuarantine;
        return (allowed, riskScore);
    }

    /**
     * @notice M-03 FIX: 评估交易（无副作用路径）
     * @dev [M-9 FIX] 原实现调用 complianceEngine.checkTransfer（状态变更函数），
     *      "评估"却真实消耗 from 的每日限额、刷新冷却计时并可能写入隔离记录。
     *      修复：与 previewTransaction 一致改走 view 路径（validateTransfer）；
     *      需要有状态执行的请使用 checkAndExecuteTransaction。
     *      [M-10 FIX] 预览/评估/执行三路径的阻断语义因此对齐。
     *      [L-3 FIX] 非法输入显式 revert，不再返回 (false, 0) 静默失败。
     */
    function evaluateTransaction(
        address from,
        address to,
        uint256 amount,
        address token,
        uint256 deadline
    ) external nonReentrant virtual returns (bool allowed, uint256 riskScore) {
        // [HIGH-2 FIX] 只有交易发起方本人或授权运营方可以评估交易
        // 防止恶意中间合约/外部地址以任意 from 身份调用，操纵统计数据或批量探测风险
        if (msg.sender != from && !hasRole(OPERATOR_ROLE, msg.sender)) {
            revert UnauthorizedCaller(msg.sender);
        }
        if (from == address(0) || to == address(0)) {
            revert InvalidAddress();
        }
        // D2-017 fix: add deadline check for MEV protection
        if (deadline > 0 && block.timestamp > deadline) {
            revert DeadlineExpired(deadline, block.timestamp);
        }
        if (emergencyMode) {
            revert EmergencyModeActive();
        }
        if (address(riskRegistry) == address(0)) {
            revert RiskRegistryNotSet();
        }

        // V2.1: Guard 预检（零Gas快速路径）（F-03 FIX R2: 携带真实交易参数）
        if (guardEnabled && address(guard) != address(0)) {
            IPreTransactionGuard.RiskAssessment memory result = guard.assessTransaction(
                _buildIntent(from, to, amount, token)
            );
            totalGuardChecks++;
            if (result.action == IPreTransactionGuard.Action.BLOCK) {
                totalGuardBlocked++;
                emit GuardBlocked(from, to, result.reason);
                return (false, 100);
            }
            emit GuardCheck(from, to, uint8(result.action), result.riskScore);
        }

        // [F-06 FIX R2] 白名单短路（不豁免制裁）
        bool whitelistedParty = _isWhitelistedParty(from, to);

        uint256 fromRiskScore = _getRiskScore(from);
        uint256 toRiskScore = _getRiskScore(to);
        riskScore = fromRiskScore > toRiskScore ? fromRiskScore : toRiskScore;

        bool fromSanctioned = riskRegistry.isSanctioned(from);
        bool toSanctioned = riskRegistry.isSanctioned(to);

        if (fromSanctioned || toSanctioned) {
            return (false, riskScore);
        }
        if (!whitelistedParty && riskScore >= maxRiskScoreForBlock) {
            return (false, riskScore);
        }

        // 若引擎已设置，参考引擎决策（view 路径，无副作用）
        if (!whitelistedParty && address(complianceEngine) != address(0)) {
            (IAssetCompliance.Decision decision, ) = complianceEngine.validateTransfer(
                from, to, amount, token
            );
            if (decision == IAssetCompliance.Decision.BLOCK) {
                return (false, riskScore);
            }
            if (decision == IAssetCompliance.Decision.HOLD) {
                return (false, riskScore);
            }
        }

        // [F-06] 白名单交易方直接放行
        if (whitelistedParty) {
            return (true, riskScore);
        }

        allowed = riskScore < minRiskScoreForQuarantine;
        return (allowed, riskScore);
    }
    
    // ============ Core Transaction Check ============
    
    /**
     * @notice 检查并执行交易合规性（带MEV保护）
     * @param from 发送方
     * @param to 接收方
     * @param amount 金额
     * @param token 代币地址
     * @param deadline 截止时间（必须为非零且在合理范围内）
     * @return allowed 是否允许交易
     */
    function checkAndExecuteTransaction(
        address from,
        address to,
        uint256 amount,
        address token,
        uint256 deadline
    ) external whenNotPaused nonReentrant returns (bool allowed) {
        // H-03 FIX: 调用者验证 — 确保只有 from 本人才能通过中间合约发起交易
        // 防止恶意中间合约绕过合规检查以其他用户身份执行
        require(msg.sender == from, "Caller must be from");
        // H-02: 强制 deadline 校验
        uint256 currentTime = block.timestamp;
        if (deadline == 0) revert DeadlineExpired(0, currentTime);
        if (deadline < currentTime) revert DeadlineExpired(deadline, currentTime);
        if (deadline > currentTime + MAX_DEADLINE_DURATION) revert DeadlineExpired(deadline, currentTime);
        return _checkAndExecuteTransaction(from, to, amount, token, deadline);
    }
    
    function _checkAndExecuteTransaction(
        address from,
        address to,
        uint256 amount,
        address token,
        uint256 deadline
    ) internal returns (bool allowed) {
        // deadline already validated in checkAndExecuteTransaction entry point
        
        if (emergencyMode) revert EmergencyModeActive();
        if (from == address(0) || to == address(0)) revert InvalidAddress();
        if (address(complianceEngine) == address(0)) revert EngineNotSet();
        
        // [F-03 FIX R2] 主执行路径接入 Guard 预检（此前 Guard 仅挂在不执行资金的路径上）
        if (guardEnabled && address(guard) != address(0)) {
            IPreTransactionGuard.RiskAssessment memory guardResult = guard.assessTransaction(
                _buildIntent(from, to, amount, token)
            );
            totalGuardChecks++;
            if (guardResult.action == IPreTransactionGuard.Action.BLOCK) {
                totalGuardBlocked++;
                totalTransactionsChecked++;
                emit GuardBlocked(from, to, guardResult.reason);
                emit TransactionChecked(from, to, amount, token, false, 100, block.timestamp, block.number);
                return false;
            }
            emit GuardCheck(from, to, uint8(guardResult.action), guardResult.riskScore);
        }

        // [F-06 FIX R2] 白名单判定（不豁免制裁）
        bool whitelistedParty = _isWhitelistedParty(from, to);

        // [M-07 FIX R2] 与 evaluateTransaction 统一：主路径显式制裁检查
        // （此前仅依赖引擎内部检查，两套管线判定不一致）
        if (address(riskRegistry) != address(0)) {
            if (riskRegistry.isSanctioned(from) || riskRegistry.isSanctioned(to)) {
                totalTransactionsChecked++;
                totalTransactionsBlocked++;
                emit TransactionBlocked(from, to, amount, token, "Sanctioned address", block.timestamp, block.number);
                emit TransactionChecked(from, to, amount, token, false, 100, block.timestamp, block.number);
                return false;
            }
        }

        // 先更新"已检查"统计（无论结果如何都算一次检查）
        totalTransactionsChecked++;
        addressTransactionCount[from]++;
        addressLastCheckTime[from] = block.timestamp;
        _riskProfileLastUpdated[from] = block.timestamp;

        // [F-06] 白名单交易方：跳过引擎与风险评分判定，直接放行
        if (whitelistedParty) {
            totalTransactionsAllowed++;
            emit TransactionChecked(from, to, amount, token, true, 0, block.timestamp, block.number);
            return true;
        }

        (IAssetCompliance.Decision decision, string memory reason) = complianceEngine.checkTransferWithDeadline(
            from, to, amount, token, deadline
        );
        
        uint256 fromRiskScore = _getRiskScore(from);
        uint256 toRiskScore = _getRiskScore(to);
        uint256 riskScore = fromRiskScore > toRiskScore ? fromRiskScore : toRiskScore;
        
        bool isBlocked = (decision == IAssetCompliance.Decision.BLOCK);
        bool shouldQuarantine = (decision == IAssetCompliance.Decision.HOLD);

        // H-01: 阻塞路径不再 revert，保证统计与事件持久化
        if (isBlocked) {
            totalTransactionsBlocked++;
            emit TransactionBlocked(from, to, amount, token, reason, block.timestamp, block.number);
            emit TransactionChecked(from, to, amount, token, false, riskScore, block.timestamp, block.number);
            return false;
        }

        // H-01: 隔离路径不再 revert，保证统计与事件持久化
        if (shouldQuarantine || riskScore >= minRiskScoreForQuarantine) {
            totalTransactionsQuarantined++;
            // M-01: 引入 blockhash + msg.sender + 单调计数器 + gasleft 增强唯一性
            bytes32 quarantineId = keccak256(abi.encodePacked(
                blockhash(block.number - 1),
                msg.sender,
                from,
                to,
                amount,
                token,
                totalTransactionsChecked,
                gasleft()
            ));
            emit TransactionQuarantined(from, to, amount, token, quarantineId, block.timestamp, block.number);
            emit TransactionChecked(from, to, amount, token, false, riskScore, block.timestamp, block.number);
            return false;
        }
        
        totalTransactionsAllowed++;
        emit TransactionChecked(from, to, amount, token, true, riskScore, block.timestamp, block.number);
        
        return true;
    }
    
    /**
     * @notice 快速检查地址合规性（不执行交易）
     */
    function quickCheckAddress(address addr) external view returns (bool isCompliant, uint256 riskScore) {
        if (addr == address(0)) revert InvalidAddress();
        if (address(riskRegistry) == address(0)) revert EngineNotSet();
        
        riskScore = _getRiskScore(addr);
        bool sanctioned = riskRegistry.isSanctioned(addr);
        
        isCompliant = !sanctioned && riskScore < maxRiskScoreForBlock;
        
        return (isCompliant, riskScore);
    }
    
    /**
     * @notice 批量快速检查（M-03: 增加数组长度上限）
     */
    function batchQuickCheck(address[] calldata addrs) external view returns (bool[] memory results, uint256[] memory scores) {
        if (address(riskRegistry) == address(0)) revert EngineNotSet();
        if (addrs.length > MAX_BATCH_SIZE) revert BatchTooLarge(addrs.length, MAX_BATCH_SIZE);
        
        results = new bool[](addrs.length);
        scores = new uint256[](addrs.length);
        
        for (uint256 i = 0; i < addrs.length; i++) {
            if (addrs[i] == address(0)) {
                results[i] = false;
                continue;
            }
            
            scores[i] = _getRiskScore(addrs[i]);
            bool sanctioned = riskRegistry.isSanctioned(addrs[i]);
            results[i] = !sanctioned && scores[i] < maxRiskScoreForBlock;
        }
        
        return (results, scores);
    }

    // ============ Internal Helpers ============

    function _getRiskScore(address account) internal view returns (uint256) {
        if (address(riskRegistry) == address(0)) return 100; // Fail-Closed
        (uint256 score, , , , , , ,) = riskRegistry.getProfile(account);
        return score;
    }

    /**
     * @notice [F-03 FIX R2] 构造携带真实交易参数的 Guard 意图
     * @dev 原实现 value:0/token:0/data:""，Guard 无法获知金额与代币，规则失效。
     *      ERC20 转账：value=0、token=代币地址、data=abi.encode(amount)；
     *      ETH 转账（token==0）：value=amount。
     */
    function _buildIntent(
        address from,
        address to,
        uint256 amount,
        address token
    ) internal view returns (IPreTransactionGuard.TransactionIntent memory) {
        return IPreTransactionGuard.TransactionIntent({
            from: from,
            to: to,
            value: token == address(0) ? amount : 0,
            token: token,
            data: abi.encode(amount),
            chainId: block.chainid
        });
    }

    /**
     * @notice [F-06 FIX R2] 白名单判定：任一交易方在白名单则豁免风险评分类判定
     * @dev 注意：白名单不豁免显式制裁（sanctioned），制裁地址仍一律阻断。
     */
    function _isWhitelistedParty(address from, address to) internal view returns (bool) {
        return _whitelist[from] || _whitelist[to];
    }

    // ============ Admin: Two-Step Setters ============

    function proposeComplianceEngine(address _engine) external onlyRole(ADMIN_ROLE) {
        if (_engine == address(0)) revert InvalidAddress();
        require(_engine.code.length > 0, "Not a contract");
        pendingComplianceEngine = _engine;
        pendingSetTime["complianceEngine"] = block.timestamp;
        emit ComplianceEngineProposed(_engine, msg.sender, block.timestamp);
    }

    function executeComplianceEngineUpdate() external onlyRole(ADMIN_ROLE) {
        address pending = pendingComplianceEngine;
        if (pending == address(0)) revert NothingPending();
        uint256 setTime = pendingSetTime["complianceEngine"];
        if (block.timestamp < setTime + SETTER_DELAY) {
            revert TooEarly(setTime + SETTER_DELAY);
        }
        address old = address(complianceEngine);
        complianceEngine = ComplianceEngine(pending);
        delete pendingComplianceEngine;
        delete pendingSetTime["complianceEngine"];
        emit ComplianceEngineUpdated(old, pending, msg.sender, block.timestamp);
    }

    function proposeRiskRegistry(address _registry) external onlyRole(ADMIN_ROLE) {
        if (_registry == address(0)) revert InvalidAddress();
        require(_registry.code.length > 0, "Not a contract");
        pendingRiskRegistry = _registry;
        pendingSetTime["riskRegistry"] = block.timestamp;
        emit RiskRegistryProposed(_registry, msg.sender, block.timestamp);
    }

    function executeRiskRegistryUpdate() external onlyRole(ADMIN_ROLE) {
        address pending = pendingRiskRegistry;
        if (pending == address(0)) revert NothingPending();
        uint256 setTime = pendingSetTime["riskRegistry"];
        if (block.timestamp < setTime + SETTER_DELAY) {
            revert TooEarly(setTime + SETTER_DELAY);
        }
        address old = address(riskRegistry);
        riskRegistry = RiskRegistry(pending);
        delete pendingRiskRegistry;
        delete pendingSetTime["riskRegistry"];
        emit RiskRegistryUpdated(old, pending, msg.sender, block.timestamp);
    }

    function proposePolicyEngine(address _engine) external onlyRole(ADMIN_ROLE) {
        if (_engine == address(0)) revert InvalidAddress();
        require(_engine.code.length > 0, "Not a contract");
        pendingPolicyEngine = _engine;
        pendingSetTime["policyEngine"] = block.timestamp;
        emit PolicyEngineProposed(_engine, msg.sender, block.timestamp);
    }

    function executePolicyEngineUpdate() external onlyRole(ADMIN_ROLE) {
        address pending = pendingPolicyEngine;
        if (pending == address(0)) revert NothingPending();
        uint256 setTime = pendingSetTime["policyEngine"];
        if (block.timestamp < setTime + SETTER_DELAY) {
            revert TooEarly(setTime + SETTER_DELAY);
        }
        address old = address(policyEngine);
        policyEngine = PolicyEngine(pending);
        delete pendingPolicyEngine;
        delete pendingSetTime["policyEngine"];
        emit PolicyEngineUpdated(old, pending, msg.sender, block.timestamp);
    }

    // [M-6 FIX] proposeQuarantineVault / executeQuarantineVaultUpdate 已移除：
    // 它们维护的是一个从未被业务逻辑使用的死引用（详见状态变量注释）。

    // ============ Admin: Config ============

    /// @notice [F-13 FIX R2] 风险阈值待执行值（两步时间锁）
    uint256 public pendingMinRiskScoreForQuarantine;
    uint256 public pendingMaxRiskScoreForBlock;

    /**
     * @notice [F-13 FIX R2] 提议修改隔离阈值（48 小时后执行）
     * @dev 原 setter 即时生效：误设或恶意设置会即刻冻结/放行全网交易。
     *      风控关键参数统一走 propose/execute 时间锁（复用 SETTER_DELAY）。
     */
    function proposeMinRiskScoreForQuarantine(uint256 _value) external onlyRole(ADMIN_ROLE) {
        require(_value <= 100, "Invalid value");
        require(_value < maxRiskScoreForBlock, "Must be less than maxRiskScoreForBlock");
        pendingMinRiskScoreForQuarantine = _value;
        pendingSetTime["minRiskScoreForQuarantine"] = block.timestamp;
        emit RiskThresholdUpdated("propose:minRiskScoreForQuarantine", minRiskScoreForQuarantine, _value, msg.sender, block.timestamp);
    }

    function executeMinRiskScoreForQuarantine() external onlyRole(ADMIN_ROLE) {
        uint256 setTime = pendingSetTime["minRiskScoreForQuarantine"];
        if (setTime == 0) revert NothingPending();
        if (block.timestamp < setTime + SETTER_DELAY) {
            revert TooEarly(setTime + SETTER_DELAY);
        }
        // [AUDIT 2026-12-07] propose 时的交叉校验用的是「当前值」，两个提案都通过
        //   后再依次 execute 就会把不变式打破（例：min 提案 90 合法于 max=95，
        //   max 提案 50 合法于 min=20，两者都 execute 后 min=90 > max=50）。
        //   execute 时必须对「即将写入的值」重新做一次交叉校验。
        require(
            pendingMinRiskScoreForQuarantine < maxRiskScoreForBlock,
            "Must be less than maxRiskScoreForBlock"
        );
        uint256 old = minRiskScoreForQuarantine;
        minRiskScoreForQuarantine = pendingMinRiskScoreForQuarantine;
        delete pendingMinRiskScoreForQuarantine;
        delete pendingSetTime["minRiskScoreForQuarantine"];
        emit RiskThresholdUpdated("minRiskScoreForQuarantine", old, minRiskScoreForQuarantine, msg.sender, block.timestamp);
    }

    /**
     * @notice [F-13 FIX R2] 提议修改阻断阈值（48 小时后执行）
     */
    function proposeMaxRiskScoreForBlock(uint256 _value) external onlyRole(ADMIN_ROLE) {
        require(_value <= 100, "Invalid value");
        require(_value > minRiskScoreForQuarantine, "Must be greater than minRiskScoreForQuarantine");
        pendingMaxRiskScoreForBlock = _value;
        pendingSetTime["maxRiskScoreForBlock"] = block.timestamp;
        emit RiskThresholdUpdated("propose:maxRiskScoreForBlock", maxRiskScoreForBlock, _value, msg.sender, block.timestamp);
    }

    function executeMaxRiskScoreForBlock() external onlyRole(ADMIN_ROLE) {
        uint256 setTime = pendingSetTime["maxRiskScoreForBlock"];
        if (setTime == 0) revert NothingPending();
        if (block.timestamp < setTime + SETTER_DELAY) {
            revert TooEarly(setTime + SETTER_DELAY);
        }
        // [AUDIT 2026-12-07] 同 executeMinRiskScoreForQuarantine：execute 时重新交叉校验。
        require(
            pendingMaxRiskScoreForBlock > minRiskScoreForQuarantine,
            "Must be greater than minRiskScoreForQuarantine"
        );
        uint256 old = maxRiskScoreForBlock;
        maxRiskScoreForBlock = pendingMaxRiskScoreForBlock;
        delete pendingMaxRiskScoreForBlock;
        delete pendingSetTime["maxRiskScoreForBlock"];
        emit RiskThresholdUpdated("maxRiskScoreForBlock", old, maxRiskScoreForBlock, msg.sender, block.timestamp);
    }

    /**
     * @notice [F-13 FIX R2] 旧版即时 setter 已移除
     * @dev DEPRECATED: 请使用 proposeMinRiskScoreForQuarantine + executeMinRiskScoreForQuarantine。
     */
    function setMinRiskScoreForQuarantine(uint256) external view onlyRole(ADMIN_ROLE) {
        revert("FC: use propose/execute pattern (timelock)");
    }

    /**
     * @notice [F-13 FIX R2] 旧版即时 setter 已移除
     * @dev DEPRECATED: 请使用 proposeMaxRiskScoreForBlock + executeMaxRiskScoreForBlock。
     */
    function setMaxRiskScoreForBlock(uint256) external view onlyRole(ADMIN_ROLE) {
        revert("FC: use propose/execute pattern (timelock)");
    }

    /**
     * @notice [L-7 FIX] setMinUpdateInterval 已移除（死配置：minUpdateInterval
     *      无任何读取方，setter 亦无范围校验）。DEPRECATED 保留签名防误用。
     */
    function setMinUpdateInterval(uint256) external view onlyRole(ADMIN_ROLE) {
        revert("FC: minUpdateInterval removed (unused config)");
    }

    function setEmergencyCooldown(uint256 _cooldown) external onlyRole(ADMIN_ROLE) {
        if (_cooldown > MAX_EMERGENCY_COOLDOWN) revert InvalidCooldown(_cooldown);
        uint256 old = emergencyCooldown;
        emergencyCooldown = _cooldown;
        emit EmergencyCooldownUpdated(old, _cooldown, msg.sender, block.timestamp);
    }

    /**
     * @notice [M-5 FIX] 提议白名单变更（48 小时后执行）
     * @dev 原实现即时生效：白名单可绕过风险评分与引擎判定（仅保留制裁检查），
     *      被盗/恶意 ADMIN 可即时建立放行通道——对比风险阈值已有 48h 两步时间锁
     *      （F-13 FIX R2），更强的放行开关反而无保护。修复为同款两步制。
     */
    function proposeWhitelist(address account, bool status) external onlyRole(ADMIN_ROLE) {
        if (account == address(0)) revert InvalidAddress();
        _pendingWhitelist = PendingWhitelist(account, status, block.timestamp);
        emit WhitelistProposed(account, status, msg.sender, block.timestamp); // [R3-M9] 提案事件
    }

    /**
     * @notice [M-5 FIX] 时间锁到期后执行白名单变更
     */
    function executeWhitelistUpdate() external onlyRole(ADMIN_ROLE) {
        if (_pendingWhitelist.proposedAt == 0) revert WhitelistProposalNotFound();
        if (block.timestamp < _pendingWhitelist.proposedAt + SETTER_DELAY) {
            revert TooEarly(_pendingWhitelist.proposedAt + SETTER_DELAY);
        }
        address account = _pendingWhitelist.account;
        bool status = _pendingWhitelist.status;
        delete _pendingWhitelist;
        _whitelist[account] = status;
        emit WhitelistUpdated(account, status, msg.sender, block.timestamp);
    }

    /**
     * @notice [M-5 FIX] 旧版即时白名单已移除
     * @dev DEPRECATED: 使用 proposeWhitelist + executeWhitelistUpdate。
     */
    function setWhitelist(address, bool) external view onlyRole(ADMIN_ROLE) {
        revert("FC: use propose/execute whitelist (timelock)");
    }
    
    // ============ V2.1: Guard Integration ============
    
    /**
     * @notice 设置 PreTransactionGuard 地址
     */
    function setGuard(address _guard) external onlyRole(ADMIN_ROLE) {
        if (_guard == address(0)) revert InvalidAddress();
        address old = address(guard);
        guard = IPreTransactionGuard(_guard);
        emit GuardSet(_guard);
    }
    
    /**
     * @notice 启用/禁用 Guard 预检
     */
    function setGuardEnabled(bool enabled) external onlyRole(ADMIN_ROLE) {
        guardEnabled = enabled;
        emit GuardEnabled(enabled);
    }
    
    /**
     * @notice 一键启用 Guard（设置地址 + 启用）
     */
    function enableGuard(address _guard) external onlyRole(ADMIN_ROLE) {
        if (_guard == address(0)) revert InvalidAddress();
        guard = IPreTransactionGuard(_guard);
        guardEnabled = true;
        emit GuardSet(_guard);
        emit GuardEnabled(true);
    }
    
    /**
     * @notice 一键禁用 Guard
     */
    function disableGuard() external onlyRole(ADMIN_ROLE) {
        guardEnabled = false;
        emit GuardEnabled(false);
    }
    
    /**
     * @notice 预览 Guard 检查结果
     * @dev DEPRECATED: 不含金额/代币参数，Guard 无法评估完整意图。
     *      请使用 previewTransactionGuard(from, to, amount, token)。
     */
    function previewGuardCheck(address from, address to) 
        external 
        view 
        returns (bool wouldBlock, string memory reason) 
    {
        if (!guardEnabled || address(guard) == address(0)) {
            return (false, "Guard disabled");
        }
        
        IPreTransactionGuard.RiskAssessment memory result = guard.assessTransaction(
            _buildIntent(from, to, 0, address(0))
        );
        return (result.action == IPreTransactionGuard.Action.BLOCK, result.reason);
    }

    /**
     * @notice [F-03 FIX R2] 携带完整交易参数预览 Guard 检查结果
     */
    function previewTransactionGuard(address from, address to, uint256 amount, address token)
        external
        view
        returns (bool wouldBlock, string memory reason)
    {
        if (!guardEnabled || address(guard) == address(0)) {
            return (false, "Guard disabled");
        }
        IPreTransactionGuard.RiskAssessment memory result = guard.assessTransaction(
            _buildIntent(from, to, amount, token)
        );
        return (result.action == IPreTransactionGuard.Action.BLOCK, result.reason);
    }
    
    /**
     * @notice 获取 Guard 统计
     */
    function getGuardStats() external view returns (
        uint256 checks,
        uint256 blocks,
        bool enabled,
        address guardAddress
    ) {
        return (totalGuardChecks, totalGuardBlocked, guardEnabled, address(guard));
    }

    // ============ Emergency ============

    function activateEmergency() external onlyRole(ADMIN_ROLE) {
        if (emergencyMode) revert AlreadyInEmergencyMode();
        if (block.timestamp < lastEmergencyTime + emergencyCooldown) {
            revert EmergencyCooldownActive();
        }
        emergencyMode = true;
        lastEmergencyTime = block.timestamp;
        emit EmergencyModeActivated(block.timestamp, block.number);
    }

    function deactivateEmergency() external onlyRole(ADMIN_ROLE) {
        if (block.timestamp < lastEmergencyTime + MIN_EMERGENCY_DURATION) {
            revert TooEarly(lastEmergencyTime + MIN_EMERGENCY_DURATION);
        }
        emergencyMode = false;
        emit EmergencyModeDeactivated(block.timestamp, block.number);
    }

    // ============ Pausable ============

    function pause() external onlyRole(ADMIN_ROLE) {
        _pause();
        emit ContractPaused(msg.sender, block.timestamp);
    }

    function unpause() external onlyRole(ADMIN_ROLE) {
        _unpause();
        emit ContractUnpaused(msg.sender, block.timestamp);
    }

    // ============ Role Management ============

    function grantRoleWithReason(
        bytes32 role,
        address account,
        string calldata reason
    ) external onlyRole(ADMIN_ROLE) {
        _grantRole(role, account);
        emit RoleGrantedDetailed(role, account, msg.sender, block.timestamp, reason);
    }

    function revokeRoleWithReason(
        bytes32 role,
        address account,
        string calldata reason
    ) external onlyRole(ADMIN_ROLE) {
        _revokeRole(role, account);
        emit RoleRevokedDetailed(role, account, msg.sender, block.timestamp, reason);
    }

    // ============ View ============

    function getTransactionStats() external view returns (
        uint256 checked,
        uint256 blocked,
        uint256 quarantined,
        uint256 allowed
    ) {
        return (
            totalTransactionsChecked,
            totalTransactionsBlocked,
            totalTransactionsQuarantined,
            totalTransactionsAllowed
        );
    }

    function getAddressStats(address account) external view returns (uint256 count, uint256 lastCheck) {
        return (addressTransactionCount[account], addressLastCheckTime[account]);
    }

    /// @dev Storage gap for future upgrade compatibility
    uint256[50] private __gap;
}