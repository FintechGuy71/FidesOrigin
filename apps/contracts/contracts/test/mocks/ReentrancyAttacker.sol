// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/token/ERC20/IERC20.sol";

interface IQuarantineVault {
    function deposit(
        address originalOwner,
        address token,
        uint256 amount,
        bytes32 reasonHash
    ) external returns (bytes32 recordId);
}

/**
 * @title ReentrancyAttacker
 * @notice Malicious contract that attempts reentrancy on QuarantineVault.deposit
 * @dev Implements IERC20 with a callback hook to trigger reentrancy
 */
contract ReentrancyAttacker {
    IQuarantineVault public vault;
    uint256 public attackCount;
    uint256 public constant MAX_ATTACKS = 3;

    /// @notice [AUDIT 2026-12-07 03-P2-8] 攻击用的回调代币；重入调用由它发起
    ReentrantERC20 public token;

    /// @notice [AUDIT 2026-12-07 03-P2-8] 外层 deposit 实际创建的 recordId
    bytes32 public lastRecordId;

    constructor(address _vault) {
        vault = IQuarantineVault(_vault);
        token = new ReentrantERC20();
    }

    /**
     * @notice 真实执行一次「存款期间重入存款」的攻击
     * @dev [AUDIT 2026-12-07 03-P2-8] 原实现是空函数体，attackCount / MAX_ATTACKS 是死状态：
     *      任何用它断言 QuarantineVault.deposit 抗重入的测试都证明不了任何东西（虚假保证）。
     *      现在把 ReentrantERC20 的回调与 attack() 接起来：token 在 transferFrom 期间回调
     *      vault.deposit(...)。该内层调用由 token 合约发起，因此测试必须给 token 授予
     *      QUARANTINE_ROLE，才能真正穿过角色检查抵达 nonReentrant。
     *      预期：内层被 nonReentrant 拒绝（token.lastCallbackSuccess() == false），
     *      外层只产生一条记录，金额与余额都只记一次。
     * @param originalOwner 写进隔离记录的原持有人（仅元数据，不影响转账来源）
     * @param amount 攻击金额
     */
    function attack(address originalOwner, uint256 amount) external {
        attackCount = 0;
        token.setCallback(
            address(vault),
            abi.encodeCall(IQuarantineVault.deposit, (originalOwner, address(token), amount, bytes32(0)))
        );
        token.approve(address(vault), amount);
        lastRecordId = vault.deposit(originalOwner, address(token), amount, bytes32(0));
        token.setCallback(address(0), "");
        attackCount = token.callbackAttempts();
        require(attackCount <= MAX_ATTACKS, "attack exceeded bound");
    }

    receive() external payable {}
}

/**
 * @title ReentrantERC20
 * @notice ERC20 token that calls back into a target during transfer
 * @dev Used with ReentrancyAttacker to test reentrancy protection
 */
contract ReentrantERC20 is IERC20 {
    string public name = "ReentrantToken";
    string public symbol = "RNT";
    uint8 public decimals = 18;
    uint256 public totalSupply;

    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    address public callbackTarget;
    bytes public callbackData;
    bool public attacking;

    /// @notice [AUDIT 2026-12-07 03-P2-8] 回调实际触发次数（供攻击方与测试断言）
    uint256 public callbackAttempts;

    /// @notice [AUDIT 2026-12-07 03-P2-8] 最近一次回调是否成功（false = 重入被拒）
    bool public lastCallbackSuccess;

    constructor() {
        totalSupply = 1_000_000 * 10 ** 18;
        balanceOf[msg.sender] = totalSupply;
    }

    function mint(address to, uint256 amount) external {
        totalSupply += amount;
        balanceOf[to] += amount;
    }

    function setCallback(address _target, bytes calldata _data) external {
        callbackTarget = _target;
        callbackData = _data;
    }

    function transfer(address to, uint256 amount) external override returns (bool) {
        _transfer(msg.sender, to, amount);
        return true;
    }

    function approve(address spender, uint256 amount) external override returns (bool) {
        allowance[msg.sender][spender] = amount;
        return true;
    }

    function transferFrom(address from, address to, uint256 amount) external override returns (bool) {
        require(allowance[from][msg.sender] >= amount, "insufficient allowance");
        allowance[from][msg.sender] -= amount;
        _transfer(from, to, amount);
        return true;
    }

    function _transfer(address from, address to, uint256 amount) internal {
        require(balanceOf[from] >= amount, "insufficient balance");
        balanceOf[from] -= amount;
        balanceOf[to] += amount;

        // Reentrancy hook: if we're the vault and callback is set, call back
        if (to == callbackTarget && callbackTarget != address(0) && !attacking) {
            attacking = true;
            callbackAttempts += 1;
            (bool success, ) = callbackTarget.call(callbackData);
            // [AUDIT 2026-12-07 03-P2-8] 记录结果而不是丢弃：攻击方与测试需要据此
            //   断言「重入确实发生过，且被拒绝」，而不是只知道调用过。
            lastCallbackSuccess = success;
            attacking = false;
        }
    }
}
