'use strict';

/**
 * scripts/lib/merkle.js
 *
 * The single canonical Merkle leaf/tree format used by the FidesOrigin
 * contracts. It mirrors data-sync/src/merkleBuilder.js and must stay in sync
 * with MerkleRiskRegistry._leaf():
 *
 *   leaf = keccak256(bytes.concat(keccak256(abi.encode(address, uint256 riskScore, uint8 riskTier))))
 *
 * Internal nodes = keccak256(sortedPair) (OpenZeppelin MerkleProof._hashPair),
 * odd nodes are duplicated. The on-chain tier encoding is
 * 0=UNKNOWN 1=LOW 2=MEDIUM 3=HIGH 4=CRITICAL.
 *
 * The previous auto-update.sh used @openzeppelin/merkle-tree's
 * StandardMerkleTree over ['address','uint256','string'], which produces a
 * completely different leaf (single keccak over a string tier) and can never
 * be verified by MerkleRiskRegistry.
 */

const { requireDep } = require('./deps');
const { ethers } = requireDep('ethers');

const ABI_CODER = ethers.AbiCoder.defaultAbiCoder();

const TIER_UNKNOWN = 0;
const TIER_LOW = 1;
const TIER_MEDIUM = 2;
const TIER_HIGH = 3;
const TIER_CRITICAL = 4;

const TIER_NAMES = ['UNKNOWN', 'LOW', 'MEDIUM', 'HIGH', 'CRITICAL'];

/** score -> on-chain tier (30/50/80/95, identical to data-publisher/src/riskTier.ts). */
function scoreToTier(score) {
  const s = Number(score);
  if (!Number.isFinite(s)) return TIER_UNKNOWN;
  if (s >= 95) return TIER_CRITICAL;
  if (s >= 80) return TIER_HIGH;
  if (s >= 50) return TIER_MEDIUM;
  if (s >= 30) return TIER_LOW;
  return TIER_UNKNOWN;
}

/**
 * Map a tier given as number or name to the numeric on-chain encoding.
 * Unknown names throw instead of silently degrading to UNKNOWN.
 */
function tierToNumber(tier) {
  if (tier === undefined || tier === null || tier === '') return undefined;
  if (Number.isInteger(tier)) {
    if (tier < 0 || tier > 4) throw new Error('Unknown risk tier value: ' + tier);
    return tier;
  }
  const key = String(tier).trim().toUpperCase();
  // 'GREY'/'GRAY'/'BLACK' are the labels used by the offline generator; map them
  // onto the on-chain tiers so no leaf is silently mistyped.
  const aliases = { GREY: TIER_MEDIUM, GRAY: TIER_MEDIUM, BLACK: TIER_CRITICAL };
  const resolved = aliases[key] !== undefined ? aliases[key] : TIER_NAMES.indexOf(key);
  if (resolved < 0) throw new Error('Unknown risk tier name: "' + tier + '"');
  return resolved;
}

/**
 * Canonical leaf hash.
 * @param {string} address
 * @param {number} riskScore
 * @param {number|string} [tier]
 * @returns {string} 32-byte hex hash
 */
function computeLeaf(address, riskScore, tier) {
  const numericTier = tierToNumber(tier);
  const t = numericTier === undefined ? scoreToTier(riskScore) : numericTier;
  const encoded = ABI_CODER.encode(['address', 'uint256', 'uint8'], [address, Number(riskScore) || 0, t]);
  return ethers.keccak256(ethers.keccak256(encoded));
}

/**
 * Build an OZ MerkleProof-compatible tree.
 * @param {Array<{address: string, riskScore?: number, tier?: number|string}>} entries
 * @returns {{root: string, leaves: string[], layers: string[][], count: number, entries: Array}}
 */
function buildMerkleTree(entries) {
  if (!Array.isArray(entries) || entries.length === 0) {
    return { root: ethers.ZeroHash, leaves: [], layers: [], count: 0, entries: [] };
  }

  const sorted = [...entries].sort((a, b) =>
    String(a.address).toLowerCase().localeCompare(String(b.address).toLowerCase())
  );

  const leaves = sorted.map((e) => computeLeaf(e.address, e.riskScore || 0, e.tier));

  const layers = [leaves];
  let currentLayer = leaves;
  while (currentLayer.length > 1) {
    const nextLayer = [];
    for (let i = 0; i < currentLayer.length; i += 2) {
      const left = currentLayer[i];
      const right = currentLayer[i + 1] !== undefined ? currentLayer[i + 1] : currentLayer[i];
      const [a, b] = BigInt(left) <= BigInt(right) ? [left, right] : [right, left];
      nextLayer.push(ethers.keccak256(ethers.concat([a, b])));
    }
    layers.push(nextLayer);
    currentLayer = nextLayer;
  }

  return { root: currentLayer[0], leaves, layers, count: leaves.length, entries: sorted };
}

/**
 * Extract (address, riskScore, tier) triples from the label files produced by
 * scripts/fetch-free-risk-data*.js. Accepts both the object shape
 * ({ addresses: [...] }) and the bare array shape.
 * @param {*} payload
 * @returns {Array<{address: string, riskScore: number, tier: number}>}
 */
function entriesFromLabelFile(payload) {
  const list = Array.isArray(payload) ? payload : (payload && payload.addresses) || [];
  const out = [];
  for (const item of list) {
    if (!item || !item.address) continue;
    const riskScore = Number(item.riskScore !== undefined ? item.riskScore : item.score) || 0;
    const tier = tierToNumber(item.riskTier !== undefined ? item.riskTier : item.tier);
    out.push({ address: item.address, riskScore, tier });
  }
  return out;
}

module.exports = {
  TIER_UNKNOWN, TIER_LOW, TIER_MEDIUM, TIER_HIGH, TIER_CRITICAL, TIER_NAMES,
  scoreToTier, tierToNumber, computeLeaf, buildMerkleTree, entriesFromLabelFile,
};
