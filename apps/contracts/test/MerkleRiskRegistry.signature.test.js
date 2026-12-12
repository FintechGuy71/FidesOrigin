require('./hardhat-v3.cjs');
const { expect } = require('chai');
const { ethers } = require('hardhat');

// [AUDIT 2026-12-07 05-P2] verifyAddressWithSignature 此前在整个 test/ 目录中
// 零覆盖。该函数是 relayer 在生产中实际使用的 Merkle 路径，额外带 EIP-191 域隔离、
// signer 身份、deadline 过期保护、nonce 防重放与 RELAYER_ROLE / ORACLE_ROLE 双重门禁。
// 签名可重放或门禁缺失的验证器可以在全绿的情况下上线。
const ABI_CODER = ethers.AbiCoder.defaultAbiCoder();

function canonicalLeaf(address, riskScore, tier) {
  const encoded = ABI_CODER.encode(['address', 'uint256', 'uint8'], [address, riskScore, tier]);
  return ethers.keccak256(ethers.keccak256(encoded));
}

// 与 MerkleRiskRegistry._leaf / OZ MerkleProof._hashPair 语义完全一致的本地构建器。
function buildCanonicalTree(entries) {
  const leaves = entries.map(([addr, score, tier]) => canonicalLeaf(addr, score, tier));
  const layers = [leaves];
  let current = leaves;
  while (current.length > 1) {
    const next = [];
    for (let i = 0; i < current.length; i += 2) {
      const left = current[i];
      const right = current[i + 1] ?? current[i];
      const [a, b] = BigInt(left) <= BigInt(right) ? [left, right] : [right, left];
      next.push(ethers.keccak256(ethers.concat([a, b])));
    }
    layers.push(next);
    current = next;
  }
  return {
    root: current[0],
    getProof: (index) => {
      const proof = [];
      let idx = index;
      for (let i = 0; i < layers.length - 1; i++) {
        const layer = layers[i];
        const pairIndex = idx % 2 === 0 ? idx + 1 : idx - 1;
        proof.push(layer[pairIndex] ?? layer[idx]);
        idx = Math.floor(idx / 2);
      }
      return proof;
    },
  };
}

// 与 MerkleRiskRegistry._messageHash 一致：
// toEthSignedMessageHash(keccak256(abi.encode('MerkleRiskRegistry v', VERSION, leaf,
//   chainId, address(this), nonce, deadline)))
async function buildDigest(registry, leaf, nonce, deadline) {
  const version = await registry.VERSION();
  const chainId = (await ethers.provider.getNetwork()).chainId;
  const contractAddress = await registry.getAddress();
  const inner = ethers.keccak256(
    ABI_CODER.encode(
      ['string', 'string', 'bytes32', 'uint256', 'address', 'uint256', 'uint256'],
      ['MerkleRiskRegistry v', version, leaf, chainId, contractAddress, nonce, deadline]
    )
  );
  return ethers.hashMessage(ethers.getBytes(inner));
}

// 合约用 msgHash.recover(signature)，msgHash 已经是 EIP-191 前缀后的摘要，
// 因此签名必须是对该摘要的裸签名（不再叠加一次前缀）。
function signDigest(wallet, digest) {
  return ethers.Signature.from(wallet.signingKey.sign(digest)).serialized;
}

