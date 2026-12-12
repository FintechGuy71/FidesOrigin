// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "./RiskOracleStorage.sol";
import "@chainlink/contracts/src/v0.8/functions/v1_0_0/libraries/FunctionsRequest.sol";

/** @notice Isolated request ledger and response decoder; no registry write privilege. */
library RiskOracleResponse {
    using FunctionsRequest for FunctionsRequest.Request;

    uint256 public constant MAX_ALL_REQUEST_IDS = 10_000;
    uint256 public constant MAX_DATA_SOURCES = 50;
    // [AUDIT FIX 2026-12-08 P0] 与 RiskOracleStorage.MAX_FULFILLMENT_HISTORY 同值。
    // internal 而非 public：不给库增加新的外部 selector。
    uint256 internal constant MAX_FULFILLMENT_HISTORY = 10_000;

    enum Fulfillment { PROCESS, DEFER, FAIL }

    function recordRequest(
        mapping(bytes32 => RiskOracleStorage.RequestInfo) storage infos,
        RiskOracleStorage.RequestLedger storage ledger,
        bytes32 id,
        RiskOracleStorage.RequestType reqType,
        address requester
    ) external {
        if (ledger.ids.length < MAX_ALL_REQUEST_IDS) {
            ledger.ids.push(id);
        } else {
            ledger.ids[ledger.head % MAX_ALL_REQUEST_IDS] = id;
            ledger.head++;
        }
        infos[id] = RiskOracleStorage.RequestInfo(id, reqType, requester, block.timestamp, false, false, false, "", "");
        ledger.last = id;
        ledger.count++;
    }

    event QueuedRiskUpdate(address indexed account, uint256 score);
    // 与 RiskOracleStorage.QueueDropped 同签名：库经 DELEGATECALL 执行，
    // 事件仍由 RiskOracle 发出，链下索引看到的 topic0 与原来一致。
    event QueueDropped(address indexed account, uint256 timestamp);
    event RiskProfileUpdated(bytes32 indexed requestId, address indexed account, uint256 score, uint8 tier, bool isSanctioned);
    event BatchQueueItemSkipped(uint256 indexed index, address account, string reason);
    /// @dev [AUDIT 2026-12-12 findings/02 P2-3] 队列项在写库失败时仍被消费
    ///      （processQueue 里 state.head++ / state.count-- 无条件执行），该条制裁更新
    ///      只留下一条不含载荷的 BatchQueueItemSkipped，运营方拿不到 score / tier /
    ///      tags / isSanctioned，无法重放 → 更新静默丢失。
    ///      本事件补齐完整载荷，使失败项可从事件日志重放；不改变队列语义
    ///      （不引入死信队列、不产生队头阻塞），因此对既有索引器与调用方零影响。
    event BatchQueueItemLost(
        uint256 indexed index,
        address indexed account,
        uint256 score,
        uint8 tier,
        bool isSanctioned,
        bytes32[] tags,
        uint256 queuedAt,
        string reason
    );
    event BatchUpdateExecuted(uint256 count, uint256 gasUsed);

    function enqueue(
        RiskOracleStorage.PendingRiskUpdate[] storage pending,
        RiskOracleStorage.QueueState storage state,
        RiskOracleStorage.PendingRiskUpdate memory update
    ) external {
        _enqueue(pending, state, update);
    }

    /**
     * @notice [AUDIT FIX 2026-12-08 P0] 入队逻辑的内部实现。
     * @dev 必须 internal：库函数之间若用 this.xxx() 互调会退化成真正的 CALL，
     *      存储写入会落到库自己的存储上而不是 RiskOracle 的存储。
     */
    function _enqueue(
        RiskOracleStorage.PendingRiskUpdate[] storage pending,
        RiskOracleStorage.QueueState storage state,
        RiskOracleStorage.PendingRiskUpdate memory update
    ) internal {
        if (state.count >= state.maxSize) revert RiskOracleStorage.QueueFull();
        uint256 index = (state.head + state.count) % state.maxSize;
        if (index >= pending.length) pending.push(update);
        else pending[index] = update;
        state.count++;
        emit QueuedRiskUpdate(update.account, update.score);
    }

    function processQueue(
        RiskOracleStorage.PendingRiskUpdate[] storage pending,
        RiskOracleStorage.QueueState storage state,
        RiskRegistry registry
    ) external returns (uint256 count, uint256 gasUsed) {
        uint256 batch = state.count < state.batchSize ? state.count : state.batchSize;
        if (batch == 0) return (0, 0);
        uint256 gasStart = gasleft();
        for (uint256 i = 0; i < batch; i++) {
            uint256 index = state.head % state.maxSize;
            RiskOracleStorage.PendingRiskUpdate storage update = pending[index];
            try registry.updateRiskProfile(
                update.account,
                uint8(update.score),
                RiskRegistry.RiskTier(update.tier),
                update.tags,
                update.isSanctioned
            ) {
                emit RiskProfileUpdated(bytes32(0), update.account, uint8(update.score), update.tier, update.isSanctioned);
                count++;
            } catch Error(string memory reason) {
                emit BatchQueueItemSkipped(i, update.account, reason);
                // [AUDIT 2026-12-12 findings/02 P2-3] 载荷随事件落盘，失败项可重放。
                emit BatchQueueItemLost(
                    i, update.account, update.score, update.tier,
                    update.isSanctioned, update.tags, update.queuedAt, reason
                );
            } catch {
                emit BatchQueueItemSkipped(i, update.account, "unknown revert");
                emit BatchQueueItemLost(
                    i, update.account, update.score, update.tier,
                    update.isSanctioned, update.tags, update.queuedAt, "unknown revert"
                );
            }
            state.head++;
            state.count--;
        }
        gasUsed = gasStart - gasleft();
        emit BatchUpdateExecuted(count, gasUsed);
    }

    event DataSourceAdded(bytes32 indexed sourceId, string name);
    event DataSourceUpdated(bytes32 indexed sourceId, bool isActive);

    function addDataSource(
        mapping(bytes32 => RiskOracleStorage.DataSource) storage sources,
        bytes32[] storage ids,
        bytes32 sourceId,
        string calldata name,
        string calldata endpoint,
        uint256 weight
    ) external {
        if (ids.length >= MAX_DATA_SOURCES) revert RiskOracleStorage.MaxDataSourcesExceeded();
        if (sources[sourceId].isActive) return;
        sources[sourceId] = RiskOracleStorage.DataSource(name, endpoint, true, weight, bytes32(0), 0);
        ids.push(sourceId);
        emit DataSourceAdded(sourceId, name);
    }

    function updateDataSource(
        mapping(bytes32 => RiskOracleStorage.DataSource) storage sources,
        bytes32[] storage ids,
        bytes32 sourceId,
        bool isActive
    ) external {
        if (!sources[sourceId].isActive && isActive) {
            sources[sourceId].isActive = true;
            bool found = false;
            for (uint256 i = 0; i < ids.length; i++) {
                if (ids[i] == sourceId) {
                    found = true;
                    break;
                }
            }
            if (!found && ids.length < MAX_DATA_SOURCES) ids.push(sourceId);
        } else if (sources[sourceId].isActive && !isActive) {
            sources[sourceId].isActive = false;
            for (uint256 i = 0; i < ids.length; i++) {
                if (ids[i] == sourceId) {
                    ids[i] = ids[ids.length - 1];
                    ids.pop();
                    break;
                }
            }
        }
        emit DataSourceUpdated(sourceId, isActive);
    }

    function fulfill(
        mapping(bytes32 => RiskOracleStorage.RequestInfo) storage infos,
        RiskOracleStorage.RequestLedger storage ledger,
        bytes32 id,
        bool isPaused,
        bytes calldata response,
        bytes calldata error
    ) external returns (Fulfillment action) {
        RiskOracleStorage.RequestInfo storage info = infos[id];
        if (info.requester == address(0)) revert RiskOracleStorage.RequestNotFound();
        if (info.fulfilled) revert RiskOracleStorage.AlreadyFulfilled();
        info.fulfilled = true;
        info.deferred = isPaused;
        info.success = !isPaused && error.length == 0 && response.length > 0;
        info.result = response;
        info.error = error;
        if (isPaused) {
            ledger.deferred++;
            return Fulfillment.DEFER;
        }
        return info.success ? Fulfillment.PROCESS : Fulfillment.FAIL;
    }

    function consumeDeferred(
        mapping(bytes32 => RiskOracleStorage.RequestInfo) storage infos,
        RiskOracleStorage.RequestLedger storage ledger,
        bytes32 id
    ) external returns (
        bool consumed,
        RiskOracleStorage.RequestType reqType,
        address requester,
        bytes memory result,
        bytes memory error
    ) {
        RiskOracleStorage.RequestInfo storage info = infos[id];
        if (!info.fulfilled) revert RiskOracleStorage.RequestNotFound();
        if (!info.deferred) return (false, info.requestType, info.requester, "", "");
        info.deferred = false;
        if (ledger.deferred > 0) ledger.deferred--;
        return (true, info.requestType, info.requester, info.result, info.error);
    }

    struct Result {
        uint8 kind;
        address[] accounts;
        uint256 score;
        bool sanctioned;
    }

    /**
     * @notice [P1-6 FIX] 默认 DON 源码 —— 返回解码器真正能解出的编码
     * @dev 原 SANCTIONS_SYNC 源返回 Functions.encodeString(JSON.stringify(data)),
     *      其 ABI 编码是 (offset, length, bytes...); 而 decodeAddresses 按
     *      「元素个数 + 32 字节/元素」解析, 于是任何 JSON 字符串都过不了边界检查,
     *      process() 永远到不了 kind == 2 —— 制裁名单永远进不了队列。
     *      现在 DON 直接返回若干个 32 字节地址字 (Functions.encodeAddress 拼接),
     *      与解码器接受的扁平编码一致; 评分类请求返回 32/64 字节的定长编码。
     */
    function defaultSource(uint8 reqType) external pure returns (string memory) {
        return _defaultSource(reqType);
    }

    function _defaultSource(uint8 reqType) internal pure returns (string memory) {
        if (reqType == uint8(RiskOracleStorage.RequestType.SANCTIONS_SYNC)) {
            return "const apiResponse = await Functions.makeHttpRequest({url: args[0]});"
                   "if (apiResponse.error) return Functions.encodeString('error');"
                   "const data = apiResponse.data;"
                   "const list = Array.isArray(data) ? data : (data && Array.isArray(data.addresses) ? data.addresses : []);"
                   "const addrs = list.filter(a => typeof a === 'string' && a.length === 42);"
                   "const parts = [Functions.encodeUint256(32), Functions.encodeUint256(addrs.length)];"
                   "for (const a of addrs) { parts.push(Functions.encodeAddress(a)); }"
                   "return Buffer.concat(parts);";
        }
        if (reqType == uint8(RiskOracleStorage.RequestType.RISK_SCORING)) {
            return "const apiResponse = await Functions.makeHttpRequest({url: args[0]});"
                   "if (apiResponse.error) return Functions.encodeUint256(0);"
                   "const d = apiResponse.data;"
                   "const raw = (d && typeof d.score !== 'undefined') ? d.score : d;"
                   "return Functions.encodeUint256(parseInt(raw));";
        }
        if (reqType == uint8(RiskOracleStorage.RequestType.TRANSACTION_CHECK)) {
            return "const apiResponse = await Functions.makeHttpRequest({url: args[0]});"
                   "if (apiResponse.error) return Buffer.concat([Functions.encodeUint256(0), Functions.encodeUint256(0)]);"
                   "const d = apiResponse.data;"
                   "const score = (d && typeof d.score !== 'undefined') ? parseInt(d.score) : parseInt(d);"
                   "const sanctioned = !!(d && d.sanctioned);"
                   "return Buffer.concat([Functions.encodeUint256(score), Functions.encodeUint256(sanctioned ? 1 : 0)]);";
        }
        return "";
    }

    function process(
        uint8 reqType,
        bytes calldata response
    ) external view returns (Result memory result) {
        return _decode(reqType, response);
    }

    /**
     * @notice [AUDIT FIX 2026-12-08 P0] 解码逻辑的内部实现，供 applyResponse 复用。
     */
    function _decode(uint8 reqType, bytes memory response) internal pure returns (Result memory result) {
        if (reqType == uint8(RiskOracleStorage.RequestType.SANCTIONS_SYNC)) {
            (bool ok, address[] memory accounts) = decodeAddresses(response);
            if (ok) {
                result.kind = 2;
                result.accounts = accounts;
                result.score = 100;
                result.sanctioned = true;
            }
            return result;
        }
        if (reqType == uint8(RiskOracleStorage.RequestType.RISK_SCORING) && response.length >= 32) {
            result.kind = 1;
            result.score = abi.decode(response, (uint256));
            if (result.score > type(uint8).max) result.score = type(uint8).max;
            return result;
        }
        if (reqType == uint8(RiskOracleStorage.RequestType.TRANSACTION_CHECK) && response.length >= 64) {
            (uint256 score, bool sanctioned) = abi.decode(response, (uint256, bool));
            result.kind = 3;
            result.score = score > type(uint8).max ? type(uint8).max : score;
            result.sanctioned = sanctioned;
        }
    }

    /**
     * @notice [P1-6 FIX] 地址数组解码 —— 只接受标准 abi.encode(address[])
     * @dev 唯一接受的编码：abi.encode(address[]) = (offset=0x20, length, length 个地址字)。
     *      原实现只认该编码，而默认源产出的是 JSON 字符串编码，导致永远解不出地址；
     *      [P1-6 FIX] 把默认源改为直接产出标准 abi.encode(address[])。
     *      [AUDIT FIX 2026-12-08] 曾短暂加入「扁平编码」兜底分支，随后因它会把
     *      offset != 0x20 的畸形输入（如 [0x40, 0x00]）当成合法地址静默接受而删除。
     *      因此当前实现对任何非 offset==0x20 的输入一律返回 (false, []) —— 不要
     *      在阅读本函数时假设还存在第二种可接受的编码。
     */
    function decodeAddresses(bytes memory data) public pure returns (bool, address[] memory) {
        if (data.length >= 64) {
            uint256 offset;
            uint256 length;
            assembly {
                offset := mload(add(data, 0x20))
                length := mload(add(data, 0x40))
            }
            if (offset == 0x20) {
                // 明确的 abi.encode(address[]) 编码 -> 严格解析，畸形输入直接拒绝
                if (length > 10000 || data.length < 64 + length * 32) {
                    return (false, new address[](0));
                }
                address[] memory accounts = new address[](length);
                for (uint256 i = 0; i < length; i++) {
                    uint256 word;
                    assembly { word := mload(add(data, add(0x60, mul(i, 0x20)))) }
                    if (word >> 160 != 0) return (false, new address[](0));
                    accounts[i] = address(uint160(word));
                }
                return (true, accounts);
            }
        }
        // [AUDIT FIX 2026-12-08] 移除“扁平编码”兜底分支：它会把 offset != 0x20 的
        // 畸形 abi.encode(address[]) 输入（如 [0x40, 0x00]）当成 2 个合法地址接受，
        // 属于静默接受畸形输入。默认 DON 源已改为直接产出标准 abi.encode(address[])
        // （offset 0x20 + length + 地址字），因此不再需要扁平兜底。
        return (false, new address[](0));
    }

    /**
     * @notice [AUDIT FIX 2026-12-08 P0] 解析本次请求实际使用的 DON 源码
     * @dev 优先级：显式传入 > 管理员配置的 functionsSources > 内置默认源。
     *      与原 RiskOracle._getFunctionsSource + _requestRiskUpdate 的两次校验等价：
     *      最终为空即 revert InvalidRequestType。
     */
    function _resolveSource(
        mapping(RiskOracleStorage.RequestType => string) storage sources,
        RiskOracleStorage.RequestType reqType,
        string memory source
    ) internal view returns (string memory) {
        if (bytes(source).length > 0) return source;
        string memory configured = sources[reqType];
        if (bytes(configured).length > 0) return configured;
        return _defaultSource(uint8(reqType));
    }

    /**
     * @notice [AUDIT FIX 2026-12-08 P0] 构造并 CBOR 编码 Chainlink Functions 请求
     * @dev 原实现内联在 RiskOracle._requestRiskUpdate 里，Chainlink 的 CBOR 编码器
     *      随之被内联进 RiskOracle 的运行时字节码，是 EIP-170 超限的主要来源之一。
     *      移入已链接的外部库后语义不变：未显式给 args 时回退到首个活跃数据源端点；
     *      传入 encryptedSecretsRef 时按 Remote secrets 附加。
     */
    function buildRequest(
        mapping(RiskOracleStorage.RequestType => string) storage sources,
        mapping(bytes32 => RiskOracleStorage.DataSource) storage dataSources,
        bytes32[] storage activeSourceIds,
        RiskOracleStorage.RequestType reqType,
        string[] memory args,
        string memory source,
        bytes memory encryptedSecretsRef
    ) external view returns (bytes memory) {
        string memory jsSource = _resolveSource(sources, reqType, source);
        if (bytes(jsSource).length == 0) revert RiskOracleStorage.InvalidRequestType();

        FunctionsRequest.Request memory req;
        req.initializeRequestForInlineJavaScript(jsSource);

        if (args.length == 0) {
            if (activeSourceIds.length > 0) {
                string[] memory defaults = new string[](1);
                defaults[0] = dataSources[activeSourceIds[0]].apiEndpoint;
                req.args = defaults;
            }
        } else {
            req.args = args;
        }

        if (encryptedSecretsRef.length > 0) {
            req.addSecretsReference(encryptedSecretsRef);
        }

        return req.encodeCBOR();
    }

    /**
     * @notice [AUDIT FIX 2026-12-08 P0] 风险分 -> 风险等级映射（原 RiskOracle._scoreToTier）
     */
    function scoreToTier(uint256 score) internal pure returns (uint8) {
        if (score >= 95) return uint8(RiskRegistry.RiskTier.CRITICAL);
        if (score >= 80) return uint8(RiskRegistry.RiskTier.HIGH);
        if (score >= 50) return uint8(RiskRegistry.RiskTier.MEDIUM);
        if (score > 0) return uint8(RiskRegistry.RiskTier.LOW);
        return uint8(RiskRegistry.RiskTier.UNKNOWN);
    }

    /**
     * @notice [AUDIT FIX 2026-12-08 P0] 把 DON 响应落到队列与履约历史（原 RiskOracle._processRiskResponse）
     * @dev 移入已链接的外部库以把 RiskOracle 运行时字节码压回 EIP-170 上限以内。
     *      语义与原实现逐条一致：kind==2 走制裁批量入队；kind==1/3 按 requestId
     *      找回目标地址后入队，并追加履约历史。队列满时发 QueueDropped 而不 revert。
     */
    function applyResponse(
        RiskOracleStorage.PendingRiskUpdate[] storage pending,
        RiskOracleStorage.QueueState storage state,
        mapping(bytes32 => address) storage targets,
        RiskOracleStorage.FulfillmentRecord[] storage history,
        bytes32 reqId,
        uint8 reqType,
        bytes calldata response
    ) external {
        Result memory decoded = _decode(reqType, response);
        if (decoded.kind == 2) {
            for (uint256 i = 0; i < decoded.accounts.length; i++) {
                if (state.count < state.maxSize) {
                    _enqueue(pending, state, RiskOracleStorage.PendingRiskUpdate({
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
        if (decoded.kind == 1 || decoded.kind == 3) {
            address target = targets[reqId];
            uint8 tier = scoreToTier(decoded.score);
            if (target != address(0)) {
                if (state.count < state.maxSize) {
                    _enqueue(pending, state, RiskOracleStorage.PendingRiskUpdate({
                        account: target,
                        score: decoded.score,
                        tier: tier,
                        isSanctioned: decoded.sanctioned,
                        tags: new bytes32[](0),
                        queuedAt: block.timestamp
                    }));
                } else {
                    emit QueueDropped(target, block.timestamp);
                }
            }
            if (history.length < MAX_FULFILLMENT_HISTORY) {
                history.push(RiskOracleStorage.FulfillmentRecord({
                    requestId: reqId,
                    targetAddress: target,
                    riskScore: decoded.score,
                    tier: tier,
                    isSanctioned: decoded.sanctioned,
                    fulfilledAt: block.timestamp
                }));
            }
        }
    }

    function decodeAddressArray(bytes calldata data) external pure returns (address[] memory) {
        return abi.decode(data, (address[]));
    }
}
