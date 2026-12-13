/**
 * [历史脚本 2026-12-10 标注] R3 升级的 propose 阶段脚本，2026-09-20 的 R3 升级已执行完毕。
 * 下方 OLD_FACETS 是**被替换掉**的 preR3 facet 地址（`packages/config/deployments.json` 的
 * `networks.sepolia.deprecated` 段），属历史记录而非配置错误；本脚本不应再执行。
 * 现役部署/升级请走 `apps/contracts/scripts/deploy-full.js` 与治理提案流程。
 */
// [AUDIT FIX 2026-09-18 R3] 第三轮审计合约修复的部署+提案脚本（propose 阶段）
// 升级路径：UUPS 代理 × 3（RiskRegistry/PolicyEngine/FidesCompliance）
//         + Diamond facet 替换 × 3（Wallet/Asset/Loupe）
// 全部走 48h 时间锁：本脚本只做 deploy + propose，execute 由 upgrade-r3-execute.js 在 48h 后执行
const { ethers } = require('./lib/hardhat-runtime.cjs');
const fs = require("fs");
const path = require("path");

const ADMIN = "0x5F6Ae278e7a62E64F9F467a91B693f372b84a374";
const ADDR = {
  RiskRegistry: "0x953f985f38f94d6159c0600d1f15D543895cE896",
  PolicyEngine: "0xCA12BB2daD2a6D429277823366D8C88a490EDDeA",
  FidesCompliance: "0x2625eA99A0E7D419b8051C4f2B3cC0b5d78d79D5",
  Diamond: "0xdF36A8b16F064308eeDE21A740FAc4e87b724F0E",
};
const OLD_FACETS = {
  WalletComplianceFacet: "0x3C99EF323832FB723A6eff4A43B03A03b8CC3917",
  AssetComplianceFacet: "0xD80Ccee6167818E307bbAF436060003EeB6e415d",
  DiamondLoupeFacet: "0x3d9C891145226Bc49D43a82Ec3cc95Ff526EBeE3",
};

// FacetCutAction: Add=0, Replace=1, Remove=2
const UUPS_ABI = [
  "function proposeUpgrade(address newImplementation) returns (bytes32)",
  "function upgradeTimelockDelay() view returns (uint256)",
];
const CUT_ABI = [
  "function proposeDiamondCut(tuple(address facetAddress, uint8 action, bytes4[] functionSelectors)[] _diamondCut, address _init, bytes _calldata)",
];
const LOUPE_ABI = [
  "function facetFunctionSelectors(address facet) view returns (bytes4[])",
];

