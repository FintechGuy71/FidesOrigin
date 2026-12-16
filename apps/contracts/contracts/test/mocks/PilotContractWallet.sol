// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IERC1271} from "@openzeppelin/contracts/interfaces/IERC1271.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";

/// @dev Only for local integration tests of revocable signature validity.
contract PilotContractWallet is IERC1271 {
    address private immutable OWNER;
    bool private _enabled = true;

    error Unauthorized();

    constructor(address owner) {
        OWNER = owner;
    }

    function setEnabled(bool enabled) external {
        if (msg.sender != OWNER) revert Unauthorized();
        _enabled = enabled;
    }

    function isValidSignature(
        bytes32 digest,
        bytes calldata signature
    ) external view returns (bytes4) {
        if (_enabled && ECDSA.recoverCalldata(digest, signature) == OWNER) {
            return IERC1271.isValidSignature.selector;
        }
        return 0xffffffff;
    }
}
