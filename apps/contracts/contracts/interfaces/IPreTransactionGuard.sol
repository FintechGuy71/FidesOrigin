// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

interface IPreTransactionGuard {
    enum Action { ALLOW, WARN, BLOCK }
    
    struct RiskAssessment {
        Action action;
        uint256 riskScore;
        uint256 confidence;
        string reason;
        uint256 assessmentTime;
        /// @dev [P1-9 FIX] 显式的受制裁标志。
        ///      原结构体没有该字段，下游只能用 `riskScore >= 100` 反推"是否受制裁"，
        ///      但受制裁地址的真实风险分可以低于 100 → GuardedComplianceEngine.isSanctioned()
        ///      把受制裁地址报告为"未受制裁"，与同一条链上的 BLOCK 判定自相矛盾。
        bool sanctioned;
    }
    
    struct TransactionIntent {
        address from;
        address to;
        uint256 value;
        address token;
        bytes data;
        uint256 chainId;
    }

    function assessAddress(address addr) external view returns (RiskAssessment memory);
    function assessTransaction(TransactionIntent calldata intent) external view returns (RiskAssessment memory);
    function assessBatch(address[] calldata addrs) external view returns (RiskAssessment[] memory);
    function currentMerkleRoot() external view returns (bytes32);
    
    event ThresholdUpdated(string thresholdType, uint256 oldValue, uint256 newValue);
    event SanctionedCacheUpdated(address indexed addr, bool sanctioned);
    event AssessmentPerformed(address indexed addr, uint256 riskScore, Action action, uint256 timestamp);
}
