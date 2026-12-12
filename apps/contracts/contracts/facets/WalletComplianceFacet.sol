// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import "@openzeppelin/contracts/access/AccessControl.sol";
import "../libraries/LibComplianceStorage.sol";
import "../interfaces/IAssetCompliance.sol";
import "../interfaces/IWalletCompliance.sol";
import "../interfaces/IComplianceErrors.sol";
import "./BaseFacet.sol";

contract WalletComplianceFacet is BaseFacet, IWalletCompliance {
    bytes32 public constant OPERATOR_ROLE = keccak256("OPERATOR_ROLE");

    // ============ Internal Helpers ============
    function _checkRisk(
        address addr
    )
        internal
        view
        returns (bool blocked, uint256 score, string memory reason)
    {
        LibComplianceStorage.AppStorage storage s = LibComplianceStorage
            .diamondStorage();
        if (address(s.riskRegistry) == address(0))
            return (true, 0, "Registry not set");
        (
            uint256 sc,
            ,
            ,
            ,
            ,
            bool sanctioned,
            bool exists,

        ) = s.riskRegistry.getProfile(addr);
        score = sc;
        // [AUDIT FIX 2026-09-18 R3-M5] 原对无档案地址恒 fail-closed，完全不读
        // s.blockUnknownProfiles 开关，与同 Diamond 的 ComplianceCoreFacet（默认
        // fail-open）语义矛盾——同一地址在 checkTransfer 放行、在 validateTransfer
        // 阻断。统一为遵守开关。
        if (!exists) {
            if (s.blockUnknownProfiles) {
                blocked = true;
                reason = "No profile - fail closed";
            }
        } else if (sanctioned) {
            blocked = true;
            reason = "Sanctioned";
        } else if (sc >= 95) {
            blocked = true;
            reason = "Critical";
        } else if (sc >= 80) {
            blocked = true;
            reason = "High risk";
        }
    }

    // ============ IWalletCompliance Implementation ============
    function validateOperation(
        address walletOwner,
        Operation calldata op,
        address walletContract
    )
        external
        view
        returns (IAssetCompliance.Decision decision, string memory reason)
    {
        (bool b, , string memory r) = _checkRisk(walletOwner);
        if (b) return (IAssetCompliance.Decision.BLOCK, r);
        if (op.opType == OperationType.TRANSFER) {
            /* [AUDIT FIX 2026-09-18 R3-H3] 原外部自调用会把 msg.sender 变为
               Diamond 自身 → AssetComplianceFacet 鉴权恒 revert。改为在共享存储上
               内联相同的校验逻辑（Diamond 上下文内无需跨合约调用）。 */
            LibComplianceStorage.AppStorage storage s2 = LibComplianceStorage.diamondStorage();
            if (address(s2.riskRegistry) == address(0))
                return (IAssetCompliance.Decision.BLOCK, "Registry not set");
            (bool b1, , string memory r1) = _checkRisk(op.target);
            if (b1) return (IAssetCompliance.Decision.BLOCK, r1);
            IAssetCompliance.IssuerPolicy memory p = s2.issuerPolicies[walletContract];
            if (p.maxTxAmount > 0 && op.value > p.maxTxAmount)
                return (IAssetCompliance.Decision.BLOCK, "Max tx");
            if (p.dailyLimit > 0) {
                if (s2.dailySpentByAsset[walletOwner][walletContract][block.timestamp / 1 days] + op.value > p.dailyLimit)
                    return (IAssetCompliance.Decision.BLOCK, "Daily limit exceeded");
            }
            return (IAssetCompliance.Decision.ALLOW, "Transfer allowed");
        }
        return (IAssetCompliance.Decision.ALLOW, "Op allowed");
    }

    function preExecutionHook(
        address walletOwner,
        Operation calldata op
    ) external view {
        if (op.target == address(0)) revert InvalidAddress();
        LibComplianceStorage.AppStorage storage s = LibComplianceStorage
            .diamondStorage();
        if (address(s.riskRegistry) == address(0)) revert RegistryNotSet();
        (bool b, , ) = _checkRisk(walletOwner);
        if (b) revert RiskBlocked();
        if (op.opType == OperationType.TRANSFER)
            IAssetCompliance(address(this)).preTransferHook(
                walletOwner,
                op.target,
                op.value
            );
    }

    function postExecutionHook(
        address walletOwner,
        Operation calldata op,
        bool success
    ) external onlyRole(OPERATOR_ROLE) {
        emit OperationExecuted(msg.sender, walletOwner, op.opType, success);
    }

    function validateBatch(
        address walletOwner,
        Operation[] calldata ops
    ) external view returns (IAssetCompliance.Decision[] memory decisions) {
        decisions = new IAssetCompliance.Decision[](ops.length);
        for (uint256 i = 0; i < ops.length; i++)
            (decisions[i], ) = this.validateOperation(
                walletOwner,
                ops[i],
                address(0)
            );
    }

    function preBatchExecutionHook(
        address walletOwner,
        Operation[] calldata ops
    ) external view {
        for (uint256 i = 0; i < ops.length; i++)
            this.preExecutionHook(walletOwner, ops[i]);
    }

    function analyzeOperationRisk(
        Operation calldata op
    )
        external
        view
        returns (
            uint8 riskScore,
            IAssetCompliance.RiskTier tier,
            string memory riskFactors
        )
    {
        if (op.target == address(0))
            return (100, IAssetCompliance.RiskTier.CRITICAL, "Zero target");
        LibComplianceStorage.AppStorage storage s = LibComplianceStorage
            .diamondStorage();
        (
            uint256 ts,
            ,
            ,
            uint8 tt,
            ,
            bool tSan,
            bool tEx,

        ) = s.riskRegistry.getProfile(op.target);
        if (!tEx) return (50, IAssetCompliance.RiskTier.MEDIUM, "Unknown target");
        if (tSan) return (100, IAssetCompliance.RiskTier.CRITICAL, "Sanctioned target");
        return (uint8(ts), IAssetCompliance.RiskTier(tt), "Standard");
    }

    /// @dev [AUDIT 2026-12-07] 原实现是 `external pure`，无条件返回全零 WalletPolicy：
    ///      调用方把「零值」读成「无任何限制」（fail-open），而权威存储其实在
    ///      PolicyEngine.walletPolicies（PolicyEngine.sol:141，setter 见 :774）。
    ///      改为读真实存储；PolicyEngine 未接线或该钱包未启用策略时 revert（fail-closed）。
    function getWalletPolicy(
        address wallet
    ) external view returns (WalletPolicy memory) {
        LibComplianceStorage.AppStorage storage s = LibComplianceStorage
            .diamondStorage();
        require(address(s.policyEngine) != address(0), "PolicyEngine not set");
        PolicyEngine.WalletPolicy memory p = s.policyEngine.getWalletPolicy(wallet);
        // 两个 WalletPolicy 并非同一类型：PolicyEngine 用 bool blockUnknownToken 与
        // address[] whitelistedContracts，IWalletCompliance 用 bool blockUnknownTokens 与
        // bytes32[] whitelistedContracts。必须逐成员映射，地址左补零成 bytes32。
        bytes32[] memory whitelisted = new bytes32[](p.whitelistedContracts.length);
        for (uint256 i = 0; i < p.whitelistedContracts.length; i++) {
            whitelisted[i] = bytes32(uint256(uint160(p.whitelistedContracts[i])));
        }
        return
            WalletPolicy(
                p.maxTxValue,
                p.maxTokenTxAmount,
                p.dailyEthLimit,
                p.dailyTokenLimit,
                p.blockContractCalls,
                p.blockUnknownToken,
                p.requireWhitelist,
                p.allowedDex,
                p.blockedContracts,
                whitelisted
            );
    }

    function getContractRisk(
        address target
    )
        external
        view
        returns (bool isVerified, uint8 riskScore, string memory contractType)
    {
        LibComplianceStorage.AppStorage storage s = LibComplianceStorage
            .diamondStorage();
        (
            uint256 score,
            ,
            ,
            ,
            ,
            ,
            bool ex,

        ) = s.riskRegistry.getProfile(target);
        if (!ex) return (false, 0, "Unknown");
        return (true, uint8(score), "Contract");
    }
}
