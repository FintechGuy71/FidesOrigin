// R3 升级：execute 阶段（48h 时间锁到期后执行）
// 执行 UUPS upgradeToAndCall × 3 + diamondCut × 1
// 用法：ADMIN_PRIVATE_KEY=0x... npx hardhat run scripts/upgrade-r3-execute.js --network sepolia
const { ethers } = require('./lib/hardhat-runtime.cjs');
const fs = require("fs");
const path = require("path");

const ADMIN = "0x5F6Ae278e7a62E64F9F467a91B693f372b84a374";
const CHAIN_ID = 11155111n;
const ADDR = {
  RiskRegistry: "0x953f985f38f94d6159c0600d1f15D543895cE896",
  PolicyEngine: "0xCA12BB2daD2a6D429277823366D8C88a490EDDeA",
  FidesCompliance: "0x2625eA99A0E7D419b8051C4f2B3cC0b5d78d79D5",
  Diamond: "0xdF36A8b16F064308eeDE21A740FAc4e87b724F0E",
};
const RECORD_PATH = path.join(__dirname, "..", "deployments", "r3-upgrade-proposals.json");

const UUPS_ABI = [
  "function upgradeToAndCall(address newImplementation, bytes data) payable",
  "function implementationToProposal(address) view returns (bytes32)",
  "function upgradeProposals(bytes32) view returns (uint256)",
];
const CUT_ABI = [
  "function diamondCut(tuple(address facetAddress, uint8 action, bytes4[] functionSelectors)[] _diamondCut, address _init, bytes _calldata)",
];
const LOUPE_ABI = ["function facetFunctionSelectors(address facet) view returns (bytes4[])"];
const ERC1967_IMPL_SLOT = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";

// [P1 FIX] 提案记录必须包含 oldFacets —— 它是重建 diamondCut 载荷的唯一来源。
// 旧记录的写盘脚本没有该字段，执行阶段直接 TypeError，整个 R3 升级流程无法完成。
function loadRecord() {
  if (!fs.existsSync(RECORD_PATH)) {
    throw new Error(`Proposal record not found: ${RECORD_PATH}. Run upgrade-r3-propose.js first.`);
  }
  let rec;
  try {
    rec = JSON.parse(fs.readFileSync(RECORD_PATH, "utf8"));
  } catch (error) {
    throw new Error(`Proposal record is not valid JSON (${RECORD_PATH}): ${error.message}`);
  }
  if (!rec || typeof rec !== "object") {
    throw new Error(`Proposal record has unexpected structure: ${RECORD_PATH}`);
  }
  if (!rec.implementations || typeof rec.implementations !== "object") {
    throw new Error(`Proposal record has no "implementations" section: ${RECORD_PATH}`);
  }
  if (!rec.facets || typeof rec.facets !== "object" || Object.keys(rec.facets).length === 0) {
    throw new Error(`Proposal record has no "facets" section: ${RECORD_PATH}`);
  }
  if (!rec.oldFacets || typeof rec.oldFacets !== "object") {
    throw new Error(
      `Proposal record has no "oldFacets" section: ${RECORD_PATH}. ` +
      'Re-run upgrade-r3-propose.js — the propose step must record oldFacets.'
    );
  }
  const facetKeys = Object.keys(rec.facets).sort();
  const oldKeys = Object.keys(rec.oldFacets).sort();
  const missing = facetKeys.filter((k) => !oldKeys.includes(k));
  const extra = oldKeys.filter((k) => !facetKeys.includes(k));
  if (missing.length > 0 || extra.length > 0) {
    throw new Error(
      `Proposal record facet sets do not match — facets=[${facetKeys.join(",")}] ` +
      `oldFacets=[${oldKeys.join(",")}] missing=[${missing.join(",")}] unexpected=[${extra.join(",")}]`
    );
  }
  return rec;
}

