# 复用 verify_etherscan_direct.py 的机制验证 Timelock（覆盖 TARGETS）
#
# [AUDIT FIX 2026-12-07] 两处缺陷：
#   1. 目标地址是 FidesOriginTimelock_preR3（0x04B2Fc88...），而当前生效的是注册表
#      current 段的地址；验证 pre-R3 等于对「已不是部署记录」的合约报成功。
#   2. 复用 ve.main() 会把只含 timelock 的结果写进 deployments/etherscan-verify-v3.1.0.json，
#      覆盖掉完整验证的结果。现在通过 out_path 写入独立文件。
import importlib.util
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
spec = importlib.util.spec_from_file_location("ve", os.path.join(HERE, "verify_etherscan_direct.py"))
ve = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ve)

with open(ve.REGISTRY_PATH, encoding="utf-8") as f:
    TIMELOCK = json.load(f)["networks"]["sepolia"]["current"]["FidesOriginTimelock"]

ve.TARGETS = [(TIMELOCK, "contracts/FidesOriginTimelock.sol:FidesOriginTimelock")]

OUT = os.path.join(ve.ROOT, "deployments", "etherscan-verify-timelock.json")

if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    print("timelock 目标:", TIMELOCK)
    ve.main(out_path=OUT)