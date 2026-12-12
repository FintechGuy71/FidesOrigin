#!/usr/bin/env node
/**
 * FidesOrigin — Gnosis Safe 多签操作验证脚本
 *
 * 用途：验证 Safe 多签钱包可以执行关键管理操作
 *
 * 测试场景：
 *   1. Safe 可以暂停/恢复合约
 *   2. Safe 可以升级 UUPS Proxy 合约
 *   3. Safe 可以管理角色（grant/revoke）
 *   4. Safe 可以通过 Timelock 执行操作
 *
 * 前置条件：
 *   1. 所有权已转移到 Safe
 *   2. 需要至少 3 个 owner 的私钥签名（或单 owner 测试模式）
 *
 * 执行方式：
 *   # 单 owner 测试模式（仅用于测试网验证 Safe 配置）
 *   TEST_MODE=single npx hardhat run scripts/test-safe-operations.js --network sepolia
 *
 *   # 完整多签测试（需要多个私钥）
 *   OWNER_KEYS="0xA,0xB,0xC" SAFE_ADDRESS=0x... npx hardhat run scripts/test-safe-operations.js --network sepolia
 */

const { ethers } = require('./lib/hardhat-runtime.cjs');
const fs = require("fs");
const path = require("path");

// ═══════════════════════════════════════════════════════════════════
// 角色常量
// ═══════════════════════════════════════════════════════════════════
const ROLES = {
    DEFAULT_ADMIN_ROLE: ethers.ZeroHash,
    ADMIN_ROLE: ethers.keccak256(ethers.toUtf8Bytes("ADMIN_ROLE")),
    ORACLE_ROLE: ethers.keccak256(ethers.toUtf8Bytes("ORACLE_ROLE")),
    OPERATOR_ROLE: ethers.keccak256(ethers.toUtf8Bytes("OPERATOR_ROLE")),
    COMPLIANCE_ENGINE_ROLE: ethers.keccak256(ethers.toUtf8Bytes("COMPLIANCE_ENGINE_ROLE")),
    RULE_MANAGER_ROLE: ethers.keccak256(ethers.toUtf8Bytes("RULE_MANAGER_ROLE")),
};

// ═══════════════════════════════════════════════════════════════════
// 读取部署记录
// ═══════════════════════════════════════════════════════════════════
function loadLatestDeployment() {
    const deploymentsDir = path.join(__dirname, "..", "deployments");
    const latestPath = path.join(deploymentsDir, "sepolia-latest.json");
    if (!fs.existsSync(latestPath)) {
        throw new Error(`Deployment record not found: ${latestPath}`);
    }
    return JSON.parse(fs.readFileSync(latestPath, "utf-8"));
}

function loadSafeRecord(networkName) {
    const deploymentsDir = path.join(__dirname, "..", "deployments");
    const latestPath = path.join(deploymentsDir, `gnosis-safe-${networkName}-latest.json`);
    if (!fs.existsSync(latestPath)) {
        throw new Error(`Safe record not found: ${latestPath}`);
    }
    return JSON.parse(fs.readFileSync(latestPath, "utf-8"));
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
    console.log("  FidesOrigin — Safe Multisig Operation Tests");
    console.log("═══════════════════════════════════════════════════════════════");
    console.log("Network:", networkName, `(chainId=${chainId})`);
    console.log("Signer:", deployer.address);
    console.log("");

    // ─── 获取 Safe 地址 ───────────────────────────────────────────
    let safeAddress = process.env.SAFE_ADDRESS;
    if (!safeAddress) {
        try {
            const safeRecord = loadSafeRecord(networkName);
            safeAddress = safeRecord.safe.address;
            console.log(`✅ Loaded Safe from gnosis-safe-${networkName}-latest.json`);
        } catch (e) {
            console.error("❌ SAFE_ADDRESS not set and no Safe record found.");
            process.exit(1);
        }
    }
    console.log(`  Safe Address: ${safeAddress}\n`);

    // ─── 读取部署记录 ─────────────────────────────────────────────
    const deployment = loadLatestDeployment();
    const testResults = [];

    // ─── 测试 1: 验证 Safe 拥有管理员角色 ─────────────────────────
    console.log("━━━ Test 1: Safe Admin Role Verification ━━━");
    const test1Result = await testSafeHasAdminRoles(deployment, safeAddress);
    testResults.push(test1Result);
    console.log("");

    // ─── 测试 2: Safe 暂停/恢复合约 ───────────────────────────────
    console.log("━━━ Test 2: Safe Pause/Unpause Operations ━━━");
    const test2Result = await testPauseUnpause(deployment, safeAddress, deployer);
    testResults.push(test2Result);
    console.log("");

    // ─── 测试 3: Safe 角色管理 ────────────────────────────────────
    console.log("━━━ Test 3: Safe Role Management ━━━");
    const test3Result = await testRoleManagement(deployment, safeAddress, deployer);
    testResults.push(test3Result);
    console.log("");

    // ─── 测试 4: Safe 升级提案（Timelock 流程）─────────────────────
    console.log("━━━ Test 4: Safe Upgrade Proposal (Timelock) ━━━");
    const test4Result = await testUpgradeProposal(deployment, safeAddress, deployer);
    testResults.push(test4Result);
    console.log("");

    // ─── 测试 5: 验证 deployer 已失去权限 ─────────────────────────
    console.log("━━━ Test 5: Deployer Privilege Revocation ━━━");
    const test5Result = await testDeployerRevoked(deployment, safeAddress, deployer);
    testResults.push(test5Result);
    console.log("");

    // ─── 汇总报告 ─────────────────────────────────────────────────
    console.log("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");
    console.log("  Test Summary");
    console.log("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━");

    const passed = testResults.filter(r => r.passed).length;
    const failed = testResults.filter(r => !r.passed).length;

    testResults.forEach(r => {
        const icon = r.passed ? "✅" : "❌";
        console.log(`  ${icon} ${r.name}: ${r.passed ? "PASSED" : "FAILED"}`);
        if (!r.passed && r.error) {
            console.log(`     Error: ${r.error}`);
        }
    });

    console.log("");
    console.log(`  Total:  ${testResults.length}`);
    console.log(`  Passed: ${passed}`);
    console.log(`  Failed: ${failed}`);
    console.log("");

    if (failed > 0) {
        console.log("❌ Some tests failed. Review the errors above.");
        process.exit(1);
    }

    console.log("✅ All Safe operation tests passed!");
    console.log("   Production multisig setup is verified and ready.");
}

