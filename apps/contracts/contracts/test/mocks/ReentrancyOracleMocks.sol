// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "../../RiskOracle.sol";
import "../../RiskRegistry.sol";

/** @dev Registry that attempts to re-enter the two state-changing oracle paths. */
contract ReentrancyOracleRegistry {
    address public oracle;
    uint256 public deadline;
    uint256 public attempts;
    string public lastError;

    function setOracle(address oracle_) external {
        oracle = oracle_;
    }

    function setDeadline(uint256 deadline_) external {
        deadline = deadline_;
    }

    function stakeOracle() external payable {
        RiskOracle(oracle).stake{value: msg.value}();
    }

    function updateRiskProfileWithConfidence(
        address account,
        uint8 score,
        RiskRegistry.RiskTier tier,
        bytes32[] calldata,
        bool sanctioned,
        uint8
    ) external {
        attempts++;
        try RiskOracle(oracle).submitOracleResponse(account, score, uint8(tier), sanctioned, deadline) {
        } catch Error(string memory reason) {
            lastError = reason;
        } catch {
            lastError = "unknown revert";
        }
    }

    function updateRiskProfile(
        address,
        uint8,
        RiskRegistry.RiskTier,
        bytes32[] calldata,
        bool
    ) external {
        attempts++;
        try RiskOracle(oracle).processPendingQueue() {
        } catch Error(string memory reason) {
            lastError = reason;
        } catch {
            lastError = "unknown revert";
        }
    }
}

/** @dev Exposes only queue setup; production authorization is otherwise unchanged. */
contract ReentrancyOracleHarness is RiskOracle {
    constructor(address registry) RiskOracle(msg.sender, keccak256("audit-reentrancy"), 1, registry) {}

    function seed(address account) external {
        _enqueueRiskUpdate(PendingRiskUpdate({
            account: account,
            score: 100,
            tier: uint8(RiskRegistry.RiskTier.CRITICAL),
            isSanctioned: true,
            tags: new bytes32[](0),
            queuedAt: block.timestamp
        }));
    }

    function rawQueueState() external view returns (uint256, uint256, uint256, uint256) {
        QueueState storage state = _queueState();
        return (state.head, state.count, state.maxSize, state.batchSize);
    }
}
