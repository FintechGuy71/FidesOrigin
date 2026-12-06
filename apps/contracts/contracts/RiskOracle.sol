// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@chainlink/contracts/src/v0.8/functions/v1_0_0/FunctionsClient.sol";
import "@chainlink/contracts/src/v0.8/functions/v1_0_0/libraries/FunctionsRequest.sol";
import "@chainlink/contracts/src/v0.8/shared/access/ConfirmedOwner.sol";
import "@openzeppelin/contracts/access/AccessControl.sol";
import "@openzeppelin/contracts/utils/Pausable.sol";
import "./interfaces/IAssetCompliance.sol";
import "./RiskRegistry.sol";
import "./RiskOracleStorage.sol";
import "./RiskOracleQueue.sol";
import "./RiskOracleConsensus.sol";
import "./RiskOracleResponse.sol";

/**
 * @title RiskOracle
 * @notice Chainlink Functions 集成的风险数据预言机
 * @dev 从链下数据源获取风险数据并同步到链上
 * @dev VERSION: 1.2.1 - 安全修复版本
 * @dev Architecture: Facade over RiskOracleStorage + RiskOracleQueue + RiskOracleConsensus
 */
contract RiskOracle is FunctionsClient, ConfirmedOwner, AccessControl, Pausable, RiskOracleQueue, RiskOracleConsensus {

    using FunctionsRequest for FunctionsRequest.Request;

    // [HIGH-7 FIX] 可配置的 Chainlink Functions JavaScript 源码映射
    mapping(RequestType => string) public functionsSources;

    // [HIGH-7 FIX] Functions 源码更新事件
    event FunctionsSourceUpdated(RequestType indexed reqType, string source);

    // Linked response libraries hold no state and need no privileged configuration.

    // ============ Constructor ============

    constructor(
        address router,
        bytes32 _donId,
        uint64 _subscriptionId,
        address _riskRegistry
    ) FunctionsClient(router) ConfirmedOwner(msg.sender) {
        if (router == address(0)) revert InvalidRouter();
        if (_riskRegistry == address(0)) revert InvalidAddress();

        donId = _donId;
        subscriptionId = _subscriptionId;
        riskRegistry = RiskRegistry(_riskRegistry);

        _grantRole(DEFAULT_ADMIN_ROLE, msg.sender);
        _grantRole(ADMIN_ROLE, msg.sender);
        _grantRole(OPERATOR_ROLE, msg.sender);
        _grantRole(ORACLE_ROLE, msg.sender);

        authorizedOracles[msg.sender] = true;
        oracleList.push(msg.sender);
    }

    // ============ Ownership Sync (H-3) ============

    /**
     * @notice 独立角色同步函数（若已通过标准 acceptOwnership 完成所有权转移，
     *         可由当前 owner 调用此函数补齐角色同步）
     */
    function syncOwnerRoles(address previousOwner) external onlyOwner {
        address currentOwner = owner();
        if (currentOwner != address(0) && currentOwner != previousOwner) {
            if (!hasRole(DEFAULT_ADMIN_ROLE, currentOwner)) {
                _grantRole(DEFAULT_ADMIN_ROLE, currentOwner);
            }
            if (!hasRole(ADMIN_ROLE, currentOwner)) {
                _grantRole(ADMIN_ROLE, currentOwner);
            }
            if (previousOwner != address(0) && hasRole(DEFAULT_ADMIN_ROLE, previousOwner)) {
                _revokeRole(DEFAULT_ADMIN_ROLE, previousOwner);
            }
            if (previousOwner != address(0) && hasRole(ADMIN_ROLE, previousOwner)) {
                _revokeRole(ADMIN_ROLE, previousOwner);
            }
            emit OwnershipRolesSynced(previousOwner, currentOwner);
        }
    }

    // ============ Multi-Oracle Management (Facade) ============

    /**
     * @notice 添加授权预言机
     */
    function addAuthorizedOracle(address oracle) external onlyRole(ADMIN_ROLE) {
        _addAuthorizedOracle(oracle);
    }

    /**
     * @notice 移除授权预言机 (H-4: 自动收敛 requiredOracleConfirmations)
     */
    function removeAuthorizedOracle(address oracle) external onlyRole(ADMIN_ROLE) {
        _removeAuthorizedOracle(oracle);
    }

    /**
     * @notice 设置所需的最小确认数 (L-1: 添加事件)
     */
    function setRequiredConfirmations(uint256 confirmations) external onlyRole(ADMIN_ROLE) {
        _setRequiredConfirmations(confirmations);
    }

    /**
     * @notice 设置智能合约白名单 (H-2: MEV 保护)
     */
    function setSmartContractWhitelist(address contractAddr, bool whitelisted) external onlyRole(ADMIN_ROLE) {
        _setSmartContractWhitelist(contractAddr, whitelisted);
    }

    /**
     * @notice 设置 gasLimit (L-1: 添加事件)
     */
    function setGasLimit(uint32 _gasLimit) external onlyRole(ADMIN_ROLE) {
        uint32 old = gasLimit;
        gasLimit = _gasLimit;
        emit GasLimitUpdated(old, _gasLimit);
    }

    /**
     * @notice 设置 subscriptionId (L-1: 添加事件)
     */
    function setSubscriptionId(uint64 _subscriptionId) external onlyRole(ADMIN_ROLE) {
        uint64 old = subscriptionId;
        subscriptionId = _subscriptionId;
        emit SubscriptionIdUpdated(old, _subscriptionId);
    }

    // ============ Multi-Oracle Response Submission (Facade) ============

    /**
     * @notice 提交预言机响应（多预言机冗余）
     * @dev 修复 C-1: 防止同一预言机重复投票
     * @dev 修复 H-1: score 类型收紧为 uint8
     * @dev 修复 H-2: 真正的 MEV / 闪电贷保护
     * @dev 修复 M-2: 输入校验
     */
    function submitOracleResponse(
        address account,
        uint8 score,
        uint8 tier,
        bool isSanctioned,
        uint256 deadline
    ) external onlyAuthorizedOracle whenNotPaused nonReentrant {
        _submitOracleResponse(account, score, tier, isSanctioned, deadline);
    }

    /**
     * @notice 重置地址的确认状态
     * @dev C-2 修复: 彻底清理 responseConfirmations
     */
    function resetConfirmations(address account) external onlyRole(ADMIN_ROLE) {
        _resetConfirmations(account);
    }

    // ============ [L-13 FIX] 质押罚没（治理） ============

    /**
     * @notice [L-13 FIX] 设置罚没金库
     * @dev 原质押机制无罚没路径：unstake 无条件退还，质押只能防闪电贷租借、
     *      无法惩罚提交恶意数据的预言机。设置金库后治理可罚没作恶节点质押。
     */
    function setSlashTreasury(address treasury) external onlyRole(ADMIN_ROLE) {
        if (treasury == address(0)) revert InvalidAddress();
        emit SlashTreasuryUpdated(slashTreasury, treasury);
        slashTreasury = treasury;
    }

    /**
     * @notice [L-13 FIX] 罚没预言机质押（转入治理金库，而非销毁）
     * @param oracle 被罚没的预言机
     * @param amount 罚没金额（以当前质押余额为上限）
     * @param reason 罚没原因（事件留痕，供链下仲裁对账）
     */
    function slashOracleStake(address oracle, uint256 amount, string calldata reason)
        external onlyRole(ADMIN_ROLE)
    {
        _slashOracleStake(oracle, amount, reason);
    }

    // ============ Pause / Unpause ============

    function pause() external onlyRole(ADMIN_ROLE) {
        _pause();
    }

    function unpause() external onlyRole(ADMIN_ROLE) {
        _unpause();
    }

    // ============ Queue Management (Facade) ============

    /**
     * @notice 批量处理队列中的待更新项
     */
    function processPendingQueue() external onlyRole(OPERATOR_ROLE) nonReentrant {
        _processPendingQueue();
    }

    // ============ Chainlink Functions ============

    /**
     * @notice 获取 Functions 源码（内部辅助）
     * @dev HIGH-7 FIX: 源码不再硬编码，改为从可配置的存储变量读取。
     *      管理员可通过 setFunctionsSource 动态更新，无需合约升级。
     * @dev M-4: 若返回空字符串则 revert
     */
    function _getFunctionsSource(RequestType reqType) internal view returns (string memory) {
        string memory source = functionsSources[reqType];
        if (bytes(source).length > 0) return source;
        return RiskOracleResponse.defaultSource(uint8(reqType));
    }

    /**
     * @notice [HIGH-7 FIX] 设置/更新 Chainlink Functions JavaScript 源码
     * @param reqType 请求类型
     * @param source JavaScript 源码字符串
     */
    function setFunctionsSource(RequestType reqType, string calldata source) external onlyRole(ADMIN_ROLE) {
        functionsSources[reqType] = source;
        emit FunctionsSourceUpdated(reqType, source);
    }

    /**
     * @notice 请求风险更新
     */
    function requestRiskUpdate(
        RequestType reqType,
        string calldata source,
        uint64 subscription,
        uint32 gasLimitForRequest,
        bytes calldata encryptedSecretsRef
    ) external onlyRole(OPERATOR_ROLE) checkCallerRateLimit returns (bytes32 requestId) {
        if (bytes(source).length == 0 && bytes(_getFunctionsSource(reqType)).length == 0) {
            revert InvalidRequestType();
        }

        FunctionsRequest.Request memory req;
        string memory jsSource = bytes(source).length > 0 ? source : _getFunctionsSource(reqType);
        // M-4: 最终安全检查
        if (bytes(jsSource).length == 0) revert InvalidRequestType();

        req.initializeRequestForInlineJavaScript(jsSource);

        if (encryptedSecretsRef.length > 0) {
            req.addSecretsReference(encryptedSecretsRef);
        }

        bytes32 assignedReqId = _sendRequest(
            req.encodeCBOR(),
            subscription,
            gasLimitForRequest,
            donId
        );

        RiskOracleResponse.recordRequest(
            requestInfo,
            _requestLedger(),
            assignedReqId,
            reqType,
            msg.sender
        );
        requestId = assignedReqId;

        emit RiskUpdateRequested(assignedReqId, reqType, msg.sender, source);
    }

    /**
     * @notice Chainlink Functions 回调
     * @dev M-3: 不使用 whenNotPaused，确保暂停期间回调仍可成功写入
     */
    function fulfillRequest(
        bytes32 requestId,
        bytes memory response,
        bytes memory err
    ) internal override nonReentrant {
        RiskOracleResponse.Fulfillment action = RiskOracleResponse.fulfill(
            requestInfo,
            _requestLedger(),
            requestId,
            paused(),
            response,
            err
        );
        if (action == RiskOracleResponse.Fulfillment.PROCESS) {
            RequestInfo storage info = requestInfo[requestId];
            _processRiskResponse(info.requestType, response, info.requester);
            emit RiskUpdateFulfilled(requestId, true, block.timestamp);
        } else if (action == RiskOracleResponse.Fulfillment.DEFER) {
            emit FulfillmentDeferred(requestId);
        } else {
            emit RiskUpdateFulfilled(requestId, false, block.timestamp);
        }
    }

    /**
     * @notice 处理 Chainlink 响应数据
     * @dev P2-C: 为 SANCTIONS_SYNC 和 TRANSACTION_CHECK 添加显式处理
     * @dev 修复: SANCTIONS_SYNC 使用 tryDecodeAddresses 防止 abi.decode 失败导致 revert
     */
    function _processRiskResponse(
        RequestType reqType,
        bytes memory response,
        address /*requester*/
    ) internal {
        RiskOracleResponse.Result memory decoded = RiskOracleResponse.process(uint8(reqType), response);
        if (decoded.kind == 2) {
            for (uint256 i = 0; i < decoded.accounts.length; i++) {
                if (queueCount < maxQueueSize) {
                    _enqueueRiskUpdate(PendingRiskUpdate({
                        account: decoded.accounts[i],
                        score: 100,
                        tier: uint8(RiskRegistry.RiskTier.CRITICAL),
                        isSanctioned: true,
                        tags: new bytes32[](0),
                        queuedAt: block.timestamp
                    }));
                } else {
                    emit QueueDropped(decoded.accounts[i], block.timestamp);
                }
            }
            return;
        }
        if ((decoded.kind == 1 || decoded.kind == 3) && fulfillmentHistory.length < MAX_FULFILLMENT_HISTORY) {
            fulfillmentHistory.push(FulfillmentRecord({
                requestId: bytes32(0),
                targetAddress: address(0),
                riskScore: decoded.score,
                tier: 0,
                isSanctioned: decoded.sanctioned,
                fulfilledAt: block.timestamp
            }));
        }
    }
    
    /**
     * @dev 外部调用辅助函数，供 tryDecodeAddresses 的 try/catch 使用
     * L-17 NOTE: This must remain external because Solidity try/catch only works on external calls.
     * The function is pure and has no side effects; it is not intended for direct external use.
     */
    function _decodeAddressesExternal(bytes calldata data) external pure returns (address[] memory) {
        return abi.decode(data, (address[]));
    }

    /**
     * @notice H-5 FIX: 处理延迟的 Chainlink 回调请求
     * @param requestIds 要处理的请求 ID 数组
     */
    function processDeferredRequests(bytes32[] calldata requestIds) external onlyRole(OPERATOR_ROLE) {
        for (uint256 i = 0; i < requestIds.length; i++) {
            bytes32 requestId = requestIds[i];
            (
                bool consumed,
                RequestType reqType,
                address requester,
                bytes memory result,
                bytes memory error
            ) = RiskOracleResponse.consumeDeferred(requestInfo, _requestLedger(), requestId);
            if (!consumed) continue;
            if (error.length == 0 && result.length > 0) {
                _processRiskResponse(reqType, result, requester);
                emit RiskUpdateFulfilled(requestId, true, block.timestamp);
            } else {
                emit RiskUpdateFulfilled(requestId, false, block.timestamp);
            }
            emit DeferredRequestProcessed(requestId);
        }
    }

    // ============ Data Source Management (M-1) ============

    /**
     * @notice 添加数据源
     */
    function addDataSource(
        bytes32 sourceId,
        string calldata name,
        string calldata apiEndpoint,
        uint256 weight
    ) external onlyRole(ADMIN_ROLE) {
        RiskOracleResponse.addDataSource(dataSources, activeSourceIds, sourceId, name, apiEndpoint, weight);
    }

    /**
     * @notice 更新数据源状态
     */
    function updateDataSource(bytes32 sourceId, bool isActive) external onlyRole(ADMIN_ROLE) {
        RiskOracleResponse.updateDataSource(dataSources, activeSourceIds, sourceId, isActive);
    }

}
