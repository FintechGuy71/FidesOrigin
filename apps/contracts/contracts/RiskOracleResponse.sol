// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "./RiskOracleStorage.sol";

/** @notice Isolated request ledger and response decoder; no registry write privilege. */
library RiskOracleResponse {
    uint256 public constant MAX_ALL_REQUEST_IDS = 10_000;
    uint256 public constant MAX_DATA_SOURCES = 50;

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
    event RiskProfileUpdated(bytes32 indexed requestId, address indexed account, uint256 score, uint8 tier, bool isSanctioned);
    event BatchQueueItemSkipped(uint256 indexed index, address account, string reason);
    event BatchUpdateExecuted(uint256 count, uint256 gasUsed);

    function enqueue(
        RiskOracleStorage.PendingRiskUpdate[] storage pending,
        RiskOracleStorage.QueueState storage state,
        RiskOracleStorage.PendingRiskUpdate memory update
    ) external {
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
            } catch {
                emit BatchQueueItemSkipped(i, update.account, "unknown revert");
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

    function defaultSource(uint8 reqType) external pure returns (string memory) {
        if (reqType == uint8(RiskOracleStorage.RequestType.SANCTIONS_SYNC)) {
            return "const apiResponse = await Functions.makeHttpRequest({url: args[0]});"
                   "if (apiResponse.error) return Functions.encodeString('error');"
                   "return Functions.encodeString(JSON.stringify(apiResponse.data));";
        }
        if (reqType == uint8(RiskOracleStorage.RequestType.RISK_SCORING)) {
            return "const riskScore = args[0];"
                   "return Functions.encodeUint256(parseInt(riskScore));";
        }
        return "";
    }

    function process(
        uint8 reqType,
        bytes calldata response
    ) external view returns (Result memory result) {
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

    function decodeAddresses(bytes memory data) public pure returns (bool, address[] memory) {
        if (data.length < 64) return (false, new address[](0));
        uint256 offset;
        uint256 length;
        assembly {
            offset := mload(add(data, 0x20))
            length := mload(add(data, 0x40))
        }
        if (offset != 0x20 || length > 10000 || data.length < 64 + length * 32) {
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

    function decodeAddressArray(bytes calldata data) external pure returns (address[] memory) {
        return abi.decode(data, (address[]));
    }
}