async function main() {
  await require('./lib/hardhat-runtime.cjs').initializeHardhat();
  await require('./lib/sepolia-overlap.cjs').assertNoSepoliaOverlap(ethers, ADDR.Diamond);
  const [signer] = await ethers.getSigners();
  if (signer.address.toLowerCase() !== ADMIN.toLowerCase()) throw new Error("signer != ADMIN");

  const rec = loadRecord();

  // [SAFETY] 链校验 + 目标地址必须真的有代码（否则 no-op 交易也会返回 status=1）。
  const network = await ethers.provider.getNetwork();
  if (network.chainId !== CHAIN_ID) {
    throw new Error(`Refusing to run on chainId=${network.chainId}; expected ${CHAIN_ID} (Sepolia).`);
  }
  for (const [name, address] of Object.entries(ADDR)) {
    const code = await ethers.provider.getCode(address);
    if (!code || code === "0x") {
      throw new Error(`${name} has no code at ${address} on chainId=${network.chainId}`);
    }
  }

  // [P1 FIX] 预检：oldFacets 里的地址必须仍在 Diamond 上注册着选择器。
  // 否则 cuts 会带上空的 functionSelectors，diamondCut 会以
  // "LibDiamond: No selectors in facet to cut" revert —— 而那时上面的 3 个 UUPS 升级
  // 已经生效，系统会停在"UUPS 已升、facet 未换"的半完成状态。
  // 所以这一步必须发生在任何写操作之前。
  const loupe = new ethers.Contract(ADDR.Diamond, LOUPE_ABI, signer);
  for (const [name, address] of Object.entries(rec.oldFacets)) {
    const code = await ethers.provider.getCode(address);
    if (!code || code === "0x") {
      throw new Error(
        `oldFacets.${name} (${address}) has no code on chainId=${network.chainId} — it is not a deployed facet.`
      );
    }
    const selectors = [...(await loupe.facetFunctionSelectors(address))].map((s) => String(s));
    if (selectors.length === 0) {
      throw new Error(
        `oldFacets.${name} (${address}) has no selectors registered on the Diamond ${ADDR.Diamond} — ` +
        "the recorded old facets are no longer the ones serving the Diamond. " +
        "Refusing to run the UUPS upgrades, because the facet half would fail afterwards."
      );
    }
    console.log(`old facet ${name} (${address}): ${selectors.length} selectors registered`);
  }

  // ── UUPS 升级 × 3 ──────────────────────────────────────────────────
  // 提案 ID 方案按合约而异（2026-09-19 预检发现）：
  //   RiskRegistry / FidesCompliance → implementationToProposal(newImpl) 映射
  //   PolicyEngine → keccak256(abi.encode(newImpl, chainId)) 计算值
  for (const name of ["RiskRegistry", "PolicyEngine", "FidesCompliance"]) {
    const proxy = new ethers.Contract(ADDR[name], UUPS_ABI, signer);
    const newImpl = rec.implementations[name];
    if (!newImpl || !ethers.isAddress(newImpl)) {
      throw new Error(`Proposal record has no valid implementation for ${name}`);
    }
    let pid;
    try {
      pid = await proxy.implementationToProposal(newImpl);
    } catch {
      // PolicyEngine：无映射，按源码规则计算
      pid = ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(
        ["address", "uint256"], [newImpl, CHAIN_ID]
      ));
    }
    if (pid === ethers.ZeroHash) { console.log(name, "无提案或已执行，跳过"); continue; }
    const after = await proxy.upgradeProposals(pid);
    const now = BigInt(Math.floor(Date.now() / 1000));
    if (now < after) {
      console.log(name, "时间锁未到期，还需", Number(after - now), "秒");
      continue;
    }
    const tx = await proxy.upgradeToAndCall(newImpl, "0x");
    const receipt = await tx.wait();
    if (!receipt || receipt.status !== 1) {
      throw new Error(`upgrade of ${name} failed (status=${receipt ? receipt.status : "unknown"})`);
    }
    // 读回 ERC-1967 实现槽，确认升级真的生效（不只看交易成功）。
    const raw = await ethers.provider.getStorage(ADDR[name], ERC1967_IMPL_SLOT);
    const currentImpl = ethers.getAddress(ethers.dataSlice(raw, 12));
    if (currentImpl.toLowerCase() !== newImpl.toLowerCase()) {
      throw new Error(
        `${name}: ERC-1967 implementation slot is ${currentImpl}, expected ${newImpl} — upgrade did not take effect`
      );
    }
    console.log("upgraded", name, "->", newImpl, "tx:", receipt.hash);
  }

  // ── Diamond cut ────────────────────────────────────────────────────
  const cuts = [];
  for (const name of Object.keys(rec.facets)) {
    const raw = await loupe.facetFunctionSelectors(rec.oldFacets[name]);
    cuts.push([rec.facets[name], 1, [...raw].map((s) => String(s))]);
  }

  // 载荷必须与提案时字节一致，否则 DiamondCutFacet 会 revert NoProposalFound。
  const proposalHash = ethers.keccak256(
    ethers.AbiCoder.defaultAbiCoder().encode(
      ["tuple(address facetAddress, uint8 action, bytes4[] functionSelectors)[]"],
      [cuts.map((c) => [c[0], c[1], c[2]])]
    )
  );
  const recordedHash = typeof rec.proposals?.DiamondCut === "string"
    ? rec.proposals.DiamondCut
    : rec.proposals?.DiamondCut?.proposalHash;
  if (recordedHash && recordedHash.toLowerCase() !== proposalHash.toLowerCase()) {
    throw new Error(
      `diamondCut payload does not match the recorded proposal — expected hash ${recordedHash}, got ${proposalHash}`
    );
  }

  const cutter = new ethers.Contract(ADDR.Diamond, CUT_ABI, signer);
  const tx = await cutter.diamondCut(cuts, ethers.ZeroAddress, "0x");
  const receipt = await tx.wait();
  if (!receipt || receipt.status !== 1) {
    throw new Error(`diamondCut failed (status=${receipt ? receipt.status : "unknown"})`);
  }
  console.log("diamondCut executed tx:", receipt.hash);

  // 读回注册结果，确认新 facet 真的接管了选择器。
  for (const name of Object.keys(rec.facets)) {
    const now = await loupe.facetFunctionSelectors(rec.facets[name]);
    if (!now || now.length === 0) {
      throw new Error(`diamondCut reported success but ${name} (${rec.facets[name]}) has no registered selectors`);
    }
    console.log("facet", name, "->", rec.facets[name], "selectors:", now.length);
  }
  console.log("DONE —— 全部升级已生效");
}

main().catch((e) => { console.error(e); process.exit(1); });
