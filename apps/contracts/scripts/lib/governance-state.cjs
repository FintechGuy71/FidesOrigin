'use strict';

const { ethers } = require('ethers');

function blockNumber(hex) {
  if (!ethers.isHexString(hex) || hex === '0x' || !Number.isSafeInteger(Number(hex))) {
    throw new Error('Invalid block height');
  }
  return Number(hex);
}

function address(value) {
  if (!ethers.isAddress(value) || value === ethers.ZeroAddress)
    throw new Error('Expected nonzero address');
  return ethers.getAddress(value);
}

function addresses(values) {
  if (!Array.isArray(values)) throw new Error('Address list required');
  const normalized = values.map(address);
  if (new Set(normalized).size !== normalized.length) throw new Error('Duplicate address');
  return normalized;
}

async function finalizedReader(send, chainId) {
  if (
    ![31337, 11155111].includes(chainId) ||
    blockNumber(await send('eth_chainId', [])) !== chainId
  ) {
    throw new Error('Unexpected governance network');
  }
  const header = await send('eth_getBlockByNumber', ['finalized', false]);
  if (!ethers.isHexString(header?.hash, 32) || header.hash === ethers.ZeroHash) {
    throw new Error('A finalized block is required');
  }
  const block = { number: blockNumber(header.number), hash: header.hash };
  const tag = ethers.toQuantity(block.number);
  const getCode = async (target, at = block.number) => {
    const result = await send('eth_getCode', [address(target), ethers.toQuantity(at)]);
    if (!ethers.isHexString(result, true)) throw new Error('Invalid code response');
    return result;
  };
  const getStorage = (target, slot) => send('eth_getStorageAt', [address(target), slot, tag]);
  const call = async (target, signature, ...args) => {
    const fn = ethers.FunctionFragment.from('function ' + signature);
    if (fn.stateMutability !== 'view') throw new Error('View functions only');
    const abi = new ethers.Interface([fn]);
    const data = abi.encodeFunctionData(fn, args);
    const result = await send('eth_call', [{ to: address(target), data }, tag]);
    // Reject noncanonical booleans and trailing words before interpreting grants or links.
    const decoded = abi.decodeFunctionResult(fn, result);
    if (
      !ethers.isHexString(result, true) ||
      abi.encodeFunctionResult(fn, decoded) !== result.toLowerCase()
    ) {
      throw new Error('Invalid governance readback');
    }
    return decoded[0];
  };
  const confirm = async () => {
    const again = await send('eth_getBlockByNumber', [tag, false]);
    if (
      again?.hash !== block.hash ||
      blockNumber(again.number) !== block.number ||
      blockNumber(await send('eth_chainId', [])) !== chainId
    )
      throw new Error('Finalized anchor changed');
  };
  const getLogs = (filter) => send('eth_getLogs', [filter]);
  const getHash = async (number) => {
    const result = await send('eth_getBlockByNumber', [ethers.toQuantity(number), false]);
    if (blockNumber(result.number) !== number || !ethers.isHexString(result.hash, 32)) {
      throw new Error('Invalid history anchor');
    }
    return result.hash;
  };
  return { block, getCode, getStorage, call, confirm, getLogs, getHash };
}

const events = new ethers.Interface([
  'event RoleGranted(bytes32 indexed role,address indexed account,address indexed sender)',
  'event RoleRevoked(bytes32 indexed role,address indexed account,address indexed sender)',
  'event RoleGrantedDetailed(bytes32 indexed role,address indexed account,address indexed sender,uint256 timestamp,string reason)',
  'event RoleRevokedDetailed(bytes32 indexed role,address indexed account,address indexed sender,uint256 timestamp,string reason)',
  'event EmergencyOperatorAdded(address indexed operator)',
  'event EmergencyOperatorRemoved(address indexed operator)',
]);

// One paginated log stream across all targets. A failed page invalidates the entire stream.
async function readHistory(reader, targets, start) {
  const result = new Map(targets.map((target) => [target, []]));
  if (!Number.isSafeInteger(start) || start < 1 || start > reader.block.number) return result;
  const topics = [events.fragments.map((fragment) => fragment.topicHash)];
  const hashes = new Map();
  try {
    for (let from = start; from <= reader.block.number; from += 2000) {
      const to = Math.min(from + 1999, reader.block.number);
      const logs = await reader.getLogs({
        address: targets,
        topics,
        fromBlock: ethers.toQuantity(from),
        toBlock: ethers.toQuantity(to),
      });
      for (const log of logs) {
        const number = blockNumber(log.blockNumber);
        if (log.removed || number < from || number > to) throw new Error('Out-of-range event');
        if (!hashes.has(number)) hashes.set(number, await reader.getHash(number));
        if (log.blockHash !== hashes.get(number)) throw new Error('Orphaned governance event');
        const { name, args } = events.parseLog(log);
        result.get(address(log.address)).push({
          block: number,
          index: blockNumber(log.logIndex),
          id: args.role ?? null,
          account: args.account ?? args.operator,
          granted: name.startsWith('RoleGranted') || name === 'EmergencyOperatorAdded',
        });
      }
    }
  } catch {
    return new Map();
  }
  return result;
}

async function deploymentHistory(reader, target, logs, ids) {
  const summary = { status: 'unknown', events: logs?.length ?? 0 };
  const rights = new Map();
  const unrecognizedRoles = new Set();
  if (!logs?.length) return { summary, rights, unrecognizedRoles: [] };
  logs.sort((a, b) => a.block - b.block || a.index - b.index);
  const first = logs[0].block;
  for (const item of logs) {
    if (!ids.includes(item.id)) unrecognizedRoles.add(item.id);
    if (!rights.has(item.id)) rights.set(item.id, new Map());
    rights.get(item.id).set(item.account, item.granted);
  }
  try {
    const created =
      (await reader.getCode(target, first - 1)) === '0x' &&
      (await reader.getCode(target, first)) !== '0x';
    if (
      created &&
      logs.some((item) => item.block === first && item.id === ethers.ZeroHash && item.granted)
    ) {
      summary.deploymentBlock = first;
      summary.status = 'pass';
    }
  } catch {
    // An archival gap must never become a claim that no other role holders exist.
  }
  if (unrecognizedRoles.size) summary.status = 'blocked';
  return { summary, rights, unrecognizedRoles: [...unrecognizedRoles] };
}

module.exports = { address, addresses, finalizedReader, readHistory, deploymentHistory };
