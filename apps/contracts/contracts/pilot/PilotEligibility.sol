// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @notice Synthetic product-scoped qualification for an isolated pilot.
contract PilotEligibility {
    struct Credential {
        uint64 validUntil;
        uint64 revision;
        uint64 epoch;
    }

    uint64 public constant MAX_VALIDITY = 1 days;
    address public immutable GOVERNOR;
    address public verifier;
    uint64 public verifierEpoch = 1;
    mapping(address product => mapping(address wallet => Credential)) private _credentials;

    event VerifierRotated(address indexed verifier, uint64 epoch);
    event QualificationChanged(
        address indexed product,
        address indexed wallet,
        uint64 revision,
        uint64 validUntil
    );

    error InvalidVerifier();
    error UnsupportedChain();
    error Unauthorized();
    error InvalidValidity();

    constructor(address verifier_) {
        if (block.chainid != 31337 && block.chainid != 11155111) revert UnsupportedChain();
        if (verifier_ == address(0) || verifier_ == msg.sender) revert InvalidVerifier();
        GOVERNOR = msg.sender;
        verifier = verifier_;
        emit VerifierRotated(verifier_, verifierEpoch);
    }

    /// @dev Setting the verifier to zero stops issuance and invalidates every old record.
    function rotateVerifier(address next) external {
        if (msg.sender != GOVERNOR) revert Unauthorized();
        if (next == GOVERNOR || next == verifier) revert InvalidVerifier();
        verifier = next;
        emit VerifierRotated(next, ++verifierEpoch);
    }

    /// @notice Zero revokes. No identity data or persistent cross-product identifier is accepted.
    function setValidity(address product, address wallet, uint64 validUntil) external {
        if (msg.sender != verifier && !(msg.sender == GOVERNOR && validUntil == 0)) {
            revert Unauthorized();
        }
        if (wallet == address(0) || product == address(0)) revert InvalidValidity();
        if (
            validUntil != 0 &&
            (validUntil <= block.timestamp || validUntil > block.timestamp + MAX_VALIDITY)
        ) {
            revert InvalidValidity();
        }
        Credential storage record = _credentials[product][wallet];
        record.validUntil = validUntil;
        record.epoch = verifierEpoch;
        emit QualificationChanged(product, wallet, ++record.revision, validUntil);
    }

    /// @return Active revision, or zero when qualification is unknown, stale or revoked.
    function qualification(address product, address wallet) external view returns (uint64) {
        Credential storage record = _credentials[product][wallet];
        if (record.epoch != verifierEpoch || block.timestamp >= record.validUntil) return 0;
        return record.revision;
    }
}
