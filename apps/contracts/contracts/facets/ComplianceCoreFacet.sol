// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import "@openzeppelin/contracts/access/AccessControl.sol";
import "@openzeppelin/contracts/utils/Pausable.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import "../libraries/LibComplianceStorage.sol";
import "../interfaces/IAssetCompliance.sol";
import "../interfaces/IComplianceErrors.sol";
import "./BaseFacet.sol";

contract ComplianceCoreFacet is BaseFacet {
    bytes32 public constant ADMIN_ROLE = keccak256("ADMIN_ROLE");
    bytes32 public constant OPERATOR_ROLE = keccak256("OPERATOR_ROLE");

    uint256 public constant MAX_HISTORY_SIZE = 10000;

    // ============ Events ============
    event ComplianceCheckPerformed(
        address indexed addr,
        uint256 indexed riskScore,
        bool indexed isCompliant,
        uint256 timestamp,
        uint256 blockNumber,
        bytes32 checkType
    );
    event TransactionBlocked(
        address indexed from,
        address indexed to,
        uint256 indexed amount,
        address token,
        string reason,
        uint256 timestamp,
        uint256 blockNumber
    );
    event TransactionQuarantined(
        address indexed from,
        address indexed to,
        uint256 indexed amount,
        address token,
        bytes32 quarantineId,
        uint256 timestamp,
        uint256 blockNumber
    );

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
        // [F-05 FIX R2] 未知地址默认 fail-open（与 ComplianceEngine 一致）；
        // 严格模式（s.blockUnknownProfiles=true）下恢复 fail-closed。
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

    function _blk(
        address f,
        address t,
        uint256 a,
        address tk,
        string memory r
    ) internal returns (IAssetCompliance.Decision, string memory) {
        emit TransactionBlocked(
            f,
            t,
            a,
            tk,
            r,
            block.timestamp,
            block.number
        );
        LibComplianceStorage.diamondStorage().blockedTransactions++;
        return (IAssetCompliance.Decision.BLOCK, r);
    }

    // ============ Core Compliance Checks ============
    function checkAddressCompliance(
        address addr
    )
        public
        whenNotPaused
        onlyRole(OPERATOR_ROLE)
        returns (bool isCompliant, uint256 riskScore, string memory reason)
    {
        if (addr == address(0)) revert InvalidAddress();
        LibComplianceStorage.AppStorage storage s = LibComplianceStorage
            .diamondStorage();
        if (address(s.riskRegistry) == address(0)) revert RegistryNotSet();

        (bool blocked, uint256 s2, string memory r) = _checkRisk(addr);
        riskScore = s2;
        if (blocked) {
            isCompliant = false;
            reason = r;
        } else {
            isCompliant = true;
            reason = "Low risk";
        }

        s.totalChecks++;
        s.addressCheckCount[addr]++;

        LibComplianceStorage.CheckRecord memory rec = LibComplianceStorage
            .CheckRecord({
                addr: addr,
                riskScore: riskScore,
                isCompliant: isCompliant,
                timestamp: block.timestamp,
                blockNumber: block.number,
                checkType: "address",
                reason: reason
            });
        if (s.checkHistory.length >= MAX_HISTORY_SIZE) {
            s.checkHistory[(s.totalChecks - 1) % MAX_HISTORY_SIZE] = rec;
        } else {
            s.checkHistory.push(rec);
        }

        emit ComplianceCheckPerformed(
            addr,
            riskScore,
            isCompliant,
            block.timestamp,
            block.number,
            "address"
        );
    }

    /// @notice [P1-8 FIX] 只读预检 —— 不消耗每日限额 / 不刷新冷却时钟 / 不写隔离记录
    function assessTransfer(
        address from,
        address to,
        uint256 amount,
        address token,
        uint256 deadline
    )
        public
        view
        whenNotPaused
        returns (IAssetCompliance.Decision decision, string memory reason)
    {
        (decision, reason, ) = _assessTransfer(from, to, amount, token, deadline);
    }

    /**
     * @notice [P1-8 FIX] 评估与提交分离（assessment vs commit）
     * @dev 原实现中 checkTransfer / checkTransferWithDeadline / checkTransactionCompliance
     *      同时承担「评估」与「结算」两种职责：每一次调用（包括纯 UI 预检）都会
     *      扣减 dailySpent、刷新 lastTransferTime，并在冷却期内写入隔离记录，
     *      导致一次预检 + 一次真实转账 = 每日限额被扣两次，且预检会把自己隔离。
     *      现在：_assessTransfer 是唯一的只读评估逻辑；
     *      checkTransferWithDeadline = 结算路径（保留状态写入），
     *      被 FidesCompliance.checkAndExecuteTransaction 使用；
     *      checkTransfer / checkTransactionCompliance = 只读预检。
     */
    function _assessTransfer(
        address from,
        address to,
        uint256 amount,
        address token,
        uint256 deadline
    )
        internal
        view
        returns (
            IAssetCompliance.Decision decision,
            string memory reason,
            bool cooldown
        )
    {
        if (deadline < block.timestamp)
            revert DeadlineExpired(deadline, block.timestamp);
        if (from == address(0) || to == address(0)) revert InvalidAddress();
        LibComplianceStorage.AppStorage storage s = LibComplianceStorage
            .diamondStorage();
        if (address(s.policyEngine) == address(0)) revert PolicyNotSet();

        (bool blkFrom, , string memory rFrom) = _checkRisk(from);
        if (blkFrom) return (IAssetCompliance.Decision.BLOCK, rFrom, false);

        (bool blkTo, , string memory rTo) = _checkRisk(to);
        if (blkTo) return (IAssetCompliance.Decision.BLOCK, rTo, false);

        IAssetCompliance.IssuerPolicy memory policy = s.issuerPolicies[token];

        for (uint256 i = 0; i < policy.blockedTokens.length; i++) {
            if (policy.blockedTokens[i] == to)
                return (IAssetCompliance.Decision.BLOCK, "Dest blocked", false);
        }

        if (policy.maxTxAmount > 0 && amount > policy.maxTxAmount)
            return (IAssetCompliance.Decision.BLOCK, "Max tx", false);

        if (policy.dailyLimit > 0) {
            uint256 dayKey = block.timestamp / 1 days;
            if (s.dailySpentByAsset[from][token][dayKey] + amount > policy.dailyLimit)
                return (
                    IAssetCompliance.Decision.BLOCK,
                    "Daily limit exceeded",
                    false
                );
        }

        if (
            policy.cooldownPeriod > 0 &&
            s.lastTransferTime[from] != 0 &&
            block.timestamp - s.lastTransferTime[from] <
            policy.cooldownPeriod
        ) {
            // 冷却命中：只读路径不写隔离记录，由结算路径（checkTransferWithDeadline）写入。
            return (IAssetCompliance.Decision.HOLD, "Cooldown", true);
        }

        return (IAssetCompliance.Decision.ALLOW, "Transfer allowed", false);
    }

    function checkTransfer(
        address from,
        address to,
        uint256 amount,
        address token
    ) public whenNotPaused returns (IAssetCompliance.Decision decision, string memory reason) {
        if (
            msg.sender != from && !hasRole(OPERATOR_ROLE, msg.sender)
        ) revert UnauthorizedCaller(msg.sender);
        // [P1-8 FIX] 预检不再修改状态（不扣每日限额、不刷新冷却期、不写隔离记录）。
        (decision, reason, ) = _assessTransfer(
            from,
            to,
            amount,
            token,
            block.timestamp + 1 hours
        );
    }

    function checkTransferWithDeadline(
        address from,
        address to,
        uint256 amount,
        address token,
        uint256 deadline
    )
        public
        whenNotPaused
        nonReentrant
        returns (IAssetCompliance.Decision decision, string memory reason)
    {
        if (
            msg.sender != from && !hasRole(OPERATOR_ROLE, msg.sender)
        ) revert UnauthorizedCaller(msg.sender);
        LibComplianceStorage.AppStorage storage s = LibComplianceStorage
            .diamondStorage();

        bool cooldown;
        (decision, reason, cooldown) = _assessTransfer(
            from,
            to,
            amount,
            token,
            deadline
        );

        if (decision == IAssetCompliance.Decision.BLOCK) {
            emit TransactionBlocked(
                from,
                to,
                amount,
                token,
                reason,
                block.timestamp,
                block.number
            );
            s.blockedTransactions++;
            return (decision, reason);
        }

        if (cooldown) {
            bytes32 qId = keccak256(
                abi.encodePacked(
                    block.timestamp,
                    block.number,
                    s.quarantineNonce++,
                    from,
                    to,
                    amount,
                    token,
                    msg.sender
                )
            );
            s.quarantinedTxs[qId] = LibComplianceStorage.QuarantineRecord({
                from: from,
                to: to,
                amount: amount,
                token: token,
                timestamp: block.timestamp,
                released: false,
                operator: msg.sender,
                reason: "Cooldown"
            });
            s.quarantineList.push(qId);
            s.quarantinedTransactions++;
            // [L-5 FIX] HOLD（冷却期隔离）不再刷新 lastTransferTime：
            // 原实现重试会顺延冷却计时（"越重试越锁"）。仅 ALLOW 路径刷新（见下方）。
            emit TransactionQuarantined(
                from,
                to,
                amount,
                token,
                qId,
                block.timestamp,
                block.number
            );
            return (decision, reason);
        }

        if (decision != IAssetCompliance.Decision.ALLOW) return (decision, reason);

        IAssetCompliance.IssuerPolicy memory policy = s.issuerPolicies[token];
        if (policy.dailyLimit > 0) {
            uint256 dayKey = block.timestamp / 1 days;
            // 账户总账继续写，供 AdminFacet.dailySpent(account, dayKey) 兼容视图读取
            s.dailySpent[from][dayKey] += amount;
            // [02-P2-9 FIX] 限额按 issuerPolicies[token] 配置，累计必须同维度
            s.dailySpentByAsset[from][token][dayKey] += amount;
        }
        s.lastTransferTime[from] = block.timestamp;

        return (decision, reason);
    }

    function quarantineTransaction(
        address from,
        address to,
        uint256 amount,
        address token,
        string memory reason
    )
        external
        onlyRole(OPERATOR_ROLE)
        whenNotPaused
        nonReentrant
        returns (bytes32 quarantineId)
    {
        LibComplianceStorage.AppStorage storage s = LibComplianceStorage
            .diamondStorage();
        quarantineId = keccak256(
            abi.encodePacked(
                block.timestamp,
                block.number,
                s.quarantineNonce++,
                from,
                to,
                amount,
                token,
                msg.sender
            )
        );
        s.quarantinedTxs[quarantineId] = LibComplianceStorage
            .QuarantineRecord({
                from: from,
                to: to,
                amount: amount,
                token: token,
                timestamp: block.timestamp,
                released: false,
                operator: msg.sender,
                reason: reason
            });
        s.quarantineList.push(quarantineId);
        s.quarantinedTransactions++;
        emit TransactionQuarantined(
            from,
            to,
            amount,
            token,
            quarantineId,
            block.timestamp,
            block.number
        );
    }

    function batchCheckAddressCompliance(
        address[] calldata addrs
    )
        external
        whenNotPaused
        nonReentrant
        returns (bool[] memory results, uint256[] memory scores)
    {
        if (addrs.length > 100)
            revert BatchSizeExceeded(addrs.length, 100);
        results = new bool[](addrs.length);
        scores = new uint256[](addrs.length);
        for (uint256 i = 0; i < addrs.length; i++) {
            (bool c, uint256 s2, ) = checkAddressCompliance(addrs[i]);
            results[i] = c;
            scores[i] = s2;
        }
    }

    // ============ IComplianceEngine Interface ============
    function checkTransactionCompliance(
        address from,
        address to,
        uint256 amount,
        address token,
        uint256 deadline
    ) external whenNotPaused returns (bool isCompliant, uint8[] memory actionTypes) {
        // [P1-8 FIX] 预检路径不再修改状态；HOLD 不再被当作"合规"。
        if (deadline < block.timestamp)
            revert DeadlineExpired(deadline, block.timestamp);
        (IAssetCompliance.Decision d, ) = _assessTransferAuthorized(
            from,
            to,
            amount,
            token,
            deadline
        );
        isCompliant =
            d == IAssetCompliance.Decision.ALLOW ||
            d == IAssetCompliance.Decision.FLAG;
        actionTypes = new uint8[](1);
        actionTypes[0] = uint8(d);
    }

    function checkTransactionCompliance(
        address from,
        address to,
        uint256 amount,
        address token
    ) external whenNotPaused returns (bool isCompliant, uint8[] memory actionTypes) {
        // [P1-8 FIX] 预检路径不再修改状态；HOLD 不再被当作"合规"。
        (IAssetCompliance.Decision d, ) = _assessTransferAuthorized(
            from,
            to,
            amount,
            token,
            block.timestamp + 1 hours
        );
        isCompliant =
            d == IAssetCompliance.Decision.ALLOW ||
            d == IAssetCompliance.Decision.FLAG;
        actionTypes = new uint8[](1);
        actionTypes[0] = uint8(d);
    }

    /// @notice [P1-8 FIX] 带调用方鉴权的只读评估
    function _assessTransferAuthorized(
        address from,
        address to,
        uint256 amount,
        address token,
        uint256 deadline
    )
        internal
        view
        returns (IAssetCompliance.Decision decision, string memory reason)
    {
        if (
            msg.sender != from && !hasRole(OPERATOR_ROLE, msg.sender)
        ) revert UnauthorizedCaller(msg.sender);
        (decision, reason, ) = _assessTransfer(
            from,
            to,
            amount,
            token,
            deadline
        );
    }
}