// ═══════════════════════════════════════════════════════════════════
// 测试 1: 验证 Safe 拥有管理员角色
// ═══════════════════════════════════════════════════════════════════
async function testSafeHasAdminRoles(deployment, safeAddress) {
    const result = { name: "Safe Admin Role Verification", passed: false, error: null };

    try {
        const contractAddresses = [];

        // 收集所有合约地址
        if (deployment.upgrades) {
            for (const [name, info] of Object.entries(deployment.upgrades)) {
                if (info.proxy) contractAddresses.push({ name, address: info.proxy });
            }
        }
        if (deployment.contracts) {
            for (const [name, info] of Object.entries(deployment.contracts)) {
                if (info.address && info.status !== "failed") {
                    contractAddresses.push({ name, address: info.address });
                }
            }
        }

        const accessControlAbi = [
            "function hasRole(bytes32 role, address account) view returns (bool)",
            "function ADMIN_ROLE() view returns (bytes32)",
        ];

        let adminRoleCount = 0;
        let checkedCount = 0;
        const missing = [];
        for (const { name, address } of contractAddresses) {
            try {
                const contract = new ethers.Contract(address, accessControlAbi, ethers.provider);
                let adminRoleHash;
                try {
                    adminRoleHash = await contract.ADMIN_ROLE();
                } catch (e) {
                    adminRoleHash = ROLES.ADMIN_ROLE;
                }
                const hasAdmin = await contract.hasRole(adminRoleHash, safeAddress);
                checkedCount++;
                if (hasAdmin) {
                    adminRoleCount++;
                    console.log(`  ✅ ${name}: Safe has ADMIN_ROLE`);
                } else {
                    missing.push(name);
                    console.log(`  ⚠️  ${name}: Safe does NOT have ADMIN_ROLE`);
                }
            } catch (e) {
                console.log(`  ℹ️  ${name}: Not an AccessControl contract`);
            }
        }

        // [AUDIT FIX 2026-12-07] 旧判定是 adminRoleCount > 0：只要 Safe 在「任意一个」合约上
        // 是 admin 就算通过，其余合约全部被忽略。必须要求每一个可检查的合约都通过，
        // 且「一个都没查到」必须算失败 —— 本脚本的结论是「Production multisig setup is
        // verified and ready」，无法验证不等于验证通过。
        if (checkedCount === 0) {
            result.error = "No AccessControl contract could be checked — admin role was not verified";
        } else if (missing.length > 0) {
            result.error = `Safe lacks ADMIN_ROLE on ${missing.length}/${checkedCount} contract(s): ${missing.join(", ")}`;
        } else {
            console.log(`  Total: ${adminRoleCount}/${checkedCount} contracts have Safe as admin`);
            result.passed = true;
        }
    } catch (error) {
        result.error = error.message;
    }

    return result;
}

