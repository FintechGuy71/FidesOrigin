'use strict';

// This step receives no wallet, signer credentials, or RPC URL from the sync step.
const fs = require('node:fs');
const { setTimeout: sleep } = require('node:timers/promises');
const { Interface, Transaction, getAddress, isHexString, keccak256, toQuantity } = require('ethers');
const { digest, validateFinality } = require('../src/dailyRelease');
const { readJournal, readStage, proofPath, report } = require('../src/dailyHandoff');
const { OWNER, RISK, MERKLE } = require('../src/sepoliaPermissions');

const { readPair, readOnly: rpc } = require('../src/sepoliaRead');
const methods = new Map([
  ['profiles', '0xff7cc7f6'],
  ['delist', '0x59ccf211'],
  ['merkle', '0x8ea6716b'],
]);
function check(ok, what) {
  if (!ok) throw new Error('Sepolia verification failed: ' + what);
}

const events = new Interface([
  'function batchUpdateRiskProfiles(address[],uint8[],uint8[],bool[],bytes32[][])',
  'function updateRiskProfile(address,uint8,uint8,bytes32[],bool)',
  'function updateMerkleRootFromOracle(bytes32)',
  'event RiskProfileUpdated(address indexed account,uint256 score,uint8 tier,bool sanctioned)',
  'event BatchUpdateCompleted(uint256 count,uint256 gasUsed)',
  'event BatchUpdateSkipped(uint256 indexed index,address addr,string reason)',
  'event MerkleRootUpdated(bytes32 indexed oldRoot,bytes32 indexed newRoot,uint256 timestamp,string version)',
]);

function verifyEvents(tx, receipt, kind, recovering) {
  const decoded = receipt.logs
    .filter((log) => getAddress(log.address) === getAddress(tx.to))
    .map((log) => events.parseLog(log))
    .filter(Boolean);
  const args = events.parseTransaction({ data: tx.input }).args;
  if (kind === 'merkle') {
    const roots = decoded.filter((e) => e.name === 'MerkleRootUpdated');
    check(roots.length === 1 && roots[0].args.newRoot === args[0], 'root event');
    return;
  }
  const updates = decoded.filter((e) => e.name === 'RiskProfileUpdated');
  if (kind === 'delist') {
    check(
      updates.length === 1 &&
        updates[0].args.account === args[0] &&
        updates[0].args.score === 0n &&
        updates[0].args.tier === 0n &&
        !updates[0].args.sanctioned,
      'delist event'
    );
    return;
  }
  const [accounts, scores, tiers, flags] = args;
  const done = decoded.filter((e) => e.name === 'BatchUpdateCompleted');
  const outcomes = decoded.filter(e => ['RiskProfileUpdated', 'BatchUpdateSkipped'].includes(e.name));
  check(
    accounts.length > 0 && new Set(accounts).size === accounts.length &&
      done.length === 1 && decoded.at(-1) === done[0] &&
      Number(done[0].args.count) === updates.length && outcomes.length === accounts.length &&
      outcomes.every(({ name, args: a }, i) => name === 'BatchUpdateSkipped'
        ? recovering && a.index === BigInt(i) && a.addr === accounts[i] && a.reason === 'Update too frequent'
        : a.account === accounts[i] && a.score === scores[i] && a.tier === tiers[i] && a.sanctioned === flags[i]),
    'profile events'
  );
  if (updates.length < accounts.length) return {
    applied: updates.length, skipped: accounts.length - updates.length,
    skipped_indices: outcomes.flatMap((e, i) => e.name === 'BatchUpdateSkipped' ? [i] : []),
  };
}

