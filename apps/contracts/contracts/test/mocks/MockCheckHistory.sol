// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "../../interfaces/IComplianceHistory.sol";

/**
 * @title MockCheckHistory
 * @notice [AUDIT 2026-12-07] 分页边界测试专用的 IComplianceHistory 桩实现。
 * @dev 真实引擎要走到 ComplianceViews.getCheckHistoryPaginated 的环形缓冲分支
 *      （history.length >= MAX_HISTORY_SIZE = 10000）需要产生一万条真实检查记录，
 *      在测试里代价过高。本桩直接把 storage 下标编码进 riskScore，并允许测试
 *      任意设定 history.length，从而可以精确断言分页返回的记录顺序。
 */
contract MockCheckHistory is IComplianceHistory {
    uint256 private _length;

    function setHistoryLength(uint256 n) external {
        _length = n;
    }

    function getCheckHistoryLength() external view returns (uint256) {
        return _length;
    }

    function checkHistory(uint256 index) external view returns (CheckRecord memory) {
        require(index < _length, "MockCheckHistory: index out of bounds");
        return CheckRecord({
            addr: address(uint160(index + 1)),
            riskScore: index, // storage 下标，供测试断言顺序
            isCompliant: true,
            timestamp: 0,
            blockNumber: 0,
            checkType: bytes32(0),
            reason: ""
        });
    }

    function getQuarantineListLength() external view returns (uint256) {
        return 0;
    }

    function quarantineList(uint256) external view returns (bytes32) {
        return bytes32(0);
    }

    function quarantinedTxs(bytes32) external view returns (QuarantineRecord memory) {
        return QuarantineRecord(address(0), address(0), 0, address(0), 0, false, address(0), "");
    }
}
