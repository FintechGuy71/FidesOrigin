/**
 * Deploy MerkleRiskRegistryFacet and add it to the Diamond (two-phase: propose → execute)
 *
 * [P1 FIX] 旧实现永远不可能成功，两个缺陷叠加：
 *   (a) 直接调用 diamondCut，但 DiamondCutFacet 强制 propose → 48h → execute，
 *       没有提案时执行会 revert NoProposalFound(proposalHash)；
 *   (b) cut 里塞的是 facet 的全部选择器（含 BaseFacet 继承来的 hasRole/getRoleAdmin/
 *       DEFAULT_ADMIN_ROLE/paused 以及重复的 ADMIN_ROLE()/ORACLE_ROLE() 常量），
 *       而这些选择器早已被其它 6 个 facet 注册，LibDiamond.addFunctions 会 revert
       "LibDiamond: Can't add function that already exists"。
 * 现在：脚本分成 propose / execute 两阶段，cut 只包含**尚未注册**的新选择器，
 * execute 阶段用与 propose 字节一致的载荷执行，并逐项校验回执与链上结果。
 *
 * Usage (sepolia):
 *   PHASE=propose ADMIN_PRIVATE_KEY=0x... npx hardhat run scripts/deploy-merkle-sepolia.js --network sepolia
 *   # 48h 之后：
 *   PHASE=execute ADMIN_PRIVATE_KEY=0x... npx hardhat run scripts/deploy-merkle-sepolia.js --network sepolia
 *
 * Usage (local):
 *   PHASE=propose npx hardhat run scripts/deploy-merkle-sepolia.js --network hardhat
 */

const fs = require("fs");
const path = require("path");
const hre = require('./lib/hardhat-runtime.cjs');
const { ethers } = hre;

// ─── Config ──────────────────────────────────────────────────────────

// Diamond address（优先取环境变量；否则按网络解析部署记录）
const DIAMOND_SEPOLIA = process.env.DIAMOND_ADDRESS || "";

// Initial Merkle Root (bytes32 zero = no initial root, must be set by admin)
const INITIAL_MERKLE_ROOT = process.env.INITIAL_MERKLE_ROOT || "0x0000000000000000000000000000000000000000000000000000000000000000";

// propose = 部署 facet 并发起 48h 提案；execute = 48h 后执行提案
const PHASE = (process.env.PHASE || "propose").toLowerCase();

const DEPLOYMENTS_DIR = path.join(__dirname, "..", "deployments");

// DiamondCutFacet ABI：propose → 48h → execute
const CUT_ABI = [
  "function proposeDiamondCut(tuple(address facetAddress, uint8 action, bytes4[] functionSelectors)[] _diamondCut, address _init, bytes _calldata)",
  "function diamondCut(tuple(address facetAddress, uint8 action, bytes4[] functionSelectors)[] _diamondCut, address _init, bytes _calldata)",
];

// DiamondLoupeFacet ABI
const LOUPE_ABI = [
  "function facets() view returns (tuple(address facetAddress, bytes4[] functionSelectors)[])",
  "function facetFunctionSelectors(address facet) view returns (bytes4[])",
];

// Diamond 访问控制 ABI：BaseFacet 把 _grantRole/_revokeRole 保持为 internal，
// 对外只暴露 hasRole/getRoleAdmin；角色表存在 Diamond 共享存储里。
const ACCESS_ABI = [
  "function hasRole(bytes32 role, address account) view returns (bool)",
];

const CUT_TUPLE_TYPE = "tuple(address facetAddress, uint8 action, bytes4[] functionSelectors)[]";
const FACET_CUT_ACTION_ADD = 0;

// ─── helpers ─────────────

function getSelectors(abi) {
    const iface = new ethers.Interface(abi);
    const result = [];
    for (const frag of iface.fragments) {
        if (frag.type !== "function") continue;
        if (frag.name === "initialize") continue;
        result.push({ selector: frag.selector, name: frag.name });
    }
    return result;
}

/**
 * 读取 Diamond 上已注册的全部选择器。
 */
async function registeredSelectors(loupe) {
    const registered = new Set();
    const facets = await loupe.facets();
    for (const facet of facets) {
        const selectors = facet.functionSelectors || facet[1] || [];
        for (const selector of selectors) registered.add(String(selector).toLowerCase());
    }
    return registered;
}

