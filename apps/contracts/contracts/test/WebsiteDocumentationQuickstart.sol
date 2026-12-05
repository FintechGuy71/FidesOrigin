// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "../examples/CompliantStableCoin.sol";

/// @notice Compile-time guard for the constructor shown in the four-language
///         website documentation. Keep this signature aligned with the source
///         contract and the copyable examples in docs.* and docs-sdk.*.
contract WebsiteDocumentationQuickstart is CompliantStableCoin {
    constructor(address engine) CompliantStableCoin("MyToken", "MTK", engine) {}
}
