# 签发停机与历史状态复验

## 关键源失效时的签发动作

在仓库根目录按 [后台 CI](../.github/workflows/backend-test.yml) 准备独立的 PostgreSQL 测试库和 Python 测试依赖。测试夹具会清空库内表，只可使用专属临时库。凭证试点要求 Node 22.14.0 或更高版本及 pnpm 11.6.0。后台联测和独立凭证任务均选用符合该下限的 Node 22.x，单独安装试点锁文件中的依赖。推送到主分支时，`scripts/credential-pilot/` 下的变化也会触发后台联测。

```sh
pnpm --dir scripts/credential-pilot --ignore-workspace install --frozen-lockfile --ignore-scripts
cd backend
FO_ISSUER_TEST=1 .venv/bin/python -m pytest -q tests/test_issuer_exchange.py
```

`FO_ISSUER_TEST` 仅在测试中使用。后台工作流显式启用，纯 Python 测试环境默认跳过该文件。测试在 ASGI 进程内调用实际的证据健康和签发前接口，启用测试 API 密钥、请求摘要签名和一次性请求号。隔离的签发进程通过标准输入输出交换本次挑战与回执。它不接收 API 密钥、数据库口令或部署环境。

| 测试条件                               | 预期结果                                                                                                                      |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| 当前自然发布已确认，版本和原文摘要一致 | 200，隔离签发方使用预先登记的公钥签发一份合成凭证。持有者出示证明后首次验签通过，同一证明再次提交被拒。两次检查均不授权转账。 |
| OFAC 不健康或来源原文摘要缺失          | 503，停止签发，不占用签发修订号。                                                                                             |
| 昨日数据仍有效，今天自然刷新失败       | 503，旧的有效期不能替代今天已完成的证据。                                                                                     |
| 回放另一挑战的成功回执                 | HTTP 200 仍不足以签发，挑战不匹配即拒绝。                                                                                     |

上述合成签发方使用固定测试时间、临时密钥和内存库。联测证明两套代码在相同请求与响应上的行为。真实机构如何授信、如何接收告警和何时签发仍由其独立验收。见[隐私凭证演练](credential-pilot-rehearsal.md)。

## SDK 与隔离节点复算同一次转账

按[合约 CI](../.github/workflows/ci.yml)完成依赖安装、合约和链上 SDK 构建。执行以下命令时只连接本地 Hardhat EDR，链编号为 31337。快照输出文件必须尚不存在，保持 CLI 不带参数时的原有输出。

```sh
work=$(mktemp -d)
(cd apps/contracts && node scripts/rehearse-pilot.js --snapshot "$work/authority.json" > "$work/vector.json")
node packages/on-chain-sdk/scripts/verify-pilot.mjs "$work/vector.json"
node packages/on-chain-sdk/scripts/verify-pilot.mjs "$work/vector.json" "$work/authority.json"
FIDES_PILOT_VECTOR="$work/vector.json" FIDES_PILOT_SNAPSHOT="$work/authority.json" \
  node --test scripts/verify-pilot-snapshot.test.mjs
```

第一条校验命令只读取证据，第二条附加由本地节点历史状态生成的授权快照。节点读取器独立持有部署对象，按交易区块核对唯一交易、原始调用、完整回执与日志、父区块和执行区块的余额、额度、nonce、规则版本、签发者、资格修订号、暂停状态和见证资格。最后再读两个区块哈希。若区块内不止一笔交易，不能用整个父区块代替调用前状态，读取器会拒绝该场景。

最后一条命令验证已构建的 CLI。原始快照应返回 `evidence_consistent` 和退出码 0。测试在临时副本中只把 `issuerEpoch` 加一，要求返回 `snapshot_conflict` 和退出码 1。两种结果都必须满足 `transactionAuthorized: false` 和 `finality: unverified`。执行后撤销合成发行方不改变历史区块的结果。

快照仅提供该区块的授权状态。余额和完整回执由生成快照时的节点读取器核对。单独复用文件不能证明快照真实性、主网状态、外部名单真实性、交易或状态包含证明、索引实体正确性和公网终局。受信 SDK 包签名由既有发布流程单独处理。
