// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {MerkleProof} from "@openzeppelin/contracts/utils/cryptography/MerkleProof.sol";

/// @notice Local-only, read-only comparison of attested facts. Holds no assets and owns no privileges.
/// @dev A channel has its own authorities, release sequence and policy. No transport is trusted.
contract PilotFactMirror is EIP712 {
    struct Channel {
        uint256 sourceChain;
        uint256 targetChain;
        address sourceSender;
        address targetRegistry;
        bytes32 dataDomain;
    }

    struct Authority {
        address finalizer;
        address reviewer;
        address[3] witnesses;
        bytes32 policyHash;
    }

    struct Fact {
        bytes32 channelId;
        uint64 epoch;
        uint64 nonce;
        uint64 version;
        uint64 sourceBlock;
        bytes32 sourceBlockHash;
        bytes32 root;
        bytes32 manifestHash;
        uint64 observedAt;
        uint64 expiresAt;
    }

    struct Proof {
        uint64 finalizedAt;
        bytes finalitySignature;
        bytes reviewSignature;
        bytes[2] signatures;
    }

    uint64 public constant MAX_AGE = 26 hours;
    bytes32 private constant FACT_TYPEHASH =
        keccak256(
            "Fact(bytes32 channelId,uint64 epoch,uint64 nonce,uint64 version,uint64 sourceBlock,bytes32 sourceBlockHash,bytes32 root,bytes32 manifestHash,uint64 observedAt,uint64 expiresAt)"
        );
    bytes32 private constant FINALITY_TYPEHASH =
        keccak256("Finality(bytes32 factHash,uint64 finalizedAt)");
    bytes32 private constant REVIEW_TYPEHASH =
        keccak256("LocalReview(bytes32 factHash,bytes32 policyHash)");

    address public immutable GOVERNOR;
    address public immutable GUARDIAN;
    mapping(bytes32 id => uint64) public epoch;
    mapping(bytes32 id => bool) public paused;
    mapping(bytes32 id => Authority) private _authorities;
    mapping(bytes32 id => Fact) private _latest;
    mapping(bytes32 id => mapping(uint64 nonce => bytes32 digest)) public acceptedDigest;

    event ChannelConfigured(bytes32 indexed channelId, uint64 epoch, bytes32 policyHash);
    event ChannelPaused(bytes32 indexed channelId, uint64 epoch);
    event FactRecorded(
        bytes32 indexed channelId,
        uint64 indexed nonce,
        uint64 version,
        bytes32 root,
        bool active
    );

    error UnsupportedChain();
    error Unauthorized();
    error InvalidChannel();
    error InvalidAuthorities();
    error Unavailable();
    error InvalidQuorum();
    error InvalidFinality();
    error InvalidReview();
    error InvalidFact();
    error SequenceGap(uint64 expected, uint64 received);
    error ConflictingReplay();

    constructor(address guardian) EIP712("FidesOrigin Fact Mirror", "1") {
        if (block.chainid != 31337) revert UnsupportedChain();
        if (guardian == address(0) || guardian == msg.sender) revert InvalidAuthorities();
        GOVERNOR = msg.sender;
        GUARDIAN = guardian;
    }

    function configure(
        Channel calldata channel,
        address finalizer,
        address reviewer,
        address[3] calldata witnesses,
        bytes32 policyHash
    ) external {
        if (msg.sender != GOVERNOR) revert Unauthorized();
        if (
            channel.sourceChain == 0 ||
            channel.sourceChain == block.chainid ||
            channel.targetChain != block.chainid ||
            channel.sourceSender == address(0) ||
            channel.targetRegistry != address(this) ||
            channel.dataDomain == bytes32(0) ||
            policyHash == bytes32(0)
        ) revert InvalidChannel();
        bytes32 id = keccak256(abi.encode(channel));
        if (epoch[id] != 0 && !paused[id]) revert InvalidChannel();
        address[5] memory actors = [finalizer, reviewer, witnesses[0], witnesses[1], witnesses[2]];
        for (uint256 i = 0; i < actors.length; ++i) {
            if (actors[i] == address(0) || actors[i] == GOVERNOR || actors[i] == GUARDIAN) {
                revert InvalidAuthorities();
            }
            for (uint256 j = 0; j < i; ++j) {
                if (actors[i] == actors[j]) revert InvalidAuthorities();
            }
        }
        _authorities[id] = Authority(finalizer, reviewer, witnesses, policyHash);
        ++epoch[id];
        paused[id] = false;
        emit ChannelConfigured(id, epoch[id], policyHash);
    }

    function pause(bytes32 id) external {
        if (msg.sender != GOVERNOR && msg.sender != GUARDIAN) revert Unauthorized();
        if (epoch[id] == 0 || paused[id]) revert InvalidChannel();
        paused[id] = true;
        emit ChannelPaused(id, epoch[id]);
    }

    function authority(bytes32 id) external view returns (Authority memory) {
        if (epoch[id] == 0) revert InvalidChannel();
        return _authorities[id];
    }

    /// @notice For reconciliation only. Use current() before relying on a live fact.
    function lastNonce(bytes32 id) external view returns (uint64) {
        return _latest[id].nonce;
    }

    function current(bytes32 id) public view returns (Fact memory) {
        Fact memory fact = _latest[id];
        if (
            paused[id] ||
            fact.nonce == 0 ||
            fact.epoch != epoch[id] ||
            block.timestamp >= fact.expiresAt
        ) {
            revert Unavailable();
        }
        return fact;
    }

    /// @notice A false result only means membership was not proven in this channel's current root.
    function verify(
        bytes32 id,
        bytes32 leaf,
        bytes32[] calldata proof
    ) external view returns (bool) {
        return MerkleProof.verifyCalldata(proof, current(id).root, leaf);
    }

    function submit(Fact calldata fact, Proof calldata proof) external returns (bool) {
        return _record(fact, proof, false);
    }

    /// @notice Fill a gap with signed expired history. No older or expired root remains usable.
    function recoverExpired(Fact calldata fact, Proof calldata proof) external returns (bool) {
        return _record(fact, proof, true);
    }

    function _record(
        Fact calldata fact,
        Proof calldata proof,
        bool historical
    ) private returns (bool) {
        bytes32 id = fact.channelId;
        if (paused[id]) revert Unavailable();
        if (epoch[id] == 0 || fact.epoch != epoch[id]) revert InvalidChannel();
        if (
            fact.nonce == 0 ||
            fact.version == 0 ||
            fact.sourceBlock == 0 ||
            fact.sourceBlockHash == bytes32(0) ||
            fact.manifestHash == bytes32(0) ||
            fact.root == bytes32(0) ||
            fact.observedAt == 0 ||
            fact.observedAt > block.timestamp ||
            fact.expiresAt <= fact.observedAt ||
            (fact.expiresAt <= block.timestamp) != historical ||
            fact.expiresAt - fact.observedAt > MAX_AGE
        ) {
            revert InvalidFact();
        }
        bytes32 digest = _hashTypedDataV4(keccak256(abi.encode(FACT_TYPEHASH, fact)));
        _verifyAttestations(digest, fact, proof);
        bytes32 accepted = acceptedDigest[id][fact.nonce];
        if (accepted != bytes32(0)) {
            if (accepted != digest) revert ConflictingReplay();
            return false;
        }
        Fact storage last = _latest[id];
        uint64 expected = last.nonce + 1;
        if (fact.nonce != expected) revert SequenceGap(expected, fact.nonce);
        if (
            fact.version <= last.version ||
            fact.sourceBlock <= last.sourceBlock ||
            fact.sourceBlockHash == last.sourceBlockHash ||
            fact.observedAt < last.observedAt
        ) revert InvalidFact();
        acceptedDigest[id][fact.nonce] = digest;
        _latest[id] = fact;
        emit FactRecorded(id, fact.nonce, fact.version, fact.root, !historical);
        return true;
    }

    /// @dev A pinned attester signs a finalized source block. The pilot trusts its finality
    /// statement and has no independent consensus or inclusion proof.
    function _verifyAttestations(
        bytes32 digest,
        Fact calldata fact,
        Proof calldata proof
    ) private view {
        Authority storage authorized = _authorities[fact.channelId];
        bytes32 finality = _hashTypedDataV4(
            keccak256(abi.encode(FINALITY_TYPEHASH, digest, proof.finalizedAt))
        );
        if (
            proof.finalizedAt < fact.observedAt ||
            proof.finalizedAt > block.timestamp ||
            proof.finalizedAt >= fact.expiresAt ||
            _recover(finality, proof.finalitySignature) != authorized.finalizer
        ) revert InvalidFinality();
        bytes32 review = _hashTypedDataV4(
            keccak256(abi.encode(REVIEW_TYPEHASH, digest, authorized.policyHash))
        );
        if (_recover(review, proof.reviewSignature) != authorized.reviewer) revert InvalidReview();
        address first = _recover(digest, proof.signatures[0]);
        address second = _recover(digest, proof.signatures[1]);
        if (first == second || !_witness(authorized, first) || !_witness(authorized, second))
            revert InvalidQuorum();
    }

    function _recover(bytes32 digest, bytes calldata signature) private pure returns (address) {
        (address signer, , ) = ECDSA.tryRecoverCalldata(digest, signature);
        return signer;
    }

    function _witness(Authority storage authorized, address signer) private view returns (bool) {
        return
            signer == authorized.witnesses[0] ||
            signer == authorized.witnesses[1] ||
            signer == authorized.witnesses[2];
    }
}
