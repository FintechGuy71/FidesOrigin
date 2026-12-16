"""Prepare Sepolia source verification offline. Only --submit contacts Etherscan."""

import argparse
import json
import os
import re
import sys
import time
import urllib.parse
import urllib.request
from functools import lru_cache
from pathlib import Path

V2 = "https://api.etherscan.io/v2/api"
CHAIN_ID = "11155111"
ROOT = Path(__file__).resolve().parents[1]
REGISTRY_PATH = ROOT.parents[1] / "packages" / "config" / "deployments.json"


def read_json(path):
    with path.open(encoding="utf-8") as f:
        return json.load(f)


PROXIES = ("RiskRegistry", "PolicyEngine", "FidesCompliance")
FACETS = (
    "DiamondCutFacet", "DiamondLoupeFacet", "ComplianceCoreFacet",
    "AssetComplianceFacet", "WalletComplianceFacet", "AdminFacet",
)
DIRECT = ("QuarantineVault", "MerkleRiskRegistry", "TestUSD", "CompliantStableCoin", "PreTransactionGuard")


def build_targets(deployment=None):
    """Use one address source exclusively. A new deployment has no timelock."""
    if deployment is None:
        record = read_json(REGISTRY_PATH)["networks"]["sepolia"]
        current = record["current"]
        proxies = record["proxies"]
        diamond = record["diamond"]
        if (diamond["diamond"] != current["ComplianceEngine"]
                or any(proxies[n]["proxy"] != current[n] for n in PROXIES)):
            raise ValueError("inconsistent Sepolia address registry")
        diamond_address = diamond["diamond"]
        direct = (*DIRECT, "FidesOriginTimelock")
    else:
        record = read_json(deployment)
        contracts = record["contracts"]
        if record["network"] != "sepolia" or set(contracts) != {*PROXIES, *DIRECT, "DiamondComplianceEngine"}:
            raise ValueError("expected a complete deploy-full.js Sepolia record")
        current = {name: entry["address"] for name, entry in contracts.items()}
        proxies = contracts
        diamond = contracts["DiamondComplianceEngine"]
        diamond_address = diamond["address"]
        direct = DIRECT

    if str(record["chainId"]) != CHAIN_ID or set(diamond["facets"]) != set(FACETS):
        raise ValueError("wrong chain or incomplete Diamond facet list")

    targets = []
    seen = set()

    def check_address(address, name):
        if not isinstance(address, str) or not re.fullmatch(r"0x[0-9a-fA-F]{40}", address) or int(address, 16) == 0:
            raise ValueError(f"invalid address for {name}")
        if address.lower() in seen:
            raise ValueError(f"duplicate address for {name}")
        seen.add(address.lower())

    def add(address, name, folder=""):
        check_address(address, name)
        targets.append((address, f"contracts/{folder}{name}.sol:{name}"))

    for name in PROXIES:
        check_address(current[name], f"{name} proxy")
        add(proxies[name]["implementation"], name)
    add(diamond_address, "DiamondComplianceEngine")
    for name in FACETS:
        add(diamond["facets"][name], name, "facets/")
    folders = {"PreTransactionGuard": "layer1/", "CompliantStableCoin": "examples/"}
    for name in direct:
        add(current[name], name, folders.get(name, ""))
    return targets


# verify-timelock.py sets a single-contract override for its independent preview.
TARGETS = None


def es(params, method="GET"):
    # Etherscan V2 routes POST requests by the query string, not the form.
    fields = dict(params)
    query = {
        "chainid": CHAIN_ID,
        "apikey": os.environ["ETHERSCAN_API_KEY"],
        "module": fields.pop("module"),
        "action": fields.pop("action"),
    }
    body = None
    if method == "POST":
        body = urllib.parse.urlencode(fields).encode()
    else:
        query.update(fields)
    req = urllib.request.Request(f"{V2}?{urllib.parse.urlencode(query)}", data=body, method=method)
    try:
        with urllib.request.urlopen(req, timeout=120) as r:
            out = json.load(r)
    except Exception as error:
        # The original exception can include the API key from the query string.
        raise RuntimeError(f"Etherscan request failed ({type(error).__name__})") from None
    time.sleep(0.3)
    return out


@lru_cache(maxsize=2)
def read_build(path):
    """Hardhat 3 splits solc input and output. Hardhat 2 stores both together."""
    info = read_json(path)
    if info["id"] != path.stem:
        raise ValueError("build ID does not match the filename")
    if info.get("_format") == "hh3-sol-build-info-1":
        paired = read_json(path.with_suffix(".output.json"))
        if paired["_format"] != "hh3-sol-build-info-output-1" or paired["id"] != info["id"]:
            raise ValueError("mismatched Hardhat output")
        return info, paired["output"]
    return info, info["output"]


def compiled_contract(artifacts, contract):
    source, name = contract.split(":")
    artifact_path = artifacts / source / f"{name}.json"
    artifact = read_json(artifact_path)
    if (artifact["sourceName"], artifact["contractName"]) != (source, name):
        raise ValueError("artifact refers to a different contract")
    build_id = artifact.get("buildInfoId")
    if not build_id:
        # Older Hardhat artifacts link to a combined build through a debug file.
        build_id = Path(read_json(artifact_path.with_suffix(".dbg.json"))["buildInfo"]).stem
    if not re.fullmatch(r"[a-zA-Z0-9_-]+", build_id):
        raise ValueError("invalid build ID")
    info, output = read_build(artifacts / "build-info" / f"{build_id}.json")
    solc_source = info.get("userSourceNameMap", {}).get(source, source)
    if solc_source != artifact.get("inputSourceName", source) or solc_source not in info["input"]["sources"]:
        raise ValueError("source name does not match compiler input")
    compiled = output["contracts"][solc_source][name]
    code = compiled["evm"]["bytecode"]["object"]
    if not re.fullmatch(r"[0-9a-fA-F]+", code) or len(code) % 2 or artifact["bytecode"] != "0x" + code:
        raise ValueError("creation bytecode missing, unlinked or mismatched")
    version = info["solcLongVersion"]
    metadata = json.loads(compiled["metadata"])
    if version != metadata["compiler"]["version"] or version.partition("+")[0] != info["solcVersion"]:
        raise ValueError("compiler version mismatch")
    return f"{solc_source}:{name}", version, info["input"], code


