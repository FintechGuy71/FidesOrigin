// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;
/**
 * @dev [L-10 FIX] DEPRECATED — 非权威版本，仅保留供历史部署参考。
 *      权威生产合约集见仓库根 DEPLOYED.md；新集成请勿使用本合约。
 */

import "@openzeppelin/contracts-upgradeable/access/AccessControlUpgradeable.sol";
import "@openzeppelin/contracts-upgradeable/proxy/utils/UUPSUpgradeable.sol";
import "@openzeppelin/contracts-upgradeable/proxy/utils/Initializable.sol";

contract PolicyEngineV2 is Initializable, AccessControlUpgradeable, UUPSUpgradeable {
    bytes32 public constant ADMIN_ROLE = keccak256("ADMIN_ROLE");
    bytes32 public constant RULE_MANAGER_ROLE = keccak256("RULE_MANAGER_ROLE");
    string public constant VERSION = "2.1.0";

    enum ActionType { ALLOW, BLOCK, QUARANTINE }

    struct TemporalRule {
        uint256 minRiskScore;
        uint256 maxRiskScore;
        ActionType action;
        bool active;
        uint256 startTime;
        uint256 endTime;
        uint256 maxTxPerHour;
        uint256 maxVolumePerDay;
    }

    mapping(bytes32 => TemporalRule) public temporalRules;
    bytes32[] public ruleIds;

    mapping(address => uint256[]) public txTimestamps;

    function initialize(address admin) public initializer {
        require(admin != address(0), "Invalid admin");
        __AccessControl_init();
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        _grantRole(ADMIN_ROLE, admin);
        _grantRole(RULE_MANAGER_ROLE, admin);
    }

    function addRule(bytes32 id, uint256 minScore, uint256 maxScore, ActionType action) 
        external onlyRole(RULE_MANAGER_ROLE) 
    {
        require(!temporalRules[id].active, "Rule exists");
        require(minScore <= maxScore && maxScore <= 100, "Invalid score range");
        temporalRules[id] = TemporalRule(minScore, maxScore, action, true, 0, 0, 0, 0);
        ruleIds.push(id);
    }

    function evaluate(address, uint256 score) external view returns (ActionType, string memory) {
        for (uint i = 0; i < ruleIds.length; i++) {
            TemporalRule storage r = temporalRules[ruleIds[i]];
            if (!r.active) continue;
            if (block.timestamp < r.startTime) continue;
            if (r.endTime != 0 && block.timestamp > r.endTime) continue;
            if (score >= r.minRiskScore && score <= r.maxRiskScore) {
                return (r.action, "Rule matched");
            }
        }
        return (ActionType.ALLOW, "No match");
    }

    /// @dev [AUDIT 2026-12-07] 原实现 `function recordTx(address addr) external`
    ///      无鉴权且无上限：任何地址可对任意账户无限追加时间戳，txTimestamps 单调
    ///      增长直至交易 gas 上限，构成无成本存储膨胀与 DoS 面。改为
    ///      RULE_MANAGER_ROLE 限定 + 保留窗口裁剪（与 maxTxPerHour 的滚动窗口语义一致）。
    uint256 public constant MAX_TX_TIMESTAMPS = 256;

    function recordTx(address addr) external onlyRole(RULE_MANAGER_ROLE) {
        // 直接对映射成员做 push / 赋值（不经局部 storage 指针），否则 slither 的
        // uninitialized-state 检测器认不出 txTimestamps 被写入，会误报 High。
        if (txTimestamps[addr].length >= MAX_TX_TIMESTAMPS) {
            // 丢弃最旧的一条，保持数组长度有界（O(n) 搬移，n <= 256）
            for (uint256 i = 0; i + 1 < txTimestamps[addr].length; i++) {
                txTimestamps[addr][i] = txTimestamps[addr][i + 1];
            }
            txTimestamps[addr][txTimestamps[addr].length - 1] = block.timestamp;
        } else {
            txTimestamps[addr].push(block.timestamp);
        }
    }

    function _authorizeUpgrade(address) internal override onlyRole(DEFAULT_ADMIN_ROLE) {}
}
