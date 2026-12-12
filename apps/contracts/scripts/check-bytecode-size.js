'use strict';

const fs = require("fs");
const path = require("path");

const LIMIT = 24_576; // EIP-170 runtime size
// [AUDIT 2026-12-07 03-P3-3] 原实现只查 deployedBytecode。initcode 超过 EIP-3860
// 的合约即使 runtime 合规也会在真实链上部署失败，而本地网络开启了
// allowUnlimitedContractSize，测试永远暴露不出来。
const INITCODE_LIMIT = 49_152; // EIP-3860 initcode size

const sources = path.join(__dirname, "..", "artifacts", "contracts");
const oversized = [];
const skipped = [];
let checked = 0;

// [AUDIT 2026-12-07 03-P3-3] 原实现用 `location.includes(path.sep + "test" + path.sep)`
// 做子串匹配，任何位于名为 test 的目录下的生产合约都会被静默排除在闸门之外。
// 改为只认 artifacts/contracts/test/ 这一精确前缀，并打印被跳过的条目以便审计。
function isTestArtifact(location) {
  const rel = path.relative(sources, location);
  return rel.startsWith("test" + path.sep);
}

function inspect(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const location = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      inspect(location);
      continue;
    }
    if (!entry.name.endsWith(".json") || entry.name.endsWith(".dbg.json")) continue;
    if (isTestArtifact(location)) {
      skipped.push(path.relative(sources, location));
      continue;
    }
    const artifact = JSON.parse(fs.readFileSync(location, "utf8"));
    const bytecode = artifact.deployedBytecode;
    if (typeof bytecode !== "string" || bytecode === "0x") continue;
    const bytes = (bytecode.length - 2) / 2;
    checked += 1;
    if (bytes > LIMIT) {
      oversized.push({ contract: artifact.contractName, kind: "runtime", bytes, over: bytes - LIMIT });
    }
    const init = artifact.bytecode;
    if (typeof init === "string" && init !== "0x") {
      const initBytes = (init.length - 2) / 2;
      if (initBytes > INITCODE_LIMIT) {
        oversized.push({ contract: artifact.contractName, kind: "initcode", bytes: initBytes, over: initBytes - INITCODE_LIMIT });
      }
    }
  }
}

inspect(sources);
for (const item of oversized) {
  console.error(`${item.contract}: ${item.kind} ${item.bytes} bytes (${item.over} over limit)`);
}
if (skipped.length > 0) {
  console.log(`Skipped ${skipped.length} test artifact(s): ${skipped.join(", ")}`);
}
if (oversized.length > 0) {
  console.error("Refusing deployment of bytecode that exceeds the EIP-170 / EIP-3860 limits.");
  process.exitCode = 1;
} else {
  console.log(`Verified ${checked} deployable artifacts: all within ${LIMIT} runtime / ${INITCODE_LIMIT} initcode bytes.`);
}
