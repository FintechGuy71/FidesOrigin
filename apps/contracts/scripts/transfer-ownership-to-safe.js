#!/usr/bin/env node
/**
 * FidesOrigin — 合约所有权转移脚本
 *
 * 用途：将所有合约的 ADMIN_ROLE / DEFAULT_ADMIN_ROLE 从 deployer 转移到 Gnosis Safe 多签钱包
 *
 * [P1 FIX] 旧实现的三个缺陷：
 *   (a) SAFE_ADDRESS 被原样使用，没有任何链上校验（无 getCode、无 getOwners/getThreshold 读回），
 *       随后却撤销 deployer 的角色 → 地址打错即永久失去管理员权限；
 *   (b) 用通用 AccessControl ABI 调 grantRole/revokeRole，但当前合规引擎是 Diamond，
 *       只暴露 grantRoleWithReason/revokeRoleWithReason（BaseFacet 把 _grantRole 保持为 internal），
 *       调用会落到 fallback 并 revert 'DiamondComplianceEngine: Function does not exist'；
 *   (c) 无论成败都打印 'Ownership transfer complete'，失败结果还被写进部署记录。
 * 现在：写入前先校验 Safe（链上代码 + owner 集合 + threshold）、按合约类型选择 ABI、
 * 每笔交易检查回执 status、仅当全部成功才报告完成（否则以非零码退出）。
 *
 * 前置条件：
 *   1. Gnosis Safe 已部署（见 deploy-gnosis-safe.js）
 *   2. ADMIN_PRIVATE_KEY 环境变量已设置
 *   3. SAFE_ADDRESS 环境变量（否则自动读取 gnosis-safe-<network>-latest.json）
 *   4. 期望的 owner 集合：SAFE_OWNERS 环境变量，或 Safe 记录里的 owners
 *
 * 执行方式：
   SAFE_ADDRESS=0x... SAFE_OWNERS=0xA,0xB,0xC,0xD,0xE \
     npx hardhat run scripts/transfer-ownership-to-safe.js --network sepolia --confirm
 *
 * 安全说明：
 *   - 默认 DRY_RUN 之外还需 --confirm（或 CONFIRM_OWNERSHIP_TRANSFER=1）才会真的发交易
 *   - 本脚本执行后，deployer 将失去所有管理员权限
 *   - 所有管理操作需通过 Safe 3/5 多签执行
 */

const { ethers } = require('./lib/hardhat-runtime.cjs');
const fs = require("fs");
const path = require("path");

// ═══════════════════════════════════════════════════════════════════
// 角色常量
// ═══════════════════════════════════════════════════════════════════
const ROLES = {
    DEFAULT_ADMIN_ROLE: ethers.ZeroHash, // bytes32(0)
    ADMIN_ROLE: ethers.keccak256(ethers.toUtf8Bytes("ADMIN_ROLE")),
    ORACLE_ROLE: ethers.keccak256(ethers.toUtf8Bytes("ORACLE_ROLE")),
    OPERATOR_ROLE: ethers.keccak256(ethers.toUtf8Bytes("OPERATOR_ROLE")),
    COMPLIANCE_ENGINE_ROLE: ethers.keccak256(ethers.toUtf8Bytes("COMPLIANCE_ENGINE_ROLE")),
    RULE_MANAGER_ROLE: ethers.keccak256(ethers.toUtf8Bytes("RULE_MANAGER_ROLE")),
};

// OZ AccessControl 通用 ABI
const ACCESS_CONTROL_ABI = [
    "function hasRole(bytes32 role, address account) view returns (bool)",
    "function grantRole(bytes32 role, address account)",
    "function revokeRole(bytes32 role, address account)",
    "function getRoleAdmin(bytes32 role) view returns (bytes32)",
    "function DEFAULT_ADMIN_ROLE() view returns (bytes32)",
    "function ADMIN_ROLE() view returns (bytes32)",
    "function ORACLE_ROLE() view returns (bytes32)",
    "function OPERATOR_ROLE() view returns (bytes32)",
    "function COMPLIANCE_ENGINE_ROLE() view returns (bytes32)",
    "function RULE_MANAGER_ROLE() view returns (bytes32)",
];

