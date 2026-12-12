#!/usr/bin/env node
/**
 * FidesOrigin — Gnosis Safe 3/5 多签钱包部署脚本
 *
 * 用途：
 *   1. 通过 Safe 单例工厂创建 3/5 多签钱包
 *   2. 将部署者地址设为初始 owner（后续由部署者添加其他 4 个 owner）
 *   3. 记录 Safe 地址到 deployments/
 *
 * 前置条件：
 *   - ADMIN_PRIVATE_KEY 环境变量已设置
 *   - 5 个 owner 地址已通过环境变量或交互式输入提供
 *
 * 执行方式：
 *   SAFE_OWNERS="0xA,0xB,0xC,0xD,0xE" npx hardhat run scripts/deploy-gnosis-safe.js --network sepolia
 */

const { ethers } = require('./lib/hardhat-runtime.cjs');
const fs = require("fs");
const path = require("path");

// ═══════════════════════════════════════════════════════════════════
// Gnosis Safe 合约常量（Sepolia 已部署地址）
// ═══════════════════════════════════════════════════════════════════
// [AUDIT FIX 2026-12-07] Safe 常量集中到 lib/safe-constants.cjs。
// 此前本脚本与 verify-sepolia-safe-multisig.js 各自硬编码一套并已漂移：本脚本的
// Sepolia proxyFactory / fallbackHandler / multiSend 在 Sepolia 上根本没有代码，
// singleton 保持本脚本原值：链上实测它有代码、VERSION()=="1.4.1"，且与修正后的
// 工厂兼容（createProxyWithNonce 对它成功）。共享模块以链上实测存在的那一套为准。
const {
    SAFE_ADDRESSES,
    REQUIRED_SAFE_KEYS,
    OPTIONAL_SAFE_KEYS,
} = require("./lib/safe-constants.cjs");
const THRESHOLD = 3; // 3/5 签名

// [P1 FIX] 公开已知私钥对应的地址 —— 绝不能成为 Safe owner。
// 这些是 Hardhat / Anvil 的默认账户（默认助记词 "test test ... junk" 是公开知识），
// 私钥公开 ⇒ 任意外部人员都能凑齐 3/5 签名接管多签，进而配合
// transfer-ownership-to-safe.js 拿到全部合约的管理员权限。
// 与 hardhat.config.ts 的 deploymentAccount() 同源思路（那里拒绝私钥，这里拒绝地址）。
const PUBLICLY_KNOWN_OWNER_ADDRESSES = new Set([
    "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266", // hardhat account #0
    "0x70997970c51812dc3a010c7d01b50e0d17dc79c8", // hardhat account #1
    "0x3c44cdddb6a900fa2b585dd299e03d12fa4293bc", // hardhat account #2
    "0x90f79bf6eb2c4f870365e785982e1f101e93b906", // hardhat account #3
    "0x15d34aaf54267db7d7c367839aaf71a00a2c6a65", // hardhat account #4
    "0x0000000000000000000000000000000000000000", // zero address
]);

// ═══════════════════════════════════════════════════════════════════
// Safe Singleton ABI（精简版，仅含创建代理所需函数）
// ═══════════════════════════════════════════════════════════════════
const SAFE_SINGLETON_ABI = [
    "function setup(address[] calldata _owners, uint256 _threshold, address to, bytes calldata data, address fallbackHandler, address paymentToken, uint256 payment, address payable paymentReceiver) external",
];

const PROXY_FACTORY_ABI = [
    "function createProxyWithNonce(address _singleton, bytes calldata initializer, uint256 saltNonce) external returns (address proxy)",
    "function proxyCreationCode() external pure returns (bytes memory)",
    "event ProxyCreation(address indexed proxy, address singleton)",
];

// ═══════════════════════════════════════════════════════════════════
// Safe 创建交易数据编码（用于 setup）
// ═══════════════════════════════════════════════════════════════════
function encodeSafeSetup(owners, threshold, fallbackHandler) {
    const iface = new ethers.Interface(SAFE_SINGLETON_ABI);
    return iface.encodeFunctionData("setup", [
        owners,
        threshold,
        ethers.ZeroAddress, // to (无模块)
        "0x",               // data
        fallbackHandler,    // fallbackHandler
        ethers.ZeroAddress, // paymentToken
        0,                  // payment
        ethers.ZeroAddress, // paymentReceiver
    ]);
}

