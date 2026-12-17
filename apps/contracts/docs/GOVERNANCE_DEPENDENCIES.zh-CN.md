# 存量 Diamond 与两份演示资产的只读验收

[治理盘点](GOVERNANCE_INVENTORY.md)中的 `dependencyReview` 解释哪些入口受影响。严格核验保留原有规则，另加两项独立的演示资产运行时代码检查。即使识别出历史版本，旧代码仍会阻断当前版本验收。报告中的 `writeAuthorized` 和 `transactionSubmitted` 恒为 false。

## 已知基线

本次交付在 Sepolia 终局区块 12,357,325 的双节点回读与下表一致。后续检查必须重新固定区块并复查区块哈希、代码及路由。下表的建议不授予变更权限。

| 检查                                | 事实与影响                                                                                                                                                                                                                                                        | 当前建议                                                                 |
| ----------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------ |
| `diamond:selectors`                 | [第 89 项核验](../../../data-sync/scripts/verify-cut-89.js)的 80 条路由与链上完全一致。相比本地 ABI 的 82 条，缺少 `assessTransfer(address,address,uint256,address,uint256)` 和 `quarantineList(uint256)`。两者均为 view，所在 Core 与 Admin 实现代码与本地一致。 | 保持已核验路由。停用依赖缺失入口的功能。需要兼容时单独评审两项增量路由。 |
| `ComplianceEngine:OPERATOR_ROLE`    | FidesCompliance 已持有，CompliantStableCoin 未持有。前者影响经包装合约委托的校验与结算。后者影响演示币的模拟。                                                                                                                                                    | 不给演示币追加宽权限。拒绝把模拟成功用作审批、资产执行或交易授权。       |
| `TestUSD.complianceEngine`          | 引擎为零，批量转账在进入循环前拒绝。普通转账使用本地地址标签和限额。                                                                                                                                                                                              | 保持演示隔离，不启用旧版批量入口。单纯接线不会让普通转账获得全局筛查。   |
| `CompliantStableCoin:local-runtime` | 引擎已指向登记 Diamond，开关打开。资产为历史代码。引擎不可用或拒绝访问时，历史模拟仍可能报告通过，且没有正确区分待复核。                                                                                                                                          | 独立列为代码阻断。持有操作员角色也不能消除此类模拟风险。                 |
| `TestUSD:local-runtime`             | 旧版预先占用请求总额度，批量中被跳过的项仍可能计费。当前源码按实际成交额累计。                                                                                                                                                                                    | 单列代码阻断。不能通过设定引擎地址修复额度语义。                         |

### 复核依据与恢复条件

1. **路由。** 仅在登记的 Sepolia Diamond 上，完整路由表摘要与 #89 的已核验值一致、每个选择器与 `facetAddress` 回读吻合、没有额外异常且两个对应实现和本地一致时，才归为 `cut-89-view-gap`。该摘要采用 #89 的有序 JSON 编码。独立审批的 `routeDigest` 使用 ABI 编码，仍须单独核对。前一个缺失入口用于独立只读预检，禁止以可能产生状态变化的入口代替。后一个供外部历史接口按索引查询，[Diamond 自身的分页读取](../contracts/facets/AdminFacet.sol)直接读取存储，可按实际服务接口另验。若确有集成依赖，先复核两份实现、所有权、待办提案冲突和至少 48 小时延时，在隔离环境证明原 80 条映射、存储和写路径不变。经独立授权后才可考虑仅补两条只读路由。生效后要求 82 条逐条一致、两个查询及异常边界符合预期。异常时停用新增入口，恢复链上路由需另行审批与等待，不可重播旧提案。

2. **角色。** [FidesCompliance](../contracts/FidesCompliance.sol) 的预览与评估会调用 `validateTransfer`，执行路径会调用 `checkTransferWithDeadline`。代为处理其他付款人时两者都依赖操作员角色。演示币的 `simulateTransfer` 调用前者，实际转账另走 [preTransferHook](../contracts/facets/AssetComplianceFacet.sol)。钩子不要求此角色，且不等同于完整的额度及结算路径。相同角色还可管理 Diamond 的隔离记录，不能仅为模拟授予。若包装合约失去授权，暂停相关功能，先核对调用主体、实现、角色管理员和独立批准的名单。任何后续变更都要实测越权拒绝与正常路径，并复核授权事件、有效成员及同区块读数。出现偏差时停用接入并单独审查恢复权限。报告中的 `operator.*.granted` 仅表示该地址在登记 Diamond 的读数，读不到时为 null。角色历史、持有者独立性和实际接线分别验收。