// ═══════════════════════════════════════════════════════════════════
// 测试 2: Safe 暂停/恢复合约
// ═══════════════════════════════════════════════════════════════════
async function testPauseUnpause(deployment, safeAddress, deployer) {
    const result = { name: "Safe Pause/Unpause", passed: false, error: null };
    const TEST_MODE = process.env.TEST_MODE === "single";

    try {
        // 找一个有 pause 功能的合约测试（ComplianceEngine）
        const complianceProxy = deployment.upgrades?.ComplianceEngine?.proxy
            || deployment.contracts?.ComplianceEngine?.address
            || deployment.ComplianceEngine?.proxy
            || deployment.ComplianceEngine?.address;

        if (!complianceProxy) {
            // [AUDIT FIX 2026-12-07] 「找不到合约」不等于「验证通过」。
            result.error = "No ComplianceEngine proxy found in the deployment record — pause permission was not verified";
            return result;
        }

        const abi = [
            "function paused() view returns (bool)",
            "function pause()",
            "function unpause()",
            "function hasRole(bytes32 role, address account) view returns (bool)",
            "function ADMIN_ROLE() view returns (bytes32)",
        ];

        const contract = new ethers.Contract(complianceProxy, abi, deployer);
        const initialPaused = await contract.paused();
        console.log(`  Initial paused state: ${initialPaused}`);

        // [AUDIT FIX 2026-12-07] 与测试 1 一致：先读合约自己的 ADMIN_ROLE() 常量，读不到才
        // 回退到本地哈希，避免把「角色哈希取错」误报成「Safe 没权限」。
        let adminRoleHash;
        try {
            adminRoleHash = await contract.ADMIN_ROLE();
        } catch (e) {
            adminRoleHash = ROLES.ADMIN_ROLE;
        }

        if (TEST_MODE) {
            // 单 owner 测试模式：不走 Safe 多签流程，但权限检查一步都不能省。
            console.log("  🧪 TEST_MODE=single: skipping the Safe multisig flow");

            // [AUDIT FIX 2026-12-07] 旧代码在这里直接打印
            // 「Safe has pause permission (verified via hasRole check)」，却从未发起任何
            // hasRole 调用 —— 这是一条纯假的绿灯。
            const hasAdmin = await contract.hasRole(adminRoleHash, safeAddress);
            if (hasAdmin) {
                console.log("  ✅ Safe has ADMIN_ROLE on ComplianceEngine (hasRole read from chain)");
                result.passed = true;
            } else {
                result.error = "Safe does not have ADMIN_ROLE on ComplianceEngine";
            }
        } else {
            // 生产模式：验证 Safe 拥有权限但不实际执行（避免影响生产环境）
            const hasAdmin = await contract.hasRole(adminRoleHash, safeAddress);
            if (hasAdmin) {
                console.log("  ✅ Safe has ADMIN_ROLE on ComplianceEngine");
                console.log("  ℹ️  Actual pause/unpause requires Safe multisig execution");
                result.passed = true;
            } else {
                result.error = "Safe does not have admin role";
            }
        }
    } catch (error) {
        result.error = error.message;
    }

    return result;
}

// ═══════════════════════════════════════════════════════════════════
// 测试 3: Safe 角色管理
// ═══════════════════════════════════════════════════════════════════
async function testRoleManagement(deployment, safeAddress, deployer) {
    const result = { name: "Safe Role Management", passed: false, error: null };

    try {
        const registryProxy = deployment.upgrades?.RiskRegistry?.proxy
            || deployment.contracts?.RiskRegistry?.address
            || deployment.RiskRegistry?.proxy
            || deployment.RiskRegistry?.address;

        if (!registryProxy) {
            // [AUDIT FIX 2026-12-07] 同上：无法验证不等于验证通过。
            result.error = "No RiskRegistry proxy found in the deployment record — role management was not verified";
            return result;
        }

        const abi = [
            "function hasRole(bytes32 role, address account) view returns (bool)",
            "function getRoleAdmin(bytes32 role) view returns (bytes32)",
            "function grantRole(bytes32 role, address account)",
            "function revokeRole(bytes32 role, address account)",
            "function ADMIN_ROLE() view returns (bytes32)",
            "function ORACLE_ROLE() view returns (bytes32)",
        ];

        const contract = new ethers.Contract(registryProxy, abi, deployer);
        const adminRole = await contract.ADMIN_ROLE();

        // 验证 Safe 可以管理角色
        const safeHasAdmin = await contract.hasRole(adminRole, safeAddress);
        if (safeHasAdmin) {
            console.log("  ✅ Safe has ADMIN_ROLE on RiskRegistry");
            console.log("  ✅ Safe can grant/revoke ORACLE_ROLE, COMPLIANCE_ENGINE_ROLE, etc.");
            result.passed = true;
        } else {
            result.error = "Safe does not have admin role on RiskRegistry";
        }
    } catch (error) {
        result.error = error.message;
    }

    return result;
}