// ═══════════════════════════════════════════════════════════════════
// 预测 Safe 代理地址
// ═══════════════════════════════════════════════════════════════════
async function predictSafeAddress(factory, singleton, initializer, saltNonce) {
    const creationCode = await factory.proxyCreationCode();
    const abiCoder = new ethers.AbiCoder();
    // proxy constructor: constructor(address _singleton)
    const constructorData = abiCoder.encode(["address"], [singleton]);
    const deploymentData = ethers.concat([
        creationCode,
        constructorData,
    ]);

    // [AUDIT FIX 2026-12-07] solidityPackedKeccak256 本身已经做了一次 keccak256，
    // 旧代码在外面又套了一层 ethers.keccak256(...)，导致 salt 被双重哈希，预测地址
    // 永远不可能等于工厂 CREATE2 的真实输出。已用 Sepolia 工厂的 createProxyWithNonce
    // eth_call 模拟实测：下面的单次哈希形式能逐位复现工厂自己的返回值。
    const salt = ethers.keccak256(
        ethers.solidityPacked(
            ["bytes", "uint256"],
            [ethers.keccak256(initializer), saltNonce]
        )
    );

    const factoryAddress = await factory.getAddress();
    // CREATE2 address = keccak256(0xff + deployer + salt + keccak256(init_code))[12:]
    const predicted = ethers.getCreate2Address(
        factoryAddress,
        salt,
        ethers.keccak256(deploymentData)
    );

    return predicted;
}

