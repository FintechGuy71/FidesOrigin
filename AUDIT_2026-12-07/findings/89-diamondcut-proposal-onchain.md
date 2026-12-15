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
该次扫描不包含随后在区块 12323318 确认的第二笔交易。最新复核见下文。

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
复核时 `.verify/scratch/diamondcut-proposal.json` 仅匹配第二笔提案，不能代表本节第一笔。

## 89.6 已知问题

脚本跑完后进程不退出 —— RPC 层创建的隧道 socket 未销毁，事件循环不空。
工作已全部完成，直接结束进程即可，不影响链上结果。

## 89.7 本轮交付物

- 本文件（两条合约修复的上链提案、链上回读与执行前提）

## 复核记录

2026-12-14 在 Sepolia 复核两笔成功回执。两笔提案在区块 12330017 均为 Pending。

| 区块 | 交易 | 提案哈希 | 时间锁下限（UTC） |
|---|---|---|---|
| 12323295 | [第一笔](https://eth-sepolia.blockscout.com/tx/0x43a47eaaefca593348baa31ad3a97849777e065a31ad72e28b5a9feece24787a) | `0x03b26281650ffea0375de5dd50255e2abfb5c9cdc3e6afbca019407f3bd9ebbe` | 2026-12-14 16:01:48 |
| 12323318 | [第二笔](https://eth-sepolia.blockscout.com/tx/0x89c9c756dffbc6e7bc6766e777c1ac262fbd72b83b6dc9ab065045a0d3bfcd45) | `0xc5e9409ecb368da6b5e8fecd3ad6fa0e07467f1bc85638fc2468e300db2f1115` | 2026-12-14 16:06:36 |

两笔均包含 75 个不同选择器。动作逐项相同，目标地址逐项不同，5 对实现的运行字节码逐对一致。该结论仅覆盖这两笔。时间锁届满不解决选择器冲突。

## 仓库处置与限制

区块 12330581 的两份记录仍为 Pending。两份均暂缓，不自动选定任何一份。仓库的四个相关入口在取得签名者之前，以只读方式核对同一区块的两份记录。只要双方均待处理，或一方待处理、另一方记录已消失，脚本就停止。后者可能代表已经执行，不能当作取消。读取失败、状态异常也会停止。

在仓库根目录运行 `node scripts/check-sepolia-overlap.cjs` 可以复核公开回执、提案哈希和选择器。退出码 2 表示仍需暂缓，1 表示无法核验。0 只表示这对已知提案不再触发此项拦截，不构成对剩余提案的批准。该检查不签名，不提交交易。

这项保护只约束本仓库脚本，无法阻止外部调用或改变链上状态。若要确认链上处置完成，还需另行核对相应的取消或执行事件及最终选择器归属。

## 2026-12-15 UTC 专项处置决定

本次批准仅适用于 Sepolia 11155111 的原所有者和现有 Diamond。两份提案的五对实现逐字节一致，第二份与留存参数吻合。仅允许先取消第一份，最终确认并验证旧提案槽后再执行第二份。第二份替换 74 个选择器，新增 `dailySpentByAsset(address,address,uint256)`，无初始化调用。每笔 0 ETH，费率上限 1 Gwei，gas 上限分别为 250,000 和 5,500,000，最坏合计 0.00575 测试 ETH，低于授权的 0.01。

从创世到区块 12344151，浏览器记录三个提案，最早一个已无待办记录。当天未见 Diamond 直接交易、内部调用和事件。切换后按资产使用新日累计，历史总账保持可读。升级前要求旧提现及新命名空间均为空。固定整个合约的存储根，取消后仅允许旧映射中第一份提案的状态从 0 变成 1。该槽键由 `keccak256(abi.encode(firstHash, uint256(0))) + 1` 得到。根据原始存储证明，新叶落在路径前缀 92 的空分支。升级后 getter 切换到新槽，两份均显示空，须再检查旧槽、两条执行日志和 80 个选择器完整归属。

一次性作业只允许基于 `de0f647` 合并至 main 的首次运行，在 2026-12-15 22:00 UTC 失效。仅使用既有部署签名配置，和每日同步互斥。两个独立节点必须确认未决状态、模拟效果、时间锁、固定 nonce 和最终区块。任何不确定情况都停止，依据日志中的哈希和时间查账，禁止重跑。日常同步的权限范围保持原状。
