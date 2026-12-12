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
            // [AUDIT 2026-12-07 02-P2-5] 构造器授予 4 个角色（DEFAULT_ADMIN / ADMIN /
            // OPERATOR / ORACLE），原实现只同步其中 2 个，后果是双向的：
            //   - 前任保留 OPERATOR_ROLE 与 ORACLE_ROLE，可继续 processPendingQueue
            //     （向注册表写风险档案）、requestRiskUpdate（消耗 Chainlink 订阅）、
            //     processDeferredRequests —— 权限在所有权转移后仍然存活；
            //   - 新任只拿到 2 个角色，反而无法执行上述操作。
            // 现按构造器的完整角色集合对称授予与撤销。
            if (!hasRole(OPERATOR_ROLE, currentOwner)) {
                _grantRole(OPERATOR_ROLE, currentOwner);
            }
            if (!hasRole(ORACLE_ROLE, currentOwner)) {
                _grantRole(ORACLE_ROLE, currentOwner);
            }
            if (previousOwner != address(0)) {
                if (hasRole(DEFAULT_ADMIN_ROLE, previousOwner)) {
                    _revokeRole(DEFAULT_ADMIN_ROLE, previousOwner);
                }
                if (hasRole(ADMIN_ROLE, previousOwner)) {
                    _revokeRole(ADMIN_ROLE, previousOwner);
                }
                if (hasRole(OPERATOR_ROLE, previousOwner)) {
                    _revokeRole(OPERATOR_ROLE, previousOwner);
                }
                if (hasRole(ORACLE_ROLE, previousOwner)) {
                    _revokeRole(ORACLE_ROLE, previousOwner);
                }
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

    // [AUDIT FIX 2026-12-08 P0] _getFunctionsSource 已并入
    // RiskOracleResponse._resolveSource（优先级与返回值完全一致：
    // 显式传入 > functionsSources 配置 > 内置默认源）。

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
     * @notice 请求风险更新（不携带 DON 参数，兼容旧调用）
     */
    function requestRiskUpdate(
        RequestType reqType,
        string calldata source,
        uint64 subscription,
        uint32 gasLimitForRequest,
        bytes calldata encryptedSecretsRef
    ) external onlyRole(OPERATOR_ROLE) checkCallerRateLimit returns (bytes32 requestId) {
        return _requestRiskUpdate(
            reqType,
            address(0),
            new string[](0),
            source,
            subscription,
            gasLimitForRequest,
            encryptedSecretsRef
        );
    }

    /**
     * @notice [P1-5/P1-6 FIX] 携带 DON 请求参数与目标地址的风险更新请求
     * @dev 原实现从不给 req.args 赋值，DON 收到的 args 恒为空数组，
     *      默认源里的 args[0] 是 undefined -> makeHttpRequest 必然失败 -> 源返回 'error'。
     *      同时 Chainlink 回调只携带 requestId，必须在请求时登记目标地址，
     *      否则解码出的风险分无处可写。
     */
    function requestRiskUpdateWithArgs(
        RequestType reqType,
        address target,
        string[] calldata args,
        string calldata source,
        uint64 subscription,
        uint32 gasLimitForRequest,
        bytes calldata encryptedSecretsRef
    ) external onlyRole(OPERATOR_ROLE) checkCallerRateLimit returns (bytes32 requestId) {
        return _requestRiskUpdate(
            reqType,
            target,
            args,
            source,
            subscription,
            gasLimitForRequest,
            encryptedSecretsRef
        );
    }

    function _requestRiskUpdate(
        RequestType reqType,
        address target,
        string[] memory args,
        string memory source,
        uint64 subscription,
        uint32 gasLimitForRequest,
        bytes memory encryptedSecretsRef
    ) internal returns (bytes32 requestId) {
        // [AUDIT FIX 2026-12-08 P0] 请求构造与 Chainlink CBOR 编码已移入已链接的
        // 外部库 RiskOracleResponse.buildRequest：CBOR 编码器此前被内联进 RiskOracle
        // 的运行时字节码，是 EIP-170 超限的主要来源之一。语义不变 —— 源码解析优先级
        // （显式传入 > functionsSources > 默认源）、空源码 revert InvalidRequestType、
        // args 缺省回退到首个活跃数据源端点、encryptedSecretsRef 按 Remote secrets 附加。
        // [AUDIT 2026-12-07 02-P2-4] 原实现把调用方传入的 source 直接交给
        // _resolveSource（优先级：显式传入 > functionsSources > 默认源），
        // 因此任何 OPERATOR_ROLE 持有者都能注入任意 JavaScript 由 DON 执行
        // —— 含任意外发 HTTP 与伪造结果，再由本合约写入风险注册表。
        // 现限制显式源码覆写仅 ADMIN_ROLE 可用；操作员传空串即走管理员配置。
        if (bytes(source).length > 0 && !hasRole(ADMIN_ROLE, msg.sender)) {
            revert InlineSourceOverrideRequiresAdmin();
        }

        bytes memory encodedRequest = RiskOracleResponse.buildRequest(
            functionsSources,
            dataSources,
            activeSourceIds,
            reqType,
            args,
            source,
            encryptedSecretsRef
        );

        // [AUDIT 2026-12-07 02-P2-4] 原实现转发调用方传入的 subscription /
        // gasLimitForRequest，使 setSubscriptionId / setGasLimit 沦为死配置，
        // 治理批准的订阅可被操作员改道到另一个订阅 / DON。
        // 现一律取管理员配置；两个形参保留仅为 ABI 兼容，不再生效。
        bytes32 assignedReqId = _sendRequest(
            encodedRequest,
            subscriptionId,
            gasLimit,
            donId
        );

        RiskOracleResponse.recordRequest(
            requestInfo,
            _requestLedger(),
            assignedReqId,
            reqType,
            msg.sender
        );

        // [P1-5 FIX] 登记请求对应的目标地址：回调时据此把评分写回正确的档案。
        if (target != address(0)) {
            requestTargets[assignedReqId] = target;
        }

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
            _processRiskResponse(requestId, info.requestType, response);
            emit RiskUpdateFulfilled(requestId, true, block.timestamp);
        } else if (action == RiskOracleResponse.Fulfillment.DEFER) {
            emit FulfillmentDeferred(requestId);
        } else {
            emit RiskUpdateFulfilled(requestId, false, block.timestamp);
        }
    }

    /**
     * @notice 处理 Chainlink 响应数据
     * @dev [AUDIT FIX 2026-12-08 P0] 逻辑体已移入已链接的外部库 RiskOracleResponse
     *      （applyResponse），把 RiskOracle 运行时字节码压回 EIP-170 上限（24576）以内。
     *      语义逐条保持不变：kind==2 走制裁批量入队；kind==1/3 按 requestId 找回
     *      目标地址后入队并追加履约历史；队列满时发 QueueDropped 而不 revert。
     */
    function _processRiskResponse(
        bytes32 reqId,
        RequestType reqType,
        bytes memory response
    ) internal {
        RiskOracleResponse.applyResponse(
            pendingRiskQueue,
            _queueState(),
            requestTargets,
            fulfillmentHistory,
            reqId,
            uint8(reqType),
            response
        );
    }
    
    // [AUDIT FIX 2026-12-08 P0] 已删除 _decodeAddressesExternal：
    // 它的存在理由是 tryDecodeAddresses 的 try/catch，而“扁平编码兜底”分支已在
    // 2026-12-08 移除（见 RiskOracleResponse.decodeAddresses），此后它没有任何
    // 调用方，只白占 RiskOracle 的运行时字节码并使合约超出 EIP-170 上限。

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
                _processRiskResponse(requestId, reqType, result);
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
