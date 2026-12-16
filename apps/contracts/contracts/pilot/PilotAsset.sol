// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IAssetCompliance} from "../interfaces/IAssetCompliance.sol";
import {PilotEligibility} from "./PilotEligibility.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";

interface IPilotDiamond is IAssetCompliance {
    function riskRegistry() external view returns (address);
    function paused() external view returns (bool);
}

interface IPilotRoots {
    function merkleRoot() external view returns (bytes32);
    function historyIndex() external view returns (uint256);
    function paused() external view returns (bool);
}

interface IPilotRegistry {
    function lastGlobalUpdate() external view returns (uint256);
    function totalProfiles() external view returns (uint256);
    function paused() external view returns (bool);
}

/// @notice Fixed supply of synthetic units on a local chain or Sepolia only.
/// @dev Intentionally has no ERC-20 allowances, direct transfers, mint or burn entry points.
contract PilotAsset is EIP712 {
    struct Intent {
        address from;
        address to;
        address executor;
        uint256 amount;
        bytes4 selector;
        uint64 dataVersion;
        uint64 policyVersion;
        uint64 validAfter;
        uint64 deadline;
        uint256 nonce;
        address issuer;
        uint64 issuerEpoch;
    }

    struct Release {
        uint64 dataVersion;
        uint64 policyVersion;
        bytes32 root;
        bytes32 manifestHash;
        uint256 profileUpdatedAt;
        uint256 profileCount;
        uint256 rootIndex;
        uint64 validAfter;
        uint64 validUntil;
        uint64 round;
    }

    bytes32 private constant RELEASE_TYPEHASH =
        keccak256(
            "Release(uint64 dataVersion,uint64 policyVersion,bytes32 root,bytes32 manifestHash,uint256 profileUpdatedAt,uint256 profileCount,uint256 rootIndex,uint64 validAfter,uint64 validUntil,uint64 round)"
        );
    bytes32 private constant INTENT_TYPEHASH =
        keccak256(
            "Intent(address from,address to,address executor,uint256 amount,bytes4 selector,uint64 dataVersion,uint64 policyVersion,uint64 validAfter,uint64 deadline,uint256 nonce,address issuer,uint64 issuerEpoch)"
        );
    bytes32 private constant PERMIT_TYPEHASH =
        keccak256("Permit(bytes32 intentHash,uint64 fromRevision,uint64 toRevision)");
    uint64 public constant MAX_INTENT_AGE = 5 minutes;
    uint256 public constant DAILY_LIMIT = 120;
    uint256 public constant COOLDOWN = 1 minutes;
    uint64 public constant MAX_RELEASE_AGE = 26 hours;
    uint256 private constant SUPPLY = 1_000;
    mapping(address account => uint256) public balanceOf;
    mapping(address account => mapping(uint256 nonce => bool)) public nonceUsed;
    mapping(address account => mapping(uint256 day => uint256)) private _spent;
    mapping(address account => uint256) public lastTransferAt;

    IPilotDiamond public immutable DIAMOND;
    IPilotRegistry public immutable REGISTRY;
    IPilotRoots public immutable ROOTS;
    PilotEligibility public immutable ELIGIBILITY;
    address public immutable GOVERNOR;
    address public immutable PAUSER;
    address public issuer;
    uint64 public issuerEpoch = 1;
    mapping(address account => bool) public isWitness;
    bool public frozen = true;
    Release public active;
    uint64 public round = 1;

    event Transfer(address indexed from, address indexed to, uint256 amount);
    event IntentConsumed(
        bytes32 indexed intentHash,
        address indexed from,
        uint256 indexed nonce,
        uint256 remaining
    );
    event Frozen(uint64 indexed round, address indexed by);
    event IssuerChanged(address indexed issuer, uint64 epoch);
    event NonceCancelled(address indexed from, uint256 indexed nonce);
    event Activated(
        uint64 indexed dataVersion,
        uint64 indexed policyVersion,
        bytes32 indexed manifestHash,
        bytes32 releaseDigest,
        address[2] witnesses
    );
    error UnsupportedChain();
    error InvalidConfiguration();
    error Unauthorized();
    error InvalidWitnesses();
    error InvalidRelease();
    error NotFrozen();
    error SnapshotChanged();
    error Inactive();
    error InvalidIntent();
    error InvalidWindow();
    error InvalidIssuer();
    error InvalidPayerSignature();
    error InvalidPermit();
    error Ineligible(address wallet);
    error NonceUnavailable();
    error DailyLimitExceeded();
    error InsufficientBalance();
    error PendingReview(uint256 eligibleAt);

    constructor(
        address diamond_,
        address roots_,
        address eligibility_,
        address payer_,
        address issuer_,
        address pauser_,
        address[3] memory witnesses_
    ) EIP712("FidesOrigin Pilot", "1") {
        if (block.chainid != 31337 && block.chainid != 11155111) revert UnsupportedChain();
        if (
            diamond_.code.length == 0 ||
            roots_.code.length == 0 ||
            eligibility_.code.length == 0 ||
            payer_ == address(0)
        ) revert InvalidConfiguration();

        DIAMOND = IPilotDiamond(diamond_);
        REGISTRY = IPilotRegistry(DIAMOND.riskRegistry());
        if (address(REGISTRY).code.length == 0) revert InvalidConfiguration();
        ROOTS = IPilotRoots(roots_);
        ELIGIBILITY = PilotEligibility(eligibility_);
        GOVERNOR = msg.sender;
        PAUSER = pauser_;
        issuer = issuer_;
        address[7] memory roles = [
            msg.sender,
            pauser_,
            issuer_,
            ELIGIBILITY.verifier(),
            witnesses_[0],
            witnesses_[1],
            witnesses_[2]
        ];
        for (uint256 i = 0; i < roles.length; ++i) {
            if (roles[i] == address(0) || payer_ == roles[i]) revert InvalidConfiguration();
            for (uint256 j = 0; j < i; ++j) {
                if (roles[i] == roles[j]) revert InvalidConfiguration();
            }
        }
        for (uint256 i = 0; i < witnesses_.length; ++i) isWitness[witnesses_[i]] = true;
        balanceOf[payer_] = SUPPLY;
        emit Transfer(address(0), payer_, SUPPLY);
        emit Frozen(round, msg.sender);
        emit IssuerChanged(issuer, issuerEpoch);
    }

    function revokeIssuer() external {
        if (msg.sender != GOVERNOR && msg.sender != PAUSER) revert Unauthorized();
        if (issuer == address(0)) revert InvalidIssuer();
        issuer = address(0);
        emit IssuerChanged(address(0), ++issuerEpoch);
    }

    function appointIssuer(address next) external {
        if (msg.sender != GOVERNOR) revert Unauthorized();
        if (
            issuer != address(0) ||
            next == address(0) ||
            next == GOVERNOR ||
            next == PAUSER ||
            isWitness[next] ||
            next == ELIGIBILITY.verifier() ||
            balanceOf[next] != 0
        ) revert InvalidIssuer();
        issuer = next;
        emit IssuerChanged(next, ++issuerEpoch);
    }

    function cancelNonce(uint256 nonce) external {
        if (nonceUsed[msg.sender][nonce]) revert NonceUnavailable();
        nonceUsed[msg.sender][nonce] = true;
        emit NonceCancelled(msg.sender, nonce);
    }

    /// @notice The emergency operator can only tighten access. Re-freezing cancels pending approvals.
    function freeze() public {
        if (msg.sender != GOVERNOR && msg.sender != PAUSER) revert Unauthorized();
        frozen = true;
        emit Frozen(++round, msg.sender);
    }

    /// @dev Both witnesses sign the exact same version pair, root, clock window and manifest.
    function activate(
        Release calldata next,
        address[2] calldata witnesses,
        bytes[2] calldata signatures
    ) external {
        if (msg.sender != GOVERNOR) revert Unauthorized();
        if (!frozen) revert NotFrozen();
        if (
            next.round != round ||
            next.dataVersion == 0 ||
            next.policyVersion == 0 ||
            next.dataVersion < active.dataVersion ||
            next.policyVersion < active.policyVersion ||
            (next.dataVersion == active.dataVersion &&
                (next.policyVersion == active.policyVersion ||
                    next.root != active.root ||
                    next.rootIndex != active.rootIndex ||
                    next.profileCount != active.profileCount ||
                    next.profileUpdatedAt != active.profileUpdatedAt)) ||
            next.manifestHash == bytes32(0) ||
            next.root == bytes32(0) ||
            next.profileUpdatedAt == 0 ||
            next.profileCount == 0 ||
            next.validAfter > block.timestamp ||
            next.validUntil <= block.timestamp ||
            next.validUntil - next.validAfter > MAX_RELEASE_AGE
        ) revert InvalidRelease();
        if (witnesses[0] == witnesses[1]) revert InvalidWitnesses();
        bytes32 digest = _hashTypedDataV4(keccak256(abi.encode(RELEASE_TYPEHASH, next)));
        for (uint256 i = 0; i < 2; ++i) {
            if (
                !isWitness[witnesses[i]] ||
                !SignatureChecker.isValidSignatureNowCalldata(witnesses[i], digest, signatures[i])
            ) revert InvalidWitnesses();
        }
        _checkSnapshot(next);
        active = next;
        frozen = false;
        emit Activated(next.dataVersion, next.policyVersion, next.manifestHash, digest, witnesses);
    }

    function _checkSnapshot(Release memory release) private view {
        if (
            DIAMOND.paused() ||
            REGISTRY.paused() ||
            ROOTS.paused() ||
            DIAMOND.riskRegistry() != address(REGISTRY) ||
            ROOTS.merkleRoot() != release.root ||
            ROOTS.historyIndex() != release.rootIndex ||
            REGISTRY.lastGlobalUpdate() != release.profileUpdatedAt ||
            REGISTRY.totalProfiles() != release.profileCount
        ) revert SnapshotChanged();
    }

    function totalSupply() external pure returns (uint256) {
        return SUPPLY;
    }

    function remaining(address account) public view returns (uint256) {
        return DAILY_LIMIT - _spent[account][block.timestamp / 1 days];
    }

    /// @notice The sole post-construction path that changes any balance.
    /// @dev All external checks are static calls. A failed check never consumes the intent.
    function executeTransfer(
        Intent calldata intent,
        bytes calldata payerSignature,
        bytes calldata issuerSignature
    ) external {
        if (frozen || block.timestamp >= active.validUntil) revert Inactive();
        if (
            msg.sender != intent.executor ||
            intent.selector != this.executeTransfer.selector ||
            intent.from == address(0) ||
            intent.to == address(0) ||
            intent.from == intent.to ||
            intent.amount == 0 ||
            intent.dataVersion != active.dataVersion ||
            intent.policyVersion != active.policyVersion
        ) revert InvalidIntent();
        if (
            intent.validAfter > block.timestamp ||
            intent.deadline <= block.timestamp ||
            intent.deadline - intent.validAfter > MAX_INTENT_AGE ||
            intent.deadline > active.validUntil
        ) revert InvalidWindow();
        // Credential administrators can rotate independently of this asset's authorities.
        address verifier = ELIGIBILITY.verifier();
        if (
            issuer == address(0) ||
            intent.issuer != issuer ||
            intent.issuerEpoch != issuerEpoch ||
            intent.from == issuer ||
            intent.to == issuer ||
            issuer == verifier ||
            verifier == PAUSER ||
            verifier == GOVERNOR ||
            isWitness[verifier]
        ) revert InvalidIssuer();
        if (nonceUsed[intent.from][intent.nonce]) revert NonceUnavailable();
        bytes32 digest = _hashTypedDataV4(keccak256(abi.encode(INTENT_TYPEHASH, intent)));
        if (!SignatureChecker.isValidSignatureNowCalldata(intent.from, digest, payerSignature)) {
            revert InvalidPayerSignature();
        }
        _checkPermit(intent, digest, issuerSignature);

        DIAMOND.preTransferHook(intent.from, intent.to, intent.amount);
        _checkSnapshot(active);
        if (DIAMOND.getAddressRisk(intent.from).lastUpdated == 0) revert Ineligible(intent.from);
        if (DIAMOND.getAddressRisk(intent.to).lastUpdated == 0) revert Ineligible(intent.to);
        if (intent.amount > remaining(intent.from)) revert DailyLimitExceeded();
        if (balanceOf[intent.from] < intent.amount) revert InsufficientBalance();
        uint256 eligibleAt = lastTransferAt[intent.from] + COOLDOWN;
        if (block.timestamp < eligibleAt) revert PendingReview(eligibleAt);

        nonceUsed[intent.from][intent.nonce] = true;
        lastTransferAt[intent.from] = block.timestamp;
        _spent[intent.from][block.timestamp / 1 days] += intent.amount;
        balanceOf[intent.from] -= intent.amount;
        balanceOf[intent.to] += intent.amount;
        emit Transfer(intent.from, intent.to, intent.amount);
        emit IntentConsumed(digest, intent.from, intent.nonce, remaining(intent.from));
    }

    function _checkPermit(
        Intent calldata intent,
        bytes32 digest,
        bytes calldata signature
    ) private view {
        uint64 fromRevision = ELIGIBILITY.qualification(address(this), intent.from);
        uint64 toRevision = ELIGIBILITY.qualification(address(this), intent.to);
        if (fromRevision == 0) revert Ineligible(intent.from);
        if (toRevision == 0) revert Ineligible(intent.to);
        bytes32 permit = _hashTypedDataV4(
            keccak256(abi.encode(PERMIT_TYPEHASH, digest, fromRevision, toRevision))
        );
        if (!SignatureChecker.isValidSignatureNowCalldata(issuer, permit, signature)) {
            revert InvalidPermit();
        }
    }
}