function computeProposalHash(cuts) {
    return ethers.keccak256(
        ethers.AbiCoder.defaultAbiCoder().encode(
            [CUT_TUPLE_TYPE],
            [cuts.map((c) => [c.facetAddress, c.action, c.functionSelectors])]
        )
    );
}

function recordPath(networkName) {
    return path.join(DEPLOYMENTS_DIR, `${networkName}-merkle-facet.json`);
}

function resolveDiamondAddress(network, isLocal) {
    if (DIAMOND_SEPOLIA) {
        if (!ethers.isAddress(DIAMOND_SEPOLIA)) {
            throw new Error(`DIAMOND_ADDRESS is not a valid address: ${DIAMOND_SEPOLIA}`);
        }
        return DIAMOND_SEPOLIA;
    }

    // 依次尝试实际存在的部署记录
    const candidates = isLocal
        ? [
            { file: "hardhat-latest.json", pick: (r) => r.contracts?.DiamondComplianceEngine?.address },
            { file: "hardhat-v3.0.3-diamond.json", pick: (r) => r.diamond },
        ]
        : [
            { file: "sepolia-latest.json", pick: (r) => r.contracts?.DiamondComplianceEngine?.address },
        ];

    for (const candidate of candidates) {
        const file = path.join(DEPLOYMENTS_DIR, candidate.file);
        if (!fs.existsSync(file)) continue;
        let record;
        try {
            record = JSON.parse(fs.readFileSync(file, "utf8"));
        } catch (error) {
            throw new Error(`Deployment record is not valid JSON (${file}): ${error.message}`);
        }
        const address = candidate.pick(record);
        if (address && ethers.isAddress(address)) {
            console.log("Loaded Diamond from deployment record:", file, "→", address);
            return address;
        }
    }

    throw new Error(
        "No Diamond deployment found. Set DIAMOND_ADDRESS, or deploy the Diamond first " +
        `(looked for: ${candidates.map((c) => c.file).join(", ")}).`
    );
}

// ─── propose 阶段 ───────────────────────────────────────────────────

async function proposePhase(diamondAddr, loupe, networkName, network, signer) {
    const artifact = await hre.artifacts.readArtifact("MerkleRiskRegistryFacet");
    const facetSelectors = getSelectors(artifact.abi);
    const registered = await registeredSelectors(loupe);

    const fresh = facetSelectors.filter((s) => !registered.has(s.selector.toLowerCase()));
    const duplicates = facetSelectors.filter((s) => registered.has(s.selector.toLowerCase()));

    console.log(`Facet selectors total : ${facetSelectors.length}`);
    console.log(`Already registered    : ${duplicates.length}`);
    console.log(`New selectors to add  : ${fresh.length}`);
    if (duplicates.length > 0) {
        console.log("  (skipped, already registered by other facets):");
        duplicates.forEach((s) => console.log(`    ${s.selector}  ${s.name}`));
    }

    if (fresh.length === 0) {
        throw new Error(
            "Nothing to add: every selector of MerkleRiskRegistryFacet is already registered " +
            "on the Diamond. Deploying a facet for it would revert with " +
            "'LibDiamond: Can't add function that already exists'."
        );
    }

    // ── 部署 facet ──────────────────────────────────────────────
    console.log("\nDeploying MerkleRiskRegistryFacet...");
    const FacetFactory = await ethers.getContractFactory("MerkleRiskRegistryFacet");
    const facet = await FacetFactory.deploy();
    await facet.waitForDeployment();
    const facetAddr = await facet.getAddress();
    console.log("✅ MerkleRiskRegistryFacet deployed:", facetAddr);

    const cut = [{
        facetAddress: facetAddr,
        action: FACET_CUT_ACTION_ADD,
        functionSelectors: fresh.map((s) => s.selector),
    }];
    const proposalHash = computeProposalHash(cut);

    // [P1 FIX] 写调用必须绑定 signer：hardhat-ethers 的 provider 只实现了
    // call/estimateGas，没有 sendTransaction（ethers v6 的 canSend 要求 runner
    // 具备 sendTransaction），绑到 provider 会在广播时抛
    // "contract runner does not support sending transactions" (UNSUPPORTED_OPERATION)。
    const cutter = new ethers.Contract(diamondAddr, CUT_ABI, signer);
    const tx = await cutter.proposeDiamondCut(cut, ethers.ZeroAddress, "0x");
    const receipt = await tx.wait();
    if (!receipt || receipt.status !== 1) {
        throw new Error(`proposeDiamondCut failed (status=${receipt ? receipt.status : "unknown"})`);
    }
    console.log("✅ diamondCut proposed — tx:", receipt.hash);
    console.log("   proposal hash:", proposalHash);
    console.log("   execute after 48h with: PHASE=execute npx hardhat run scripts/deploy-merkle-sepolia.js --network " + networkName);

    const record = {
        network: networkName,
        chainId: Number(network.chainId),
        timestamp: new Date().toISOString(),
        deployer: (await ethers.getSigners())[0].address,
        diamond: diamondAddr,
        merkleFacet: facetAddr,
        phase: "proposed",
        proposalHash,
        cut: cut.map((c) => ({
            facetAddress: c.facetAddress,
            action: c.action,
            functionSelectors: [...c.functionSelectors],
        })),
        initialMerkleRoot: INITIAL_MERKLE_ROOT,
        selectors: fresh.map((s) => ({ selector: s.selector, name: s.name })),
    };

    if (!fs.existsSync(DEPLOYMENTS_DIR)) fs.mkdirSync(DEPLOYMENTS_DIR, { recursive: true });
    const outPath = recordPath(networkName);
    fs.writeFileSync(outPath, JSON.stringify(record, null, 2));
    console.log("\n📋 Proposal record saved:", outPath);
}