function verifyTransaction(row, tx, receipt, block, operator = OWNER, recovering = false) {
  const contract = row.kind === 'merkle' ? MERKLE : RISK;
  check(
    tx.hash === row.hash &&
      receipt.transactionHash === row.hash &&
      receipt.status === '0x1' &&
      tx.blockHash === block.hash &&
      receipt.blockHash === block.hash &&
      tx.blockNumber === block.number &&
      receipt.blockNumber === block.number &&
      tx.transactionIndex === receipt.transactionIndex &&
      block.transactions[Number(tx.transactionIndex)] === row.hash,
    'canonical block'
  );
  check(
    BigInt(tx.chainId) === 11155111n &&
      Number(tx.type) === 2 &&
      BigInt(tx.value) === 0n &&
      getAddress(tx.to) === contract &&
      getAddress(receipt.to) === contract &&
      tx.input.startsWith(methods.get(row.kind)) &&
      keccak256(tx.input) === row.dataHash &&
      tx.accessList.length === 0,
    'operation'
  );
  const signed = Transaction.from({
    type: 2,
    chainId: 11155111n,
    nonce: Number(tx.nonce),
    to: tx.to,
    value: 0n,
    data: tx.input,
    gasLimit: BigInt(tx.gas),
    maxFeePerGas: BigInt(tx.maxFeePerGas),
    maxPriorityFeePerGas: BigInt(tx.maxPriorityFeePerGas),
    accessList: [],
    signature: { r: tx.r, s: tx.s, yParity: Number(tx.yParity ?? tx.v) },
  });
  check(
    signed.hash === row.hash &&
      signed.from === operator &&
      getAddress(tx.from) === operator &&
      getAddress(receipt.from) === operator &&
      signed.nonce === row.nonce,
    'operator signature'
  );
  const gas = BigInt(receipt.gasUsed);
  const price = BigInt(receipt.effectiveGasPrice);
  const expected = BigInt(block.baseFeePerGas) + signed.maxPriorityFeePerGas;
  check(
    gas > 0n &&
      gas <= signed.gasLimit &&
      price === (expected < signed.maxFeePerGas ? expected : signed.maxFeePerGas) &&
      signed.maxFeePerGas * signed.gasLimit === BigInt(row.maximumWei),
    'fee'
  );
  const effects = verifyEvents(tx, receipt, row.kind, recovering);
  return {
    hash: row.hash,
    kind: row.kind,
    block: Number(block.number),
    blockHash: block.hash,
    gasUsed: Number(gas),
    feeWei: String(gas * price),
    finalized: true,
    ...(recovering ? { recovery_only: true, ...effects } : {}),
  };
}

async function verifyAll(rows, read = rpc, { timeout = 25 * 60 * 1000 } = {}) {
  return verifyReceipts(rows, read, timeout, false);
}

// A recovery result accounts for the previous nonce. It can never satisfy
// the activation proof. The next plan is derived from a fresh state diff.
async function verifyRecovery(rows, read = rpc) {
  return verifyReceipts(rows, read, 0, true);
}

async function verifyReceipts(rows, read, timeout, recovering) {
  if (!rows.length) return [];
  check(
    new Set(rows.map((r) => r.hash)).size === rows.length &&
      rows.every(
        (r) =>
          isHexString(r.hash, 32) &&
          isHexString(r.dataHash, 32) &&
          methods.has(r.kind) &&
          /^[1-9][0-9]*$/.test(r.maximumWei)
      ),
    'journal'
  );
  const deadline = Date.now() + timeout;
  const results = await readPair(async (url) => {
    check(BigInt(await read(url, 'eth_chainId', [])) === 11155111n, 'chain');
    let highest = 0;
    const first = new Map();
    for (const row of rows) {
      const receiptDeadline = Math.min(deadline, Date.now() + 180000);
      let r;
      do {
        r = await read(url, 'eth_getTransactionReceipt', [row.hash], { pendingReceipt: true });
        if (r === null) {
          check(Date.now() < receiptDeadline, 'pending receipt, reconcile the original hash');
          await sleep(5000);
        }
      } while (r === null);
      check(
        r.status === '0x1' && r.transactionHash === row.hash && Number(r.blockNumber) > 0,
        'receipt'
      );
      highest = Math.max(highest, Number(r.blockNumber));
      first.set(row.hash, { number: r.blockNumber, hash: r.blockHash });
    }
    while (true) {
      const final = await read(url, 'eth_getBlockByNumber', ['finalized', false]);
      if (Number(final.number) >= highest) break;
      check(Date.now() < deadline, 'not finalized within the time limit, do not resubmit');
      await sleep(45000);
    }
    const verified = [];
    for (const row of rows) {
      const tx = await read(url, 'eth_getTransactionByHash', [row.hash]);
      const receipt = await read(url, 'eth_getTransactionReceipt', [row.hash]);
      const seen = first.get(row.hash);
      check(receipt.blockNumber === seen.number && receipt.blockHash === seen.hash &&
        isHexString(seen.hash, 32), 'receipt moved before finality');
      const block = await read(url, 'eth_getBlockByNumber', [receipt.blockNumber, false]);
      const result = verifyTransaction(row, tx, receipt, block, OWNER, recovering);
      if (result.skipped) {
        result.effects_digest = await recoverPartialBatch(read, url, tx, block, result.skipped_indices);
      }
      verified.push(result);
    }
    return verified;
  });
  check(JSON.stringify(results[0]) === JSON.stringify(results[1]), 'public nodes disagree');
  return results[0];
}