async function main() {
  await require('./lib/hardhat-runtime.cjs').initializeHardhat();
  await require('./lib/sepolia-overlap.cjs').assertNoSepoliaOverlap(ethers, ADDR.Diamond);
  const [signer] = await ethers.getSigners();
  console.log("signer:", signer.address);
  if (signer.address.toLowerCase() !== ADMIN.toLowerCase()) {
    throw new Error("signer != expected ADMIN " + ADMIN);
  }
  // [SAFETY] 只允许 Sepolia，避免误在其它链部署实现并发起升级提案。
  const network = await ethers.provider.getNetwork();
  if (network.chainId !== 11155111n) {
    throw new Error(`Refusing to run on chainId=${network.chainId}; expected 11155111 (Sepolia).`);
  }
  for (const [name, address] of Object.entries(ADDR)) {
    const code = await ethers.provider.getCode(address);
    if (!code || code === "0x") {
      throw new Error(`${name} has no code at ${address} on chainId=${network.chainId}`);
    }
  }

  // [P1 FIX] 预检：OLD_FACETS 必须真的注册在 Diamond 上。
  // OLD_FACETS 写死的是 preR3 一代地址（packages/config/deployments.json 的 deprecated 段
  // 已标注"禁止新代码引用"），而 Diamond 现在服务的是 current 段的 facet 地址。
  // 一旦 facet 已经换代，facetFunctionSelectors 返回空数组，最终
  // LibDiamond.replaceFunctions 以 "LibDiamond: No selectors in facet to cut" revert ——
  // 而那已经是部署完 3 个实现 + 3 个 facet、并发完 3 个 proposeUpgrade 之后的事了。
  // 这里提前失败，并把"地址已换代"直接告诉运维。
  const loupe = new ethers.Contract(ADDR.Diamond, LOUPE_ABI, signer);
  for (const [name, address] of Object.entries(OLD_FACETS)) {
    const code = await ethers.provider.getCode(address);
    if (!code || code === "0x") {
      throw new Error(
        `OLD_FACETS.${name} (${address}) has no code on chainId=${network.chainId} — ` +
        "it is not a deployed facet. Update OLD_FACETS to the facets currently registered on the Diamond."
      );
    }
    const selectors = [...(await loupe.facetFunctionSelectors(address))].map((s) => String(s));
    if (selectors.length === 0) {
      throw new Error(
        `OLD_FACETS.${name} (${address}) has no selectors registered on the Diamond ${ADDR.Diamond} — ` +
        "these are the preR3 generation, but the Diamond now serves the current generation " +
        "(see packages/config/deployments.json → networks.sepolia.diamond.facets). " +
        "Update OLD_FACETS before running the R3 upgrade."
      );
    }
    console.log(`OLD facet ${name} (${address}): ${selectors.length} selectors registered`);
  }

  const bal = await ethers.provider.getBalance(signer.address);
  console.log("balance:", ethers.formatEther(bal), "ETH");

  // [P1 FIX] 记录必须包含 oldFacets：upgrade-r3-execute.js 依赖它重建与本提案
  // 字节一致的 diamondCut 载荷（旧实现漏写该字段，执行阶段直接 TypeError）。
  const out = { timestamp: new Date().toISOString(), implementations: {}, facets: {}, oldFacets: { ...OLD_FACETS }, proposals: {} };

  // ── 1. 部署 UUPS 新实现 ─────────────────────────────────────────────
  for (const name of ["RiskRegistry", "PolicyEngine", "FidesCompliance"]) {
    const F = await ethers.getContractFactory(name);
    const impl = await F.deploy();
    await impl.waitForDeployment();
    const addr = await impl.getAddress();
    console.log("deployed impl", name, addr);
    out.implementations[name] = addr;
  }

  // ── 2. UUPS proposeUpgrade × 3 ──────────────────────────────────────
  for (const name of ["RiskRegistry", "PolicyEngine", "FidesCompliance"]) {
    const proxy = new ethers.Contract(ADDR[name], UUPS_ABI, signer);
    const delay = await proxy.upgradeTimelockDelay().catch(() => 48n * 3600n);
    const tx = await proxy.proposeUpgrade(out.implementations[name]);
    const receipt = await tx.wait();
    console.log("proposed upgrade", name, "tx:", receipt.hash, "executeAfter:", new Date(Number(Date.now() / 1000 + Number(delay)) * 1000).toISOString());
    out.proposals[name] = { tx: receipt.hash, newImpl: out.implementations[name], delaySeconds: Number(delay) };
  }

  // ── 3. 部署新 facets ────────────────────────────────────────────────
  for (const name of Object.keys(OLD_FACETS)) {
    const F = await ethers.getContractFactory(name);
    const facet = await F.deploy();
    await facet.waitForDeployment();
    const addr = await facet.getAddress();
    console.log("deployed facet", name, addr);
    out.facets[name] = addr;
  }

  // ── 4. proposeDiamondCut（Replace 三个 facet 的全部 selectors）──────
  const cuts = [];
  for (const name of Object.keys(OLD_FACETS)) {
    // [P1 FIX] ethers v6 的 facetFunctionSelectors 返回只读 Result 数组，
    // 直接放进 struct 会编码失败（见 upgrade-r3-propose-cut.js 的说明）。
    // 必须先复制成普通数组并统一转成字符串。
    const raw = await loupe.facetFunctionSelectors(OLD_FACETS[name]);
    const selectors = [...raw].map((s) => String(s));
    console.log(name, "old facet selectors:", selectors.length);
    cuts.push({
      facetAddress: out.facets[name],
      action: 1, // Replace
      functionSelectors: selectors,
    });
  }
  const cutter = new ethers.Contract(ADDR.Diamond, CUT_ABI, signer);
  const tx = await cutter.proposeDiamondCut(cuts, ethers.ZeroAddress, "0x");
  const receipt = await tx.wait();
  if (!receipt || receipt.status !== 1) {
    throw new Error(`proposeDiamondCut failed (status=${receipt ? receipt.status : "unknown"})`);
  }
  console.log("proposed diamondCut tx:", receipt.hash, "(48h 后可执行)");
  // 提案哈希 = keccak256(abi.encode(cuts, init, calldata))，执行阶段据此校验载荷字节一致。
  const proposalHash = ethers.keccak256(
    ethers.AbiCoder.defaultAbiCoder().encode(
      ["tuple(address facetAddress, uint8 action, bytes4[] functionSelectors)[]"],
      [cuts]
    )
  );
  console.log("diamondCut proposal hash:", proposalHash);
  out.proposals.DiamondCut = {
    tx: receipt.hash,
    proposalHash,
    cuts: cuts.map((c) => ({
      facetAddress: c.facetAddress,
      action: c.action,
      functionSelectors: [...c.functionSelectors],
    })),
  };

  const outPath = path.join(__dirname, "..", "deployments", "r3-upgrade-proposals.json");
  fs.writeFileSync(outPath, JSON.stringify(out, null, 2));
  console.log("written:", outPath);
  console.log("DONE —— 48h 后执行 upgrade-r3-execute.js");
}

main().catch((e) => { console.error(e); process.exit(1); });
