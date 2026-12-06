// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts-upgradeable/access/AccessControlUpgradeable.sol";
import "@openzeppelin/contracts-upgradeable/utils/PausableUpgradeable.sol";
import "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";
import "@openzeppelin/contracts-upgradeable/proxy/utils/UUPSUpgradeable.sol";
import "@openzeppelin/contracts-upgradeable/utils/ContextUpgradeable.sol";
import "./interfaces/IComplianceEngine.sol";
import "./interfaces/IComplianceHistory.sol";
import "./ComplianceViews.sol";
import "./interfaces/IAssetCompliance.sol";
import "./interfaces/IWalletCompliance.sol";
import "./utils/ReentrancyGuardUpgradeable.sol";
import "./RiskRegistry.sol";
import "./PolicyEngine.sol";

contract ComplianceEngine is Initializable, AccessControlUpgradeable, PausableUpgradeable, UUPSUpgradeable, ReentrancyGuardUpgradeable, IComplianceEngine, IWalletCompliance {

    bytes32 public constant ADMIN_ROLE = keccak256("ADMIN_ROLE");
    bytes32 public constant OPERATOR_ROLE = keccak256("OPERATOR_ROLE");

    string public constant VERSION = "2.1.0";

    RiskRegistry public riskRegistry;
    PolicyEngine public policyEngine;

    uint256 public totalChecks;
    uint256 public blockedTransactions;
    uint256 public quarantinedTransactions;

    uint256 public constant MAX_HISTORY_SIZE = 10000;

    uint256 public quarantineNonce;

    CheckRecord[] public checkHistory;
    mapping(address => uint256) public addressCheckCount;
    mapping(bytes32 => bool) public pausedRules;
    mapping(address => IssuerPolicy) public issuerPolicies;
    mapping(address => mapping(uint256 => uint256)) public dailySpent;
    mapping(address => uint256) public lastTransferTime;

    mapping(bytes32 => QuarantineRecord) public quarantinedTxs;
    bytes32[] public quarantineList;

    uint256 public upgradeTimelockDelay;
    mapping(bytes32 => uint256) public upgradeProposals;
    mapping(address => bytes32) public implementationToProposal;

    /// @notice [F-05 FIX R2] 未知地址（无风险档案）是否阻断。默认 false = fail-open，
    ///         与 FidesCompliance 语义一致（USDC 式 blocklist 模型：未列名即放行）。
    ///         ADMIN 可开启严格模式恢复 fail-closed。
    bool public blockUnknownProfiles;

    /// @notice [F-04 FIX R2] 策略引擎接线开关。默认 false；ADMIN 开启后，
    ///         checkTransferWithDeadline 会调用 PolicyEngine.evaluateTransaction 并执行其 BLOCK/QUARANTINE 判定。
    bool public policyEngineHooksEnabled;

    /// @notice [F-14/N-04 FIX R2] 独立的发行方授权登记（替代 maxTxAmount!=0 的脆弱判据）
    mapping(address => bool) public registeredIssuers;

    event PolicyEngineHooksToggled(bool enabled);
    event BlockUnknownProfilesToggled(bool enabled);

    // ============ Events ============

    event ComplianceCheckPerformed(address indexed addr, uint256 indexed riskScore, bool indexed isCompliant, uint256 timestamp, uint256 blockNumber, bytes32 checkType);
    event TransactionBlocked(address indexed from, address indexed to, uint256 indexed amount, address token, string reason, uint256 timestamp, uint256 blockNumber);
    event TransactionQuarantined(address indexed from, address indexed to, uint256 indexed amount, address token, bytes32 quarantineId, uint256 timestamp, uint256 blockNumber);
    event RiskRegistrySet(address indexed registry);
    event PolicyEngineSet(address indexed engine);
    event RulePaused(bytes32 indexed ruleId);
    event RuleUnpaused(bytes32 indexed ruleId);
    event QuarantineReleased(bytes32 indexed quarantineId, address indexed operator, uint256 timestamp);
    event IssuerPolicySet(address indexed token, uint256 maxTxAmount, uint256 dailyLimit, uint256 cooldownPeriod, address indexed admin);
    event RoleGrantedDetailed(bytes32 indexed role, address indexed account, address indexed sender, uint256 timestamp, string reason);
    event RoleRevokedDetailed(bytes32 indexed role, address indexed account, address indexed sender, uint256 timestamp, string reason);
    event ZeroAddressRejected(string functionName, uint256 timestamp);
    event ContractPaused(address indexed account, uint256 timestamp);
    event ContractUnpaused(address indexed account, uint256 timestamp);
    event UpgradeProposed(bytes32 indexed proposalId, address indexed newImplementation, uint256 executeAfter);
    event UpgradeExecuted(bytes32 indexed proposalId, address indexed newImplementation);
    event UpgradeTimelockDelayUpdated(uint256 oldDelay, uint256 newDelay);

    // ============ Errors ============

    error InvalidAddress();
    error RegistryNotSet();
    error PolicyNotSet();
    error DeadlineExpired(uint256 deadline, uint256 currentTime);
    error UnauthorizedCaller(address caller);
    error BatchSizeExceeded(uint256 size, uint256 maxSize);
    error UpgradeTimelockActive(bytes32 proposalId, uint256 executeAfter);
    error UpgradeNotProposed(bytes32 proposalId);
    error AlreadyReleased();
    error QuarantineNotFound();
    error IndexOutOfBounds();
    error NotAContract();
    error MaxTxExceedsDaily();
    error CooldownTooLong();
    error InvalidDelay();
    error RiskBlocked();

    // ============ Constructor & Initializer ============

    /// @custom:oz-upgrades-unsafe-allow constructor
    constructor() {
        _disableInitializers();
    }

    function initialize(address _riskRegistry, address _policyEngine) external initializer {
        __Context_init();
        __AccessControl_init();
        __Pausable_init();
        __ReentrancyGuard_init();

        if (_riskRegistry == address(0) || _policyEngine == address(0)) revert InvalidAddress();
        if (_riskRegistry.code.length == 0 || _policyEngine.code.length == 0) revert NotAContract();

        riskRegistry = RiskRegistry(_riskRegistry);
        policyEngine = PolicyEngine(_policyEngine);

        _grantRole(DEFAULT_ADMIN_ROLE, msg.sender);
        _grantRole(ADMIN_ROLE, msg.sender);
        _grantRole(OPERATOR_ROLE, msg.sender);

        _setRoleAdmin(ADMIN_ROLE, ADMIN_ROLE);
        _setRoleAdmin(OPERATOR_ROLE, ADMIN_ROLE);

        upgradeTimelockDelay = 2 days;
    }

    // ============ Internal Helpers ============

    /// @dev Risk evaluation is stateless; all state transitions remain here.
    function _checkRisk(address addr) internal view returns (bool blocked, uint256 score, string memory reason) {
        return ComplianceViews.checkRisk(riskRegistry, blockUnknownProfiles, addr);
    }

    /// @dev Alias to the existing counters; no additional proxy storage is introduced.
    function _executionState() internal view returns (ExecutionState storage state) {
        assembly { state.slot := blockedTransactions.slot }
    }

    function _checkCounter() internal view returns (CheckCounter storage counter) {
        assembly { counter.slot := totalChecks.slot }
    }

    // ============ M-03: UUPS Upgrade Timelock ============

    function proposeUpgrade(address newImpl) external onlyRole(ADMIN_ROLE) returns (bytes32 proposalId) {
        if (newImpl == address(0)) revert InvalidAddress();
        // [AUDIT FIX 2026-09-18 R3-L1] 防升级到 EOA/无代码地址永久锁死代理
        if (newImpl.code.length == 0) revert InvalidAddress();
        proposalId = keccak256(abi.encode(newImpl, block.chainid, block.timestamp));
        upgradeProposals[proposalId] = block.timestamp + upgradeTimelockDelay;
        implementationToProposal[newImpl] = proposalId;
        emit UpgradeProposed(proposalId, newImpl, upgradeProposals[proposalId]);
    }

    /// @notice [M-4 FIX] 时间锁延迟变更的两步状态（自举保护）
    uint256 public pendingTimelockDelay;
    uint256 public pendingTimelockDelaySetAt;

    event TimelockDelayChangeProposed(uint256 newDelay, uint256 executeAfter);
    event TimelockDelayChanged(uint256 oldDelay, uint256 newDelay);
    error NothingPendingTimelockChange();
    error TimelockChangeTooEarly(uint256 executeAfter);

    /**
     * @notice [M-4 FIX] 提议修改升级时间锁延迟。
     * @dev 原实现 setUpgradeTimelockDelay 即时生效：ADMIN 可先把延迟缩到 1 小时
     *      再 propose+execute 升级，绕过 2 天保护。修复为两步制——变更本身
     *      需等待「当前」延迟到期才能执行（缩短延迟也要先熬过旧延迟）。
     */
    function proposeTimelockDelayChange(uint256 delay) external onlyRole(ADMIN_ROLE) {
        if (delay < 1 hours || delay > 30 days) revert InvalidDelay();
        pendingTimelockDelay = delay;
        pendingTimelockDelaySetAt = block.timestamp;
        emit TimelockDelayChangeProposed(delay, block.timestamp + upgradeTimelockDelay);
    }

    /**
     * @notice [M-4 FIX] 时间锁到期后执行延迟变更
     */
    function executeTimelockDelayChange() external onlyRole(ADMIN_ROLE) {
        if (pendingTimelockDelaySetAt == 0) revert NothingPendingTimelockChange();
        uint256 executeAfter = pendingTimelockDelaySetAt + upgradeTimelockDelay;
        if (block.timestamp < executeAfter) revert TimelockChangeTooEarly(executeAfter);
        uint256 old = upgradeTimelockDelay;
        upgradeTimelockDelay = pendingTimelockDelay;
        delete pendingTimelockDelay;
        delete pendingTimelockDelaySetAt;
        emit TimelockDelayChanged(old, upgradeTimelockDelay);
    }

    /**
     * @notice [M-4 FIX] 旧版即时修改已移除
     * @dev DEPRECATED: 使用 proposeTimelockDelayChange + executeTimelockDelayChange。
     */
    function setUpgradeTimelockDelay(uint256) external view onlyRole(ADMIN_ROLE) {
        revert("CE: use propose/execute timelock delay change");
    }

    function _authorizeUpgrade(address newImpl) internal override onlyRole(ADMIN_ROLE) {
        bytes32 pid = implementationToProposal[newImpl];
        if (pid == bytes32(0)) revert UpgradeNotProposed(pid);
        uint256 afterTime = upgradeProposals[pid];
        if (block.timestamp < afterTime) revert UpgradeTimelockActive(pid, afterTime);
        delete upgradeProposals[pid];
        delete implementationToProposal[newImpl];
        emit UpgradeExecuted(pid, newImpl);
    }

    // ============ Core Compliance Checks ============

    function checkAddressCompliance(address addr)
        public whenNotPaused onlyRole(OPERATOR_ROLE)
        returns (bool isCompliant, uint256 riskScore, string memory reason)
    {
        if (addr == address(0)) revert InvalidAddress();
        if (address(riskRegistry) == address(0)) revert RegistryNotSet();

        return ComplianceViews.recordAddressCheck(
            riskRegistry,
            blockUnknownProfiles,
            checkHistory,
            addressCheckCount,
            _checkCounter(),
            addr
        );
    }

    function checkTransfer(address from, address to, uint256 amount, address token)
        public whenNotPaused
        returns (Decision decision, string memory reason)
    {
        if (msg.sender != from && !hasRole(OPERATOR_ROLE, msg.sender))
            revert UnauthorizedCaller(msg.sender);
        return checkTransferWithDeadline(from, to, amount, token, block.timestamp + 1 hours);
    }

    function checkTransferWithDeadline(
        address from, address to, uint256 amount, address token, uint256 deadline
    ) public whenNotPaused nonReentrant returns (Decision decision, string memory reason) {
        if (msg.sender != from && !hasRole(OPERATOR_ROLE, msg.sender))
            revert UnauthorizedCaller(msg.sender);
        if (deadline < block.timestamp)
            revert DeadlineExpired(deadline, block.timestamp);
        if (from == address(0) || to == address(0)) revert InvalidAddress();
        if (address(policyEngine) == address(0)) revert PolicyNotSet();

        return ComplianceViews.executeTransfer(
            riskRegistry,
            blockUnknownProfiles,
            policyEngine,
            policyEngineHooksEnabled,
            issuerPolicies,
            dailySpent,
            lastTransferTime,
            quarantinedTxs,
            quarantineList,
            _executionState(),
            from,
            to,
            amount,
            token
        );
    }

    function quarantineTransaction(
        address from, address to, uint256 amount, address token, string memory reason
    ) external onlyRole(OPERATOR_ROLE) whenNotPaused nonReentrant returns (bytes32) {
        if (from == address(0)) revert InvalidAddress();
        return ComplianceViews.createQuarantine(
            _executionState(), quarantinedTxs, quarantineList, from, to, amount, token, reason
        );
    }

    function releaseQuarantine(bytes32 quarantineId)
        external onlyRole(OPERATOR_ROLE) whenNotPaused nonReentrant
    {
        QuarantineRecord storage r = quarantinedTxs[quarantineId];
        if (r.released) revert AlreadyReleased();
        if (r.from == address(0)) revert QuarantineNotFound();
        r.released = true;
        // [AUDIT FIX 2026-09-18 R3-H1] 原不 emit 已声明的 QuarantineReleased →
        // subgraph handleQuarantineReleased 永不触发，HoldRecord.released 恒 false。
        emit QuarantineReleased(quarantineId, msg.sender, block.timestamp);
    }

    function getQuarantineRecord(bytes32 id) external view returns (QuarantineRecord memory) {
        return quarantinedTxs[id];
    }

    function getQuarantineListLength() external view returns (uint256) {
        return quarantineList.length;
    }

    function getCheckHistoryLength() external view returns (uint256) {
        return checkHistory.length;
    }

    function getCheckHistoryPaginated(uint256 offset, uint256 limit)
        external view returns (CheckRecord[] memory)
    {
        return ComplianceViews.getCheckHistoryPaginated(address(this), totalChecks, offset, limit);
    }

    function getQuarantineListPaginated(uint256 offset, uint256 limit)
        external view returns (bytes32[] memory)
    {
        return ComplianceViews.getQuarantineListPaginated(address(this), offset, limit);
    }

    function getCheckRecord(uint256 index) external view returns (CheckRecord memory) {
        if (index >= checkHistory.length) revert IndexOutOfBounds();
        return checkHistory[index];
    }

    function setRiskRegistry(address _r) external onlyRole(ADMIN_ROLE) whenNotPaused {
        if (_r == address(0)) revert InvalidAddress();
        if (_r.code.length == 0) revert NotAContract();
        riskRegistry = RiskRegistry(_r);
    }

    function setPolicyEngine(address _e) external onlyRole(ADMIN_ROLE) whenNotPaused {
        if (_e == address(0)) revert InvalidAddress();
        if (_e.code.length == 0) revert NotAContract();
        policyEngine = PolicyEngine(_e);
    }

    function setIssuerPolicy(address token, IssuerPolicy calldata policy)
        external onlyRole(ADMIN_ROLE) whenNotPaused
    {
        if (token == address(0)) revert InvalidAddress();
        if (policy.blockedTokens.length > 50) revert BatchSizeExceeded(policy.blockedTokens.length, 50);
        if (policy.maxTxAmount > policy.dailyLimit && policy.dailyLimit > 0) revert MaxTxExceedsDaily();
        if (policy.cooldownPeriod > 30 days) revert CooldownTooLong();
        issuerPolicies[token] = policy;
        // [F-14 FIX R2] 设置策略即登记为授权发行方
        registeredIssuers[token] = true;
        emit RegisteredIssuerUpdated(token, true);
    }

    // [L-8 FIX] 登记状态变更与策略清理事件
    event RegisteredIssuerUpdated(address indexed token, bool registered);
    event IssuerPolicyCleared(address indexed token);

    /// @notice [F-14 FIX R2] 显式登记/注销发行方（不依赖 maxTxAmount 判据）
    function setRegisteredIssuer(address token, bool registered) external onlyRole(ADMIN_ROLE) {
        if (token == address(0)) revert InvalidAddress();
        registeredIssuers[token] = registered;
        emit RegisteredIssuerUpdated(token, registered);
    }

    /**
     * @notice [L-8 FIX] 清空发行方策略并同步注销发行方登记
     * @dev 原实现 setIssuerPolicy 自动 registeredIssuers[token]=true，但没有任何
     *      路径在策略移除时反登记，登记只增不减。本函数提供对称的清理出口。
     */
    function clearIssuerPolicy(address token) external onlyRole(ADMIN_ROLE) {
        if (token == address(0)) revert InvalidAddress();
        delete issuerPolicies[token];
        registeredIssuers[token] = false;
        emit IssuerPolicyCleared(token);
    }

    /// @notice [F-05 FIX R2] 未知地址阻断开关（严格模式）
    function setBlockUnknownProfiles(bool enabled) external onlyRole(ADMIN_ROLE) {
        blockUnknownProfiles = enabled;
        emit BlockUnknownProfilesToggled(enabled);
    }

    /// @notice [F-04 FIX R2] 策略引擎接线开关
    /// @dev 开启前请确认 PolicyEngine.complianceEngine 已指向本合约。
    function setPolicyEngineHooksEnabled(bool enabled) external onlyRole(ADMIN_ROLE) {
        policyEngineHooksEnabled = enabled;
        emit PolicyEngineHooksToggled(enabled);
    }

    function pauseRule(bytes32 ruleId) external onlyRole(ADMIN_ROLE) {
        pausedRules[ruleId] = true;
    }

    function unpauseRule(bytes32 ruleId) external onlyRole(ADMIN_ROLE) {
        pausedRules[ruleId] = false;
    }

    function pause() external onlyRole(ADMIN_ROLE) {
        _pause();
    }

    function unpause() external onlyRole(ADMIN_ROLE) {
        _unpause();
    }

    function batchCheckAddressCompliance(address[] calldata addrs)
        external whenNotPaused nonReentrant returns (bool[] memory results, uint256[] memory scores)
    {
        if (addrs.length > 100) revert BatchSizeExceeded(addrs.length, 100);
        results = new bool[](addrs.length);
        scores = new uint256[](addrs.length);
        for (uint256 i = 0; i < addrs.length; i++) {
            (bool c, uint256 s, ) = checkAddressCompliance(addrs[i]);
            results[i] = c;
            scores[i] = s;
        }
    }

    // ============ IAssetCompliance Interface ============

    function validateTransfer(
        address from, address to, uint256 amount, address assetContract
    ) external view returns (Decision decision, string memory reason) {
        if (msg.sender != from && !hasRole(OPERATOR_ROLE, msg.sender))
            revert UnauthorizedCaller(msg.sender);
        return _validateTransferUnchecked(from, to, amount, assetContract);
    }

    /**
     * @dev [H-3 FIX] 无鉴权的内部校验逻辑。
     *      原实现 validateOperation 通过 this.validateTransfer 外部自调用转发，
     *      使 msg.sender 变为引擎合约自身 → 恒触发 UnauthorizedCaller →
     *      TRANSFER 类操作必然 revert（除非给引擎自身授予 OPERATOR_ROLE，
     *      而部署清单从未要求；下游 CompliantSmartWallet 会将所有转账静默
     *      标记为 BLOCK）。抽取内部函数后，钱包合规接口不再依赖隐式自授权配置。
     *      [M-10 FIX] 同时补齐 blockedTokens 与冷却期只读判定，使预览路径
     *      与执行路径（checkTransferWithDeadline）的阻断语义一致。
     */
    function _validateTransferUnchecked(
        address from, address to, uint256 amount, address assetContract
    ) internal view returns (Decision decision, string memory reason) {
        (decision, reason, ) = _evaluateTransfer(from, to, amount, assetContract, false);
    }

    function _evaluateTransfer(
        address from,
        address to,
        uint256 amount,
        address token,
        bool includePolicyHooks
    ) internal view returns (Decision, string memory, bool) {
        return ComplianceViews.evaluateTransfer(
            riskRegistry,
            blockUnknownProfiles,
            policyEngine,
            includePolicyHooks && policyEngineHooksEnabled,
            issuerPolicies[token],
            dailySpent[from][block.timestamp / 1 days],
            lastTransferTime[from],
            from,
            to,
            amount,
            token
        );
    }

    function preTransferHook(address from, address to, uint256) external view {
        ComplianceViews.preTransferHook(riskRegistry, blockUnknownProfiles, from, to);
    }

    function postTransferHook(address from, address to, uint256 amount, bool success)
        external
    {
        // [F-14 FIX R2] 独立授权登记判据（原实现用 maxTxAmount==0 判定，
        // 管理员将 maxTxAmount 调 0 即误锁代币的 hook 调用）
        if (!registeredIssuers[msg.sender]) revert UnauthorizedCaller(msg.sender);
        emit TransferRecorded(msg.sender, from, to, amount, success);
    }

    function getAddressRisk(address account) external view returns (RiskProfile memory) {
        return ComplianceViews.getAddressRisk(riskRegistry, account);
    }

    function getRiskTier(address account) external view returns (RiskTier) {
        return ComplianceViews.getRiskTier(riskRegistry, account);
    }

    function isSanctioned(address account) external view returns (bool) {
        return ComplianceViews.isSanctioned(riskRegistry, account);
    }

    function getIssuerPolicy(address issuer) external view returns (IssuerPolicy memory) {
        return issuerPolicies[issuer];
    }

    function getDailySpent(address account, address) external view returns (uint256) {
        return dailySpent[account][block.timestamp / 1 days];
    }

    function checkTransactionCompliance(
        address from, address to, uint256 amount, address token, uint256 deadline
    ) external returns (bool isCompliant, uint8[] memory actionTypes) {
        (Decision d, ) = checkTransferWithDeadline(from, to, amount, token, deadline);
        isCompliant = d != Decision.BLOCK;
        actionTypes = new uint8[](1);
        actionTypes[0] = uint8(d);
    }

    function checkTransactionCompliance(
        address from, address to, uint256 amount, address token
    ) external returns (bool isCompliant, uint8[] memory actionTypes) {
        (Decision d, ) = checkTransfer(from, to, amount, token);
        isCompliant = d != Decision.BLOCK;
        actionTypes = new uint8[](1);
        actionTypes[0] = uint8(d);
    }

    // ============ IWalletCompliance Interface ============

    function validateOperation(
        address walletOwner, Operation calldata op, address walletContract
    ) external view returns (Decision, string memory) {
        (bool blocked, , string memory reason) = _checkRisk(walletOwner);
        if (blocked) return (Decision.BLOCK, reason);
        if (op.opType == OperationType.TRANSFER)
            return _validateTransferUnchecked(walletOwner, op.target, op.value, walletContract);
        return (Decision.ALLOW, "Op allowed");
    }

    function preExecutionHook(address walletOwner, Operation calldata op) external view {
        ComplianceViews.preExecutionHook(riskRegistry, blockUnknownProfiles, walletOwner, op);
    }

    function postExecutionHook(address walletOwner, Operation calldata op, bool success)
        external onlyRole(OPERATOR_ROLE)
    {
        emit OperationExecuted(msg.sender, walletOwner, op.opType, success);
    }

    function validateBatch(address walletOwner, Operation[] calldata ops)
        external view returns (Decision[] memory)
    {
        return ComplianceViews.validateBatch(address(this), walletOwner, ops);
    }

    function preBatchExecutionHook(address walletOwner, Operation[] calldata ops) external view {
        ComplianceViews.preBatchExecutionHook(address(this), walletOwner, ops);
    }

    function analyzeOperationRisk(Operation calldata op)
        external view returns (uint8 riskScore, RiskTier tier, string memory riskFactors)
    {
        return ComplianceViews.analyzeOperationRisk(riskRegistry, op);
    }

    function getWalletPolicy(address) external pure returns (WalletPolicy memory) {
        return WalletPolicy(0, 0, 0, 0, false, false, false, new address[](0), new address[](0), new bytes32[](0));
    }

    function getContractRisk(address target)
        external view returns (bool isVerified, uint8 riskScore, string memory contractType)
    {
        return ComplianceViews.getContractRisk(riskRegistry, target);
    }

    function grantRoleWithReason(bytes32 role, address account, string calldata reason)
        external onlyRole(ADMIN_ROLE)
    {
        _grantRole(role, account);
        emit RoleGrantedDetailed(role, account, msg.sender, block.timestamp, reason);
    }

    function revokeRoleWithReason(bytes32 role, address account, string calldata reason)
        external onlyRole(ADMIN_ROLE)
    {
        _revokeRole(role, account);
        emit RoleRevokedDetailed(role, account, msg.sender, block.timestamp, reason);
    }

    function verifyMerkleRisk(
        address addr,
        uint256 riskScore,
        uint8 riskTier,
        bytes32[] calldata proof,
        bytes32 merkleRoot
    ) external view returns (bool isValid, bool isCompliant) {
        return ComplianceViews.verifyMerkleRisk(addr, riskScore, riskTier, proof, merkleRoot);
    }

    /// @dev Original storage reserve is unchanged; linked libraries hold no state.
    uint256[50] private __gap;
}
