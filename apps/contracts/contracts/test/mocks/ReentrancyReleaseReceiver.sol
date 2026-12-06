// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/** @dev Test-only malicious recipient that forwards the release call to the vault. */
contract ReentrancyReleaseReceiver {
    address public vault;
    uint256 public callbackAttempts;

    constructor(address vault_) {
        vault = vault_;
    }

    fallback() external {
        callbackAttempts++;
        // The outer call is allowed to finish; the assertion checks that this
        // nested release cannot update balances or counters a second time.
        (bool success, ) = vault.call(msg.data);
        success;
    }
}
