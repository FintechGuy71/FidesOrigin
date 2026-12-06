// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "./RiskOracleStorage.sol";
import "./RiskOracleResponse.sol";

/** @notice Queue operations delegate to linked libraries with explicit storage references. */
abstract contract RiskOracleQueue is RiskOracleStorage {
    function _queueState() internal view returns (QueueState storage state) {
        assembly { state.slot := pendingRiskQueue.slot }
    }

    function _enqueueRiskUpdate(PendingRiskUpdate memory upd) internal {
        RiskOracleResponse.enqueue(pendingRiskQueue, _queueState(), upd);
    }

    function _processPendingQueue() internal returns (uint256 count, uint256 gasUsed) {
        return RiskOracleResponse.processQueue(pendingRiskQueue, _queueState(), riskRegistry);
    }
}
