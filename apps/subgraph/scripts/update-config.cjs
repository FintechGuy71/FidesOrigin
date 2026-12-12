#!/usr/bin/env node
/**
 * FidesOrigin subgraph 配置同步 —— 唯一权威实现。
 *
 * [AUDIT 2026-12-07] 此前仓库里有三份互相分叉的实现：
 *   - apps/subgraph/deploy-sepolia.sh    sed 匹配 0 行 + 无条件打印「已更新」
 *   - apps/subgraph/auto-sync.sh         yaml.stringify 重写整份 YAML，注释全丢
 *   - scripts/update-subgraph-config.ts  整体替换 networks.json 的网络段（丢条目）
 *                                       + 全局覆盖所有 startBlock
 * 三者都读不到正确路径、都会静默「成功」。本脚本是唯一实现，
 * 上述两个 shell 脚本与根 TS 脚本都改为调用它。
 *
 * 设计约束：
 *   1. 只替换 address / startBlock 的「值」，逐行改写 → 保留全部注释与缩进；
 *   2. 代理地址优先：deploy-full.js 记录 contracts[name] = { address: <proxy>, implementation }，
 *      旧记录的 upgrades[name].proxy 亦可。**绝不**使用 newImpl / implementation；
 *   3. 写回后重新解析并逐项断言地址，不匹配直接 exit 1 —— 消除「假成功」；
 *   4. networks.json 只做合并，不整体替换网络段；
 *   5. 未显式给 --start-block 时保留各 dataSource 现有 startBlock（不同合约部署区块不同）。
 *
 * 用法：
 *   node scripts/update-config.cjs [--network sepolia] [--deployment <json>]
 *                                  [--start-block <n>] [--dry-run]
 */

'use strict';

const fs = require('fs');
const path = require('path');

const SUBGRAPH_DIR = path.join(__dirname, '..');
const ADDRESS_RE = /^0x[0-9a-fA-F]{40}$/;
const ZERO_ADDRESS_RE = /^0x0{40}$/;

const CONTRACTS = [
  'RiskRegistry',
  'PolicyEngine',
  'ComplianceEngine',
  'FidesCompliance',
  'CompliantStableCoin',
  'QuarantineVault',
];

function parseArgs(argv) {
  const out = { network: 'sepolia', deployment: null, startBlock: null, dryRun: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--network') out.network = argv[++i];
    else if (a.startsWith('--network=')) out.network = a.slice('--network='.length);
    else if (a === '--deployment') out.deployment = argv[++i];
    else if (a.startsWith('--deployment=')) out.deployment = a.slice('--deployment='.length);
    else if (a === '--start-block') out.startBlock = Number(argv[++i]);
    else if (a.startsWith('--start-block=')) out.startBlock = Number(a.slice('--start-block='.length));
    else if (a === '--dry-run') out.dryRun = true;
    else throw new Error('未知参数: ' + a);
  }
  if (out.startBlock !== null && !Number.isFinite(out.startBlock)) {
    throw new Error('--start-block 必须是数字');
  }
  return out;
}

function isUsableAddress(a) {
  return typeof a === 'string' && ADDRESS_RE.test(a) && !ZERO_ADDRESS_RE.test(a);
}

/**
 * 代理地址优先。**绝不**回退到 implementation / newImpl —— 那会把实现合约
 * 地址写进 subgraph.yaml，索引不到任何事件。
 */
function readAddress(deployment, name) {
  const c = deployment && deployment.contracts && deployment.contracts[name];
  if (c && isUsableAddress(c.address)) return c.address;
  const u = deployment && deployment.upgrades && deployment.upgrades[name];
  if (u && isUsableAddress(u.proxy)) return u.proxy;
  return null;
}

function splitBlocks(lines) {
  const starts = [];
  for (let i = 0; i < lines.length; i++) {
    if (/^\s*-\s+kind:\s/.test(lines[i])) starts.push(i);
  }
  const blocks = [];
  for (let k = 0; k < starts.length; k++) {
    const start = starts[k];
    let end = k + 1 < starts.length ? starts[k + 1] : lines.length;
    for (let i = start + 1; i < end; i++) {
      if (/^templates:/.test(lines[i])) { end = i; break; }
    }
    blocks.push({ start, end });
  }
  return blocks;
}

function fieldIndex(lines, start, end, key) {
  const re = new RegExp('^\\s*' + key + ':');
  for (let i = start; i < end; i++) {
    if (re.test(lines[i])) return i;
  }
  return -1;
}

