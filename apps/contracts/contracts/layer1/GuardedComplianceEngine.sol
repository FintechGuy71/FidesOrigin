// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "../interfaces/IPreTransactionGuard.sol";
import "../interfaces/IAssetCompliance.sol";

/**
 * @title GuardedComplianceEngine
 * @notice 集成 PreTransactionGuard 的增强版合规引擎
 * @dev 在现有 ComplianceEngine 基础上添加零Gas预交易拦截
 */
contract GuardedComplianceEngine is IAssetCompliance {
    
    IPreTransactionGuard public guard;
    bool public guardEnabled;
    address public fallbackEngine;
    address public admin;
    /// @notice [L-14 FIX] 下游引擎不可用时的失败语义（默认 fail-closed）
    bool public fallbackFailClosed = true;

    event FallbackFailClosedUpdated(bool enabled);
    
    uint256 public totalGuardChecks;
    uint256 public totalGuardBlocks;
    
    event GuardCheck(address indexed from, address indexed to, uint8 guardAction, uint256 riskScore);
    event GuardBlock(address indexed from, address indexed to, uint256 riskScore, string reason);
    event GuardSet(address indexed guard);
    event GuardEnabled(bool enabled);
    
    error Unauthorized();
    /// @dev [AUDIT 2026-12-07] 零地址 guard 会让 checkGuardWithAmount 静默 fail-open。
    error InvalidGuard();
    error GuardBlocked(address from, address to, uint256 riskScore, string reason);
    
    modifier onlyAdmin() {
        if (msg.sender != admin) revert Unauthorized();
        _;
    }
    
    /// @dev [AUDIT 2026-12-07] 原构造器不校验 _guard：零地址 guard 配合
    ///      guardEnabled = true 会让 checkGuardWithAmount 首行直接
    ///      `return (Decision.ALLOW, "Guard disabled")`，即未配置 guard 的引擎
    ///      静默放行一切，与 setFallbackFailClosed 默认 fail-closed 的语义自相矛盾。
    constructor(address _guard, address _fallback) {
        if (_guard == address(0)) revert InvalidGuard();
        admin = msg.sender;
        guard = IPreTransactionGuard(_guard);
        fallbackEngine = _fallback;
        guardEnabled = true;
    }
    
    /**
     * @notice 预交易 Guard 检查
     * @dev [F-03/N-15 FIX R2] 携带真实金额与代币地址（原实现 value:0/token:0/data:"" 空转）
     */
    function checkGuard(address from, address to) 
        public 
        view 
        returns (Decision decision, string memory reason) 
    {
        return checkGuardWithAmount(from, to, 0, address(0));
    }

    /**
     * @notice [F-03/N-15 FIX R2] 携带完整交易参数的 Guard 检查
     */
    function checkGuardWithAmount(address from, address to, uint256 amount, address token)
        public
        view
        returns (Decision decision, string memory reason)
    {
        if (!guardEnabled || address(guard) == address(0)) {
            return (Decision.ALLOW, "Guard disabled");
        }
        
        IPreTransactionGuard.TransactionIntent memory intent = IPreTransactionGuard.TransactionIntent({
            from: from,
            to: to,
            value: token == address(0) ? amount : 0,
            token: token,
            data: abi.encode(amount),
            chainId: block.chainid
        });
        
        IPreTransactionGuard.RiskAssessment memory result = guard.assessTransaction(intent);
        
        if (result.action == IPreTransactionGuard.Action.BLOCK) {
            return (Decision.BLOCK, result.reason);
        }
        if (result.action == IPreTransactionGuard.Action.WARN) {
            return (Decision.FLAG, result.reason);
        }
        
        return (Decision.ALLOW, result.reason);
    }
    
    /**
     * @notice 转账前合规检查 (IAssetCompliance 接口)
     */
    function validateTransfer(
        address from,
        address to,
        uint256 amount,
        address token
    ) external view override returns (Decision decision, string memory reason) {
        // [F-03 FIX R2] 传递真实金额与代币
        (Decision guardDecision, string memory guardReason) = checkGuardWithAmount(from, to, amount, token);

        if (guardDecision == Decision.BLOCK) {
            return (Decision.BLOCK, string(abi.encodePacked("Guard: ", guardReason)));
        }

        if (fallbackEngine != address(0)) {
            try IAssetCompliance(fallbackEngine).validateTransfer(from, to, amount, token)
                returns (Decision d, string memory r)
            {
                if (d == Decision.BLOCK) return (d, r);
                if (guardDecision == Decision.FLAG) return (Decision.FLAG, guardReason);
                return (d, r);
            } catch {
                // [L-14 FIX] 失败语义显式化且默认 fail-closed：
                // 合规产品中下游引擎不可用时静默放行（原 FLAG 降级）等同于
                // 把引擎变成可选组件。fallbackFailClosed=true（默认）返回 BLOCK，
                // 需要可用性优先的部署可由 admin 显式关闭。
                if (fallbackFailClosed) {
                    return (Decision.BLOCK, "Fallback compliance engine unavailable (fail-closed)");
                }
                return (Decision.FLAG, "Fallback check failed");
            }
        }

        return (guardDecision, guardReason);
    }
    
    /**
     * @notice preTransferHook 兼容接口
     * @dev [F-03 FIX R2] 传递真实金额（接口不含代币参数，按 ETH 语义传递 value）
     */
    function preTransferHook(address from, address to, uint256 amount) external view override {
        (Decision d, string memory reason) = checkGuardWithAmount(from, to, amount, address(0));
        if (d == Decision.BLOCK) {
            revert GuardBlocked(from, to, 100, reason);
        }
    }
    
    /**
     * @notice 转账后钩子
     * @dev [N-15 FIX R2] 原空实现静默丢弃记账行为。改为转发 fallbackEngine 的
     *      postTransferHook（含其授权校验与 TransferRecorded 事件），失败不阻断转账。
     */
    function postTransferHook(address from, address to, uint256 amount, bool success) external override {
        if (fallbackEngine != address(0)) {
            try IAssetCompliance(fallbackEngine).postTransferHook(from, to, amount, success) {
                // forwarded
            } catch {
                // fallback 不可用时静默降级（不阻断主转账流程）
            }
        }
    }
    
    /**
     * @notice 批量检查
     */
    function checkBatch(address[] calldata fromList, address[] calldata toList)
        external
        view
        returns (Decision[] memory decisions, string[] memory reasons)
    {
        require(fromList.length == toList.length, "Length mismatch");
        decisions = new Decision[](fromList.length);
        reasons = new string[](fromList.length);
        
        for (uint i = 0; i < fromList.length; i++) {
            (decisions[i], reasons[i]) = checkGuard(fromList[i], toList[i]);
        }
    }
    
    // ============ 管理函数 ============
    
    function setGuard(address _guard) external onlyAdmin {
        // [AUDIT 2026-12-07] 与构造器一致：零地址会让 checkGuardWithAmount 静默
        // 返回 ALLOW（fail-open）。要停用 guard 请用 setGuardEnabled(false)。
        if (_guard == address(0)) revert InvalidGuard();
        guard = IPreTransactionGuard(_guard);
        emit GuardSet(_guard);
    }
    
    function setGuardEnabled(bool enabled) external onlyAdmin {
        guardEnabled = enabled;
        emit GuardEnabled(enabled);
    }
    
    function setFallbackEngine(address _fallback) external onlyAdmin {
        fallbackEngine = _fallback;
    }

    /// @notice [L-14 FIX] 设置下游引擎不可用时的失败语义
    /// @dev true（默认）= fail-closed（BLOCK）；false = 降级 FLAG（可用性优先）
    function setFallbackFailClosed(bool enabled) external onlyAdmin {
        fallbackFailClosed = enabled;
        emit FallbackFailClosedUpdated(enabled);
    }

    function transferAdmin(address newAdmin) external onlyAdmin {
        if (newAdmin == address(0)) revert Unauthorized();
        admin = newAdmin;
    }
    
    // ============ IAssetCompliance 其他接口 ============
    
    function getAddressRisk(address account) external view override returns (RiskProfile memory) {
        IPreTransactionGuard.RiskAssessment memory r = guard.assessAddress(account);
        
        RiskTier tier = RiskTier.UNKNOWN;
        if (r.riskScore >= 80) tier = RiskTier.CRITICAL;
        else if (r.riskScore >= 50) tier = RiskTier.HIGH;
        else if (r.riskScore >= 20) tier = RiskTier.MEDIUM;
        else if (r.riskScore > 0) tier = RiskTier.LOW;
        
        bytes32[] memory tags = new bytes32[](0);
        
        return RiskProfile({
            riskScore: uint8(r.riskScore),
            tier: tier,
            tags: tags,
            lastUpdated: r.assessmentTime,
            isSanctioned: r.sanctioned
        });
    }
    
    function isSanctioned(address account) external view override returns (bool) {
        IPreTransactionGuard.RiskAssessment memory r = guard.assessAddress(account);
        // [P1-9 FIX] 原实现返回 r.riskScore >= 100：受制裁地址的真实风险分可以低于 100
        //      （RiskRegistry 的 sanctioned 位与 riskScore 相互独立），于是受制裁地址被
        //      报告为"未受制裁"——与同一产品的 BLOCK 判定路径自相矛盾。
        //      改用 guard 显式返回的 sanctioned 标志。
        return r.sanctioned;
    }
    
    function getRiskTier(address account) external view override returns (RiskTier) {
        IPreTransactionGuard.RiskAssessment memory r = guard.assessAddress(account);
        if (r.riskScore >= 80) return RiskTier.CRITICAL;
        if (r.riskScore >= 50) return RiskTier.HIGH;
        if (r.riskScore >= 20) return RiskTier.MEDIUM;
        if (r.riskScore > 0) return RiskTier.LOW;
        return RiskTier.UNKNOWN;
    }
    
    function getIssuerPolicy(address) external pure override returns (IssuerPolicy memory) {
        return IssuerPolicy(0, 0, false, false, false, false, 0, new address[](0));
    }
    
    function getDailySpent(address, address) external pure override returns (uint256) {
        return 0;
    }
}