// ─── execute 阶段 ───────────────────────────────────────────────────

async function executePhase(diamondAddr, loupe, networkName, signer) {
    const inPath = recordPath(networkName);
    if (!fs.existsSync(inPath)) {
        throw new Error(`Proposal record not found: ${inPath}. Run PHASE=propose first.`);
    }
    let record;
    try {
        record = JSON.parse(fs.readFileSync(inPath, "utf8"));
    } catch (error) {
        throw new Error(`Proposal record is not valid JSON (${inPath}): ${error.message}`);
    }
    if (!record || !Array.isArray(record.cut) || record.cut.length === 0) {
        throw new Error(`Proposal record has no usable "cut" payload: ${inPath}`);
    }
    if (!record.merkleFacet || !ethers.isAddress(record.merkleFacet)) {
        throw new Error(`Proposal record has no valid merkleFacet address: ${inPath}`);
    }

    const cut = record.cut.map((c) => ({
        facetAddress: c.facetAddress,
        action: c.action,
        functionSelectors: [...(c.functionSelectors || [])].map((s) => String(s)),
    }));

    // 载荷必须与 propose 时字节一致，否则会 revert NoProposalFound。
    const proposalHash = computeProposalHash(cut);
    if (record.proposalHash && record.proposalHash.toLowerCase() !== proposalHash.toLowerCase()) {
        throw new Error(
            `Proposal payload mismatch — recorded ${record.proposalHash}, rebuilt ${proposalHash}`
        );
    }

    const facetCode = await ethers.provider.getCode(record.merkleFacet);
    if (!facetCode || facetCode === "0x") {
        throw new Error(`MerkleRiskRegistryFacet has no code at ${record.merkleFacet}`);
    }

    console.log("Executing diamondCut (proposal", proposalHash, ")...");
    const cutter = new ethers.Contract(diamondAddr, CUT_ABI, signer);
    const tx = await cutter.diamondCut(cut, ethers.ZeroAddress, "0x");
    const receipt = await tx.wait();
    if (!receipt || receipt.status !== 1) {
        throw new Error(`diamondCut failed (status=${receipt ? receipt.status : "unknown"})`);
    }
    console.log("✅ Diamond cut executed — tx:", receipt.hash);

    // ── 校验 facet 真的注册成功 ──────────────────────────────────
    const nowSelectors = await loupe.facetFunctionSelectors(record.merkleFacet);
    if (!nowSelectors || nowSelectors.length === 0) {
        throw new Error(`diamondCut reported success but ${record.merkleFacet} has no registered selectors`);
    }
    console.log(`✅ MerkleRiskRegistryFacet registered with ${nowSelectors.length} selectors`);

    // ── 可选：初始化 Merkle root ────────────────────────────────
    if (INITIAL_MERKLE_ROOT !== "0x0000000000000000000000000000000000000000000000000000000000000000") {
        console.log("Initializing Merkle Root...");

        // [P1 FIX] 先确认签名者确实持有 ADMIN_ROLE，否则 updateMerkleRoot 会在链上
        // 以 "BaseFacet: Missing role" 失败（交易被打回，还要额外交手续费）。
        // MerkleRiskRegistryFacet.ADMIN_ROLE = keccak256("ADMIN_ROLE")，
        // 与 AdminFacet.ADMIN_ROLE 同一个角色，存储在 Diamond 共享存储里。
        const ADMIN_ROLE = ethers.id("ADMIN_ROLE");
        const access = new ethers.Contract(diamondAddr, ACCESS_ABI, signer);
        let isAdmin;
        try {
            isAdmin = await access.hasRole(ADMIN_ROLE, signer.address);
        } catch (e) {
            throw new Error(
                `Could not read hasRole() on the Diamond at ${diamondAddr} (${e.message}). ` +
                "Refusing to send updateMerkleRoot without verifying ADMIN_ROLE."
            );
        }
        if (!isAdmin) {
            throw new Error(
                `Signer ${signer.address} does not hold ADMIN_ROLE (${ADMIN_ROLE}) on the Diamond ${diamondAddr}. ` +
                'updateMerkleRoot would revert with "BaseFacet: Missing role".'
            );
        }
        console.log(`✅ Signer holds ADMIN_ROLE (${ADMIN_ROLE})`);

        const artifact = await hre.artifacts.readArtifact("MerkleRiskRegistryFacet");
        const merkleFacet = new ethers.Contract(diamondAddr, artifact.abi, signer);
        const initTx = await merkleFacet.updateMerkleRoot(INITIAL_MERKLE_ROOT);
        const initReceipt = await initTx.wait();
        if (!initReceipt || initReceipt.status !== 1) {
            throw new Error(`updateMerkleRoot failed (status=${initReceipt ? initReceipt.status : "unknown"})`);
        }
        console.log("✅ Merkle Root initialized — tx:", initReceipt.hash);
    } else {
        console.log("⚠️  Initial Merkle Root is zero — must be set by admin later");
    }

    record.phase = "executed";
    record.executedAt = new Date().toISOString();
    record.executionTx = receipt.hash;
    fs.writeFileSync(inPath, JSON.stringify(record, null, 2));
    console.log("📋 Record updated:", inPath);
}


