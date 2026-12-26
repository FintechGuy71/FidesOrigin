import unittest

from distribution import Release, switch


class Memory:
    def __init__(self):
        self.files = {"current.json": b"old", "standby.json": b"older"}
        self.fail = ""

    def put(self, name, body):
        if self.fail == name:
            raise OSError("test interrupt")
        self.files[name] = body

    def get(self, name):
        return self.files.get(name)

    def remove(self, name):
        self.files.pop(name, None)


class DistributionTests(unittest.TestCase):
    def test_only_public_membership_keys_are_distributed_for_deduplication(self):
        import gzip
        import json

        from reference import membership

        label = {
            "asset": "USDC", "address": "0x" + "ab"*20,
            "tx": "0x" + "cd"*32, "idx": 3, "state_block": 200,
        }
        first = membership([label])
        self.assertEqual(first, membership([dict(label, state_block=201)]))
        self.assertEqual(json.loads(gzip.decompress(first)),
                         [["USDC", label["address"], label["tx"], 3]])

    def test_interrupted_backup_is_not_read_as_a_complete_file(self):
        store = Release.__new__(Release)
        store.assets = {"standby.json": {"state": "starter"}}
        self.assertIsNone(store.get("standby.json"))

    def test_interruption_keeps_preceding_manifest(self):
        for name in ("current.json", "standby.json"):
            with self.subTest(name=name):
                store = Memory()
                store.fail = name
                with self.assertRaises(OSError):
                    switch(store, b"old", b"new")
                self.assertIn(b"old", store.files.values())

    def test_missing_primary_does_not_retire_only_backup(self):
        store = Memory()
        store.remove("current.json")
        store.fail = "current.json"
        with self.assertRaises(OSError):
            switch(store, b"older", b"new")
        self.assertEqual(store.get("standby.json"), b"older")
