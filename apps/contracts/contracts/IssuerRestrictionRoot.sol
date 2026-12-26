// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @notice Sepolia commitment to asset-specific issuer restrictions observed on Ethereum.
/// @dev No sanctions decisions, transaction authorizations or calls to the token contracts.
contract IssuerRestrictionRoot {
    address public constant PUBLISHER = 0x5F6Ae278e7a62E64F9F467a91B693f372b84a374;
    address private constant USDC = 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48;
    address private constant USDT = 0xdAC17F958D2ee523a2206206994597C13D831ec7;

    bytes32 private currentRoot;
    uint64 private currentBlock;
    uint64 private expires;
    uint32 private size;

    error Unauthorized();
    error InvalidSnapshot();

    event Published(
        bytes32 indexed root,
        uint64 indexed sourceBlock,
        uint64 validUntil,
        uint32 count
    );

    constructor(bytes32 root, uint64 sourceBlock, uint64 validUntil, uint32 count) {
        _publish(root, sourceBlock, validUntil, count);
    }

    function publish(bytes32 root, uint64 sourceBlock, uint64 validUntil, uint32 count) external {
        _publish(root, sourceBlock, validUntil, count);
    }

    function snapshot()
        external
        view
        returns (bytes32 root, uint64 sourceBlock, uint64 validUntil, uint32 count)
    {
        return (currentRoot, currentBlock, expires, size);
    }

    /// @notice Membership in the committed set of Ethereum issuer restrictions.
    /// @dev A false result conveys no approval. Sorted SHA-256 pairs omit unpaired levels.
    function verify(
        address token,
        address account,
        bytes32 txHash,
        uint32 logIndex,
        bytes32[] calldata proof
    ) external view returns (bool) {
        if (
            size == 0 ||
            block.timestamp >= expires ||
            account == address(0) ||
            txHash == bytes32(0) ||
            proof.length > 32 ||
            (size == 1) != (proof.length == 0)
        ) return false;

        bytes4 asset;
        if (token == USDC) asset = "USDC";
        else if (token == USDT) asset = "USDT";
        else return false;

        bytes32 hash = sha256(
            abi.encodePacked(
                hex"00",
                "FidesOrigin:issuer:v1:eip155:1:",
                asset,
                account,
                txHash,
                logIndex
            )
        );
        for (uint256 i; i < proof.length; ++i) {
            bytes32 sibling = proof[i];
            hash = hash < sibling
                ? sha256(abi.encodePacked(hex"01", hash, sibling))
                : sha256(abi.encodePacked(hex"01", sibling, hash));
        }
        return hash == currentRoot;
    }

    function _publish(bytes32 root, uint64 sourceBlock, uint64 validUntil, uint32 count) private {
        if (msg.sender != PUBLISHER) revert Unauthorized();
        if (
            sourceBlock <= currentBlock ||
            validUntil <= block.timestamp ||
            validUntil > block.timestamp + 36 hours ||
            (root == bytes32(0)) != (count == 0)
        ) revert InvalidSnapshot();
        currentRoot = root;
        currentBlock = sourceBlock;
        expires = validUntil;
        size = count;
        emit Published(root, sourceBlock, validUntil, count);
    }
}