// ═══════════════════════════════════════════════════════════════════
// 主函数
// ═══════════════════════════════════════════════════════════════════
async function main() {
  await require('./lib/hardhat-runtime.cjs').initializeHardhat();
    const [deployer] = await ethers.getSigners();
    const network = await ethers.provider.getNetwork();
    const chainId = Number(network.chainId);

    console.log("═══════════════════════════════════════════════════════════════");
    console.log("  FidesOrigin — Gnosis Safe 3/5 Multisig Deployment");
    console.log("═══════════════════════════════════════════════════════════════");
    console.log("Network:", network.name, `(chainId=${chainId})`);
    console.log("Deployer:", deployer.address);
    console.log("");

    // [SAFETY] 链白名单：只允许本地 hardhat 与 Sepolia。
    const ALLOWED_CHAIN_IDS = new Set([31337, 11155111]);
    if (!ALLOWED_CHAIN_IDS.has(chainId)) {
        throw new Error(
            `Refusing to create a Safe on chainId=${chainId}. ` +
            'Allowed: 31337 (local hardhat), 11155111 (Sepolia).'
        );
    }
    // [SAFETY] 非本地链必须显式确认，避免误跑创建真实多签。
    if (chainId !== 31337 && process.env.CONFIRM_SAFE_DEPLOY !== String(chainId)) {
        throw new Error(
            `Refusing to create a Safe on chainId=${chainId} without explicit confirmation. ` +
            `Set CONFIRM_SAFE_DEPLOY=${chainId} to proceed.`
        );
    }

    // ─── 获取 Owner 地址 ──────────────────────────────────────────
    // [P1 FIX] owner 集合必须全部来自环境变量 SAFE_OWNERS 且为合法地址。
    // 旧实现在 SAFE_OWNERS 缺失或不足 5 个时，用 deployer + 0x…02/03/04/05 占位并继续执行，
    // 而这些地址的私钥就是整数 2/3/4/5（公开知识）：任意外部人员即可凑齐 3/5 签名控制多签，
    // 随后 transfer-ownership-to-safe.js 会把全部合约的管理员权限授予该多签。
    // 现在：缺失或不足 → 直接中止；占位仅允许在本地链 + 显式开关下使用，
    // 且使用随机且无人持有私钥的地址（不再保留任何公开已知的占位地址）。
    const REQUIRED_OWNERS = 5;
    let owners = [];
    const envOwners = process.env.SAFE_OWNERS;

    if (envOwners) {
        const raw = envOwners.split(",").map((a) => a.trim()).filter((a) => a.length > 0);
        const invalid = raw.filter((a) => !ethers.isAddress(a));
        if (invalid.length > 0) {
            console.error("❌ ERROR: invalid address(es) in SAFE_OWNERS:");
            invalid.forEach((a) => console.error(`     - ${a}`));
            process.exit(1);
        }
        owners = raw.map((a) => ethers.getAddress(a));
        console.log(`✅ Loaded ${owners.length} owners from SAFE_OWNERS env var`);
    }

    if (owners.length < REQUIRED_OWNERS) {
        const allowPlaceholders =
            process.env.ALLOW_PLACEHOLDER_OWNERS === "true" && chainId === 31337;
        if (!allowPlaceholders) {
            console.error(`❌ ERROR: exactly ${REQUIRED_OWNERS} valid owner addresses are required (SAFE_OWNERS).`);
            console.error("   Example: SAFE_OWNERS=0xA,0xB,0xC,0xD,0xE npx hardhat run scripts/deploy-gnosis-safe.js --network sepolia");
            console.error("   Placeholder owners are only allowed on a local hardhat chain with ALLOW_PLACEHOLDER_OWNERS=true.");
            console.error("   Refusing to create a Safe whose majority signers are publicly known.");
            process.exit(1);
        }
        console.warn("⚠️  ALLOW_PLACEHOLDER_OWNERS=true on a local chain — generating random, unowned mock owners.");
        console.warn("   These owners cannot sign anything; they only let the local mock Safe be created.");
        owners = [];
        for (let i = 0; i < REQUIRED_OWNERS; i++) {
            owners.push(ethers.Wallet.createRandom().address);
        }
    }

    // 去重并排序（Safe 要求排序）
    owners = [...new Set(owners)].sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));

    if (owners.length !== REQUIRED_OWNERS) {
        console.error(`❌ ERROR: need exactly ${REQUIRED_OWNERS} unique owners for the ${THRESHOLD}/${REQUIRED_OWNERS} multisig, got ${owners.length}`);
        process.exit(1);
    }

    // [P1 FIX] 公开已知私钥的地址一律不得作为 owner。
    // 上一条检查只保证"5 个合法且互不相同的地址"，但硬编码默认账户地址同样是公开密钥 ——
    // 若有人把它们填进 SAFE_OWNERS，Safe 依旧会被公开密钥的持有者控制。
    // 本地链（31337）只做告警（本地 mock 无资金），非本地链一律硬拒绝。
    const knownOwners = owners.filter((o) => PUBLICLY_KNOWN_OWNER_ADDRESSES.has(o.toLowerCase()));
    if (knownOwners.length > 0) {
        if (chainId === 31337) {
            console.warn("⚠️  SAFE_OWNERS contains publicly known dev-account addresses (local mock only):");
            knownOwners.forEach((o) => console.warn(`     - ${o}`));
        } else {
            console.error("❌ ERROR: SAFE_OWNERS contains publicly known dev-account addresses:");
            knownOwners.forEach((o) => console.error(`     - ${o}`));
            console.error("   Their private keys are public knowledge — anyone could gather 3/5 signatures and take over the Safe.");
            console.error("   Refusing to create a Safe whose signers are publicly known.");
            process.exit(1);
        }
    }

    console.log("━━━ Safe Configuration ━━━");
    console.log(`  Threshold: ${THRESHOLD}/${owners.length}`);
    owners.forEach((o, i) => console.log(`  Owner ${i + 1}: ${o}`));
    console.log("");

    // ─── 本地网络特殊处理 ────────────────────────────────────────
    let safeAddrs = SAFE_ADDRESSES[chainId];
    let safeAddress;
    
    if (!safeAddrs || chainId === 31337) {
        console.log("━━━ Local Network: Deploying Safe contracts ━━━");
        safeAddrs = await deploySafeContracts(deployer, owners, THRESHOLD);
        
        // 本地网络直接使用部署的合约地址作为 Safe 地址
        safeAddress = safeAddrs.singleton;
        
        console.log("━━━ Safe Contracts ━━━");
        console.log(`  Mock Safe:        ${safeAddress}`);
        console.log("");
        
        // ─── 验证 Safe 配置 ───────────────────────────────────────
        console.log("\n━━━ Verifying Safe Configuration ━━━");
        
        const safeContract = new ethers.Contract(
            safeAddress,
            [
                "function getMinDelay() view returns (uint256)",
                "function hasRole(bytes32 role, address account) view returns (bool)",
            ],
            ethers.provider
        );
        
        const minDelay = await safeContract.getMinDelay();
        console.log(`  Min Delay:   ${minDelay.toString()} seconds (${Number(minDelay) / 86400} days)`);
        console.log(`  Owners:      ${owners.length} (all have PROPOSER_ROLE and EXECUTOR_ROLE)`);
        console.log(`  Threshold:   ${THRESHOLD}/${owners.length}`);
        
        // ─── 保存部署记录 ─────────────────────────────────────────
        console.log("\n━━━ Saving Deployment Record ━━━");
        
        const deploymentRecord = {
            network: network.name,
            chainId: chainId,
            timestamp: new Date().toISOString(),
            safe: {
                address: safeAddress,
                version: "mock-local",
                threshold: THRESHOLD,
                owners: owners,
                singleton: safeAddrs.singleton,
                proxyFactory: safeAddrs.proxyFactory,
                fallbackHandler: safeAddrs.fallbackHandler,
                saltNonce: 0,
            },
            deployer: deployer.address,
        };
        
        const deploymentsDir = path.join(__dirname, "..", "deployments");
        if (!fs.existsSync(deploymentsDir)) {
            fs.mkdirSync(deploymentsDir, { recursive: true });
        }
        
        const outputPath = path.join(
            deploymentsDir,
            `gnosis-safe-${network.name}-${Date.now()}.json`
        );
        fs.writeFileSync(outputPath, JSON.stringify(deploymentRecord, null, 2));
        console.log(`  ✅ Saved to: ${outputPath}`);
        
        // 同时保存到 latest-safe.json
        const latestPath = path.join(deploymentsDir, `gnosis-safe-${network.name}-latest.json`);
        fs.writeFileSync(latestPath, JSON.stringify(deploymentRecord, null, 2));
        console.log(`  ✅ Updated: ${latestPath}`);
        
        console.log("\n═══════════════════════════════════════════════════════════════");
        console.log("  Mock Safe Deployment Complete (Local Network)!");
        console.log("═══════════════════════════════════════════════════════════════");
        console.log(`\n  Safe Address: ${safeAddress}`);
        console.log(`  Threshold:    ${THRESHOLD}/${owners.length}`);
        console.log("\n  ⚠️  This is a MOCK Safe for local testing only.");
        console.log("     For production, run on Sepolia or Mainnet.");
        console.log("");
        return;
    }
    
    const singleton = safeAddrs.singleton;
    const proxyFactory = safeAddrs.proxyFactory;
    const fallbackHandler = safeAddrs.fallbackHandler;

    console.log("━━━ Safe Contracts ━━━");
    console.log(`  Singleton:        ${singleton}`);
    console.log(`  ProxyFactory:     ${proxyFactory}`);
    console.log(`  FallbackHandler:  ${fallbackHandler}`);
    console.log("");

    // [SAFETY] 三个依赖地址必须有链上代码，否则 createProxyWithNonce 会发给一个空地址，
    // 交易照样成功（status=1）而 Safe 根本没被创建。
    for (const [label, address] of REQUIRED_SAFE_KEYS.map((k) => [k, safeAddrs[k]])) {
        const depCode = await ethers.provider.getCode(address);
        if (!depCode || depCode === "0x") {
            throw new Error(
                `${label} has no code at ${address} on chainId=${chainId}. Refusing to create the Safe.`
            );
        }
    }

    // [AUDIT FIX 2026-12-07] 其余 Safe 库地址只写进部署记录、不参与创建，因此缺失时
    // 不阻断，但必须显式告警 —— 旧常量里的 multiSend 在 Sepolia 上就是空地址。
    for (const label of OPTIONAL_SAFE_KEYS) {
        const address = safeAddrs[label];
        if (!address) continue;
        const libCode = await ethers.provider.getCode(address);
        if (!libCode || libCode === "0x") {
            console.warn(`⚠️  ${label} has no code at ${address} on chainId=${chainId}; recorded but unusable.`);
            continue;
        }
        // [AUDIT FIX 2026-12-07] 有代码不等于身份正确。这些库从不被调用、只写进部署记录，
        // 身份未证实的一律显式告警，避免记录里出现一个「看起来像 Safe 库」的错误地址。
        const verified = safeAddrs.identityVerified ? safeAddrs.identityVerified[label] : undefined;
        if (verified !== true) {
            console.warn(`⚠️  ${label} (${address}) has code but its identity was not confirmed; recorded only, never called.`);
        }
    }

    // ─── 创建 Safe 代理 ───────────────────────────────────────────
    console.log("━━━ Creating Safe Multisig Wallet ━━━");

    const factory = new ethers.Contract(proxyFactory, PROXY_FACTORY_ABI, deployer);
    const initializer = encodeSafeSetup(owners, THRESHOLD, fallbackHandler);
    const saltNonce = Date.now(); // 使用时间戳作为 salt

    // 预测地址
    const predictedAddress = await predictSafeAddress(factory, singleton, initializer, saltNonce);
    console.log(`  Predicted Safe Address: ${predictedAddress}`);

    // 检查是否已存在
    let createdAddress = predictedAddress;
    const code = await ethers.provider.getCode(predictedAddress);
    if (code !== "0x") {
        console.log(`  ⚠️  Safe already exists at predicted address!`);
        console.log(`  ✅ Using existing Safe: ${predictedAddress}`);
    } else {
        // 创建 Safe
        const tx = await factory.createProxyWithNonce(singleton, initializer, saltNonce);
        console.log(`  Factory tx: ${tx.hash}`);

        const receipt = await tx.wait();
        console.log(`  ✅ Safe created! Block: ${receipt.blockNumber}, Gas: ${receipt.gasUsed}`);

        // [AUDIT FIX 2026-12-07] 必须解析 ProxyCreation 并采用工厂实际报告的地址。
        // 旧代码只定位事件、从不解码，且最终沿用预测地址；预测一旦出错，写进
        // deployments/ 的就是错误地址 —— 而那正是 transfer-ownership-to-safe.js 消费的文件。
        let parsedProxy = null;
        for (const log of receipt.logs) {
            if (log.address.toLowerCase() !== proxyFactory.toLowerCase()) continue;
            let parsed = null;
            try {
                parsed = factory.interface.parseLog(log);
            } catch (e) {
                continue;
            }
            if (parsed && parsed.name === "ProxyCreation") {
                parsedProxy = ethers.getAddress(parsed.args.proxy);
                break;
            }
        }
        if (!parsedProxy) {
            throw new Error(
                `Safe creation tx ${receipt.hash} emitted no ProxyCreation event from ${proxyFactory}.`
            );
        }
        console.log(`  ProxyCreation event: ${parsedProxy}`);
        createdAddress = parsedProxy;
    }

    safeAddress = createdAddress;

    // [SAFETY] Safe 必须真的有代码。预测地址与实际创建地址不一致时立即中止，
    // 避免把一个不存在的地址写进 deployments/ 记录并被 transfer-ownership-to-safe.js 消费。
    const safeCode = await ethers.provider.getCode(safeAddress);
    if (!safeCode || safeCode === "0x") {
        throw new Error(
            `No Safe code at ${safeAddress} after creation — the Safe was not created at the expected address.`
        );
    }

    // ─── 验证 Safe 配置 ───────────────────────────────────────────
    console.log("\n━━━ Verifying Safe Configuration ━━━");

    const safeContract = new ethers.Contract(
        safeAddress,
        [
            "function getThreshold() view returns (uint256)",
            "function getOwners() view returns (address[] memory)",
            "function isOwner(address) view returns (bool)",
            "function nonce() view returns (uint256)",
            "function getVersion() view returns (string)",
        ],
        ethers.provider
    );

    const threshold = await safeContract.getThreshold();
    const safeOwners = await safeContract.getOwners();
    const nonce = await safeContract.nonce();
    let version = "unknown";
    try {
        version = await safeContract.getVersion();
    } catch (e) {
        // v1.4.1 可能没有 getVersion
    }

    console.log(`  Version:   ${version}`);
    console.log(`  Threshold: ${threshold.toString()}/${safeOwners.length}`);
    console.log(`  Nonce:     ${nonce.toString()}`);
    console.log(`  Owners:`);
    safeOwners.forEach((o, i) => {
        const isDeployer = o.toLowerCase() === deployer.address.toLowerCase();
        console.log(`    ${i + 1}. ${o}${isDeployer ? " (deployer)" : ""}`);
    });

    // ─── 保存部署记录 ─────────────────────────────────────────────
    console.log("\n━━━ Saving Deployment Record ━━━");

    const deploymentRecord = {
        network: network.name,
        chainId: chainId,
        timestamp: new Date().toISOString(),
        safe: {
            address: safeAddress,
            version: version,
            threshold: Number(threshold),
            owners: safeOwners,
            singleton: singleton,
            proxyFactory: proxyFactory,
            fallbackHandler: fallbackHandler,
            saltNonce: saltNonce,
            identityVerified: safeAddrs.identityVerified || null,
        },
        deployer: deployer.address,
    };

    const deploymentsDir = path.join(__dirname, "..", "deployments");
    if (!fs.existsSync(deploymentsDir)) {
        fs.mkdirSync(deploymentsDir, { recursive: true });
    }

    const outputPath = path.join(
        deploymentsDir,
        `gnosis-safe-${network.name}-${Date.now()}.json`
    );
    fs.writeFileSync(outputPath, JSON.stringify(deploymentRecord, null, 2));
    console.log(`  ✅ Saved to: ${outputPath}`);

    // 同时保存到 latest-safe.json
    const latestPath = path.join(deploymentsDir, `gnosis-safe-${network.name}-latest.json`);
    fs.writeFileSync(latestPath, JSON.stringify(deploymentRecord, null, 2));
    console.log(`  ✅ Updated: ${latestPath}`);

    console.log("\n═══════════════════════════════════════════════════════════════");
    console.log("  Safe Multisig Deployment Complete!");
    console.log("═══════════════════════════════════════════════════════════════");
    console.log(`\n  Safe Address: ${safeAddress}`);
    console.log(`  Threshold:    ${THRESHOLD}/${owners.length}`);
    console.log("\n  下一步：");
    console.log("  1. 确认所有 owner 地址正确（生产环境务必替换占位符）");
    console.log("  2. 运行 scripts/transfer-ownership-to-safe.js 转移合约所有权");
    console.log("  3. 运行 scripts/test-safe-operations.js 验证 Safe 操作");
    console.log("");
}

