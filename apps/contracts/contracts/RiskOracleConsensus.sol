// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "./RiskOracleStorage.sol";

/**
 * @title RiskOracleConsensus
 * @notice RiskOracle 共识层 — 多预言机投票、确认计数、响应管理
 * @dev 继承 RiskOracleStorage，暴露 internal 函数供 RiskOracle 门面调用
 */
abstract contract RiskOracleConsensus is RiskOracleStorage {

    // H-04 FIX: 手动实现重入保护（避免引入新的继承链）
    uint256 private _reentrancyStatus;

    modifier nonReentrant() {
        require(_reentrancyStatus != 2, "ReentrancyGuard: reentrant call");
        _reentrancyStatus = 2;
        _;
        _reentrancyStatus = 1;
    }

    constructor() {
        _reentrancyStatus = 1;
    }

    /// @notice M-10 FIX: 最大授权预言机数量，防止 _resetConfirmations 等遍历操作的 gas 膨胀
    uint256 public constant MAX_ORACLES = 50;

    /// @notice P2 FIX: 链特定最小质押金额映射（替代固定常数）
    mapping(uint256 => uint256) public minStakeByChain;
    /// @notice P2 FIX: 默认质押金额（当链未配置时使用）
    uint256 public constant DEFAULT_MIN_STAKE = 1 ether;

    /// @notice H-5 FIX: 预言机质押金额映射
    mapping(address => uint256) public oracleStakes;
    /// @notice H-04 FIX: 预言机质押时间映射（防闪电贷）
    mapping(address => uint256) public stakeTime;
    /// @notice H-04 FIX: 最小质押时长（1天）
    uint256 public constant MIN_STAKE_DURATION = 1 days;

    // ============ Events ============
    event OracleStaked(address indexed oracle, uint256 amount);
    event OracleUnstaked(address indexed oracle, uint256 amount);
    event MinStakeUpdated(uint256 indexed chainId, uint256 minStake);

    /**
     * @notice P2 FIX: 设置特定链的最小质押金额
     * @param chainId_ 目标链 ID
     * @param minStake 最小质押金额（wei）
     */
    function _setMinStakeForChain(uint256 chainId_, uint256 minStake) internal {
        minStakeByChain[chainId_] = minStake;
        emit MinStakeUpdated(chainId_, minStake);
    }

    /**
     * @dev P2 FIX: 获取当前链的最小质押金额
     */
    function _getMinStakeAmount() internal view returns (uint256) {
        uint256 configured = minStakeByChain[block.chainid];
        return configured > 0 ? configured : DEFAULT_MIN_STAKE;
    }

    /**
     * @notice 添加授权预言机
     * @dev M-10 FIX: 检查 MAX_ORACLES 上限，防止 oracleList 无限增长
     * @dev [M-3 FIX] 当授权预言机达到 3 个且当前阈值低于 3 时，自动提升
     *      requiredOracleConfirmations 至 3。原实现默认阈值恒为 1：单节点
     *      即可改写任意地址风险分，"多预言机共识"名存实亡。自动提升保证
     *      冗余一旦存在，共识立即真实生效（治理仍可显式调整阈值）。
     */
    function _addAuthorizedOracle(address oracle) internal {
        if (oracle == address(0)) revert InvalidAddress();
        if (authorizedOracles[oracle]) return;

        // M-10 FIX: 限制预言机总数
        require(oracleList.length < MAX_ORACLES, "Max oracles reached");

        authorizedOracles[oracle] = true;
        oracleList.push(oracle);

        // [M-3 FIX] 冗余达标时自动启用真实共识
        if (requiredOracleConfirmations < 3 && oracleList.length >= 3) {
            requiredOracleConfirmations = 3;
            emit RequiredConfirmationsAutoAdjusted(3);
        }

        emit OracleAuthorized(oracle);
    }

    /**
     * @notice 移除授权预言机 (H-4: 自动收敛 requiredOracleConfirmations)
     * @return removed 是否成功移除
     */
    function _removeAuthorizedOracle(address oracle) internal returns (bool removed) {
        if (!authorizedOracles[oracle]) return false;

        authorizedOracles[oracle] = false;
        removed = true;

        for (uint256 i = 0; i < oracleList.length; i++) {
            if (oracleList[i] == oracle) {
                oracleList[i] = oracleList[oracleList.length - 1];
                oracleList.pop();
                break;
            }
        }

        // H-4: 自动收敛，防止死锁；空列表保留阈值 1，避免重新添加
        // 单个预言机后出现 requiredOracleConfirmations == 0 的零共识写入。
        uint256 minimumValidThreshold = oracleList.length == 0 ? 1 : oracleList.length;
        if (requiredOracleConfirmations > minimumValidThreshold) {
            requiredOracleConfirmations = minimumValidThreshold;
            emit RequiredConfirmationsAutoAdjusted(requiredOracleConfirmations);
        }

        emit OracleRevoked(oracle);
    }

    /**
     * @notice 设置所需的最小确认数 (L-1: 添加事件)
     */
    function _setRequiredConfirmations(uint256 confirmations) internal {
        require(confirmations > 0 && confirmations <= oracleList.length, "Invalid confirmation count");
        uint256 old = requiredOracleConfirmations;
        requiredOracleConfirmations = confirmations;
        emit RequiredConfirmationsUpdated(old, confirmations);
    }

    /**
     * @notice 设置智能合约白名单 (H-2: MEV 保护)
     */
    function _setSmartContractWhitelist(address contractAddr, bool whitelisted) internal {
        smartContractWhitelist[contractAddr] = whitelisted;
        emit SmartContractWhitelisted(contractAddr, whitelisted);
    }

    /**
     * @notice H-5 FIX: 预言机质押 ETH
     * @dev 质押金额用于防闪电贷保护，操作者必须质押至少 MIN_ORACLE_STAKE
     * @dev H-04 FIX: 记录质押时间，用于最小质押时长检查
     */
    function stake() external payable nonReentrant {
        if (oracleStakes[msg.sender] == 0) {
            stakeTime[msg.sender] = block.timestamp;
        }
        oracleStakes[msg.sender] += msg.value;
        emit OracleStaked(msg.sender, msg.value);

        // [P1-7 FIX] 罚没欠款结算：先前因余额不足而未能全额执行的罚没记在
        //   slashDebt 上。新增质押必须先偿还欠款（转入治理金库），
        //   否则「投票 -> 取回质押 -> 再罚没」的规避路径依然成立。
        uint256 debt = slashDebt[msg.sender];
        if (debt > 0) {
            uint256 pay = debt < oracleStakes[msg.sender] ? debt : oracleStakes[msg.sender];
            oracleStakes[msg.sender] -= pay;
            slashDebt[msg.sender] = debt - pay;
            address treasury = slashTreasury;
            if (treasury != address(0) && pay > 0) {
                (bool ok, ) = payable(treasury).call{value: pay}("");
                // [AUDIT 2026-12-12] 原实现在 !ok 分支里先把 oracleStakes / slashDebt
                //   恢复原值再 revert —— revert 本就回滚本调用全部状态变更，那两行是
                //   死代码，同时构成 slither reentrancy-eth 的「外部调用后写状态」判据
                //   （High，--max-high 0 门禁直接失败）。删除后行为不变。
                if (!ok) {
                    revert("ETH transfer failed");
                }
            }
            emit OracleStakeSlashed(msg.sender, pay, "slash debt settlement");
        }
    }

    /**
     * @notice H-5 FIX: 预言机提取质押 ETH
     * @dev L-12 FIX: 使用 .call 替代 .transfer，避免智能合约接收方因 2300 gas 限制而失败
     * @dev [P1-7 FIX] 提取锁：质押至少持有 MIN_STAKE_DURATION，且最后一次投票后
     *      也需等待 MIN_STAKE_DURATION。原实现可即时全额提取，治理罚没因此无法执行
     *      （L-13 引入的 slash 形同虚设），且「已质押 >= 1 ETH」在写入档案的瞬间并不成立。
     * @param amount 提取金额
     */
    function unstake(uint256 amount) external nonReentrant {
        require(oracleStakes[msg.sender] >= amount, "Insufficient stake balance");
        require(
            block.timestamp >= stakeTime[msg.sender] + MIN_STAKE_DURATION,
            "Stake lock period not elapsed"
        );
        if (lastVoteTime[msg.sender] != 0) {
            require(
                block.timestamp >= lastVoteTime[msg.sender] + MIN_STAKE_DURATION,
                "Unstake cooldown after vote"
            );
        }
        oracleStakes[msg.sender] -= amount;
        (bool success, ) = payable(msg.sender).call{value: amount}("");
        require(success, "ETH transfer failed");
        emit OracleUnstaked(msg.sender, amount);
    }

    /// @notice [L-13 FIX] 罚没金库（治理多签），默认未配置时禁止罚没
    /// @dev 管理入口见 RiskOracle 门面合约（setSlashTreasury / slashOracleStake，
    ///      ADMIN_ROLE + OZ onlyRole；本层无角色系统）
    address public slashTreasury;

    event SlashTreasuryUpdated(address indexed oldTreasury, address indexed newTreasury);
    event OracleStakeSlashed(address indexed oracle, uint256 amount, string reason);

    /// @notice [P1-7 FIX] 未执行的罚没欠款（余额不足时的差额）
    mapping(address => uint256) public slashDebt;
    /// @notice [P1-7 FIX] 预言机最后一次投票时间（提取冷却基准）
    mapping(address => uint256) public lastVoteTime;

    event OracleSlashDebtRecorded(address indexed oracle, uint256 amount);

    /**
     * @notice [L-13 FIX] 罚没预言机质押的内部执行（转入治理金库，而非销毁）
     * @dev 由 RiskOracle 门面的 slashOracleStake(ADMIN_ROLE) 调用；
     *      金额以当前质押余额为上限。
     * @dev [P1-7 FIX] 余额不足时不再 revert：差额记入 slashDebt 欠款，
     *      后续质押时自动偿还。否则「先 unstake 再罚没」会让罚没永久失效。
     */
    function _slashOracleStake(address oracle, uint256 amount, string calldata reason)
        internal nonReentrant
    {
        if (slashTreasury == address(0)) revert InvalidAddress();
        uint256 stakeBalance = oracleStakes[oracle];
        uint256 slashAmount = amount > stakeBalance ? stakeBalance : amount;
        if (slashAmount == 0) {
            slashDebt[oracle] += amount;
            emit OracleStakeSlashed(oracle, 0, reason);
            emit OracleSlashDebtRecorded(oracle, amount);
            return;
        }
        uint256 unpaid = amount - slashAmount;
        if (unpaid > 0) {
            slashDebt[oracle] += unpaid;
            emit OracleSlashDebtRecorded(oracle, unpaid);
        }
        oracleStakes[oracle] = stakeBalance - slashAmount;
        (bool success, ) = payable(slashTreasury).call{value: slashAmount}("");
        require(success, "ETH transfer failed");
        emit OracleStakeSlashed(oracle, slashAmount, reason);
    }

    /**
     * @dev 修复 C-1: 防止同一预言机重复投票
     * @dev 修复 H-1: score 类型收紧为 uint8
     * @dev 修复 H-2: 真正的 MEV / 闪电贷保护
     * @dev 修复 M-2: 输入校验
     */
    function _submitOracleResponse(
        address account,
        uint8 score,
        uint8 tier,
        bool isSanctioned,
        uint256 deadline
    ) internal {
        // M-2: 输入校验
        if (account == address(0)) revert InvalidAddress();
        if (uint256(tier) > uint256(type(RiskRegistry.RiskTier).max)) revert InvalidTier(tier);

        // H-2: 强制 deadline 校验（不再允许 deadline == 0 跳过）
        if (block.timestamp > deadline) {
            revert DeadlineExpired(deadline, block.timestamp);
        }

        // H-5 FIX: 基于质押的防闪电贷机制 — 使用链特定质押金额
        uint256 minStake = _getMinStakeAmount();
        if (oracleStakes[msg.sender] < minStake) {
            revert InsufficientStake(msg.sender, oracleStakes[msg.sender], minStake);
        }

        // H-04 FIX: 检查最小质押时长，防止闪电贷后立即投票
        if (block.timestamp < stakeTime[msg.sender] + MIN_STAKE_DURATION) {
            revert InsufficientStake(msg.sender, block.timestamp - stakeTime[msg.sender], MIN_STAKE_DURATION);
        }

        // H-2: same-block 调用保护
        if (block.number <= lastUpdateBlock[account] + UPDATE_DELAY_BLOCKS) {
            revert UpdateTooSoon(account);
        }
        lastUpdateBlock[account] = block.number;
        // [P1-7 FIX] 记录本次投票时间，作为提取冷却的基准。
        lastVoteTime[msg.sender] = block.timestamp;

        // 计算响应哈希
        bytes32 responseHash = keccak256(
            abi.encodePacked(account, score, tier, isSanctioned)
        );

        // C-1 关键修复: 同一预言机对同一 account 只能有一张有效票
        // 若已有旧票，先撤销旧票再投新票
        bytes32 prevHash = oracleResponses[account][msg.sender];
        if (prevHash != bytes32(0)) {
            // [AUDIT 2026-12-07] 原实现无条件 `responseConfirmations[account][prevHash]--`：
            // _removeAuthorizedOracle 移除预言机时不清 oracleResponses[account][oracle]，
            // 而本函数下方的 delete responseConfirmations[account][h] 与本计数共享同一映射，
            // 计数可能已为 0 → Solidity 0.8 下溢 panic(0x11)，整笔投票 revert。递减前先判 > 0。
            if (responseConfirmations[account][prevHash] > 0) {
                responseConfirmations[account][prevHash]--;
            }
            emit OracleResponseRevoked(msg.sender, account, prevHash);
        }

        // 写入新响应。累计计数仅用于审计；达成共识时必须重新统计当前仍获授权
        // 的预言机，确保被移除地址的历史投票不再影响风险档案。
        oracleResponses[account][msg.sender] = responseHash;
        responseConfirmations[account][responseHash]++;
        uint256 currentConfirmations = 0;
        for (uint256 i = 0; i < oracleList.length; i++) {
            if (oracleResponses[account][oracleList[i]] == responseHash) {
                currentConfirmations++;
            }
        }

        emit OracleResponseReceived(msg.sender, account, responseHash, currentConfirmations);

        // [AUDIT FIX 2026-09-18 R3-M3] confirmedUpdates 一旦置位永久吞掉后续
        // 更新（无自动复位路径，必须 ADMIN 手动 resetConfirmations → 运营单点）。
        // 提案内容变化（新 responseHash 首次出现）时自动复位，重新走共识。
        if (confirmedUpdates[account] && currentConfirmations == 1) {
            confirmedUpdates[account] = false;
        }

        // 检查是否达到所需确认数
        if (currentConfirmations >= requiredOracleConfirmations && !confirmedUpdates[account]) {
            // H-02 FIX: Enforce updateCooldown before registry update
            if (lastUpdateTime[account] != 0 && block.timestamp - lastUpdateTime[account] < updateCooldown) {
                revert UpdateCooldownActive(account);
            }
            confirmedUpdates[account] = true;
            lastUpdateTime[account] = block.timestamp;

            bytes32[] memory emptyTags = new bytes32[](0);
            // H-1: 不再截断，直接使用 uint8
            // [L-6 FIX] 以确认比例填充置信度（3/5 节点确认 → 60），
            // 替代 registry 内硬编码的 100
            uint8 confidence = uint8(
                (currentConfirmations * 100) / (oracleList.length == 0 ? 1 : oracleList.length)
            );
            riskRegistry.updateRiskProfileWithConfidence(
                account,
                score,
                RiskRegistry.RiskTier(tier),
                emptyTags,
                isSanctioned,
                confidence
            );

            emit MultiOracleUpdateConfirmed(account, responseHash, currentConfirmations);
            emit RiskProfileUpdated(bytes32(0), account, score, tier, isSanctioned);
        }
    }

    /**
     * @notice 重置地址的确认状态
     * @dev C-2 修复: 彻底清理 responseConfirmations
     * @dev M-10 NOTE: 循环受 MAX_ORACLES (50) 上限保护，已在 _addAuthorizedOracle 中强制
     */
    function _resetConfirmations(address account) internal {
        confirmedUpdates[account] = false;

        for (uint256 i = 0; i < oracleList.length; i++) {
            address o = oracleList[i];
            bytes32 h = oracleResponses[account][o];
            if (h != bytes32(0)) {
                // C-2: 清理计票
                delete responseConfirmations[account][h];
            }
            delete oracleResponses[account][o];
        }

        emit ConfirmationsReset(account);
    }
}
