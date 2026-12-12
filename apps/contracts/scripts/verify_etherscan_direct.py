"""
FidesOrigin v3.1.0 — Etherscan V2 直接验证（Python 版，走系统代理）

原理：
  1. build-info 的 input 即标准 JSON 输入（与链上编译设置逐位一致）
  2. 构造参数从链上合约创建交易提取（initcode 之后的字节）
  3. 提交 solidity-standard-json-input 验证，轮询结果

用法：
  python scripts/verify_etherscan_direct.py   （需设置 ETHERSCAN_API_KEY 环境变量）
"""

import json
import os
import sys
import time
import urllib.parse
import urllib.request

# [AUDIT FIX 2026-09-24] 原代码把真实 Etherscan API Key 硬编码为默认值（已泄露，应立即轮换）。
# 改为必须从环境变量读取，缺失时直接报错退出。
API_KEY = os.environ.get("ETHERSCAN_API_KEY")
if not API_KEY:
    print("错误：请先设置 ETHERSCAN_API_KEY 环境变量。", file=sys.stderr)
    sys.exit(1)
V2 = "https://api.etherscan.io/v2/api"
CHAIN_ID = "11155111"
ROOT = os.path.join(os.path.dirname(__file__), "..")

REGISTRY_PATH = os.path.join(os.path.dirname(__file__), "..", "..", "..", "packages", "config", "deployments.json")


def build_targets():
    """Derive the verification targets from the single authoritative registry.

    [AUDIT FIX 2026-12-07] The previous hardcoded list targeted seven pre-R3 addresses
    (FidesCompliance_impl_preR3, RiskRegistry_impl_preR3, PolicyEngine_impl_preR3,
    DiamondLoupeFacet_preR3, AssetComplianceFacet_preR3, WalletComplianceFacet_preR3 and
    QuarantineVault_preR3), so a run could report success against contracts that are no
    longer the deployment of record. It also omitted FidesOriginTimelock entirely.
    """
    with open(REGISTRY_PATH, encoding="utf-8") as f:
        sepolia = json.load(f)["networks"]["sepolia"]
    current = sepolia["current"]
    proxies = sepolia.get("proxies", {})
    diamond = sepolia.get("diamond", {})

    targets = []

    def add(address, contract):
        if not address:
            raise RuntimeError(f"registry has no address for {contract}")
        targets.append((address, contract))

    for name in ("RiskRegistry", "PolicyEngine", "FidesCompliance"):
        add(proxies.get(name, {}).get("implementation"), f"contracts/{name}.sol:{name}")

    add(diamond.get("diamond"), "contracts/DiamondComplianceEngine.sol:DiamondComplianceEngine")
    for facet_name, facet_address in diamond.get("facets", {}).items():
        add(facet_address, f"contracts/facets/{facet_name}.sol:{facet_name}")

    add(current.get("QuarantineVault"), "contracts/QuarantineVault.sol:QuarantineVault")
    add(current.get("MerkleRiskRegistry"), "contracts/MerkleRiskRegistry.sol:MerkleRiskRegistry")
    add(current.get("TestUSD"), "contracts/TestUSD.sol:TestUSD")
    add(current.get("CompliantStableCoin"), "contracts/examples/CompliantStableCoin.sol:CompliantStableCoin")
    add(current.get("FidesOriginTimelock"), "contracts/FidesOriginTimelock.sol:FidesOriginTimelock")
    return targets


TARGETS = build_targets()

def es(params, method="GET"):
    # V2 API：chainid 与 apikey 必须在 URL 查询串（POST 的验证接口亦然）
    qs = urllib.parse.urlencode({"chainid": CHAIN_ID, "apikey": API_KEY})
    if method == "GET":
        req = urllib.request.Request(f"{V2}?{qs}&" + urllib.parse.urlencode(params))
    else:
        body = urllib.parse.urlencode(params).encode()
        req = urllib.request.Request(f"{V2}?{qs}", data=body, method="POST")
    with urllib.request.urlopen(req, timeout=120) as r:
        out = json.load(r)
    time.sleep(0.3)  # 免费档 5 req/s
    return out


def get_creation_input(address):
    c = es({"module": "contract", "action": "getcontractcreation", "contractaddresses": address})
    if c.get("status") != "1" or not c.get("result") or not c["result"][0].get("txHash"):
        raise RuntimeError(f"creation tx 未找到: {json.dumps(c)[:120]}")
    tx = es({"module": "proxy", "action": "eth_getTransactionByHash", "txhash": c["result"][0]["txHash"]})
    return tx["result"]["input"]