// ═══════════════════════════════════════════════════════════════════
// 本地网络：部署简化版 Safe 模拟合约
// ═══════════════════════════════════════════════════════════════════
async function deploySafeContracts(deployer, owners, threshold) {
    console.log("  ⚠️  Local network: Using simplified Safe deployment");
    console.log("     For full Safe testing, install @safe-global/safe-contracts");
    console.log("     npm install --save-dev @safe-global/safe-contracts");
    console.log("");

    // 本地网络：部署一个模拟的 multisig 合约
    // 使用 FidesOriginTimelock 作为简化版多签（它本身支持多角色）
    const MockMultiSig = await ethers.getContractFactory("FidesOriginTimelock");
    const mock = await MockMultiSig.deploy(
        owners,           // proposers (owners)
        owners,           // executors (owners)
        deployer.address  // admin
    );
    await mock.waitForDeployment();

    const singleton = await mock.getAddress();
    console.log(`  ✅ Mock Safe deployed at: ${singleton}`);
    console.log("");

    // 本地网络返回同一个地址作为所有组件
    return {
        singleton,
        proxyFactory: singleton,
        fallbackHandler: ethers.ZeroAddress,
        multiSend: ethers.ZeroAddress,
        multiSendCallOnly: ethers.ZeroAddress,
    };
}

// ─── 执行 ─────────────────────────────────────────────────────────
main()
    .then(() => process.exit(0))
    .catch((error) => {
        console.error(error);
        process.exit(1);
    });