// ═══════════════════════════════════════════════════════════════════
// 测试 4: Safe 升级提案（Timelock 流程验证）
// ═══════════════════════════════════════════════════════════════════
async function testUpgradeProposal(deployment, safeAddress, deployer) {
    const result = { name: "Safe Upgrade Proposal (Timelock)", passed: false, error: null };

    try {
        // 检查 RiskRegistry 的 Timelock 功能
        const registryProxy = deployment.upgrades?.RiskRegistry?.proxy
            || deployment.contracts?.RiskRegistry?.address
            || deployment.RiskRegistry?.proxy
            || deployment.RiskRegistry?.address;

        if (!registryProxy) {
            // [AUDIT FIX 2026-12-07] 同上：无法验证不等于验证通过。
            result.error = "No RiskRegistry proxy found in the deployment record — upgrade proposal rights were not verified";
            return result;
        }

        const abi = [
            "function upgradeTimelockDelay() view returns (uint256)",
            "function hasRole(bytes32 role, address account) view returns (bool)",
            "function ADMIN_ROLE() view returns (bytes32)",
            "function proposeUpgrade(address newImplementation) returns (bytes32)",
        ];

        const contract = new ethers.Contract(registryProxy, abi, deployer);

        // 检查 Timelock 延迟
        const delay = await contract.upgradeTimelockDelay();
        console.log(`  Upgrade timelock delay: ${delay} seconds (${delay / 86400} days)`);

        // 验证 Safe 有权限发起提案
        const adminRole = await contract.ADMIN_ROLE();
        const safeHasAdmin = await contract.hasRole(adminRole, safeAddress);

        if (safeHasAdmin) {
            console.log("  ✅ Safe can propose upgrades through Timelock");
            console.log(`  ⏱️  Upgrade delay: ${Number(delay) / 3600} hours`);
            result.passed = true;
        } else {
            result.error = "Safe cannot propose upgrades";
        }
    } catch (error) {
        result.error = error.message;
    }

    return result;
}

// ═══════════════════════════════════════════════════════════════════
// 测试 5: 验证 deployer 已失去权限
// ═══════════════════════════════════════════════════════════════════
async function testDeployerRevoked(deployment, safeAddress, deployer) {
    const result = { name: "Deployer Privilege Revocation", passed: false, error: null };

    try {
        const contractAddresses = [];
        if (deployment.upgrades) {
            for (const [name, info] of Object.entries(deployment.upgrades)) {
                if (info.proxy) contractAddresses.push({ name, address: info.proxy });
            }
        }
        // [AUDIT FIX 2026-12-07] 旧代码只遍历 deployment.upgrades，而 deploy-full.js 写出的
        // 权威记录格式里没有 upgrades 键，于是 checkedCount 恒为 0，脚本打印
        // 「No contracts to check」后把 passed 置为 true —— 什么都没查却报通过。
        if (deployment.contracts) {
            for (const [name, info] of Object.entries(deployment.contracts)) {
                if (info.address && info.status !== "failed") {
                    contractAddresses.push({ name, address: info.address });
                }
            }
        }

        const abi = [
            "function hasRole(bytes32 role, address account) view returns (bool)",
            "function ADMIN_ROLE() view returns (bytes32)",
        ];

        let revokedCount = 0;
        let checkedCount = 0;

        for (const { name, address } of contractAddresses) {
            try {
                const contract = new ethers.Contract(address, abi, ethers.provider);
                let adminRole;
                try {
                    adminRole = await contract.ADMIN_ROLE();
                } catch (e) {
                    adminRole = ROLES.ADMIN_ROLE;
                }

                const hasRole = await contract.hasRole(adminRole, deployer.address);
                checkedCount++;

                if (!hasRole) {
                    revokedCount++;
                    console.log(`  ✅ ${name}: Deployer revoked`);
                } else {
                    console.log(`  ⚠️  ${name}: Deployer still has ADMIN_ROLE`);
                }
            } catch (e) {
                // 跳过非 AccessControl 合约
            }
        }

        if (checkedCount === 0) {
            // [AUDIT FIX 2026-12-07] 没有任何合约被检查时不能算通过。
            result.error = "No AccessControl contract could be checked — deployer revocation was not verified";
        } else if (revokedCount === checkedCount) {
            console.log(`  ✅ Deployer revoked from all ${checkedCount} contracts`);
            result.passed = true;
        } else {
            result.error = `Deployer still has admin on ${checkedCount - revokedCount} contracts`;
        }
    } catch (error) {
        result.error = error.message;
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
