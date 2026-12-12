// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import "../interfaces/IWalletCompliance.sol";
import "../interfaces/IAssetCompliance.sol";
import "../interfaces/IFidesCompliance.sol";
import "../QuarantineVault.sol";

/**
 * @title CompliantSmartWalletBase
 * @notice 集成FidesOrigin合规协议的智能钱包基础合约
 * @dev 核心执行、隔离、合规检查
 * @dev 不包含签名执行功能，可独立使用或作为CompliantSmartWallet的基类
 */
contract CompliantSmartWalletBase is ReentrancyGuard {
    using SafeERC20 for IERC20;

    // ============ Constants ============

    uint256 public constant MAX_BATCH_SIZE = 50;
    uint256 public constant ENGINE_CHANGE_TIMELOCK = 2 days;

    // ============ State ============

    /// @notice 钱包所有者
    address public owner;

    /// @notice 待确认的新Owner (两步转移)
    address public pendingOwner;

    /// @notice FidesOrigin合规引擎 (旧接口)
    IWalletCompliance public complianceEngine;

    /// @notice FidesOrigin可编程合规引擎 (新接口)
    IFidesCompliance public fidesCompliance;

    /// @notice 平台隔离仓
    QuarantineVault public quarantineVault;

    /// @notice 合规检查是否启用
    bool public complianceEnabled = true;

    /// @notice 操作nonce（用于事件ID）
    uint256 public operationNonce;

    /// @notice 操作白名单 (常用合约)
    mapping(address => bool) public whitelistedTargets;

    /// @notice 日限额跟踪
    mapping(uint256 => uint256) public dailyEthSpent;
    mapping(address => mapping(uint256 => uint256)) public dailyTokenSpent;

    /// @notice 钱包策略
    IWalletCompliance.WalletPolicy public policy;

    /// @notice 紧急暂停
    bool public emergencyPaused;

    /// @notice 待生效的合规引擎变更 (时间锁)
    address public pendingComplianceEngine;
    uint256 public pendingEngineChangeTime;

    /// @notice [AUDIT 2026-12-07 03-P2-5] 待生效的「关闭合规」提案时间戳（0 表示无提案）
    uint256 public pendingComplianceDisableTime;

    // ============ Quarantine State ============

    /// @notice 自动隔离是否启用
    bool public autoQuarantineEnabled = true;

    /// @notice 隔离触发阈值(低于此金额不自动隔离, 0=全部隔离)
    uint256 public quarantineThreshold = 1000 * 10**18;

    /// @notice 用户各代币的冻结余额(已被隔离的金额)
    mapping(address => uint256) public frozenBalances;

    /// @notice [P1-10 FIX] 已被转入隔离仓的 ETH 累计金额 (仅用于对账/可观测性)。
    /// @dev 不参与可用余额计算: 这些 ETH 已不在钱包余额内, 再计入 frozenBalances
    ///      会被 _syncAvailableBalance 重复扣减, 导致 transferETH 永久不可用。
    uint256 public quarantinedEthAmount;

    /// @notice 各代币的隔离记录ID列表 (token => recordIds)
    mapping(address => bytes32[]) public quarantineRecordIds;

    /// @notice 可用余额(用户实际可支配)
    mapping(address => uint256) public availableBalances;

    /// @notice 平台运营方地址
    address public operator;

    struct QuarantineRecord {
        bytes32 recordId;
        address token;
        uint256 amount;
        uint256 timestamp;
    }

    /// @notice 隔离记录详情 (recordId => record)
    mapping(bytes32 => QuarantineRecord) public quarantineRecords;

    // ============ Structs ============

    struct OperationResult {
        bool success;
        bytes returnData;
        IAssetCompliance.Decision decision;
        string reason;
    }

    // ============ Events ============

    event OperationExecuted(
        bytes32 indexed opHash,
        IWalletCompliance.OperationType opType,
        address target,
        uint256 value,
        bool success
    );

    event BatchExecuted(
        uint256 count,
        uint256 successCount,
        uint256 blockedCount
    );

    event BatchHookResult(bool success, string reason);
    event OwnerChanged(address indexed newOwner);
    event OwnerChangeProposed(address indexed current, address indexed pending);
    event ComplianceEngineSet(address indexed engine);
    event EngineChangeProposed(address indexed proposed, uint256 effectiveTime);
    event TargetWhitelisted(address indexed target);
    event TargetRemovedFromWhitelist(address indexed target);
    event EmergencyPaused(address indexed triggeredBy);
    event EmergencyUnpaused(address indexed triggeredBy);
    event Received(address indexed from, uint256 amount);
    event BatchOperationFailed(uint256 indexed index, IAssetCompliance.Decision decision, string reason, uint256 gasUsed);

    // ============ Quarantine Events ============

    event IncomingTransferIntercepted(address indexed sender, uint256 amount, string reason);
    event AutoQuarantineTriggered(
        address indexed token,
        uint256 amount,
        bytes32 indexed recordId,
        string reason
    );
    event BalanceFrozen(address indexed token, uint256 amount, string reason);
    event BalanceReleased(address indexed token, uint256 amount);
    event QuarantineVaultSet(address indexed vault);
    event EthQuarantinedToVault(address indexed vault, uint256 amount);
    event ComplianceToggled(bool enabled, address indexed by);
    event ComplianceDisableProposed(uint256 effectiveTime);
    event ComplianceDisableCancelled(address indexed by);

    // ============ Modifiers ============

    modifier onlyOwner() {
        require(msg.sender == owner, "Not owner");
        _;
    }

    modifier compliantOp(IWalletCompliance.Operation calldata op) {
        if (complianceEnabled) {
            _preComplianceCheck(owner, op);
        }
        _;
    }

    modifier notEmergency() {
        require(!emergencyPaused, "Emergency mode active");
        _;
    }

    modifier onlyOperator() {
        require(msg.sender == operator || msg.sender == owner, "Not operator or owner");
        _;
    }

    // ============ Errors ============

    error InvalidAddress();
    error EthTransferFailed();
    error ContractCallFailed();
    error IncomingTransferDenied(address sender, bytes32 reasonCode);
    error InsufficientAvailableBalance();
    error QuarantineFailed();
    error QuarantineVaultNotSet();
    error NotOperator();
    error BatchTooLarge();
    error EmptyBatch();
    error DailyEthLimitExceeded();
    error DailyTokenLimitExceeded();
    error TimelockNotExpired();
    error NoPendingChange();
    error ComplianceDisableRequiresTimelock();
    error ComplianceAlreadyDisabled();
    error ComplianceDisableAlreadyProposed();
    error EthQuarantineNotReleasable();

    // ============ Constructor ============

    constructor(
        address _owner,
        address _complianceEngine,
        address _fidesCompliance,
        address _operator,
        address _quarantineVault
    ) {
        if (_owner == address(0)) revert InvalidAddress();
        if (_complianceEngine == address(0)) revert InvalidAddress();
        if (_fidesCompliance == address(0)) revert InvalidAddress();
        if (_operator == address(0)) revert InvalidAddress();
        if (_quarantineVault == address(0)) revert InvalidAddress();
        // [NICE_TO_HAVE] 验证依赖地址为真实合约
        if (_complianceEngine.code.length == 0) revert InvalidAddress();
        if (_fidesCompliance.code.length == 0) revert InvalidAddress();
        if (_quarantineVault.code.length == 0) revert InvalidAddress();

        owner = _owner;
        operator = _operator;
        complianceEngine = IWalletCompliance(_complianceEngine);
        fidesCompliance = IFidesCompliance(_fidesCompliance);
        quarantineVault = QuarantineVault(payable(_quarantineVault));

        // 设置默认策略
        policy = IWalletCompliance.WalletPolicy({
            maxTxValue: 100 ether,
            maxTokenTxAmount: 1000000 * 10**18,
            dailyEthLimit: 500 ether,
            dailyTokenLimit: 5000000 * 10**18,
            blockContractCalls: false,
            blockUnknownTokens: false,
            requireWhitelist: false,
            allowedDex: new address[](0),
            blockedContracts: new address[](0),
            whitelistedContracts: new bytes32[](0)
        });
    }

    // ============ Receive ============

    receive() external payable nonReentrant {
        emit Received(msg.sender, msg.value);

        if (autoQuarantineEnabled && msg.value >= quarantineThreshold) {
            address qv = address(quarantineVault);
            if (qv != address(0)) {
                uint256 amount = msg.value;
                // [P1-10 FIX] 先记账 (CEI)
                //   原实现 frozenBalances[address(0)] += amount 后立即把 ETH 转出钱包,
                //   但 frozenBalances 记录的是「钱包持有但不可用」的金额 -> _syncAvailableBalance
                //   再用 balance - frozen 计算可用余额时, 被隔离的 ETH 被扣了第二次,
                //   balance < frozen => availableBalances = 0 => transferETH 对任何金额都 revert,
                //   用户的 ETH 实际已被锁死在平台隔离仓。
                //   ETH 一旦转出钱包就不再是钱包的冻结余额, 改用独立的 quarantinedEthAmount 记账。
                quarantinedEthAmount += amount;
                // 实际转入隔离仓
                (bool ok, ) = qv.call{value: amount}("");
                if (!ok) {
                    // 回滚记账
                    quarantinedEthAmount -= amount;
                    revert EthTransferFailed();
                }
                // [AUDIT 2026-12-07 03-P2-1] 为被隔离的 ETH 建立钱包侧记录。隔离仓没有 ETH
                //   隔离接口，因此这条记录不参与释放，只用于对账与审计：此前 ETH 分支
                //   不写 quarantineRecords / quarantineRecordIds，运营方只能从事件里反推，
                //   链上没有任何按 recordId 可查的 ETH 隔离明细。
                bytes32 recordId = keccak256(
                    abi.encodePacked(msg.sender, amount, block.timestamp, block.number)
                );
                quarantineRecordIds[address(0)].push(recordId);
                quarantineRecords[recordId] = QuarantineRecord({
                    recordId: recordId,
                    token: address(0),
                    amount: amount,
                    timestamp: block.timestamp
                });
                emit IncomingTransferIntercepted(msg.sender, amount, "eth-deposit-quarantined");
                emit EthQuarantinedToVault(qv, amount);
                emit AutoQuarantineTriggered(address(0), amount, recordId, "eth-deposit");
            } else {
                emit IncomingTransferIntercepted(msg.sender, msg.value, "eth-deposit-no-vault");
            }
        }
    }

    // ============ Core Execution Functions ============

    /**
     * @notice 执行通用操作 (带合规检查)
     */
    function execute(
        IWalletCompliance.Operation calldata op
    ) external onlyOwner compliantOp(op) notEmergency nonReentrant returns (bytes memory) {
        return _executeOperation(op);
    }

    /**
     * @notice 执行ETH转账
     */
    function transferETH(
        address to,
        uint256 amount
    ) external onlyOwner notEmergency nonReentrant returns (bool) {
        if (to == address(0) || amount == 0) revert InvalidAddress();
        _syncAvailableBalance(address(0));
        if (availableBalances[address(0)] < amount) revert InsufficientAvailableBalance();

        IWalletCompliance.Operation memory op = IWalletCompliance.Operation({
            opType: IWalletCompliance.OperationType.TRANSFER,
            target: to,
            value: amount,
            data: "",
            token: address(0),
            tokenAmount: 0,
            chainId: block.chainid
        });

        // [1] 合规前置检查 + 策略强制
        if (complianceEnabled) {
            _preComplianceCheck(owner, op);
        }
        _enforcePolicy(op);

        // [2] 先记账 - CEI pattern
        _recordSpending(amount, address(0), 0);

        // [3] 再转账
        (bool success, ) = to.call{value: amount}("");
        if (!success) {
            _refundSpending(amount, address(0), 0);
            revert EthTransferFailed();
        }

        // [4] 合规后置回调
        if (complianceEnabled) {
            _postComplianceCheck(owner, op, success);
        }

        uint256 nonce = operationNonce++;
        emit OperationExecuted(
            keccak256(abi.encode(op, nonce, block.chainid, address(this))),
            IWalletCompliance.OperationType.TRANSFER,
            to,
            amount,
            success
        );

        return success;
    }

    /**
     * @notice 执行ERC20转账(带可用余额控制)
     */
    function transferToken(
        address token,
        address to,
        uint256 amount
    ) external onlyOwner notEmergency nonReentrant returns (bool) {
        if (token == address(0) || to == address(0) || amount == 0) revert InvalidAddress();

        _syncAvailableBalance(token);

        if (availableBalances[token] < amount) {
            revert InsufficientAvailableBalance();
        }

        IWalletCompliance.Operation memory op = IWalletCompliance.Operation({
            opType: IWalletCompliance.OperationType.TOKEN_TRANSFER,
            target: to,
            value: 0,
            data: abi.encodeWithSignature("transfer(address,uint256)", to, amount),
            token: token,
            tokenAmount: amount,
            chainId: block.chainid
        });

        // [1] 合规前置检查 + 策略强制
        if (complianceEnabled) {
            _preComplianceCheck(owner, op);
        }
        _enforcePolicy(op);

        // [2] 先扣可用余额 + 记账 - CEI pattern
        availableBalances[token] -= amount;
        _recordSpending(0, token, amount);

        // [3] 再转账 (M-06 FIX: use SafeERC20 instead of raw call)
        IERC20(token).safeTransfer(to, amount);
        // safeTransfer reverts on failure, no need to check return value

        // [4] 合规后置回调
        if (complianceEnabled) {
            _postComplianceCheck(owner, op, true);
        }

        uint256 nonce = operationNonce++;
        emit OperationExecuted(
            keccak256(abi.encode(op, nonce, block.chainid, address(this))),
            IWalletCompliance.OperationType.TOKEN_TRANSFER,
            to,
            amount,
            true
        );

        return true;
    }

    /**
     * @notice 执行合约调用
     */
    function callContract(
        address target,
        uint256 value,
        bytes calldata data
    ) external onlyOwner notEmergency nonReentrant returns (bytes memory) {
        if (target == address(0)) revert InvalidAddress();
        if (address(this).balance < value) revert InsufficientAvailableBalance();

        IWalletCompliance.Operation memory op = IWalletCompliance.Operation({
            opType: IWalletCompliance.OperationType.CONTRACT_CALL,
            target: target,
            value: value,
            data: data,
            token: address(0),
            tokenAmount: 0,
            chainId: block.chainid
        });

        // [1] 合规前置检查 + 策略强制
        if (complianceEnabled) {
            _preComplianceCheck(owner, op);
        }
        _enforcePolicy(op);

        // [2] 先记账 - CEI pattern
        _recordSpending(value, address(0), 0);

        // [3] 再调用
        (bool success, bytes memory returnData) = target.call{value: value}(data);
        if (!success) {
            _refundSpending(value, address(0), 0);
            revert ContractCallFailed();
        }

        // [4] 合规后置回调
        if (complianceEnabled) {
            _postComplianceCheck(owner, op, success);
        }

        uint256 nonce = operationNonce++;
        emit OperationExecuted(
            keccak256(abi.encode(op, nonce, block.chainid, address(this))),
            IWalletCompliance.OperationType.CONTRACT_CALL,
            target,
            value,
            success
        );

        return returnData;
    }

    /**
     * @notice 批量执行操作 (带批量合规检查)
     */
    function executeBatch(
        IWalletCompliance.Operation[] calldata ops
    ) external onlyOwner notEmergency nonReentrant returns (OperationResult[] memory results) {
        if (ops.length == 0) revert EmptyBatch();
        if (ops.length > MAX_BATCH_SIZE) revert BatchTooLarge();

        results = new OperationResult[](ops.length);

        // 批量合规检查 — 失败必须回滚
        if (complianceEnabled && address(complianceEngine) != address(0)) {
            bool batchOk = true;
            string memory batchReason;
            try complianceEngine.preBatchExecutionHook(owner, ops) {
                // pass
            } catch Error(string memory reason) {
                batchOk = false;
                batchReason = reason;
            } catch {
                batchOk = false;
                batchReason = "batch hook unknown failure";
            }
            emit BatchHookResult(batchOk, batchReason);
            require(batchOk, string(abi.encodePacked("batch blocked: ", batchReason)));
        }

        uint256 successCount = 0;
        uint256 blockedCount = 0;

        for (uint256 i = 0; i < ops.length; i++) {
            // 策略强制
            _enforcePolicy(ops[i]);

            if (complianceEnabled && address(complianceEngine) != address(0)) {
                // L-16 FIX: 统一使用 try/catch 模式，避免单个操作合规检查失败导致整批回滚
                bool opBlocked = false;
                string memory blockReason = "";
                IAssetCompliance.Decision opDecision = IAssetCompliance.Decision.ALLOW;
                
                try complianceEngine.validateOperation(owner, ops[i], address(this)) returns (IAssetCompliance.Decision decision, string memory reason) {
                    if (decision == IAssetCompliance.Decision.BLOCK) {
                        opBlocked = true;
                        blockReason = reason;
                        opDecision = decision;
                    }
                } catch Error(string memory reason) {
                    opBlocked = true;
                    blockReason = reason;
                    opDecision = IAssetCompliance.Decision.BLOCK;
                } catch {
                    opBlocked = true;
                    blockReason = "compliance check failed";
                    opDecision = IAssetCompliance.Decision.BLOCK;
                }

                if (opBlocked) {
                    uint256 gasUsed = gasleft(); // we can track gas at start of loop if needed, but for simplicity emit 0 or approximate
                    results[i] = OperationResult({
                        success: false,
                        returnData: "",
                        decision: opDecision,
                        reason: blockReason
                    });
                    blockedCount++;
                    emit BatchOperationFailed(i, opDecision, blockReason, 0);
                    continue;
                }
            }

            (bool success, bytes memory returnData) = _executeOperationRaw(ops[i]);

            results[i] = OperationResult({
                success: success,
                returnData: returnData,
                decision: success ? IAssetCompliance.Decision.ALLOW : IAssetCompliance.Decision.BLOCK,
                reason: success ? "" : "execution failed"
            });

            if (success) {
                successCount++;
                // 仅成功操作计入日限额 - C-3 fix
                _recordSpending(ops[i].value, ops[i].token, ops[i].tokenAmount);
            } else {
                blockedCount++;
                emit BatchOperationFailed(i, IAssetCompliance.Decision.BLOCK, "execution failed", 0);
            }

            if (complianceEnabled) {
                _postComplianceCheck(owner, ops[i], success);
            }

            uint256 nonce = operationNonce++;
            emit OperationExecuted(
                keccak256(abi.encode(ops[i], nonce, block.chainid, address(this))),
                ops[i].opType,
                ops[i].target,
                ops[i].value,
                success
            );
        }

        emit BatchExecuted(ops.length, successCount, blockedCount);

        return results;
    }

    // ============ Internal Execution ============

    /**
     * @dev 内部执行操作 (用于 execute 入口)
     */
    function _executeOperation(
        IWalletCompliance.Operation memory op
    ) internal returns (bytes memory) {
        _enforcePolicy(op);

        // M-07 FIX: Check balance BEFORE recording spending (check-effect-interact)
        if (op.token != address(0) && op.tokenAmount > 0) {
            _syncAvailableBalance(op.token);
            if (availableBalances[op.token] < op.tokenAmount) {
                revert InsufficientAvailableBalance();
            }
            availableBalances[op.token] -= op.tokenAmount;
        }

        _recordSpending(op.value, op.token, op.tokenAmount);

        (bool success, bytes memory returnData) = op.target.call{value: op.value}(op.data);
        if (!success) {
            _refundSpending(op.value, op.token, op.tokenAmount);
            if (op.token != address(0) && op.tokenAmount > 0) {
                availableBalances[op.token] += op.tokenAmount;
            }
            revert ContractCallFailed();
        }

        uint256 nonce = operationNonce++;
        emit OperationExecuted(
            keccak256(abi.encode(op, nonce, block.chainid, address(this))),
            op.opType,
            op.target,
            op.value,
            success
        );

        return returnData;
    }

    /**
     * @dev 原始执行（用于批量内部，不包含合规检查）
     */
    function _executeOperationRaw(
        IWalletCompliance.Operation memory op
    ) internal returns (bool success, bytes memory returnData) {
        if (op.value > 0 && address(this).balance < op.value) {
            return (false, "");
        }

        if (op.token != address(0) && op.tokenAmount > 0) {
            _syncAvailableBalance(op.token);
            if (availableBalances[op.token] < op.tokenAmount) {
                return (false, "");
            }
            availableBalances[op.token] -= op.tokenAmount;
        }

        (success, returnData) = op.target.call{value: op.value}(op.data);

        if (!success && op.token != address(0) && op.tokenAmount > 0) {
            availableBalances[op.token] += op.tokenAmount;
        }
    }

    // ============ Compliance Helpers ============

    function _preComplianceCheck(address user, IWalletCompliance.Operation memory op) internal view {
        if (address(complianceEngine) == address(0)) return;

        try complianceEngine.preExecutionHook(user, op) {
            // pass
        } catch Error(string memory reason) {
            revert(string(abi.encodePacked("compliance blocked: ", reason)));
        } catch {
            revert("compliance check failed");
        }
    }

    function _postComplianceCheck(address user, IWalletCompliance.Operation memory op, bool success) internal {
        if (address(complianceEngine) == address(0)) return;

        try complianceEngine.postExecutionHook(user, op, success) {
            // pass
        } catch {
            // post hook 失败不影响执行结果
        }
    }

    function _enforcePolicy(IWalletCompliance.Operation memory op) internal view {
        // 检查最大交易额
        if (op.value > policy.maxTxValue) revert DailyEthLimitExceeded();

        if (op.token != address(0) && op.tokenAmount > policy.maxTokenTxAmount) {
            revert DailyTokenLimitExceeded();
        }

        // 检查日限额
        uint256 dayKey = block.timestamp / 1 days;
        if (op.value > 0 && dailyEthSpent[dayKey] + op.value > policy.dailyEthLimit) {
            revert DailyEthLimitExceeded();
        }

        if (op.token != address(0) && op.tokenAmount > 0) {
            if (dailyTokenSpent[op.token][dayKey] + op.tokenAmount > policy.dailyTokenLimit) {
                revert DailyTokenLimitExceeded();
            }
        }

        // 检查合约调用限制
        if (policy.blockContractCalls && op.opType == IWalletCompliance.OperationType.CONTRACT_CALL) {
            if (!whitelistedTargets[op.target]) {
                revert("Contract calls blocked");
            }
        }

        // 白名单要求
        if (policy.requireWhitelist && !whitelistedTargets[op.target]) {
            revert("Target not whitelisted");
        }
    }

    function _recordSpending(uint256 ethAmount, address token, uint256 tokenAmount) internal {
        uint256 dayKey = block.timestamp / 1 days;
        if (ethAmount > 0) {
            dailyEthSpent[dayKey] += ethAmount;
        }
        if (token != address(0) && tokenAmount > 0) {
            dailyTokenSpent[token][dayKey] += tokenAmount;
        }
    }

    function _refundSpending(uint256 ethAmount, address token, uint256 tokenAmount) internal {
        uint256 dayKey = block.timestamp / 1 days;
        if (ethAmount > 0 && dailyEthSpent[dayKey] >= ethAmount) {
            dailyEthSpent[dayKey] -= ethAmount;
        }
        if (token != address(0) && tokenAmount > 0 && dailyTokenSpent[token][dayKey] >= tokenAmount) {
            dailyTokenSpent[token][dayKey] -= tokenAmount;
        }
    }

    function _syncAvailableBalance(address token) internal {
        if (token == address(0)) {
            // ETH: balance - frozen
            uint256 frozen = frozenBalances[address(0)];
            if (address(this).balance >= frozen) {
                availableBalances[address(0)] = address(this).balance - frozen;
            } else {
                availableBalances[address(0)] = 0;
            }
        } else {
            uint256 bal;
            (bool ok, bytes memory data) = token.staticcall(
                abi.encodeWithSignature("balanceOf(address)", address(this))
            );
            if (ok && data.length >= 32) {
                bal = abi.decode(data, (uint256));
            }
            uint256 frozen = frozenBalances[token];
            if (bal >= frozen) {
                availableBalances[token] = bal - frozen;
            } else {
                availableBalances[token] = 0;
            }
        }
    }

    // ============ Admin Functions ============

    function transferOwnership(address newOwner) external onlyOwner {
        if (newOwner == address(0)) revert InvalidAddress();
        pendingOwner = newOwner;
        emit OwnerChangeProposed(owner, newOwner);
    }

    function acceptOwnership() external {
        if (msg.sender != pendingOwner) revert("Not pending owner");
        owner = pendingOwner;
        delete pendingOwner;
        emit OwnerChanged(owner);
    }

    /**
     * @notice 合规开关：开启即时生效，关闭必须经 ENGINE_CHANGE_TIMELOCK
     * @dev [AUDIT 2026-12-07 03-P2-5] 原实现是无延迟的布尔 setter，owner 可以单笔交易
     *      关掉整个合规层，而同一合约对「替换合规引擎」却强制 2 天时间锁 —— 时间锁形同
     *      虚设，且关闭动作没有任何事件留痕。
     *      改为非对称：开启走 fail-closed 方向，延迟只会让钱包在不合规状态下多跑 2 天，
     *      因此保持即时；关闭走 fail-open 方向，必须与引擎替换同等的时间锁。
     */
    function setComplianceEnabled(bool _enabled) external onlyOwner {
        if (!_enabled) revert ComplianceDisableRequiresTimelock();
        if (complianceEnabled) return;
        complianceEnabled = true;
        emit ComplianceToggled(true, msg.sender);
    }

    /// @notice [AUDIT 2026-12-07 03-P2-5] 提议关闭合规（需等待 ENGINE_CHANGE_TIMELOCK）
    function proposeComplianceDisable() external onlyOwner {
        if (!complianceEnabled) revert ComplianceAlreadyDisabled();
        if (pendingComplianceDisableTime != 0) {
            revert ComplianceDisableAlreadyProposed();
        }
        pendingComplianceDisableTime = block.timestamp + ENGINE_CHANGE_TIMELOCK;
        emit ComplianceDisableProposed(pendingComplianceDisableTime);
    }

    /// @notice [AUDIT 2026-12-07 03-P2-5] 时间锁到期后执行关闭
    function executeComplianceDisable() external onlyOwner {
        if (pendingComplianceDisableTime == 0) revert NoPendingChange();
        if (block.timestamp < pendingComplianceDisableTime) revert TimelockNotExpired();
        complianceEnabled = false;
        delete pendingComplianceDisableTime;
        emit ComplianceToggled(false, msg.sender);
    }

    /// @notice [AUDIT 2026-12-07 03-P2-5] 取消尚未执行的关闭提案
    function cancelComplianceDisable() external onlyOwner {
        if (pendingComplianceDisableTime == 0) revert NoPendingChange();
        delete pendingComplianceDisableTime;
        emit ComplianceDisableCancelled(msg.sender);
    }

    function setAutoQuarantineEnabled(bool _enabled) external onlyOwner {
        autoQuarantineEnabled = _enabled;
    }

    function setQuarantineThreshold(uint256 _threshold) external onlyOwner {
        quarantineThreshold = _threshold;
    }

    function setQuarantineVault(address _vault) external onlyOwner {
        if (_vault == address(0)) revert InvalidAddress();
        if (_vault.code.length == 0) revert InvalidAddress();
        quarantineVault = QuarantineVault(payable(_vault));
        emit QuarantineVaultSet(_vault);
    }

    function whitelistTarget(address target) external onlyOwner {
        if (target == address(0)) revert InvalidAddress();
        whitelistedTargets[target] = true;
        emit TargetWhitelisted(target);
    }

    function removeFromWhitelist(address target) external onlyOwner {
        whitelistedTargets[target] = false;
        emit TargetRemovedFromWhitelist(target);
    }

    function emergencyPause() external onlyOperator {
        emergencyPaused = true;
        emit EmergencyPaused(msg.sender);
    }

    function emergencyUnpause() external onlyOwner {
        emergencyPaused = false;
        emit EmergencyUnpaused(msg.sender);
    }

    function proposeEngineChange(address newEngine) external onlyOwner {
        if (newEngine == address(0)) revert InvalidAddress();
        // [AUDIT 2026-12-07 03-P2-4] 构造器对三个依赖都校验 code.length（见构造器），
        // setQuarantineVault 也一样，唯独引擎替换路径没有。对无代码地址的调用
        // 会「成功」并返回空数据，于是 _preComplianceCheck 恒通过 —— 钱包所有者
        // 单独即可把合规闸门 fail-open。在提案时先拦下，让失败尽早暴露。
        if (newEngine.code.length == 0) revert InvalidAddress();
        pendingComplianceEngine = newEngine;
        pendingEngineChangeTime = block.timestamp + ENGINE_CHANGE_TIMELOCK;
        emit EngineChangeProposed(newEngine, pendingEngineChangeTime);
    }

    function executeEngineChange() external onlyOwner {
        if (pendingComplianceEngine == address(0)) revert NoPendingChange();
        if (block.timestamp < pendingEngineChangeTime) revert TimelockNotExpired();
        // [AUDIT 2026-12-07 03-P2-4] 执行时再校验一次：提案与执行之间隔着
        // ENGINE_CHANGE_TIMELOCK，期间地址代码可能已被销毁（selfdestruct / CREATE2 变更）。
        if (pendingComplianceEngine.code.length == 0) revert InvalidAddress();
        complianceEngine = IWalletCompliance(pendingComplianceEngine);
        emit ComplianceEngineSet(pendingComplianceEngine);
        delete pendingComplianceEngine;
        delete pendingEngineChangeTime;
    }

    function setPolicy(IWalletCompliance.WalletPolicy calldata _policy) external onlyOwner {
        policy = _policy;
    }

    function setOperator(address _operator) external onlyOwner {
        if (_operator == address(0)) revert InvalidAddress();
        operator = _operator;
    }

    // ============ Quarantine Operations ============

    /**
     * @notice 手动隔离资产到隔离仓
     * @dev [C-28] 修复: ERC20 通过隔离仓 API 创建正式隔离记录，ETH 保持直接转账
     */
    function quarantineAssets(
        address token,
        uint256 amount,
        string calldata reason
    ) external onlyOperator nonReentrant returns (bytes32 recordId) {
        if (amount == 0) revert InvalidAddress();
        address qv = address(quarantineVault);
        if (qv == address(0)) revert QuarantineVaultNotSet();

        if (token == address(0)) {
            // ETH: 隔离仓无 ETH 隔离接口，保持直接转账
            recordId = keccak256(abi.encodePacked(
                block.timestamp,
                block.number,
                msg.sender,
                token,
                amount,
                operationNonce++
            ));
            // [P1-10 FIX] 同 receive(): ETH 转出钱包后不再计入 frozenBalances。
            //   同时避免 frozen > balance 时 balance - frozen 下溢成 Panic(0x11)。
            uint256 frozen = frozenBalances[address(0)];
            uint256 bal = address(this).balance;
            uint256 avail = bal > frozen ? bal - frozen : 0;
            if (avail < amount) revert InsufficientAvailableBalance();
            quarantinedEthAmount += amount;
            (bool ok, ) = qv.call{value: amount}("");
            if (!ok) {
                quarantinedEthAmount -= amount;
                revert EthTransferFailed();
            }
            // [AUDIT 2026-12-07 03-P2-1] 同 receive()：建立钱包侧 ETH 隔离记录用于对账。
            quarantineRecordIds[address(0)].push(recordId);
            quarantineRecords[recordId] = QuarantineRecord({
                recordId: recordId,
                token: address(0),
                amount: amount,
                timestamp: block.timestamp
            });
        } else {
            // ERC20: 通过隔离仓 API 创建正式隔离记录
            // [AUDIT 2026-12-07 03-P2-3] availableBalances[token] 只由 _syncAvailableBalance
            // 写入，而它仅在 transferETH / transferToken / _executeOperation /
            // _executeOperationRaw 中被调用。收款后从未转出的钱包该值为 0，
            // 于是合法金额也会被判 InsufficientAvailableBalance —— 运营方的手动
            // ERC20 隔离路径在常见场景下完全不可用。ETH 分支用的是实时余额，
            // 两个分支语义不一致。读取前先同步，与 transferToken 保持一致。
            _syncAvailableBalance(token);
            uint256 avail = availableBalances[token];
            if (avail < amount) revert InsufficientAvailableBalance();
            
            // 先 approve 隔离仓
            IERC20(token).forceApprove(qv, amount);
            
            // 调用隔离仓 API 创建记录并实际转账
            recordId = quarantineVault.quarantineFunds(address(this), token, amount, reason);
            
            // [AUDIT 2026-12-07 03-P2-2] 隔离仓对 fee-on-transfer 代币按「实收额」记账
            //   （[H-48]），钱包侧却按「请求额」记 frozenBalances / availableBalances /
            //   quarantineRecords。两者不一致时，releaseQuarantinedAssets 要求
            //   record.amount == amount 才能释放，而隔离仓只退回实收额，差额永久漂移；
            //   若记录被隔离仓自身的 RELEASE_ROLE 路径释放，钱包侧 frozenBalances 永不
            //   递减，_syncAvailableBalance 会永久少报余额。改为读回实收额全链路使用。
            uint256 actual = quarantineVault.getRecord(recordId).amount;

            frozenBalances[token] += actual;
            availableBalances[token] -= actual;
            quarantineRecordIds[token].push(recordId);
            // 记录隔离详情用于后续验证
            quarantineRecords[recordId] = QuarantineRecord({
                recordId: recordId,
                token: token,
                amount: actual,
                timestamp: block.timestamp
            });
        }

        emit BalanceFrozen(token, amount, reason);
        emit AutoQuarantineTriggered(token, amount, recordId, reason);
    }

    /**
     * @notice 释放被隔离的资产
     * @dev [C-28] 修复: 通过 recordId 调用隔离仓 releaseFunds 实际释放资产
     */
    function releaseQuarantinedAssets(
        address token,
        uint256 amount,
        bytes32 recordId
    ) external onlyOperator nonReentrant {
        if (amount == 0) revert InvalidAddress();
        // [AUDIT 2026-12-07 03-P2-1] ETH 隔离记录没有释放通道：隔离仓没有 ETH 隔离接口，
        //   钱包无法从隔离仓取回 ETH（proposeWithdrawETH / executeWithdrawETH 需要
        //   EMERGENCY_ROLE，钱包合约拿不到该角色）。此前调用会落到 frozenBalances 校验
        //   并以 InsufficientAvailableBalance 失败，对运营方是误导性的错误。
        if (token == address(0)) revert EthQuarantineNotReleasable();

        // 验证 recordId 与 token/amount 匹配
        QuarantineRecord storage record = quarantineRecords[recordId];
        if (record.recordId == bytes32(0)) revert("Record not found");
        if (record.token != token) revert("Token mismatch");
        if (record.amount != amount) revert("Amount mismatch");

        if (frozenBalances[token] < amount) revert InsufficientAvailableBalance();

        // 调用隔离仓实际释放资金
        quarantineVault.releaseFunds(recordId);

        frozenBalances[token] -= amount;
        availableBalances[token] += amount;

        // 清理记录
        delete quarantineRecords[recordId];
        // P2 fix: 从 quarantineRecordIds 数组中移除，防止 gas 膨胀
        _removeQuarantineRecordId(token, recordId);

        emit BalanceReleased(token, amount);
    }

    /**
     * @dev P2 fix: 从 quarantineRecordIds 数组中移除指定 recordId，防止 gas 膨胀
     */
    function _removeQuarantineRecordId(address token, bytes32 recordId) internal {
        bytes32[] storage records = quarantineRecordIds[token];
        uint256 length = records.length;
        for (uint256 i = 0; i < length; i++) {
            if (records[i] == recordId) {
                records[i] = records[length - 1];
                records.pop();
                break;
            }
        }
    }

    // ============ View Functions ============

    function getAvailableBalance(address token) external view returns (uint256) {
        return availableBalances[token];
    }

    function getFrozenBalance(address token) external view returns (uint256) {
        return frozenBalances[token];
    }

    function getDailyEthSpent() external view returns (uint256) {
        return dailyEthSpent[block.timestamp / 1 days];
    }

    function getDailyTokenSpent(address token) external view returns (uint256) {
        return dailyTokenSpent[token][block.timestamp / 1 days];
    }

    /**
     * @notice M-07b FIX: Reset stale daily spending data for a given dayKey
     * @param dayKey The day key to reset (block.timestamp / 1 days)
     */
    function resetDailyEthSpent(uint256 dayKey) external onlyOwner {
        dailyEthSpent[dayKey] = 0;
    }

    /**
     * @notice M-07b FIX: Reset stale daily token spending data for a given dayKey
     * @param token The token address
     * @param dayKey The day key to reset (block.timestamp / 1 days)
     */
    function resetDailyTokenSpent(address token, uint256 dayKey) external onlyOwner {
        dailyTokenSpent[token][dayKey] = 0;
    }

    /**
     * @dev [H-29] 修复: fallback 支持 DeFi 协议回调（如 Uniswap、Aave 等）
     * 使用普通 call 将调用转发给目标合约，避免 delegatecall 导致的存储覆盖风险
     * 
     * ⚠️ 原实现使用 delegatecall，被攻击的协议可完全控制钱包 storage
     * 修复后使用 call，保持安全性同时支持协议回调
     */
    fallback() external payable nonReentrant {
        // H-03 FIX: Restrict fallback to whitelisted targets only. Owner removed to prevent
        // arbitrary calldata forwarding abuse if owner is a compromised or malicious contract.
        // Owner must whitelist their own contracts if they need callback support.
        if (!whitelistedTargets[msg.sender]) {
            revert("Fallback calls restricted to whitelisted targets");
        }
        
        address target = msg.sender;
        
        // M-07 FIX: Limit forwarded gas to 500k to prevent gas-griefing attacks
        uint256 _gasLimit = gasleft() > 500000 ? 500000 : gasleft();
        
        // 使用普通 call 而非 delegatecall，防止被攻击协议覆盖 storage
        (bool success, bytes memory returnData) = target.call{value: msg.value, gas: _gasLimit}(msg.data);
        if (!success) {
            assembly {
                revert(add(returnData, 0x20), mload(returnData))
            }
        }
        
        // 返回目标合约的返回值
        assembly {
            return(add(returnData, 0x20), mload(returnData))
        }
    }
}