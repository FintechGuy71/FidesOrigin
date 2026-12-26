"""Reproduce the public Sepolia creation code with the pinned native compiler."""

import hashlib
import json
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
NAME = "IssuerRestrictionRoot"
SOURCE = HERE.parents[1] / "apps/contracts/contracts" / (NAME + ".sol")


def compile_contract(solc):
    version = subprocess.check_output([solc, "--version"], text=True)
    if "0.8.26+commit.8a97fa7a" not in version:
        raise ValueError("solc 0.8.26 required")
    source = SOURCE.read_text(encoding="utf-8")
    request = {
        "language": "Solidity",
        "sources": {SOURCE.name: {"content": source}},
        "settings": {
            "viaIR": True,
            "evmVersion": "cancun",
            "optimizer": {
                "enabled": True,
                "runs": 1,
                "details": {
                    "constantOptimizer": True,
                    "orderLiterals": True,
                    "yul": True,
                    "yulDetails": {
                        "stackAllocation": True,
                        "optimizerSteps": "dhfoDgvulfnTUtnIf",
                    },
                },
            },
            "metadata": {"bytecodeHash": "none"},
            "outputSelection": {
                "*": {"*": ["evm.bytecode.object", "evm.deployedBytecode.object"]}
            },
        },
    }
    result = json.loads(
        subprocess.check_output(
            [solc, "--standard-json"], input=json.dumps(request).encode()
        )
    )
    if result.get("errors"):
        raise ValueError(result["errors"])
    evm = result["contracts"][SOURCE.name][NAME]["evm"]
    return {
        "source_sha256": hashlib.sha256(source.encode()).hexdigest(),
        "runtime_sha256": hashlib.sha256(
            bytes.fromhex(evm["deployedBytecode"]["object"])
        ).hexdigest(),
        "creation": evm["bytecode"]["object"],
    }


if __name__ == "__main__":
    data = compile_contract(sys.argv[1])
    path = HERE / "registry.json"
    if sys.argv[2:] == ["--write"]:
        path.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")
    elif data != json.loads(path.read_text(encoding="utf-8")):
        raise SystemExit("registry artifact drift")
    print(
        "Verified issuer registry",
        data["source_sha256"],
        data["runtime_sha256"],
        len(data["creation"]) // 2,
    )