def get_creation_input(address):
    response = es({"module": "contract", "action": "getcontractcreation", "contractaddresses": address})
    rows = response.get("result")
    if response.get("status") != "1" or not isinstance(rows, list) or len(rows) != 1:
        raise RuntimeError("missing creation record")
    record = rows[0]
    if record["contractAddress"].lower() != address.lower():
        raise RuntimeError("creation record address mismatch")
    code = record.get("creationBytecode")
    if not code:
        tx = es({"module": "proxy", "action": "eth_getTransactionByHash", "txhash": record["txHash"]})["result"]
        if tx["hash"].lower() != record["txHash"].lower() or tx["to"] is not None:
            raise RuntimeError("not a direct creation transaction")
        code = tx["input"]
    if not re.fullmatch(r"0x(?:[a-fA-F0-9]{2})+", code):
        raise RuntimeError("invalid creation data")
    return code[2:]


def verify_source(address, full_name, version, standard_input, bytecode):
    creation = get_creation_input(address)
    if not creation.lower().startswith(bytecode.lower()):
        raise RuntimeError("creation bytecode mismatch")
    settings = standard_input["settings"]
    optimizer = settings.get("optimizer", {})
    response = es({
        "module": "contract", "action": "verifysourcecode",
        "codeformat": "solidity-standard-json-input",
        "contractaddress": address, "contractname": full_name,
        "compilerversion": "v" + version,
        "optimizationUsed": "1" if optimizer.get("enabled") else "0",
        "runs": str(optimizer.get("runs", 200)),
        "evmVersion": settings.get("evmVersion", "default"),
        "constructorArguments": creation[len(bytecode):],
        "sourceCode": json.dumps(standard_input, separators=(",", ":")),
    }, method="POST")
    result = str(response.get("result", ""))
    already = "already verified" in result.lower()
    if not already:
        if response.get("status") != "1" or not re.fullmatch(r"[A-Za-z0-9]{30,}", result):
            raise RuntimeError("submission rejected")
        for _ in range(12):
            time.sleep(10)
            status = es({"module": "contract", "action": "checkverifystatus", "guid": result})
            if status.get("status") == "1" and status.get("result") == "Pass - Verified":
                break
            if "pending" not in str(status.get("result", "")).lower():
                raise RuntimeError("verification failed")
        else:
            raise RuntimeError("verification timed out")

    # A submission GUID or an "already verified" response alone is insufficient.
    source = es({"module": "contract", "action": "getsourcecode", "address": address})
    if source.get("status") != "1" or len(source.get("result", [])) != 1:
        raise RuntimeError("cannot confirm public source")
    row = source["result"][0]
    if (not row.get("SourceCode", "").strip() or row.get("ContractName") != full_name.split(":")[1]
            or row.get("CompilerVersion") != "v" + version
            or (row.get("SimilarMatch") and row["SimilarMatch"].lower() != address.lower())):
        raise RuntimeError("public source missing or contract/compiler mismatch")
    return "already" if already else "pass"


def main(out_path=None, *, argv=None):
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--artifacts", type=Path, default=ROOT / "artifacts")
    parser.add_argument("--deployment", type=Path, help="use only this deploy-full.js Sepolia record")
    parser.add_argument("--submit", action="store_true", help="submit matching contracts to Etherscan")
    args = parser.parse_args(argv)
    if TARGETS is not None and args.deployment is not None:
        parser.error("a single-contract preview cannot select a deployment")
    if args.submit and args.deployment is None:
        parser.error("--submit requires --deployment from this deploy-full.js run")
    if args.submit and not os.environ.get("ETHERSCAN_API_KEY"):
        parser.error("--submit requires ETHERSCAN_API_KEY")
    targets = TARGETS if TARGETS is not None else build_targets(args.deployment)
    if not args.submit:
        for address, contract in targets:
            full_name, version, _, _ = compiled_contract(args.artifacts, contract)
            print(f"[offline] {address} {full_name} v{version}")
        return
    submit_targets(args.artifacts, targets, out_path)


def submit_targets(artifacts, targets, out_path):
    results = {}
    for address, contract in targets:
        label = f"{contract.split(':')[1]} ({address})"
        try:
            results[label] = verify_source(address, *compiled_contract(artifacts, contract))
        except RuntimeError as error:
            results[label] = f"error: {error}"
        except Exception as error:
            results[label] = f"error: {type(error).__name__}"
        print(f"{label} {results[label]}")
    path = Path(out_path) if out_path else ROOT / "deployments" / "etherscan-verify-v3.1.0.json"
    path.parent.mkdir(parents=True, exist_ok=True)
    report = {"timestamp": time.strftime("%Y-%m-%dT%H:%M:%S"), "results": results}
    path.write_text(json.dumps(report, indent=2), encoding="utf-8")
    if not results or any(status not in ("pass", "already") for status in results.values()):
        raise SystemExit(1)


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    main()