const state = new Interface([
  'function merkleRoot() view returns(bytes32)',
  'function getSanctionedAddresses() view returns(address[])',
  'function getRiskProfile(address) view returns(uint8,uint8,bytes32[],uint256,bool)',
]);

async function recoverPartialBatch(read, url, tx, block, skippedIndices) {
  const [accounts, scores, tiers, flags, tags] = events.parseTransaction({ data: tx.input }).args;
  const profiles = [];
  const now = BigInt(block.timestamp);
  for (let i = 0; i < accounts.length; i++) {
    const data = state.encodeFunctionData('getRiskProfile', [accounts[i]]);
    const encoded = await read(url, 'eth_call', [{ to: RISK, data }, block.number]);
    const [score, tier, actual, updated, listed] = state.decodeFunctionResult('getRiskProfile', encoded);
    if (skippedIndices.includes(i)) {
      check(updated > 0n && updated <= now && now - updated < 3600n, 'unexplained cooldown');
    } else {
      check(updated === now && score === scores[i] && tier === tiers[i] && listed === flags[i] &&
        digest(actual) === digest(tags[i]), 'partial batch effect');
    }
    profiles.push([accounts[i], encoded]);
  }
  const header = await read(url, 'eth_getBlockByNumber', [block.number, false]);
  check(header.number === block.number && header.hash === block.hash, 'recovery block moved');
  return digest(profiles);
}

// Both readers must cover the same finalized height. Bracket the numbered
// eth_calls with canonical hash checks, including on a replacement reader.
async function verifySnapshot(manifest, verified, read = rpc) {
  const finalized = async url => {
    check(BigInt(await read(url, 'eth_chainId', [])) === 11155111n, 'chain');
    const block = await read(url, 'eth_getBlockByNumber', ['finalized', false]);
    const number = Number(block.number);
    check(Number.isSafeInteger(number) && number > 0, 'finalized height');
    return number;
  };
  const height = Math.min(...await readPair(finalized));
  check(verified.every(row => row.finalized && row.block <= height), 'snapshot predates receipt');
  const at = toQuantity(height);
  const members = Object.keys(manifest.members);
  const expected = [...members, ...manifest.pending_removals].sort();
  const accounts = [...expected, ...manifest.removed];
  const [a, b] = await readPair(async url => {
    check(await finalized(url) >= height, 'finalized height regressed');
    const blockAt = async number => {
      const block = await read(url, 'eth_getBlockByNumber', [number, false]);
      check(block.number === number && isHexString(block.hash, 32), 'block header');
      return block.hash;
    };
    const hash = await blockAt(at);
    for (const row of verified) {
      check(await blockAt(toQuantity(row.block)) === row.blockHash, 'receipt block changed');
    }
    async function call(name, args = []) {
      const data = state.encodeFunctionData(name, args);
      const to = name === 'merkleRoot' ? MERKLE : RISK;
      const response = await read(url, 'eth_call', [{ to, data }, at]);
      return state.decodeFunctionResult(name, response);
    }
    check((await call('merkleRoot'))[0] === manifest.root, 'finalized root');
    const [listed] = await call('getSanctionedAddresses');
    check(digest(listed.map(a => a.toLowerCase()).sort()) === digest(expected), 'sanction membership');
    const pending = new Set(manifest.pending_removals);
    const profiles = [];
    for (let i = 0; i < accounts.length; i += 5) {
      const rows = await Promise.all(accounts.slice(i, i + 5).map(async address => {
        const [score, tier, tags, updated, sanctioned] = await call('getRiskProfile', [address]);
        const target = manifest.members[address];
        const tagDigest = digest([...tags].sort());
        check(updated > 0n, 'missing profile');
        if (target) {
          check(sanctioned && Number(score) === target.score && Number(tier) === target.tier &&
            tagDigest === target.tag_digest, 'profile values or tags');
        } else if (pending.has(address)) {
          check(sanctioned, 'pending removal unexpectedly cleared');
        } else {
          check(!sanctioned && score === 0n && tier === 0n && tags.length === 0, 'removal');
        }
        return [address, Number(score), Number(tier), tagDigest, String(updated), sanctioned];
      }));
      profiles.push(...rows);
    }
    check(await blockAt(at) === hash, 'snapshot moved');
    return { hash, digest: digest(profiles), reader: new URL(url).hostname };
  });
  check(a.hash === b.hash && a.digest === b.digest && a.reader !== b.reader, 'public nodes disagree');
  return {
    block_number: height, block_hash: a.hash, profile_digest: a.digest,
    verified_profiles: accounts.length, readers: [a.reader, b.reader],
  };
}