def find_build_info():
    """自动发现 build-info：标准 artifacts 目录（CI）或本地时间戳目录"""
    root = os.path.join(os.path.dirname(__file__), "..")
    candidates = []
    std = os.path.join(root, "artifacts", "build-info")
    if os.path.isdir(std):
        candidates += [os.path.join(std, f) for f in os.listdir(std)]
    # 本地沙箱用时间戳目录（artifacts-v*/）
    for d in sorted(os.listdir(root)):
        if d.startswith("artifacts-v"):
            p = os.path.join(root, d, "build-info")
            if os.path.isdir(p):
                candidates += [os.path.join(p, f) for f in os.listdir(p)]
    if not candidates:
        raise RuntimeError("未找到 build-info（先 npx hardhat compile）")
    return max(candidates, key=os.path.getmtime)


def main(out_path=None):
    bi_file = find_build_info()
    with open(bi_file, encoding="utf-8") as f:
        bi = json.load(f)
    solc = bi["solcLongVersion"]
    standard_input = json.dumps(bi["input"])
    print(f"build-info: {os.path.basename(bi_file)}")
    print(f"solc: v{solc} | 源文件: {len(bi['input']['sources'])} | input {len(standard_input) // 1024}KB\n")

    results = {}
    for address, contract_name in TARGETS:
        label = f"{contract_name.split(':')[1]} ({address[:10]}...)"
        try:
            src_path, contract = contract_name.split(":")
            artifact = bi["output"]["contracts"].get(src_path, {}).get(contract)
            if not artifact:
                raise RuntimeError("build-info 无此合约")
            creation_code = artifact["evm"]["bytecode"]["object"]

            tx_input = get_creation_input(address)
            if not tx_input.lower().startswith("0x" + creation_code.lower()):
                raise RuntimeError("链上创建码与 build-info 不一致")
            ctor_args = tx_input[2 + len(creation_code):]

            resp = es({
                "module": "contract", "action": "verifysourcecode",
                "codeFormat": "solidity-standard-json-input",
                "contractaddress": address, "contractname": contract_name,
                "compilerversion": "v" + solc, "optimizationUsed": "1", "runs": "1",
                "constructorArguements": ctor_args, "sourceCode": standard_input,
            }, method="POST")
            result = resp.get("result")
            # V2 成功返回 50 位 base32 风格 GUID（非 0x 前缀）
            guid_ok = isinstance(result, str) and len(result) >= 30 and " " not in result
            if resp.get("status") != "1" or not guid_ok:
                msg = result if isinstance(result, str) else json.dumps(resp)
                if "already verified" in msg.lower():
                    print(f"⏭️  {label}: 已验证")
                    results[label] = "already"
                    continue
                raise RuntimeError("提交失败: " + msg[:150])
            guid = result

            verdict = "timeout"
            for _ in range(12):
                time.sleep(10)
                st = es({"module": "contract", "action": "checkverifystatus", "guid": guid})
                r = st.get("result", "") if isinstance(st.get("result"), str) else ""
                if "pass" in r.lower():
                    verdict = "pass"; break
                if "fail" in r.lower():
                    verdict = "fail: " + r[:120]; break
            print(("✅ " if verdict == "pass" else "❌ ") + f"{label}: {verdict}")
            results[label] = verdict
        except Exception as e:
            print(f"❌ {label}: {str(e)[:120]}")
            results[label] = "error: " + str(e)[:80]

    ok = sum(1 for v in results.values() if v in ("pass", "already"))
    print(f"\n═══ 验证完成: {ok}/{len(results)} 通过 ═══")
    # [AUDIT FIX 2026-12-07] 允许调用方指定输出文件。verify-timelock.py 复用 main() 时
    # 原本会把只含 timelock 的结果覆盖写进 etherscan-verify-v3.1.0.json，抹掉完整验证的结果。
    out = out_path or os.path.join(ROOT, "deployments", "etherscan-verify-v3.1.0.json")
    os.makedirs(os.path.dirname(out), exist_ok=True)
    with open(out, "w", encoding="utf-8") as f:
        json.dump({"timestamp": time.strftime("%Y-%m-%dT%H:%M:%S"), "results": results}, f, ensure_ascii=False, indent=2)
    print("结果已存:", out)


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    main()
