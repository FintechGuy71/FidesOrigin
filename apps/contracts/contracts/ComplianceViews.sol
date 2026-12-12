// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/utils/cryptography/MerkleProof.sol";
import "./interfaces/IAssetCompliance.sol";
import "./interfaces/IWalletCompliance.sol";
import "./interfaces/IComplianceHistory.sol";
import "./RiskRegistry.sol";
import "./PolicyEngine.sol";

interface IComplianceEngineViews {
    function validateOperation(
        address walletOwner,
        IWalletCompliance.Operation calldata op,
        address walletContract
    ) external view returns (IAssetCompliance.Decision, string memory);
    function preExecutionHook(address walletOwner, IWalletCompliance.Operation calldata op) external view;
}

/** @notice Stateless read-only helpers for ComplianceEngine. No privileged state. */
library ComplianceViews {
    function validateBatch(
        address engine,
        address walletOwner,
        IWalletCompliance.Operation[] calldata ops
    ) external view returns (IAssetCompliance.Decision[] memory decisions) {
        decisions = new IAssetCompliance.Decision[](ops.length);
        for (uint256 i = 0; i < ops.length; i++) {
            (decisions[i], ) = IComplianceEngineViews(engine).validateOperation(walletOwner, ops[i], address(0));
        }
    }

    function preBatchExecutionHook(
        address engine,
        address walletOwner,
        IWalletCompliance.Operation[] calldata ops
    ) external view {
        for (uint256 i = 0; i < ops.length; i++) {
            IComplianceEngineViews(engine).preExecutionHook(walletOwner, ops[i]);
        }
    }

    function getWalletPolicy() external pure returns (IWalletCompliance.WalletPolicy memory) {
        return IWalletCompliance.WalletPolicy(
            0, 0, 0, 0, false, false, false,
            new address[](0), new address[](0), new bytes32[](0)
        );
    }

    function getContractRisk(
        RiskRegistry registry,
        address target
    ) external view returns (bool isVerified, uint8 riskScore, string memory contractType) {
        (uint256 score, , , , , , bool exists, ) = registry.getProfile(target);
        if (!exists) return (false, 0, "Unknown");
        return (true, uint8(score), "Contract");
    }

    function getAddressRisk(
        RiskRegistry registry,
        address account
    ) external view returns (IAssetCompliance.RiskProfile memory) {
        if (address(registry) == address(0)) {
            return IAssetCompliance.RiskProfile(0, IAssetCompliance.RiskTier.UNKNOWN, new bytes32[](0), 0, false);
        }
        (uint256 score, , uint32 updated, uint8 tier, , bool sanctioned, bool exists, bytes32[] memory tags) =
            registry.getProfile(account);
        if (!exists) {
            return IAssetCompliance.RiskProfile(0, IAssetCompliance.RiskTier.UNKNOWN, new bytes32[](0), 0, false);
        }
        return IAssetCompliance.RiskProfile(uint8(score), IAssetCompliance.RiskTier(tier), tags, updated, sanctioned);
    }

    function getRiskTier(RiskRegistry registry, address account) external view returns (IAssetCompliance.RiskTier) {
        if (address(registry) == address(0)) return IAssetCompliance.RiskTier.UNKNOWN;
        (, , , uint8 tier, , , bool exists, ) = registry.getProfile(account);
        if (!exists) return IAssetCompliance.RiskTier.UNKNOWN;
        return IAssetCompliance.RiskTier(tier);
    }

    function isSanctioned(RiskRegistry registry, address account) external view returns (bool) {
        if (address(registry) == address(0)) return false;
        (, , , , , bool sanctioned, bool exists, ) = registry.getProfile(account);
        return exists && sanctioned;
    }

    function verifyMerkleRisk(
        address account,
        uint256 riskScore,
        uint8 riskTier,
        bytes32[] calldata proof,
        bytes32 merkleRoot
    ) external pure returns (bool isValid, bool isCompliant) {
        bytes32 leaf = keccak256(bytes.concat(keccak256(abi.encode(account, riskScore, riskTier))));
        isValid = MerkleProof.verify(proof, merkleRoot, leaf);
        isCompliant = isValid && riskScore < 80;
    }

    function checkRisk(
        RiskRegistry registry,
        bool strictUnknown,
        address account
    ) public view returns (bool blocked, uint256 score, string memory reason) {
        (uint256 value, , , , , bool sanctioned, bool exists, ) = registry.getProfile(account);
        score = value;
        if (!exists) {
            if (strictUnknown) return (true, score, "No profile - fail closed");
        } else if (sanctioned) {
            return (true, score, "Sanctioned");
        } else if (value >= 95) {
            return (true, score, "Critical");
        } else if (value >= 80) {
            return (true, score, "High risk");
        }
    }

    function evaluateTransfer(
        RiskRegistry registry,
        bool strictUnknown,
        PolicyEngine policyEngine,
        bool policyHooks,
        IAssetCompliance.IssuerPolicy memory policy,
        uint256 alreadySpent,
        uint256 lastTransfer,
        address from,
        address to,
        uint256 amount,
        address token
    ) public view returns (IAssetCompliance.Decision decision, string memory reason, bool cooldown) {
        if (from == address(0) || to == address(0)) return (IAssetCompliance.Decision.BLOCK, "Invalid address", false);
        if (address(registry) == address(0)) return (IAssetCompliance.Decision.BLOCK, "Registry not set", false);

        (bool blockedFrom, , string memory reasonFrom) = checkRisk(registry, strictUnknown, from);
        if (blockedFrom) return (IAssetCompliance.Decision.BLOCK, reasonFrom, false);
        (bool blockedTo, , string memory reasonTo) = checkRisk(registry, strictUnknown, to);
        if (blockedTo) return (IAssetCompliance.Decision.BLOCK, reasonTo, false);

        for (uint256 i = 0; i < policy.blockedTokens.length; i++) {
            if (policy.blockedTokens[i] == to) return (IAssetCompliance.Decision.BLOCK, "Dest blocked", false);
        }
        if (policy.maxTxAmount > 0 && amount > policy.maxTxAmount) {
            return (IAssetCompliance.Decision.BLOCK, "Max tx", false);
        }
        if (policy.dailyLimit > 0 && alreadySpent + amount > policy.dailyLimit) {
            return (IAssetCompliance.Decision.BLOCK, "Daily limit exceeded", false);
        }
        if (policyHooks && address(policyEngine) != address(0)) {
            try policyEngine.evaluateTransaction(from, to, amount, token) returns (
                IAssetCompliance.RiskTier, uint256, PolicyEngine.ActionType action, string memory policyReason
            ) {
                if (action == PolicyEngine.ActionType.BLOCK) {
                    return (IAssetCompliance.Decision.BLOCK, policyReason, false);
                }
                if (action == PolicyEngine.ActionType.QUARANTINE ||
                    action == PolicyEngine.ActionType.FLAG_FOR_REVIEW ||
                    action == PolicyEngine.ActionType.REQUIRE_KYC ||
                    action == PolicyEngine.ActionType.REQUIRE_AML) {
                    return (IAssetCompliance.Decision.HOLD, policyReason, false);
                }
            } catch {
                // [P1-3 FIX] fail-closed：原实现无条件吞掉所有失败（解码不匹配、OOM、
                //      风险注册表 revert、policyEngine 地址配错、甚至把 BLOCK 编码成 revert），
                //      随后 fall through 到 ALLOW —— 策略引擎一次瞬时故障即让全部后续交易
                //      静默放行，且无事件/无计数器可观测。
                //      现在失败即显式阻断并发出事件，交由调用方/治理决定后续处置。
                //      可观测性: BLOCK 判定由 executeTransfer 统一发出 TransactionBlocked 事件
                //      并累加 blockedTransactions 计数器（view 函数内不能 emit 事件）。
                return (IAssetCompliance.Decision.BLOCK, "Policy engine unavailable (fail-closed)", false);
            }
        }
        if (policy.cooldownPeriod > 0 && lastTransfer != 0 && block.timestamp - lastTransfer < policy.cooldownPeriod) {
            return (IAssetCompliance.Decision.HOLD, "Cooldown", true);
        }
        return (IAssetCompliance.Decision.ALLOW, "Transfer allowed", false);
    }

    function getCheckHistoryPaginated(
        address engine,
        uint256 totalChecks,
        uint256 offset,
        uint256 limit
    ) external view returns (CheckRecord[] memory page) {
        uint256 total = IComplianceHistory(engine).getCheckHistoryLength();
        if (offset >= total) return new CheckRecord[](0);
        // [AUDIT 2026-12-07] 原实现先算 `end = offset + limit` 再 clamp 到 total；
        // 当 offset > 0 且 limit 接近 2^256 时该加法在 Solidity 0.8 下 panic(0x11)，
        // 使「limit = type(uint256).max 表示取剩余全部」这一常见调用习惯直接 revert。
        // 上一行已保证 offset < total，故 total - offset 不会下溢。
        uint256 available = total - offset;
        page = new CheckRecord[](limit < available ? limit : available);
        if (total < 10000) {
            for (uint256 i = 0; i < page.length; i++) {
                page[i] = IComplianceHistory(engine).checkHistory(offset + i);
            }
        } else {
            uint256 oldest = totalChecks % 10000;
            for (uint256 i = 0; i < page.length; i++) {
                page[i] = IComplianceHistory(engine).checkHistory((oldest + offset + i) % 10000);
            }
        }
    }

    function getQuarantineListPaginated(
        address engine,
        uint256 offset,
        uint256 limit
    ) external view returns (bytes32[] memory page) {
        uint256 total = IComplianceHistory(engine).getQuarantineListLength();
        if (offset >= total) return new bytes32[](0);
        // [AUDIT 2026-12-07] 同 getCheckHistoryPaginated：避免 offset + limit 溢出。
        uint256 available = total - offset;
        page = new bytes32[](limit < available ? limit : available);
        for (uint256 i = 0; i < page.length; i++) {
            page[i] = IComplianceHistory(engine).quarantineList(offset + i);
        }
    }

    function getCheckRecord(address engine, uint256 index) external view returns (CheckRecord memory) {
        if (index >= IComplianceHistory(engine).getCheckHistoryLength()) revert IndexOutOfBounds();
        return IComplianceHistory(engine).checkHistory(index);
    }

    function getQuarantineRecord(address engine, bytes32 id) external view returns (QuarantineRecord memory) {
        return IComplianceHistory(engine).quarantinedTxs(id);
    }

    error IndexOutOfBounds();

    function analyzeOperationRisk(
        RiskRegistry registry,
        IWalletCompliance.Operation calldata op
    ) external view returns (uint8, IAssetCompliance.RiskTier, string memory) {
        if (op.target == address(0)) return (100, IAssetCompliance.RiskTier.CRITICAL, "Zero target");
        (uint256 score, , , uint8 tier, , bool sanctioned, bool exists, ) = registry.getProfile(op.target);
        if (!exists) return (50, IAssetCompliance.RiskTier.MEDIUM, "Unknown target");
        if (sanctioned) return (100, IAssetCompliance.RiskTier.CRITICAL, "Sanctioned target");
        return (uint8(score), IAssetCompliance.RiskTier(tier), "Standard");
    }

    event TransactionBlocked(address indexed from, address indexed to, uint256 indexed amount, address token, string reason, uint256 timestamp, uint256 blockNumber);
    event TransactionQuarantined(address indexed from, address indexed to, uint256 indexed amount, address token, bytes32 quarantineId, uint256 timestamp, uint256 blockNumber);

    function createQuarantine(
        ExecutionState storage state,
        mapping(bytes32 => QuarantineRecord) storage records,
        bytes32[] storage list,
        address from,
        address to,
        uint256 amount,
        address token,
        string memory reason
    ) public returns (bytes32 id) {
        id = keccak256(abi.encodePacked(block.timestamp, block.number, state.quarantineNonce++, from, to, amount, token, msg.sender));
        records[id] = QuarantineRecord(from, to, amount, token, block.timestamp, false, msg.sender, reason);
        list.push(id);
        state.quarantinedTransactions++;
        emit TransactionQuarantined(from, to, amount, token, id, block.timestamp, block.number);
    }

    function executeTransfer(
        RiskRegistry registry,
        bool strictUnknown,
        PolicyEngine policyEngine,
        bool policyHooks,
        mapping(address => IAssetCompliance.IssuerPolicy) storage policies,
        mapping(address => mapping(uint256 => uint256)) storage spent,
        mapping(address => uint256) storage lastTransfer,
        mapping(bytes32 => QuarantineRecord) storage records,
        bytes32[] storage list,
        ExecutionState storage state,
        address from,
        address to,
        uint256 amount,
        address token
    ) external returns (IAssetCompliance.Decision, string memory) {
        IAssetCompliance.IssuerPolicy memory policy = policies[token];
        (IAssetCompliance.Decision decision, string memory reason, bool cooldown) = evaluateTransfer(
            registry,
            strictUnknown,
            policyEngine,
            policyHooks,
            policy,
            spent[from][block.timestamp / 1 days],
            lastTransfer[from],
            from,
            to,
            amount,
            token
        );
        if (decision == IAssetCompliance.Decision.BLOCK) {
            emit TransactionBlocked(from, to, amount, token, reason, block.timestamp, block.number);
            state.blockedTransactions++;
            return (decision, reason);
        }
        if (cooldown) {
            createQuarantine(state, records, list, from, to, amount, token, reason);
            return (decision, reason);
        }
        if (decision != IAssetCompliance.Decision.ALLOW) return (decision, reason);
        if (policy.dailyLimit > 0) spent[from][block.timestamp / 1 days] += amount;
        lastTransfer[from] = block.timestamp;
        return (decision, reason);
    }

    error InvalidAddress();
    error RegistryNotSet();
    error RiskBlocked();

    function _assertNotBlocked(
        RiskRegistry registry,
        bool strictUnknown,
        address account
    ) private view {
        (bool blocked, , ) = checkRisk(registry, strictUnknown, account);
        if (blocked) revert RiskBlocked();
    }

    function preTransferHook(
        RiskRegistry registry,
        bool strictUnknown,
        address from,
        address to
    ) public view {
        if (from == address(0) || to == address(0)) revert InvalidAddress();
        if (address(registry) == address(0)) revert RegistryNotSet();
        _assertNotBlocked(registry, strictUnknown, from);
        _assertNotBlocked(registry, strictUnknown, to);
    }

    function preExecutionHook(
        RiskRegistry registry,
        bool strictUnknown,
        address owner,
        IWalletCompliance.Operation calldata op
    ) external view {
        if (op.target == address(0)) revert InvalidAddress();
        if (address(registry) == address(0)) revert RegistryNotSet();
        _assertNotBlocked(registry, strictUnknown, owner);
        if (op.opType == IWalletCompliance.OperationType.TRANSFER) {
            _assertNotBlocked(registry, strictUnknown, op.target);
        }
    }

    function validateWalletOperation(
        RiskRegistry registry,
        bool strictUnknown,
        PolicyEngine policyEngine,
        IAssetCompliance.IssuerPolicy memory policy,
        uint256 alreadySpent,
        uint256 lastTransfer,
        address owner,
        IWalletCompliance.Operation calldata op,
        address walletContract
    ) external view returns (IAssetCompliance.Decision, string memory) {
        (bool blocked, , string memory reason) = checkRisk(registry, strictUnknown, owner);
        if (blocked) return (IAssetCompliance.Decision.BLOCK, reason);
        if (op.opType != IWalletCompliance.OperationType.TRANSFER) {
            return (IAssetCompliance.Decision.ALLOW, "Op allowed");
        }
        (IAssetCompliance.Decision decision, string memory transferReason, ) = evaluateTransfer(
            registry,
            strictUnknown,
            policyEngine,
            false,
            policy,
            alreadySpent,
            lastTransfer,
            owner,
            op.target,
            op.value,
            walletContract
        );
        return (decision, transferReason);
    }

    error NotAContract();
    function requireContract(address account) external view {
        if (account == address(0)) revert InvalidAddress();
        if (account.code.length == 0) revert NotAContract();
    }

    event ComplianceCheckPerformed(address indexed addr, uint256 indexed riskScore, bool indexed isCompliant, uint256 timestamp, uint256 blockNumber, bytes32 checkType);

    function recordAddressCheck(
        RiskRegistry registry,
        bool strictUnknown,
        CheckRecord[] storage history,
        mapping(address => uint256) storage counts,
        CheckCounter storage counter,
        address account
    ) external returns (bool, uint256, string memory) {
        (bool blocked, uint256 score, string memory reason) = checkRisk(registry, strictUnknown, account);
        bool compliant = !blocked;
        if (compliant) reason = "Low risk";
        counter.totalChecks++;
        counts[account]++;
        CheckRecord memory record = CheckRecord({
            addr: account,
            riskScore: score,
            isCompliant: compliant,
            timestamp: block.timestamp,
            blockNumber: block.number,
            checkType: "address",
            reason: reason
        });
        if (history.length >= 10000) {
            history[(counter.totalChecks - 1) % 10000] = record;
        } else {
            history.push(record);
        }
        emit ComplianceCheckPerformed(account, score, compliant, block.timestamp, block.number, "address");
        return (compliant, score, reason);
    }
}