// ─── main ────────────────────────────────────────────────────────────

async function main() {
    await hre.initializeHardhat();
    const network = await ethers.provider.getNetwork();
    const isLocal = network.chainId === 31337n;
    const networkName = isLocal ? "hardhat" : network.name;

    console.log("═══════════════════════════════════════════════");
    console.log("  MerkleRiskRegistryFacet Deployment");
    console.log("═══════════════════════════════════════════════");
    console.log("Network:", network.name || `chainId=${network.chainId}`);
    console.log("Phase   :", PHASE);
    console.log("");

    // ── 链白名单 ──────────────────────────────────────────────────
    if (!isLocal && network.chainId !== 11155111n) {
        throw new Error(
            `Refusing to run on chainId=${network.chainId}. ` +
            'Allowed: 31337 (local hardhat), 11155111 (Sepolia).'
        );
    }

    // ── Resolve Diamond address ─────────────────────────────────────
    const diamondAddr = resolveDiamondAddress(network, isLocal);
    await require('./lib/sepolia-overlap.cjs').assertNoSepoliaOverlap(ethers, diamondAddr);
    const [signer] = await ethers.getSigners();
    console.log("Signer  :", signer.address);
    console.log("Target Diamond:", diamondAddr);
    const diamondCode = await ethers.provider.getCode(diamondAddr);
    if (!diamondCode || diamondCode === "0x") {
        throw new Error(`Diamond has no code at ${diamondAddr} on chainId=${network.chainId}`);
    }
    console.log("");

    const loupe = new ethers.Contract(diamondAddr, LOUPE_ABI, signer);

    if (PHASE === "propose") {
        await proposePhase(diamondAddr, loupe, networkName, network, signer);
    } else if (PHASE === "execute") {
        await executePhase(diamondAddr, loupe, networkName, signer);
    } else {
        throw new Error(`Unknown PHASE="${PHASE}" (expected "propose" or "execute")`);
    }

    console.log("\n✅ MerkleRiskRegistryFacet Deployment Complete!");
    console.log(`   Diamond: ${diamondAddr}`);
}

main()
    .then(() => process.exit(0))
    .catch((e) => {
        console.error("❌ Deployment failed:", e);
        process.exit(1);
    });
