// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

struct CheckRecord {
    address addr;
    uint256 riskScore;
    bool isCompliant;
    uint256 timestamp;
    uint256 blockNumber;
    bytes32 checkType;
    string reason;
}

struct QuarantineRecord {
    address from;
    address to;
    uint256 amount;
    address token;
    uint256 timestamp;
    bool released;
    address operator;
    string reason;
}

struct ExecutionState {
    uint256 blockedTransactions;
    uint256 quarantinedTransactions;
    uint256 quarantineNonce;
}

struct CheckCounter {
    uint256 totalChecks;
}

interface IComplianceHistory {
    function getCheckHistoryLength() external view returns (uint256);
    function checkHistory(uint256 index) external view returns (CheckRecord memory);
    function getQuarantineListLength() external view returns (uint256);
    function quarantineList(uint256 index) external view returns (bytes32);
    function quarantinedTxs(bytes32 id) external view returns (QuarantineRecord memory);
}