function submissions(records, { requireSigned = false } = {}) {
  const rows = [];
  const nonces = new Set();
  for (let i = 0; i < records.length;) {
    const intent = records[i++];
    const signed = records[i]?.phase === 'signed' ? records[i++] : null;
    const sent = records[i]?.phase === 'submitted' ? records[i++] : null;
    check(signed || sent, 'broadcast outcome unknown, reconcile by operator and nonce');
    // Old two-line archives remain readable. A missing reply is only legal
    // on the final call, and only the original signed hash may be checked.
    check(
      intent.phase === 'intent' &&
        (!requireSigned || signed) &&
        (sent || i === records.length) &&
        (!signed || !sent || signed.hash === sent.hash) &&
        Number.isSafeInteger(intent.nonce) && intent.nonce >= 0 && !nonces.has(intent.nonce) &&
        [signed, sent].filter(Boolean).every(record =>
          isHexString(record.hash, 32) &&
          ['kind', 'dataHash', 'attemptedAt', 'maximumWei', 'nonce'].every(
            key => intent[key] === record[key]
          )
        ),
      'journal records disagree'
    );
    nonces.add(intent.nonce);
    rows.push(sent || signed);
  }
  return rows;
}

async function main() {
  const rows = readJournal();
  const env = process.env;
  const stage = env.DAILY_STAGE_PASSED === 'true' ? readStage(env, rows) : null;
  const verified = await verifyAll(submissions(rows, { requireSigned: Boolean(stage) }));
  const proof = {
    checkedAt: new Date().toISOString(), chainId: 11155111, operator: OWNER,
    verified, journal_digest: digest(rows),
  };
  if (stage) {
    proof.version = stage.release.version;
    proof.snapshot = await verifySnapshot(stage.release.manifest, verified);
    proof.checkedAt = new Date().toISOString();
    validateFinality(stage.release, rows, proof);
    report(stage.release, 'finalized', { snapshot: proof.snapshot });
  }
  fs.writeFileSync(proofPath, JSON.stringify(proof, null, 2), { flush: true });
  if (stage) fs.appendFileSync(env.GITHUB_OUTPUT, 'proof=' + digest(proof) + '\n');
  const lines = ['## Sepolia finality', '', 'Finalized transactions | ' + verified.length, ''];
  for (const row of verified) {
    lines.push(
      '- ' +
        row.kind +
        ' · [' +
        row.block +
        '](https://sepolia.etherscan.io/tx/' +
        row.hash +
        ') · ' +
        row.feeWei +
        ' wei'
    );
  }
  if (!verified.length) lines.push('No transactions submitted.');
  if (stage) lines.push('Checked ' + proof.snapshot.verified_profiles +
    ' profiles at finalized block ' + proof.snapshot.block_number + ' on both readers.');
  if (process.env.GITHUB_STEP_SUMMARY)
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n');
  console.log('Verified finalized transactions:', verified.length);
}
if (require.main === module)
  main().catch((error) => {
    console.error(
      'Finality check failed. Inspect original hashes without replaying the sync.',
      error.message
    );
    process.exitCode = 1;
  });
module.exports = { verifyTransaction, verifyAll, verifyRecovery, submissions, verifySnapshot };