// Diamond（AdminFacet）ABI：Diamond 没有 OZ 的 grantRole/revokeRole。
const DIAMOND_ADMIN_ABI = [
    "function hasRole(bytes32 role, address account) view returns (bool)",
    "function getRoleAdmin(bytes32 role) view returns (bytes32)",
    "function grantRoleWithReason(bytes32 role, address account, string reason)",
    "function revokeRoleWithReason(bytes32 role, address account, string reason)",
    "function DEFAULT_ADMIN_ROLE() view returns (bytes32)",
    "function ADMIN_ROLE() view returns (bytes32)",
];

// 用于识别 Diamond（facets() 只在 Diamond 上可读）
const DIAMOND_PROBE_ABI = [
    "function facets() view returns (tuple(address facetAddress, bytes4[] functionSelectors)[])",
];

// Gnosis Safe 只读 ABI
const SAFE_ABI = [
    "function getOwners() view returns (address[])",
    "function getThreshold() view returns (uint256)",
];

// ═══════════════════════════════════════════════════════════════════
// 读取部署记录
// ═══════════════════════════════════════════════════════════════════
function loadDeploymentRecord(networkName) {
    const deploymentsDir = path.join(__dirname, "..", "deployments");
    const latestPath = path.join(deploymentsDir, `${networkName}-latest.json`);

    if (!fs.existsSync(latestPath)) {
        throw new Error(`Deployment record not found: ${latestPath}`);
    }

    let record;
    try {
        record = JSON.parse(fs.readFileSync(latestPath, "utf-8"));
    } catch (error) {
        throw new Error(`Deployment record is not valid JSON (${latestPath}): ${error.message}`);
    }

    // [P1 FIX] 旧实现忽略 networkName，固定读 sepolia-latest.json，导致合约列表与实际网络无关。
    // 现在按传入的网络名读取，并校验内容结构。
    if (!record || typeof record !== "object") {
        throw new Error(`Deployment record has unexpected structure: ${latestPath}`);
    }
    const hasContracts = record.contracts && typeof record.contracts === "object";
    const hasUpgrades = record.upgrades && typeof record.upgrades === "object";
    if (!hasContracts && !hasUpgrades) {
        throw new Error(
            `Deployment record has neither a "contracts" nor an "upgrades" section: ${latestPath}`
        );
    }

    return record;
}

function loadSafeRecord(networkName) {
    const deploymentsDir = path.join(__dirname, "..", "deployments");
    const latestPath = path.join(deploymentsDir, `gnosis-safe-${networkName}-latest.json`);

    if (!fs.existsSync(latestPath)) {
        throw new Error(`Safe record not found: ${latestPath}. Run deploy-gnosis-safe.js first.`);
    }

    const record = JSON.parse(fs.readFileSync(latestPath, "utf-8"));
    if (!record.safe || !record.safe.address || !ethers.isAddress(record.safe.address)) {
        throw new Error(`Safe record has no valid safe.address: ${latestPath}`);
    }
    return record;
}

