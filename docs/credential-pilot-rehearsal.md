# 离线签发与委托校验演练

这套工具检验一个具体问题。当名单数据中断、租户不匹配或参与方撤回授权时，持有旧凭证的一方还能通过本地委托检查吗？

执行期间仅使用合成测试数据、隔离 SQLite 和进程内生成的 BBS 与 Ed25519 密钥。命令不读取业务配置、真实证书、个人资料或远端接口。用于链上交易的两段签名均为空字节。所有校验结果都保留 `transactionAuthorized: false`。

## 复现

从仓库根目录运行。使用项目的 Node 22.14+ 和 pnpm 11.6.0。以下安装命令要求本地已有依赖缓存。目录内的测试可以独立运行。

```sh
pnpm --dir scripts/credential-pilot --ignore-workspace install --offline --frozen-lockfile --ignore-scripts
node --test --test-concurrency=2 scripts/credential-pilot/*.test.mjs
```

联合演练从候选版 `@fintechguy71/on-chain-sdk` 的构建产物加载公开接口和 ABI。工作区依赖就绪后，若缺少 `packages/on-chain-sdk/dist/index.mjs`，先在独立构建环境执行 `pnpm --dir packages/on-chain-sdk build`。演练本身不编译、发布或修改候选包。

```sh
node scripts/rehearse-credential-pilot.mjs
node --test scripts/verify-credential-pilot.test.mjs
```

第一条命令只打印固定场景名和布尔值。仅 `current` 允许本地资格检查通过，`replay`、`wrongTenant`、`sourceStopped`、`disconnected`、`withdrawnRecipient` 和 `withdrawnDelegation` 均应为假。任一结果偏离预期时进程返回失败。第二条命令还会验证并发、拒绝跨会话拼接、两名独立持有者、两个都具备资格的租户、时限边界和检查期间撤回。

## 关闭全部连接后复验

默认演练只用内存库。显式启用临时文件模式后，程序在系统临时目录创建本次专属子目录，拒绝传入数据库路径。以下命令在消费、撤资格和撤委托后分别关闭全部连接，再重开同一数据库。

```sh
node scripts/rehearse-credential-pilot.mjs --temporary-file
```

通过时额外输出 `coldReopen: true`。联合测试还让两个独立连接先完成证明校验，再同时尝试消费同一对挑战。只有一个能提交。关闭重开后，相同修订号不能再次签发，旧证明不能重复消费，撤回状态仍在，未消费且仍在时限内的挑战可以继续使用。

落盘字段限于摘要、随机挑战和句柄、修订号、状态及时间。私钥、主体标识、钱包地址、完整凭证和出示证明仅在内存中处理。演练结束时逐一清理本次 SQLite 文件和空目录。强制终止主进程可能留下临时状态。

## 两个进程争用同一笔付款

联合测试包含跨进程复验。也可以在 SDK 构建后单独运行。

```sh
node --test --test-name-pattern "two processes" scripts/verify-credential-pilot.test.mjs
```

1. 准备进程在专属临时目录创建 SQLite 文件，生成两笔不同付款 nonce 的合成出示证明，随后关闭数据库并退出。测试进程通过进程间通信传递签发公钥和出示证明，私钥和完整凭证留在准备进程中。
2. 两个独立进程打开同一个文件，校验同一笔付款的双方证明。两者都请求合成健康回执后，测试进程才同时放行。只有一方能提交。失败方正常退出，成功方在提交后跳过显式关闭数据库，以退出码 86 结束。测试会核对这两个退出码和两份判定，超时或意外退出均判失败。
3. 等双方退出后，新进程重开数据库。原证明、改金额沿用原付款 nonce 和重复认领原资格修订号均应被拒。另一笔未消费的证明应恰好通过一次，最后没有遗留挑战或待消费的配对。所有判定仍为 `transactionAuthorized: false`。

## 签发前怎样停签

1. 受信操作方通过 `grant()` 确定租户、验证方、钱包、产品、持有公钥和授权修订号，状态必须为 `active`，最近核对时间距当前不足 300 秒。`issuer.mjs` 中的 `issueForGrant` 是本演练的签发入口。`credential.mjs` 中的 `issue` 仅提供底层 BBS 签发，直接调用会跳过这些业务检查。
2. `issuance.mjs` 为每次检查生成带随机数且绑定范围的 `challenge_digest`，并把 `chain`、`data_version`、`policy_version`、`expires_at` 和该摘要交给受信的 `read(request, signal)`。合成适配器复现 `POST /api/v1/monitor/issuance-check` 的 HTTP 200 响应。测试保留了一份由 FastAPI 输出的合成回执，逐字段验证 Python 摘要与 UTC 微秒精度。
3. 只有 `issuance-check.v1` 的当前版回执可进入后续检查。最新一轮需发布成功且来源完整。区块哈希、根、策略和数据版本必须与独立预设相同。截止不能超过数据有效期或下一次 UTC 07:17 同步时间。缺字段、错误状态、旧挑战、超出五秒、断连或响应无法识别都会停止本次签发。一小时凭证无法完整落在窗口内时同样停签。
4. 每个受信签发方和产品范围内，SQLite 在调用 BBS 前抢占一次递增修订号。并发重试只有一次能进入签发。抢占后中断需重新批准更高修订。签发前后再次比对授权和密钥，失效时不交付凭证。

回执的 SHA-256 只能校验内容一致性。任何人都能重算该摘要。`matchesTranscript` 供离线复核历史样本使用。真实接入仍需独立认证监控服务、限制读权限、保证时钟可靠，并确保调用方无法提供或替换适配器响应。

## 双方证明怎样消费

- `verify-credential-pilot.mjs` 由受信钱包固定租户、验证方、BBS 公钥、活动数据快照与委托限制。后端的两个版本摘要和合约的两个整数版本分别配置，真实部署还需核验它们的对应关系。
- `delegatedWallet.open` 只接受 SDK `checkPilotCall` 核准的单次 Sepolia 直接调用。用 `buildPilotIntent` 重建 EIP-712 摘要，分别向付款人和收款人发出 60 秒挑战。两份派生证明需来自同一对挑战，并各自通过持有公钥签名和 BBS 校验。
- `check` 在消费前重新取得当前数据回执。SQLite 写事务内重查两端资格、修订号、时限、委托和调用内容，一次性消费两份挑战、配对记录和本地付款 nonce。任一条件失败会回滚。断源恢复后，尚未过期的挑战仍须重新获取全新回执。
- 本地 nonce 按链、资产和付款人隔离，跨租户共享防重放状态。`revoke()` 永久关闭本租户、验证方、资产、付款人与执行方的委托。`Verifier.update` 单独处理资格暂停、撤销和换钥。已撤销的凭证句柄不能再次激活。

## 尚未验证的边界

`--temporary-file` 在单一进程内关闭并重开数据库。跨进程测试覆盖同一主机上提交后的异常退出，未验证事务中途崩溃、跨进程私钥恢复、断电、文件回滚或跨主机一致性。真实服务仍需持久化共享状态、故障恢复、身份与钱包控制权核验、撤回传播和隐私审查。BBS 隐藏本地主体标识，持有公钥与句柄在同一验证域内仍可关联，详见[资格证明说明](../scripts/credential-pilot/README.md)。

这次演练没有连接外部签发机构或区块链，也没有验证真实交易签名。最终执行仍由 PilotAsset 在交易内检查签名、资格修订、授权版本、期限、nonce、余额和限额。离线资格检查通过不能证明交易已授权、执行或结算。
