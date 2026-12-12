// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import "../interfaces/IDiamondCut.sol";
import "../libraries/LibDiamond.sol";

/**
 * @title DiamondCutFacet
 * @notice M-01 FIX: DiamondCut 添加时间锁包装
 * @dev 所有 diamondCut 操作必须经过 propose -> execute 两步流程
 */
contract DiamondCutFacet is IDiamondCut {

    /// @notice M-01 FIX: DiamondCut 时间锁延迟（48小时）
    uint256 public constant DIAMONDCUT_DELAY = 48 hours;

    /// @notice C-03 FIX: 提案状态枚举
    enum ProposalStatus { Pending, Cancelled }

    /// @notice C-03 FIX: 提案信息
    struct Proposal {
        uint256 executeAfter;
        ProposalStatus status;
    }

    /// @dev [02-P2-8 FIX] 提案表原先声明在 slot 0，与 AdminFacet 的
    ///      pendingWithdrawalTo/Amount/ExecuteAfter（同样从 slot 0 起）共用 Diamond 存储空间。
    ///      mapping 的数据落在 keccak(key, slot) 派生槽，密码学上不会与 raw slot 0 碰撞，
    ///      因此当前无数据损坏；但两个 facet 各自把 slot 0 当首个存储槽是布局隐患
    ///      ——任一方新增状态变量即会真实碰撞。改为与 BaseFacet / LibComplianceStorage
    ///      一致的 keccak 命名空间槽，彻底消除该隐患。
    bytes32 constant DIAMOND_CUT_STORAGE_POSITION =
        keccak256("fidesorigin.diamond.cut.facet.storage");

    struct DiamondCutStorage {
        mapping(bytes32 => Proposal) proposals;
    }

    function _diamondCutStorage()
        private
        pure
        returns (DiamondCutStorage storage ds)
    {
        bytes32 position = DIAMOND_CUT_STORAGE_POSITION;
        assembly {
            ds.slot := position
        }
    }

    /// @notice [02-P2-8 FIX] 保留原 public mapping 自动生成的 getter 选择器与返回形状
    /// @dev packages/sdk 的 ABI 依赖 diamondCutProposals(bytes32) -> (uint256, uint8)
    function diamondCutProposals(bytes32 proposalHash)
        external
        view
        returns (uint256 executeAfter, ProposalStatus status)
    {
        Proposal memory p = _diamondCutStorage().proposals[proposalHash];
        return (p.executeAfter, p.status);
    }

    // ============ Events ============
    event DiamondCutProposed(bytes32 indexed proposalHash, uint256 executeAfter);
    event DiamondCutExecuted(bytes32 indexed proposalHash);

    // ============ Errors ============
    error NoProposalFound(bytes32 proposalHash);
    error TimelockNotExpired(bytes32 proposalHash, uint256 executeAfter);

    /**
     * @notice M-01 FIX: 提案 DiamondCut 操作
     * @param _diamondCut  facet 切割配置
     * @param _init        初始化合约地址
     * @param _calldata    初始化调用数据
     */
    function proposeDiamondCut(
        FacetCut[] calldata _diamondCut,
        address _init,
        bytes calldata _calldata
    ) external {
        LibDiamond.enforceIsContractOwner();
        bytes32 proposalHash = keccak256(abi.encode(_diamondCut, _init, _calldata));
        uint256 executeAfter = block.timestamp + DIAMONDCUT_DELAY;
        _diamondCutStorage().proposals[proposalHash] = Proposal(
            executeAfter,
            ProposalStatus.Pending
        );
        emit DiamondCutProposed(proposalHash, executeAfter);
    }

    /**
     * @notice M-01 FIX: 执行已提案的 DiamondCut（时间锁到期后）
     * @param _diamondCut  facet 切割配置
     * @param _init        初始化合约地址
     * @param _calldata    初始化调用数据
     */
    function diamondCut(
        FacetCut[] calldata _diamondCut,
        address _init,
        bytes calldata _calldata
    ) external override {
        LibDiamond.enforceIsContractOwner();

        DiamondCutStorage storage ds = _diamondCutStorage();
        bytes32 proposalHash = keccak256(abi.encode(_diamondCut, _init, _calldata));
        Proposal memory proposal = ds.proposals[proposalHash];
        if (proposal.executeAfter == 0) {
            revert NoProposalFound(proposalHash);
        }
        if (proposal.status == ProposalStatus.Cancelled) {
            revert NoProposalFound(proposalHash);
        }
        if (block.timestamp < proposal.executeAfter) {
            revert TimelockNotExpired(proposalHash, proposal.executeAfter);
        }

        delete ds.proposals[proposalHash];
        emit DiamondCutExecuted(proposalHash);

        LibDiamond.diamondCut(_diamondCut, _init, _calldata);
    }

    /**
     * @notice C-03 FIX: 取消已提案的 DiamondCut
     * @param proposalHash 提案哈希
     */
    function cancelDiamondCutProposal(bytes32 proposalHash) external {
        LibDiamond.enforceIsContractOwner();
        Proposal storage proposal = _diamondCutStorage().proposals[
            proposalHash
        ];
        if (proposal.executeAfter == 0) {
            revert NoProposalFound(proposalHash);
        }
        proposal.status = ProposalStatus.Cancelled;
    }
}