// ═══════════════════════════════════════════════════════════════════
// 主函数
// ═══════════════════════════════════════════════════════════════════
async function main() {
  await require('./lib/hardhat-runtime.cjs').initializeHardhat();
    const [deployer] = await ethers.getSigners();
    const network = await ethers.provider.getNetwork();
    const chainId = Number(network.chainId);
    const networkName = network.name === "unknown" && chainId === 31337 ? "hardhat" : network.name;

    console.log("═══════════════════════════════════════════════════════════════");
    console.log("  FidesOrigin — Transfer Ownership to Gnosis Safe");
    console.log("═══════════════════════════════════════════════════════════════");
    console.log("Network:", networkName, `(chainId=${chainId})`);
    console.log("Deployer:", deployer.address);
    console.log("");

    // ─── 获取 Safe 地址 ───────────────────────────────────────────
    let safeAddress = process.env.SAFE_ADDRESS;
    let safeRecord = null;

    if (!safeAddress) {
        try {
            safeRecord = loadSafeRecord(networkName);
            safeAddress = safeRecord.safe.address;
            console.log(`✅ Loaded Safe from gnosis-safe-${networkName}-latest.json`);
        } catch (e) {
            console.error("❌ ERROR: SAFE_ADDRESS env var not set and no Safe record found.");
            console.error("   Run: SAFE_ADDRESS=0x... npx hardhat run scripts/transfer-ownership-to-safe.js --network sepolia");
            process.exit(1);
        }
    }

    if (!ethers.isAddress(safeAddress)) {
        console.error(`❌ ERROR: SAFE_ADDRESS is not a valid address: ${safeAddress}`);
        process.exit(1);
    }

    // ─── 校验 Safe（写入前必须完成）───────────────────────────────
    const safeCode = await ethers.provider.getCode(safeAddress);
    if (!safeCode || safeCode === "0x") {
        console.error(`❌ ERROR: no contract code at SAFE_ADDRESS ${safeAddress} (chainId=${chainId}).`);
        console.error("   Refusing to transfer admin rights to an address without code.");
        process.exit(1);
    }

    const safeContract = new ethers.Contract(safeAddress, SAFE_ABI, ethers.provider);
    let safeOwners = null;
    let safeThreshold = null;
    try {
        safeOwners = await safeContract.getOwners();
        safeThreshold = await safeContract.getThreshold();
    } catch (e) {
        // 本地 mock Safe（deploy-gnosis-safe.js 在 chainId=31337 上部署的 FidesOriginTimelock）
        // 没有 getOwners()，无法核对 owner 集合；只允许在本地链上继续。
        if (chainId !== 31337) {
            console.error(`❌ ERROR: ${safeAddress} does not look like a Gnosis Safe (getOwners failed: ${e.message}).`);
            console.error("   Refusing to transfer admin rights to an unverifiable address.");
            process.exit(1);
        }
        console.warn("⚠️  Local mock Safe: getOwners() unavailable, owner set cannot be verified.");
    }

    // 期望的 owner 集合：优先用 Safe 记录，其次用 SAFE_OWNERS
    let expectedOwners = null;
    if (safeRecord && Array.isArray(safeRecord.safe.owners)) {
        expectedOwners = safeRecord.safe.owners;
    } else if (process.env.SAFE_OWNERS) {
        expectedOwners = process.env.SAFE_OWNERS
            .split(",")
            .map((a) => a.trim())
            .filter((a) => ethers.isAddress(a))
            .map((a) => ethers.getAddress(a));
    }

    if (safeOwners) {
        if (!expectedOwners || expectedOwners.length === 0) {
            console.error("❌ ERROR: the expected Safe owner set is unknown.");
            console.error("   Provide SAFE_OWNERS=0xA,0xB,0xC,0xD,0xE or a gnosis-safe-<network>-latest.json record.");
            process.exit(1);
        }
        const actual = new Set(safeOwners.map((o) => o.toLowerCase()));
        const missing = expectedOwners.filter((o) => !actual.has(o.toLowerCase()));
        if (missing.length > 0) {
            console.error(`❌ ERROR: the Safe at ${safeAddress} does not own the expected owners:`);
            missing.forEach((o) => console.error(`     - ${o}`));
            console.error("   Refusing to transfer admin rights.");
            process.exit(1);
        }
        if (Number(safeThreshold) < 1) {
            console.error(`❌ ERROR: the Safe at ${safeAddress} has an invalid threshold (${safeThreshold}).`);
            process.exit(1);
        }
        console.log(`✅ Safe verified — ${safeOwners.length} owners, threshold ${safeThreshold}`);
    }

    console.log(`  Safe Address: ${safeAddress}`);
    console.log("");

    // ─── 读取合约部署记录 ─────────────────────────────────────────
    let deployment;
    try {
        deployment = loadDeploymentRecord(networkName);
    } catch (e) {
        console.error(`❌ ERROR: ${e.message}`);
        process.exit(1);
    }

    if (deployment.chainId !== undefined && Number(deployment.chainId) !== chainId) {
        console.error(`❌ ERROR: deployment record is for chainId=${deployment.chainId} but the network is chainId=${chainId}.`);
        process.exit(1);
    }

    console.log("━━━ Contracts to Transfer ━━━");

    const contracts = [];

    // UUPS Proxy 合约
    if (deployment.upgrades) {
        for (const [name, info] of Object.entries(deployment.upgrades)) {
            if (info.proxy) {
                contracts.push({ name, address: info.proxy, type: "UUPS Proxy" });
            }
        }
    }

    // 直接部署的合约 / 代理
    if (deployment.contracts) {
        for (const [name, info] of Object.entries(deployment.contracts)) {
            if (info.address && info.status !== "failed") {
                contracts.push({ name, address: info.address, type: info.type || "Direct Deploy" });
            }
        }
    }

    // 兼容旧版本部署记录
    const legacyContracts = [
        { name: "RiskRegistry", address: deployment.RiskRegistry?.proxy || deployment.RiskRegistry?.address },
        { name: "PolicyEngine", address: deployment.PolicyEngine?.proxy || deployment.PolicyEngine?.address },
        { name: "ComplianceEngine", address: deployment.ComplianceEngine?.proxy || deployment.ComplianceEngine?.address },
        { name: "QuarantineVault", address: deployment.QuarantineVault?.address },
        { name: "FidesCompliance", address: deployment.FidesCompliance?.address },
        { name: "CompliantStableCoin", address: deployment.CompliantStableCoin?.address },
    ];

    for (const legacy of legacyContracts) {
        if (legacy.address && !contracts.some(c => c.name === legacy.name)) {
            contracts.push({ name: legacy.name, address: legacy.address, type: "Legacy" });
        }
    }

    if (contracts.length === 0) {
        console.error("❌ ERROR: the deployment record contains no contract to transfer.");
        process.exit(1);
    }

    contracts.forEach(c => console.log(`  ${c.name}: ${c.address} (${c.type})`));
    console.log("");

    // ─── 检查 dry-run 模式与显式确认 ─────────────────────────────
    const DRY_RUN = process.env.DRY_RUN === "true";
    const CONFIRMED =
        process.argv.includes("--confirm") || process.env.CONFIRM_OWNERSHIP_TRANSFER === "1";
    if (DRY_RUN) {
        console.log("⚠️  DRY RUN MODE — No transactions will be sent\n");
    } else if (!CONFIRMED) {
        console.log("⚠️  Not confirmed — no transactions will be sent.");
        console.log("   Re-run with --confirm (or CONFIRM_OWNERSHIP_TRANSFER=1) to actually transfer.\n");
    }

    // ─── 转移所有权 ───────────────────────────────────────────────
    const transferResults = [];

    for (const contract of contracts) {
        console.log(`━━━ Transferring ${contract.name} ━━━`);
        const result = await transferContractOwnership(
            contract.name,
            contract.address,
            deployer,
            safeAddress,
            DRY_RUN || !CONFIRMED
        );
        transferResults.push(result);
        console.log("");
    }

    // ─── 汇总报告 ─────────────────────────────────────────────────
    console.log("━━━ Transfer Summary ━━━");
    const successCount = transferResults.filter(r => r.success).length;
    const failedCount = transferResults.filter(r => !r.success).length;

    console.log(`  Total:    ${transferResults.length}`);
    console.log(`  Success:  ${successCount}`);
    console.log(`  Failed:   ${failedCount}`);
    console.log("");

    if (failedCount > 0) {
        console.log("  Failed transfers:");
        transferResults.filter(r => !r.success).forEach(r => {
            console.log(`    ❌ ${r.name}: ${r.error}`);
        });
        console.log("");
    }

    // ─── 保存转移记录 ─────────────────────────────────────────────
    const transferRecord = {
        network: networkName,
        chainId: chainId,
        timestamp: new Date().toISOString(),
        safeAddress,
        safeOwners: safeOwners || null,
 safeThreshold: safeThreshold === null ? null : Number(safeThreshold),
        deployer: deployer.address,
        transfers: transferResults,
        dryRun: DRY_RUN || !CONFIRMED,
    };

    const deploymentsDir = path.join(__dirname, "..", "deployments");
    const outputPath = path.join(
        deploymentsDir,
        `ownership-transfer-${networkName}-${Date.now()}.json`
    );
    fs.writeFileSync(outputPath, JSON.stringify(transferRecord, null, 2));
    console.log(`✅ Transfer record saved to: ${outputPath}`);

    if (DRY_RUN || !CONFIRMED) {
        console.log("\n⚠️  DRY RUN — no ownership was transferred.");
        console.log("   Re-run with --confirm (or CONFIRM_OWNERSHIP_TRANSFER=1) to execute the transfer.");
        return;
    }

    // [P1 FIX] 只有全部成功才允许报告完成（旧实现无论成败都打印成功）。
    if (failedCount > 0) {
        console.error("\n❌ Ownership transfer INCOMPLETE — the deployer still holds admin roles on:");
        transferResults.filter(r => !r.success).forEach(r => {
            console.error(`     - ${r.name} (${r.address}): ${r.error}`);
        });
        process.exit(1);
    }

    console.log("\n🔒 Ownership transfer complete!");
    console.log("   Deployer no longer has admin rights.");
    console.log("   All management operations require Safe multisig.");
}

