"""Offline checks for Sepolia source verification. Never use developer credentials."""

import io
import json
import os
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
from unittest.mock import patch
from urllib.parse import parse_qs, urlsplit


SCRIPT = Path(__file__).with_name("verify_etherscan_direct.py")
SPEC = spec_from_file_location("verify_etherscan_direct", SCRIPT)
verify = module_from_spec(SPEC)
with patch.object(os, "environ", {}):
    SPEC.loader.exec_module(verify)


class VerificationTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.output = self.root / "report.json"
        self.registry = json.loads(Path(verify.REGISTRY_PATH).read_text(encoding="utf-8"))["networks"]["sepolia"]
        self.address = self.registry["current"]["PreTransactionGuard"]
        self.name = "PreTransactionGuard"
        self.source = f"contracts/layer1/{self.name}.sol"
        self.solc_source = "project/" + self.source
        self.version = "0.8.26+commit.8a97fa7a"
        self.build_id = "solc-0_8_26-0123456789abcdef0123456789abcdef01234567"
        self.artifact = self.root / self.source / f"{self.name}.json"
        self.info = self.root / "build-info" / f"{self.build_id}.json"
        self.paired = self.info.with_suffix(".output.json")
        self.write(self.artifact, {
            "contractName": self.name,
            "sourceName": self.source,
            "inputSourceName": self.solc_source,
            "buildInfoId": self.build_id,
            "bytecode": "0x6001",
        })
        self.write(self.info, {
            "_format": "hh3-sol-build-info-1", "id": self.build_id,
            "solcVersion": "0.8.26", "solcLongVersion": self.version,
            "userSourceNameMap": {self.source: self.solc_source},
            "input": {
                "sources": {self.solc_source: {"content": "contract PreTransactionGuard {}"}},
                "settings": {"evmVersion": "cancun", "optimizer": {"enabled": True, "runs": 100}},
            },
        })
        self.write(self.paired, {
            "_format": "hh3-sol-build-info-output-1", "id": self.build_id,
            "output": {"contracts": {self.solc_source: {self.name: {
                "evm": {"bytecode": {"object": "6001"}},
                "metadata": json.dumps({"compiler": {"version": self.version}}),
            }}}},
        })
        self.write(self.info.with_name("unrelated.json"), {"id": "unrelated"})
        self.enterContext(patch.object(os, "environ", {}))
        self.network = self.enterContext(patch("urllib.request.urlopen", side_effect=AssertionError("offline")))

    @staticmethod
    def write(path, value):
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(value), encoding="utf-8")

    def preview_guard(self):
        target = (self.address, f"{self.source}:{self.name}")
        self.assertIn(target, verify.build_targets())
        stdout = io.StringIO()
        with patch.object(verify, "TARGETS", [target]), redirect_stdout(stdout):
            verify.main(self.output, argv=["--artifacts", str(self.root)])
        return stdout.getvalue()

    def submit_guard_fixture(self):
        with redirect_stdout(io.StringIO()):
            verify.submit_targets(self.root, [(self.address, f"{self.source}:{self.name}")], self.output)

    def test_default_matches_hardhat_3_pair_without_credentials_or_upload(self):
        self.write(self.output, {"previous": True})
        result = self.preview_guard()
        self.network.assert_not_called()
        self.assertIn(self.address, result)
        self.assertIn(f"{self.solc_source}:{self.name}", result)
        self.assertIn(self.version, result)
        self.assertIn("offline", result)
        self.assertEqual(json.loads(self.output.read_text()), {"previous": True})

    def fake_explorer(self, *responses):
        os.environ["ETHERSCAN_API_KEY"] = "offline-test-only"
        self.enterContext(patch("time.sleep"))
        self.network.side_effect = [io.BytesIO(json.dumps(r).encode()) for r in responses]

    def test_explicit_submission_uses_exact_compiler_input_and_constructor_arguments(self):
        constructor = "00" * 31 + "01"
        self.fake_explorer(
            {"status": "1", "result": [{"contractAddress": self.address, "creationBytecode": "0x6001" + constructor}]},
            {"status": "1", "result": "g" * 50},
            {"status": "1", "result": "Pass - Verified"},
            {"status": "1", "result": [{
                "ContractName": self.name, "CompilerVersion": "v" + self.version, "SourceCode": "contract PreTransactionGuard {}",
            }]},
        )
        self.submit_guard_fixture()
        requests = [call.args[0] for call in self.network.call_args_list]
        self.assertEqual([r.get_method() for r in requests], ["GET", "POST", "GET", "GET"])
        actions = ["getcontractcreation", "verifysourcecode", "checkverifystatus", "getsourcecode"]
        for r, action in zip(requests, actions, strict=True):
            query = parse_qs(urlsplit(r.full_url).query)
            self.assertEqual(query["chainid"], ["11155111"])
            self.assertEqual(query["module"], ["contract"])
            self.assertEqual(query["action"], [action])
            self.assertNotIn("sourceCode", query)
        payload = parse_qs(requests[1].data.decode())
        self.assertTrue({"chainid", "module", "action", "apikey"}.isdisjoint(payload))
        self.assertEqual(payload["codeformat"], ["solidity-standard-json-input"])
        self.assertEqual(payload["contractaddress"], [self.address])
        self.assertEqual(payload["contractname"], [f"{self.solc_source}:{self.name}"])
        self.assertEqual(payload["compilerversion"], ["v" + self.version])
        self.assertEqual(payload["constructorArguments"], [constructor])
        self.assertEqual(payload["runs"], ["100"])
        self.assertEqual(json.loads(payload["sourceCode"][0]), json.loads(self.info.read_text())["input"])
        self.assertEqual(parse_qs(urlsplit(requests[-1].full_url).query)["address"], [self.address])

    def test_mismatched_creation_record_exits_nonzero_without_submission(self):
        for address, code in [(self.registry["current"]["TestUSD"], "0x6001"), (self.address, "0x6002")]:
            with self.subTest(address=address):
                self.network.reset_mock()
                self.fake_explorer({"status": "1", "result": [{"contractAddress": address, "creationBytecode": code}]})
                with self.assertRaises(SystemExit) as failure:
                    self.submit_guard_fixture()
                self.assertEqual(failure.exception.code, 1)
                self.assertEqual([c.args[0].get_method() for c in self.network.call_args_list], ["GET"])
                self.assertIn("mismatch", self.output.read_text())

    def deployment(self):
        # deploy-full.js writes implementations alongside proxies, and nests
        # facet addresses under DiamondComplianceEngine. No timelock is deployed.
        sequence = iter(range(1, 30))

        def address():
            return f"0x{next(sequence):040x}"

        contracts = {}
        for name in ("RiskRegistry", "PolicyEngine", "FidesCompliance"):
            contracts[name] = {"type": "UUPS proxy", "address": address(), "implementation": address()}
        contracts["DiamondComplianceEngine"] = {
            "type": "diamond", "address": address(),
            "facets": {name: address() for name in self.registry["diamond"]["facets"]},
        }
        for name in ("QuarantineVault", "MerkleRiskRegistry", "TestUSD", "CompliantStableCoin", self.name):
            contracts[name] = {"type": "direct", "address": address()}
        return {"network": "sepolia", "chainId": 11155111, "contracts": contracts}

    def test_new_deployment_never_uses_historical_registry_addresses(self):
        file = self.root / "sepolia-latest.json"
        deployment = self.deployment()
        self.write(file, deployment)
        addresses = {contract.split(":")[1]: address for address, contract in verify.build_targets(file)}
        expected = {}
        for name, entry in deployment["contracts"].items():
            expected[name] = entry.get("implementation", entry["address"])
            expected.update(entry.get("facets", {}))
        self.assertEqual(addresses, expected)
        self.assertEqual(len(addresses), 15)
        self.assertNotIn("FidesOriginTimelock", addresses)
        self.network.assert_not_called()

    def test_abbreviated_submit_does_not_authorize_upload(self):
        self.fake_explorer()
        deployment = self.root / "sepolia-latest.json"
        self.write(deployment, self.deployment())
        with redirect_stderr(io.StringIO()), self.assertRaises(SystemExit) as failure:
            verify.main(self.output, argv=["--sub", "--deployment", str(deployment), "--artifacts", str(self.root)])
        self.assertEqual(failure.exception.code, 2)
        self.network.assert_not_called()

    def test_submit_never_falls_back_to_the_historical_registry(self):
        self.fake_explorer()
        with redirect_stderr(io.StringIO()), redirect_stdout(io.StringIO()), self.assertRaises(SystemExit) as failure:
            verify.main(self.output, argv=["--submit", "--artifacts", str(self.root)])
        self.assertEqual(failure.exception.code, 2)
        self.network.assert_not_called()
        self.assertFalse(self.output.exists())

    def test_timelock_wrapper_cannot_switch_to_an_entire_deployment(self):
        spec = spec_from_file_location("timelock_wrapper", SCRIPT.with_name("verify-timelock.py"))
        wrapper = module_from_spec(spec)
        spec.loader.exec_module(wrapper)
        deployment = self.root / "sepolia-latest.json"
        self.write(deployment, self.deployment())
        self.fake_explorer()
        for flags in (["--deployment", str(deployment)], ["--submit", "--deployment", str(deployment)], ["--submit"]):
            with self.subTest(flags=flags), redirect_stderr(io.StringIO()), self.assertRaises(SystemExit) as failure:
                wrapper.ve.main(self.output, argv=["--artifacts", str(self.root), *flags])
            self.assertEqual(failure.exception.code, 2)
        self.network.assert_not_called()
        self.assertFalse(self.output.exists())

    def test_missing_credentials_stop_before_replacing_report(self):
        self.write(self.output, {"previous": True})
        with redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
            deployment = self.root / "sepolia-latest.json"
            self.write(deployment, self.deployment())
            verify.main(self.output, argv=["--submit", "--deployment", str(deployment)])
        self.network.assert_not_called()
        self.assertEqual(json.loads(self.output.read_text()), {"previous": True})

    def test_bad_deployment_cannot_fall_back_to_the_registry(self):
        file = self.root / "sepolia-latest.json"
        self.fake_explorer()
        for failure in ("chain", "missing", "duplicate", "missing facet", "invalid proxy"):
            deployment = self.deployment()
            records = deployment["contracts"]
            if failure == "chain":
                deployment["chainId"] = 1
            if failure == "missing":
                del records["PreTransactionGuard"]
            if failure == "duplicate":
                records["TestUSD"]["address"] = records["RiskRegistry"]["implementation"]
            if failure == "missing facet":
                del records["DiamondComplianceEngine"]["facets"]["DiamondLoupeFacet"]
            if failure == "invalid proxy":
                records["RiskRegistry"]["address"] = "0x" + "0" * 40
            self.write(file, deployment)
            with self.subTest(failure=failure), self.assertRaises(ValueError):
                verify.build_targets(file)
        self.network.assert_not_called()

    def test_mismatched_build_pair_or_version_cannot_reach_explorer(self):
        self.fake_explorer()
        pair = json.loads(self.paired.read_text())
        self.write(self.paired, {**pair, "id": "stale"})
        with self.assertRaises(SystemExit):
            self.submit_guard_fixture()
        self.write(self.paired, pair)
        info = json.loads(self.info.read_text())
        info["solcLongVersion"] = "0.8.26+commit.00000000"
        self.write(self.info, info)
        with self.assertRaises(SystemExit):
            self.submit_guard_fixture()
        self.network.assert_not_called()

    def test_failed_or_timed_out_verification_is_not_reported_as_success(self):
        for verdict, reason in [("Fail - Unable to verify", "failed"), ("Pending in queue", "timed out")]:
            self.fake_explorer(
                {"status": "1", "result": [{"contractAddress": self.address, "creationBytecode": "0x6001"}]},
                {"status": "1", "result": "g" * 50},
                *[{"status": "0", "result": verdict}] * 12,
            )
            with self.subTest(verdict=verdict), self.assertRaises(SystemExit) as failed:
                self.submit_guard_fixture()
            self.assertEqual(failed.exception.code, 1)
            self.assertIn(reason, self.output.read_text())

    def test_already_verified_still_requires_public_source_for_this_target_and_compiler(self):
        valid = {"ContractName": self.name, "SourceCode": "contract PreTransactionGuard {}", "CompilerVersion": "v" + self.version}
        for change in [{"SourceCode": ""}, {"ContractName": "Other"}, {"CompilerVersion": "v0.7.0"}, {"SimilarMatch": "0x" + "1" * 40}]:
            self.fake_explorer(
                {"status": "1", "result": [{"contractAddress": self.address, "creationBytecode": "0x6001"}]},
                {"status": "0", "result": "Already verified"},
                {"status": "1", "result": [{**valid, **change}]},
            )
            with self.subTest(change=change), self.assertRaises(SystemExit) as failed:
                self.submit_guard_fixture()
            self.assertEqual(failed.exception.code, 1)
            self.assertIn("public source", self.output.read_text())

    def test_transport_error_cannot_copy_query_credentials_into_report(self):
        self.fake_explorer()
        self.network.side_effect = RuntimeError("unavailable URL with apikey=offline-test-only")
        with self.assertRaises(SystemExit):
            self.submit_guard_fixture()
        self.assertNotIn("offline-test-only", self.output.read_text())

    def test_legacy_combined_build_uses_the_artifacts_debug_reference(self):
        artifact = json.loads(self.artifact.read_text())
        del artifact["buildInfoId"], artifact["inputSourceName"]
        self.write(self.artifact, artifact)
        self.write(self.artifact.with_suffix(".dbg.json"), {"buildInfo": f"../../../build-info/{self.info.name}"})
        info = json.loads(self.info.read_text())
        del info["userSourceNameMap"]
        info["_format"] = "hh-sol-build-info-1"
        info["output"] = json.loads(self.paired.read_text())["output"]
        for mapping in (info["input"]["sources"], info["output"]["contracts"]):
            mapping[self.source] = mapping.pop(self.solc_source)
        self.write(self.info, info)
        self.assertIn(f"{self.source}:{self.name}", self.preview_guard())
        self.network.assert_not_called()


if __name__ == "__main__":
    unittest.main()