3. **演示资产。** 两者均为直接部署。[TestUSD](../contracts/TestUSD.sol) 的设置函数拒绝零地址，首次接线后不能靠同一函数恢复未设置状态。旧版稳定币的铸造量计入收款方支出，缺少当前源码的独立发行方累计约束。确需启用时，只在新隔离版本上验收。应覆盖引擎异常、复核、铸销、普通及批量转账、实际余额和额度变化、部分失败以及事件一致性。全路径合规要求仍需单独设计和审计。启用或迁移需另行授权。异常时停止新入口并保留旧证据，禁止自动切回存在误报的模拟路径或自动迁移余额。

## 离线复验

从 `apps/contracts` 目录使用当前构建生成的 Hardhat 工件。以下合成测试只使用本地数据，不需要账户、远端服务或历史提交。它验证路由替换、未知读数、非规范返回值、两份资产指纹与阻断状态。

```sh
node node_modules/mocha/bin/mocha.js --no-config --no-package --no-parallel --jobs 2 test/GovernanceDependencies.test.js
```

历史复编为可选的独立校验，要求本地有 Git 提交 `7ff0dd4e940599538269c6f7890a3f8da80dea66` 及对应文件对象，并指定本地已有的官方 soljson 文件。脚本拒绝下载、切换工作树或载入摘要不符的编译器。它先还原当前两份完整运行时，再从 Git 读取两份历史源码到内存，沿用当前构建的依赖与编译设置复编，只输出指纹。缺材料时退出 1，不复用旧的成功结果。

```sh
node scripts/reproduce-governance-assets.js /path/to/soljson-v0.8.26+commit.8a97fa7a.js
```

- 编译器为 Solidity 0.8.26，soljson 文件的 SHA-256 为 `db85e5396f523cc1a53c4c4d742e204f6dcba1a05842623d73be946809e11cd6`。本次亦用 Windows 原生编译器独立复核，SHA-256 为 `537fd8d8d4a0433a971bf456fc06f7b021cdcee27b252f74da49e0d8559aeb67`。
- 复验基线使用 Cancun、viaIR、optimizer runs 1、项目原有 Yul 设置、OpenZeppelin Contracts 5.6.1 和 `metadata.bytecodeHash=none`。两份资产均无 immutable 或外部库链接。下表用完整运行时代码的 Keccak-256，包含末尾 12 字节的编译器标识，省略十六进制前缀。

| 资产和源码                                                                                                                                                                          |  字节 | Keccak-256                                                         |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----: | ------------------------------------------------------------------ |
| [TestUSD 历史版本](https://github.com/FintechGuy71/FidesOrigin/blob/7ff0dd4e940599538269c6f7890a3f8da80dea66/apps/contracts/contracts/TestUSD.sol)                                  | 10664 | `e94b1c1ba8639e9f6a072038206d4f98b5219a045fa257fd8b9f1e85f20c7da9` |
| TestUSD 本次构建                                                                                                                                                                    | 10708 | `d65ea2b1ce57b6cbe40f76477d0dbdc555250f955ae0e21b9873682fc68f1e46` |
| [CompliantStableCoin 历史版本](https://github.com/FintechGuy71/FidesOrigin/blob/7ff0dd4e940599538269c6f7890a3f8da80dea66/apps/contracts/contracts/examples/CompliantStableCoin.sol) | 13378 | `877793638f0506ecbe973db82e689bba2c02798f3daece7494ac69296c5bcb15` |
| CompliantStableCoin 本次构建                                                                                                                                                        | 13603 | `8ab0f72bc5eac8f350bcceec70c8f3c5cfd49ee33230bb4cd417a5f2cd96bbf0` |

相同运行时只证明该源码与构建输入可重现观察到的字节。原始部署使用的唯一提交、构造参数、存储、管理人及后续权限变化仍须独立取证。历史指纹无法识别时保持未知风险，不能推断此前的缺陷已修复。最新终局报告和已批准代码摘要仍是后续决策需要的证据。