// ═══════════════════════════════════════════════════════════════════
// 转移单个合约的所有权
// ═══════════════════════════════════════════════════════════════════
async function transferContractOwnership(name, address, deployer, safeAddress, dryRun) {
    const result = {
        name,
        address,
        success: false,
        actions: [],
        error: null,
    };

    try {
        // [P1 FIX] 按合约类型选择 ABI：Diamond 只有 grantRoleWithReason/revokeRoleWithReason。
        let isDiamond = false;
        try {
            const probe = new ethers.Contract(address, DIAMOND_PROBE_ABI, ethers.provider);
            const facets = await probe.facets();
            isDiamond = Array.isArray(facets) && facets.length > 0;
        } catch (e) {
            isDiamond = false;
        }

        const abi = isDiamond ? DIAMOND_ADMIN_ABI : ACCESS_CONTROL_ABI;
        const contract = new ethers.Contract(address, abi, deployer);

        const code = await ethers.provider.getCode(address);
        if (!code || code === "0x") {
            throw new Error(`no contract code at ${address}`);
        }

        // 获取合约实际的角色定义
        const roleNames = ["DEFAULT_ADMIN_ROLE", "ADMIN_ROLE"];
        const actualRoles = {};

        for (const roleName of roleNames) {
            try {
                if (roleName === "DEFAULT_ADMIN_ROLE") {
                    actualRoles[roleName] = ethers.ZeroHash;
                } else {
                    actualRoles[roleName] = await contract[roleName]();
                }
            } catch (e) {
                // 角色不存在，跳过
                continue;
            }
        }

        // 检查 deployer 是否拥有这些角色
        const rolesToTransfer = [];
        for (const [roleName, roleHash] of Object.entries(actualRoles)) {
            const hasRole = await contract.hasRole(roleHash, deployer.address);
            if (hasRole) {
                rolesToTransfer.push({ name: roleName, hash: roleHash });
            }
        }

        if (rolesToTransfer.length === 0) {
            console.log(`  ℹ️  Deployer has no admin roles on ${name}`);
            result.success = true;
            return result;
        }

        console.log(`  ${isDiamond ? "[Diamond]" : "[AccessControl]"} ${name}`);
        console.log(`  Found ${rolesToTransfer.length} role(s) to transfer:`);
        rolesToTransfer.forEach(r => console.log(`    - ${r.name}: ${r.hash}`));

        if (dryRun) {
            console.log(`  📝 DRY RUN: Would grant ${rolesToTransfer.length} role(s) to Safe`);
            result.success = true;
            result.dryRun = true;
            return result;
        }

        const reason = `Ownership transfer to Safe ${safeAddress}`;

        // 执行转移：先授予 Safe 角色，再撤销 deployer 的角色
        for (const role of rolesToTransfer) {
            // 1. 授予 Safe
            console.log(`  Granting ${role.name} to Safe...`);
            const grantTx = isDiamond
                ? await contract.grantRoleWithReason(role.hash, safeAddress, reason)
                : await contract.grantRole(role.hash, safeAddress);
            const grantReceipt = await grantTx.wait();
            if (!grantReceipt || grantReceipt.status !== 1) {
                throw new Error(
                    `grant of ${role.name} failed (status=${grantReceipt ? grantReceipt.status : "unknown"})`
                );
            }
            result.actions.push({ type: "grantRole", role: role.name, tx: grantTx.hash });
            console.log(`    ✅ Granted (tx: ${grantTx.hash})`);

            // 2. 验证 Safe 已获得角色
            const safeHasRole = await contract.hasRole(role.hash, safeAddress);
            if (!safeHasRole) {
                throw new Error(`Safe does not have ${role.name} after grant`);
            }

            // 3. 撤销 deployer（DEFAULT_ADMIN_ROLE 最后撤销，避免中间状态失去权限）
            if (role.name !== "DEFAULT_ADMIN_ROLE") {
                console.log(`  Revoking ${role.name} from deployer...`);
                const revokeTx = isDiamond
                    ? await contract.revokeRoleWithReason(role.hash, deployer.address, reason)
                    : await contract.revokeRole(role.hash, deployer.address);
                const revokeReceipt = await revokeTx.wait();
                if (!revokeReceipt || revokeReceipt.status !== 1) {
                    throw new Error(
                        `revoke of ${role.name} failed (status=${revokeReceipt ? revokeReceipt.status : "unknown"})`
                    );
                }
                result.actions.push({ type: "revokeRole", role: role.name, tx: revokeTx.hash });
                console.log(`    ✅ Revoked (tx: ${revokeTx.hash})`);
            }
        }

        // 最后撤销 DEFAULT_ADMIN_ROLE
        const adminRole = rolesToTransfer.find(r => r.name === "DEFAULT_ADMIN_ROLE");
        if (adminRole) {
            console.log(`  Revoking DEFAULT_ADMIN_ROLE from deployer...`);
            const revokeTx = isDiamond
                ? await contract.revokeRoleWithReason(adminRole.hash, deployer.address, reason)
                : await contract.revokeRole(adminRole.hash, deployer.address);
            const revokeReceipt = await revokeTx.wait();
            if (!revokeReceipt || revokeReceipt.status !== 1) {
                throw new Error(
                    `revoke of DEFAULT_ADMIN_ROLE failed (status=${revokeReceipt ? revokeReceipt.status : "unknown"})`
                );
            }
            result.actions.push({ type: "revokeRole", role: "DEFAULT_ADMIN_ROLE", tx: revokeTx.hash });
            console.log(`    ✅ Revoked (tx: ${revokeTx.hash})`);
        }

        // 最终校验：Safe 必须真的持有这些角色
        for (const role of rolesToTransfer) {
            if (!await contract.hasRole(role.hash, safeAddress)) {
                throw new Error(`post-check failed: Safe does not hold ${role.name}`);
            }
        }

        result.success = true;
    } catch (error) {
        result.error = error.message;
        console.error(`  ❌ Failed: ${error.message}`);
    }

    return result;
}

// ─── 执行 ─────────────────────────────────────────────────────────
main()
    .then(() => process.exit(0))
    .catch((error) => {
        console.error(error);
        process.exit(1);
    });
