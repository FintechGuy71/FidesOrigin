# findings/89 — 两条合约修复的上链提案（已发起，待时间锁）

（2026-12-13，主会话串行；更正 findings/87 §87.8）

## 89.1 背景

findings/87 §87.8 记两条合约修复（02-P2-8 / 02-P2-9）「未上链应用」。
用户随后明确要求上链，本轮已发起 diamondCut 时间锁提案。

## 89.2 提案内容

脚本 `.verify/scratch/diamondcut-propose.cjs`，签名者为 Diamond 的 contract owner
（从 LibDiamond 命名空间槽读回，与部署者一致）。

| 动作 | 新 facet | 选择器数 |
|---|---|---|
| Replace | `0x2c6Df7430b242A15670bc5e576b009036730241C`（DiamondCutFacet） | 5 |
| Replace | `0xDBE5Bca2ad612e77945f75Af48B1448FbB923F4f`（ComplianceCoreFacet） | 14 |
| Replace | `0x79284CB70ba05dB8C1e29a78B38727d71F080951`（AssetComplianceFacet） | 8 |
| Replace | `0x611A0d2F8E28616ea90bdb7496F751F9b8684ab3`（WalletComplianceFacet） | 8 |
| Replace | `0x56Ba6E6F28a87416Adfe715A0f53523331a77Cbd`（AdminFacet） | 39 |
| Add | 同上 AdminFacet 的 `dailySpentByAsset` | 1 |

`_init` 为零地址、`_calldata` 为空，因此 cut 不带初始化调用。

## 89.3 链上回读

| 项 | 值 |
|---|---|
| 提案哈希 | `0x03b26281650ffea0375de5dd50255e2abfb5c9cdc3e6afbca019407f3bd9ebbe` |
| 提案交易 | `0x43a47eaaefca593348baa31ad3a97849777e065a31ad72e28b5a9feece24787a` |
| `executeAfter` | 1797264108，即 2026-12-14T16:01:48Z |
| 状态 | Pending |

回读确认 `diamondCutProposals(该哈希)` 的 `executeAfter` 与本地记录一致；
第一个选择器当前仍指向旧 facet `0x496A…`，说明 cut 尚未执行。
扫描最近 18 万个区块只有这一条待执行提案。

## 89.4 预检口径

脚本在部署与提案前逐项校验，任一不满足即中止且不发送：

- 签名者必须等于链上读回的 contract owner
- 五个目标 facet 的地址必须存在于链上 `facetAddresses()`
- 每个新实现必须覆盖该 facet 线上**全部**选择器（缺一即中止）
- 新增选择器只在链上尚未注册时才以 Add 加入
- 提案交易先 `eth_estimateGas`，revert 即中止

## 89.5 执行前提

执行必须满足时间锁（48 小时），且必须**原样**传入与提案完全相同的 cuts / init / calldata，
否则提案哈希对不上会 revert `NoProposalFound`。
参数已落盘在 `.verify/scratch/diamondcut-proposal.json`。

## 89.6 已知问题

脚本跑完后进程不退出 —— RPC 层创建的隧道 socket 未销毁，事件循环不空。
工作已全部完成，直接结束进程即可，不影响链上结果。

## 89.7 本轮交付物

- 本文件（两条合约修复的上链提案、链上回读与执行前提）