describe('MerkleRiskRegistry verifyAddressWithSignature', function () {
  let owner, outsider;
  let registry, tree, signerWallet;
  const SUBJECT_INDEX = 0;

  beforeEach(async function () {
    [owner, outsider] = await ethers.getSigners();
    signerWallet = ethers.Wallet.createRandom();

    const entries = [
      [owner.address, 80, 4],
      [outsider.address, 30, 2],
      ['0x1234567890123456789012345678901234567890', 90, 4],
      ['0xAb5801a7D398351b8bE11C439e05C5B3259aeC9B', 85, 4],
    ];
    tree = buildCanonicalTree(entries);

    const Factory = await ethers.getContractFactory('MerkleRiskRegistry');
    registry = await Factory.deploy(tree.root);
    await registry.waitForDeployment();

    // 构造器已把 DEFAULT_ADMIN / ADMIN / ORACLE / RELAYER 授予部署者（owner）。
    // signerWallet 需要 ORACLE_ROLE 才能通过 hasRole(ORACLE_ROLE, signer) 检查。
    const ORACLE_ROLE = await registry.ORACLE_ROLE();
    await registry.connect(owner).grantRole(ORACLE_ROLE, signerWallet.address);
  });

  function subject() {
    return { addr: owner.address, score: 80, tier: 4 };
  }

  it('verifies a valid relayer-submitted signature and records the risk score', async function () {
    const { addr, score, tier } = subject();
    const leaf = canonicalLeaf(addr, score, tier);
    const proof = tree.getProof(SUBJECT_INDEX);
    const nonce = await registry.signerNonces(signerWallet.address);
    const deadline = (await ethers.provider.getBlock('latest')).timestamp + 3600;
    const digest = await buildDigest(registry, leaf, nonce, deadline);
    const signature = signDigest(signerWallet, digest);

    await expect(
      registry
        .connect(owner)
        .verifyAddressWithSignature(addr, score, tier, proof, signature, signerWallet.address, deadline)
    ).to.emit(registry, 'SignatureVerified');

    expect(await registry.signerNonces(signerWallet.address)).to.equal(nonce + 1n);
  });

  it('rejects an expired deadline', async function () {
    const { addr, score, tier } = subject();
    const proof = tree.getProof(SUBJECT_INDEX);
    const deadline = (await ethers.provider.getBlock('latest')).timestamp - 1;

    await expect(
      registry
        .connect(owner)
        .verifyAddressWithSignature(addr, score, tier, proof, '0x', signerWallet.address, deadline)
    ).to.be.revertedWith('Signature expired');
  });

  it('rejects a signature produced by a different key', async function () {
    const { addr, score, tier } = subject();
    const leaf = canonicalLeaf(addr, score, tier);
    const proof = tree.getProof(SUBJECT_INDEX);
    const nonce = await registry.signerNonces(signerWallet.address);
    const deadline = (await ethers.provider.getBlock('latest')).timestamp + 3600;
    const digest = await buildDigest(registry, leaf, nonce, deadline);
    const rogue = ethers.Wallet.createRandom();
    const signature = signDigest(rogue, digest);

    await expect(
      registry
        .connect(owner)
        .verifyAddressWithSignature(addr, score, tier, proof, signature, signerWallet.address, deadline)
    ).to.be.revertedWith('Invalid signature');
  });

  it('rejects a caller that lacks RELAYER_ROLE', async function () {
    const { addr, score, tier } = subject();
    const proof = tree.getProof(SUBJECT_INDEX);
    const deadline = (await ethers.provider.getBlock('latest')).timestamp + 3600;

    await expect(
      registry
        .connect(outsider)
        .verifyAddressWithSignature(addr, score, tier, proof, '0x', signerWallet.address, deadline)
    ).to.be.revertedWithCustomError(registry, 'AccessControlUnauthorizedAccount');
  });

  it('rejects a signer that lacks ORACLE_ROLE', async function () {
    const { addr, score, tier } = subject();
    const leaf = canonicalLeaf(addr, score, tier);
    const proof = tree.getProof(SUBJECT_INDEX);
    const unauthorized = ethers.Wallet.createRandom();
    const nonce = await registry.signerNonces(unauthorized.address);
    const deadline = (await ethers.provider.getBlock('latest')).timestamp + 3600;
    const digest = await buildDigest(registry, leaf, nonce, deadline);
    const signature = signDigest(unauthorized, digest);

    await expect(
      registry
        .connect(owner)
        .verifyAddressWithSignature(addr, score, tier, proof, signature, unauthorized.address, deadline)
    ).to.be.revertedWith('Signer not authorized');
  });

  it('rejects a replayed signature once the signer nonce has advanced', async function () {
    const { addr, score, tier } = subject();
    const leaf = canonicalLeaf(addr, score, tier);
    const proof = tree.getProof(SUBJECT_INDEX);
    const nonce = await registry.signerNonces(signerWallet.address);
    const deadline = (await ethers.provider.getBlock('latest')).timestamp + 3600;
    const digest = await buildDigest(registry, leaf, nonce, deadline);
    const signature = signDigest(signerWallet, digest);

    await registry
      .connect(owner)
      .verifyAddressWithSignature(addr, score, tier, proof, signature, signerWallet.address, deadline);

    await expect(
      registry
        .connect(owner)
        .verifyAddressWithSignature(addr, score, tier, proof, signature, signerWallet.address, deadline)
    ).to.be.revertedWith('Invalid signature');
  });

  it('rejects a tampered leaf even when the signature is otherwise valid', async function () {
    const { addr, score, tier } = subject();
    const tamperedLeaf = canonicalLeaf(addr, score, 1);
    const proof = tree.getProof(SUBJECT_INDEX);
    const nonce = await registry.signerNonces(signerWallet.address);
    const deadline = (await ethers.provider.getBlock('latest')).timestamp + 3600;
    const digest = await buildDigest(registry, tamperedLeaf, nonce, deadline);
    const signature = signDigest(signerWallet, digest);

    await expect(
      registry
        .connect(owner)
        .verifyAddressWithSignature(addr, score, 1, proof, signature, signerWallet.address, deadline)
    ).to.be.revertedWith('Invalid Merkle proof');
  });
});