function fieldValue(line, key) {
  const re = new RegExp('^\\s*' + key + ':\\s*(.*)$');
  const m = re.exec(line);
  if (!m) throw new Error('无法解析 ' + key + ' 行: ' + line);
  return m[1].trim().replace(/^["']|["']$/g, '');
}

function replaceValue(line, key, value) {
  const re = new RegExp('^(\\s*' + key + ':\\s*)(.*)$');
  const m = re.exec(line);
  if (!m) throw new Error('无法解析 ' + key + ' 行: ' + line);
  const cur = m[2].trim();
  const q = /^["']/.test(cur) ? cur[0] : '';
  return m[1] + q + value + q;
}

function scanYaml(text, network) {
  const lines = text.split('\n');
  const found = new Map();
  for (const b of splitBlocks(lines)) {
    const ni = fieldIndex(lines, b.start, b.end, 'name');
    if (ni < 0) continue;
    const netIdx = fieldIndex(lines, b.start, b.end, 'network');
    if (netIdx >= 0 && fieldValue(lines[netIdx], 'network') !== network) continue;
    const name = fieldValue(lines[ni], 'name');
    const ai = fieldIndex(lines, b.start, b.end, 'address');
    const si = fieldIndex(lines, b.start, b.end, 'startBlock');
    found.set(name, {
      name,
      addressIndex: ai,
      startBlockIndex: si,
      address: ai >= 0 ? fieldValue(lines[ai], 'address') : null,
      startBlock: si >= 0 ? Number(fieldValue(lines[si], 'startBlock')) : null,
    });
  }
  return { lines, found };
}

function updateYaml(text, addrMap, startBlockOverride, network) {
  const { lines, found } = scanYaml(text, network);
  const resolved = new Map();
  const missing = [];
  for (const [name, addr] of Object.entries(addrMap)) {
    const entry = found.get(name);
    if (!entry || entry.addressIndex < 0) { missing.push(name); continue; }
    lines[entry.addressIndex] = replaceValue(lines[entry.addressIndex], 'address', addr);
    if (startBlockOverride !== null && entry.startBlockIndex >= 0) {
      lines[entry.startBlockIndex] = replaceValue(
        lines[entry.startBlockIndex],
        'startBlock',
        String(startBlockOverride)
      );
    }
    const sb = startBlockOverride !== null
      ? startBlockOverride
      : entry.startBlock;
    resolved.set(name, { address: addr, startBlock: sb });
  }
  if (missing.length === Object.keys(addrMap).length) {
    return { text, resolved, noDataSourcesForNetwork: true };
  }
  if (missing.length) {
    throw new Error(
      'subgraph.yaml 中找不到这些 dataSource（network=' + network + '）: ' + missing.join(', ')
    );
  }
  return { text: lines.join('\n'), resolved, noDataSourcesForNetwork: false };
}

/** 独立复验：重新解析写回后的文本，逐项断言地址。 */
function verifyYaml(text, addrMap, network) {
  const { found } = scanYaml(text, network);
  for (const [name, want] of Object.entries(addrMap)) {
    const entry = found.get(name);
    if (!entry) throw new Error('校验失败: 缺少 dataSource ' + name);
    if (String(entry.address).toLowerCase() !== String(want).toLowerCase()) {
      throw new Error('校验失败: ' + name + ' address 为 ' + entry.address + '，期望 ' + want);
    }
  }
}

function updateNetworks(text, network, resolved, startBlockOverride) {
  const data = JSON.parse(text);
  if (!data[network]) data[network] = {};
  for (const [name, info] of resolved) {
    const prev = data[network][name];
    const sb = startBlockOverride !== null
      ? startBlockOverride
      : (prev && Number.isFinite(prev.startBlock) ? prev.startBlock : (info.startBlock ?? 0));
    data[network][name] = { address: info.address, startBlock: sb };
  }
  return JSON.stringify(data, null, 2) + '\n';
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const deploymentPath = args.deployment
    ? path.resolve(args.deployment)
    : path.join(SUBGRAPH_DIR, '..', 'contracts', 'deployments', args.network + '-latest.json');

  if (!fs.existsSync(deploymentPath)) {
    console.error('❌ 部署记录不存在: ' + deploymentPath);
    console.error('   先跑 apps/contracts/scripts/deploy-full.js，或用 --deployment 指定路径');
    process.exit(1);
  }

  const deployment = JSON.parse(fs.readFileSync(deploymentPath, 'utf8'));
  const addrMap = {};
  const unresolved = [];
  for (const n of CONTRACTS) {
    const a = readAddress(deployment, n);
    if (a) addrMap[n] = a;
    else unresolved.push(n);
  }
  if (Object.keys(addrMap).length === 0) {
    console.error('❌ 部署记录里没有任何可用合约地址: ' + deploymentPath);
    process.exit(1);
  }
  if (unresolved.length) {
    console.warn('⚠️  部署记录缺少以下合约（保留 subgraph.yaml 现有地址）: ' + unresolved.join(', '));
  }

  const yamlPath = path.join(SUBGRAPH_DIR, 'subgraph.yaml');
  const networksPath = path.join(SUBGRAPH_DIR, 'networks.json');
  const yamlIn = fs.readFileSync(yamlPath, 'utf8');

  const { text: yamlOut, resolved, noDataSourcesForNetwork } = updateYaml(
    yamlIn,
    addrMap,
    args.startBlock,
    args.network
  );

  if (noDataSourcesForNetwork) {
    console.warn('⚠️  subgraph.yaml 中没有 network=' + args.network + ' 的 dataSource，跳过 YAML 更新');
  } else {
    verifyYaml(yamlOut, addrMap, args.network);
  }

  let networksOut = null;
  if (fs.existsSync(networksPath)) {
    networksOut = updateNetworks(
      fs.readFileSync(networksPath, 'utf8'),
      args.network,
      resolved,
      args.startBlock
    );
  }

  for (const [name, info] of resolved) {
    console.log('  ' + name.padEnd(20) + ' -> ' + info.address + ' (startBlock ' + info.startBlock + ')');
  }

  if (args.dryRun) {
    console.log('🧪 DRY RUN：未写盘');
    return;
  }

  if (!noDataSourcesForNetwork) {
    fs.writeFileSync(yamlPath, yamlOut, 'utf8');
    console.log('✅ subgraph.yaml 已更新并通过逐项校验');
  }
  if (networksOut !== null) {
    fs.writeFileSync(networksPath, networksOut, 'utf8');
    console.log('✅ networks.json 已合并更新');
  }
}

try {
  main();
} catch (err) {
  console.error('❌ ' + (err && err.message ? err.message : String(err)));
  process.exit(1);
}
