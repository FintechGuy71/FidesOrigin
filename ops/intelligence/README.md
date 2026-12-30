# FidesOrigin 公开链下情报

## 生产服务

官网四种语言的地址检查页均可进入[链上情报台](https://fidesorigin.com/intelligence)。页面在下载后核对 SHA-256，搜索、加入观察、变更比较和已读均在浏览器内执行。列表按站点和浏览器隔离。超过三小时的快照提示过期。独立的 [GET 接口](https://api.fidesorigin.com/v1/public/intelligence) 返回版本清单，指定 chain 和 address 可作只读查询，详见 [OpenAPI](../../apps/api/openapi.yaml)。直接查询会把这两个参数发送至网关。情报接口只提供证据。筛查网关使用已核实的发行方限制计算复核分数，保留后端原始评分。查询不授予交易权限。

[生产工作流](../../.github/workflows/intelligence.yml) 在公开主仓库的标准 Linux 运行器中构建，使用单次任务令牌。每小时 UTC 第 11 和 41 分钟尝试增量发布。默认按 24 小时核查五个外部来源，失败一小时后重试。变更采集逻辑合入主线时会全量复核，也可通过 workflow_dispatch 的 refresh 输入触发。每轮从[专用数据预发布](https://github.com/FintechGuy71/FidesOrigin/releases/tag/intelligence-data-v1)恢复公开字段和回执，重建临时库，验证状态及回执后发布新版本。关闭本机任务不会影响它。参见[费用和调度限制](HOSTING.md)。

[备用唤醒器](../daily-wake/README.md)每小时第 6、21、36、51 分钟检查公开清单。版本超过 40 分钟或检查失败时发送独立的 `intelligence-wake` 事件。工作流只按事件类型触发，忽略外部载荷。两路自动任务共用生产并发锁，恢复检查点后按上一版生成时间判断。间隔不足 20 分钟时记录跳过，避免重复构建和发布。实际执行的自动任务在发布前回读官网和 API 上一版，日检还验证下载摘要及 Aave 示例。手工运行和主分支变更发布不受 20 分钟限制。

生产只接受压缩后不超过 3,950,000 字节、解压后不超过 32 MiB 的快照。新包和续采文件按摘要命名，先校验 GitHub 返回的字节数和摘要，再备份旧清单为 standby.json，最后替换并读回 current.json。每种文件至少保留最近六代或全部已生成版本中较少的一方。避免使用仓库的 latest 软件发布入口。来源失败保留已验证旧记录，清单标记不可用。主网追块、回执或合约回查未通过时保留上一版。分批回执尚有积压时按未核实线索展示，保存已验证进度供下一轮续采。积压、其他来源降级或历史回填失败在运行记录中标红。

## 发行方限制标签

[USDT](https://tether.to/en/supported-protocols/) 与 [USDC](https://developers.circle.com/stablecoins/usdc-contract-addresses) 只按以太坊主网发行合约、资产和地址认定。每项取最后一次限制或解除决定，独立记录销毁。连续覆盖区间以前的历史决定须有精确匹配的有效线索与发行合约回执。首次升级重读全部状态，后续对新事件、覆盖断点和定期到期的条目进行双节点逐项复核。缺失、冲突、过期或解除均不能形成有效命中。其他链、名单线索及合约用途说明保留各自的证据类型。

每轮按同一组证据生成唯一地址数、按资产标签数及证明根。一个地址涉及两种资产会计两条标签。网关回查时重算成员集合和证明，官网在浏览器复核证明。`ISSUER_RESTRICTED` 与 `REVIEW` 提示人工复核发行方限制，不推断政府制裁、犯罪或资产归属。可在[核验中心](https://fidesorigin.com/cn/verification#intelligence-method)、[地址检查](https://fidesorigin.com/cn/address-check#issuer-restrictions)和情报台查看。观察清单在本地检测转正或撤下。

### 筛查和评分

以太坊主网（`chain=ethereum` 或 `chainId=1`）的网关单查、批查及公共查询自动检查两种资产。指定主网 USDC 或 USDT 合约时只检查该资产。`native`、其他合约及其他链不自动套用主网标签。批查共用一个快照，跳过评估失败的行。按返回的 `issuer_screening.status` 解释结果。

- `match` 使主网返回分数取原始分与 75 的较大值。两种资产同时命中也只应用一次。决定至少为 `review`，已有 `block` 保留。`screening.issuer` 记录原始分数、决定、摘要、命中资产、证明根和有效期。网关重新计算决定摘要，复核分数不写回后端。
- `no_match` 保留原始决定。解除经核实并随新根生效后，该资产不再提高分数。其他资产或来源的风险仍可生效。
- `unavailable` 表示证据缺失、待确认、过期、校验失败或读取超时。网关保留基础分数，把主网的 `allow` 降为 `review`，保留已有阻断。字段缺失也不能解读为未命中。

官网在 `/v1/public/risk-check` 显式指定 Sepolia 并传一次 `include_issuer=true`，不传 `asset`，操作省略或为 `screen`。`/v1/public/risk-observation` 同样支持该参数，且必须传 `read_only=true`。两条路由都单独附上主网评估，Sepolia 分数、名单与决定保持原值。官网核验证明后展示综合分和原始分，主网证据不可用时提示复核。所有发行方评估的 `transaction_authorized` 均为 `false`。

### 首页去重统计

发布任务为已确认和待换根的版本分别生成按摘要命名的 `membership-*.json.gz`。后端核对摘要、成员根和数量，再按小写 EVM 地址与当前筛查名单求并集。网关核对发行方版本、根、区块和有效期后，在 `GET /v1/public/stats` 附加可选的 `risk_union`（`evm-address-union-v1`）。

首页显示 `total = screening + issuer_addresses - overlap`。`screening` 等于原字段 `risk_addresses_total`，包含待复核地址。`issuer_addresses` 已跨资产去重，`issuer_labels` 单列标签数，`overlap` 只扣除两组共有的地址。有效期取名单、发行方快照和锚点中最早的截止时间。同根刷新复用已核验的成员交集，期限取较早值。异根时网关重新读取清单，必要时请求后端按目标根重新计算整份统计。无法验证并集或证据到期时，首页去重总量暂显短横线，基础名单数仍见核验页。Sepolia 链上档案数独立更新。

### 链上确认与发布回读

未核实线索（包括尚未终局的区块）会阻止新候选进入审批和公开过渡。已有锚点时仅推进采集检查点，沿用有效证据。手动运行、重跑、前版回读失败或采集步骤未全部通过时，不发起新的换根过渡。检查点以兼容旧八表格式的 gzip 注释保存重试顺序，旧版读取时忽略该顺序。Trust 同一来源按完整 UTC 生成时间检查倒退及同一时间内容冲突。

签名前区分正常样本与恢复。旧锚过期、尚无已确认样本或两版没有共同样本时，独立核实公开清单、候选证据、逐项成员及服务响应，记录恢复原因。缺少应有的样本或验算失败时停签。已存在有效承诺且无需提交时只做线上回读。

交易收录后只向结算任务交接原哈希、区块高度和区块哈希。两个独立节点须确认同一终局状态，核对规范区块的交易位置、成功回执及唯一的 `Published` 事件。结算摘要保存提案及核验结果。对账不一致时停止当轮激活，按原哈希只读核验，禁止补发。后续采集会独立查询两个节点的终局状态，不能据此替代前一轮的逐笔验收。

公开主仓库的首次主线变更、定时任务和自动唤醒在审核通过后可请求独立签名任务。手动运行和重跑没有签名路径。写入只允许在 [Sepolia 测试网](https://ethereum.org/en/developers/docs/networks/) 部署固定的 [IssuerRestrictionRoot](../../apps/contracts/contracts/IssuerRestrictionRoot.sol) 或更新同一个地址。签名端与现有同步共用并发组和写锁，核对两个节点、交易模拟、余额与 nonce。转账金额固定为零。部署最多消耗 0.00022 测试 ETH，更新最多消耗 0.00002 测试 ETH，保留至少 1 测试 ETH。用 `python compile_registry.py <solc-0.8.26>` 重现编译产物。发布端只在成员根变化或有效期剩余不超过 12 小时且源块推进时申请写入，拒绝空集和异常大幅变化。

链上快照有效期 35 小时。换根时，`current.json` 顶层保留已确认的版本，候选清单放在 `staged`。网关为两版中完全相同的限制提供两套成员证明。发生变化的地址暂缓发行方判定，原有拦截仍然有效。核验须同时检查清单摘要、主网终局块时间（3 小时）、逐项状态时效（27 小时）、锚点有效期和当前根。旧证明在旧根被替换或到期前仍可能通过合约验证。合约单独验证只说明某项属于该次发布。查询未命中不代表安全。

自动发布前，工作流回读上一轮的两个域名、版本和标签统计，并核对公开样本的成员证明。主线推送、定时或自动唤醒首次运行发布了成员文件和样本后，独立的 `issuer-readback` 任务构建[链上 SDK](../../packages/on-chain-sdk/README.md)，运行[只读校验脚本](../../packages/on-chain-sdk/scripts/verify-issuer.mjs)。脚本只使用公开样本，在两个 Sepolia 节点核对 SDK 结果与合约 `verify`，通过只读观察路由确认主网命中、分数和决定，再校验官网统计接口的根、标签数、去重公式与期限。可在仓库根目录依次执行 `pnpm --dir packages/on-chain-sdk build` 和 `node packages/on-chain-sdk/scripts/verify-issuer.mjs --application` 复核。

云端回读失败会间隔一分钟重试，最多执行五次。最终失败标记任务异常，不触发签名、写入评分或自动回滚。回退时可暂停签名任务或整个 Public intelligence，网关和官网会按时效停止提供有效标签。旧链上记录不可撤销，纠正时须使用更新的源块和复核后的完整集合。回退证据应核验备用清单中各文件的摘要，使用 `distribution.switch` 恢复时移除旧标签锚点及 `membership`，待新一轮终局复核。应用可单独回滚官网和网关至上一生产部署，随后通过 PR 恢复代码。

签名前等待缓存轮换并回读公开样本，换根时同时验证候选证明。同根续签沿用已确认的锚点及原期限。写入后，独立的 `issuer-settlement` 任务等待两节点终局一致，重新核对提案、当前清单与证据，在同一轮切换锚点并触发 SDK 回读。确认超时或状态冲突时禁止强制切换，后续采集轮次重新核验。签名阈值和合约权限保持不变。

### 每轮发布观测

每次换根或同根发布都会重新计算承诺期限。数据持续变化时优先换根，保留原有的 35 小时有效期及 12 小时续签门槛。若根不变且源块继续前进，生成提案 23 小时后才进入同根续签窗口。无需为了采样而延迟发布、缩短期限或额外签名。

在 Public intelligence 工作流的 issuer-readback 摘要查看当前根最早可续签的 UTC 时间。发生交易时，复用两节点已查验的区块头和本轮清单切换记录，按秒报告出块到切换、终局确认到切换、出块到应用回读的间隔。最后一项优先使用严格样本的观测时间，普通样本计至回读后的报告步骤，含排队、重试及任务开销，不代表停机时长。换根与同根按切换前后的公开清单分类，链上是否为首次自然续签由独立验收核定。区块时间不一致或读数缺失时对应耗时留空。若同一轮清单摘要、根、源块或有效期不匹配，则拒绝拼接记录。诊断只使用现有读数，不参与签名、激活或首次验收判定，失败不会阻塞发布。

### 首次自然同根续签验收

沿用 Public intelligence 的生产唤醒和签名条件。仅当旧锚点仍有效、成员根保持不变、源块前进且进入 12 小时窗口时，`issuer-before` 才在签名前验证公开样本。先核对有效的完整成员文件摘要、样本事件、筛查决定摘要、基础分与合并评分、首页去重统计及两个节点的 SDK 和合约结果。读取失败最多尝试三次。进入窗口前两小时内尽量从正常回读保留一份备用观测。签名仍遵循原有门槛，独立采样失败不会否决正常签名。仅在同一旧承诺、成员一致且观测距提案不超过三小时时可采用备用样本，报告标明来源。两份都缺失则无法补造交易前观察，工作流标记异常。换根和过期后的重新激活不会计入验收。

在同一发布任务中，`issuer-settlement` 记录两个节点确认的时间以及实际切换、读回清单成功的时间。应用回读最多尝试五次。`issuer-audit` 从两个节点独立核对发布事件、调用参数、交易回执、时间、前后区块状态和终局，再比较同一地址和资产。名单版本变动单独标记，成员、交集、基础分或决定冲突均不得通过。读链失败限次退避重试，不重发交易，不改写评分。若回读或核验中断，后续采集在同一源块承诺仍生效时自动补验。首次有效的签后观测会在读链前独立保存。即使后续已经换根，仍可按该观测与原始高度重试链核验。已被其他承诺替换的样本不能冒充原始读数。

独立的 `renewal-<源块>-before.json`、`renewal-<源块>-activation.json` 和 `renewal-<源块>-after.json` 存在原有数据发布中。通过后在 [intelligence-data-v1](https://github.com/FintechGuy71/FidesOrigin/releases/tag/intelligence-data-v1) 保留 `issuer-renewal-first.json`，自动任务不覆盖首份报告。报告使用 UTC Unix 秒，`minedToActivation` 为出块至清单切换，`confirmedToActivation` 为观测到终局至切换，`minedToReadback` 为出块至成功验证应用。补验会标明实际回读时间，缺失的时间记为 null。回读时间不等同于用户不可用时长。

工作流手动运行时输入 `renewal_check=true` 只运行隔离演练，分别读取历史交易和当前应用，无签名、无发布，不生成首次验收记录。自动验收不依赖手动演练。

## 本机独立工具

本工具在独立数据目录运行。首次可用现有的 Python 3.12 环境与本目录 requirements.txt 中的依赖。未配置数据库连接、令牌、签名账户、付费服务或外部消息渠道。不会把结果写入线上评分、注册表、Merkle 根、SDK 筛查决策或租户复核记录。数据目录不放进 Git。

### 使用

打开数据目录的 `index.html`，按链、地址、交易、项目、主体 ID 或资产检索。地址详情包含证据、版本、变更及状态快照。观察清单保存在当前浏览器的本地存储中。可在指定链上添加尚无记录的地址。重新打开或刷新同一路径查看新变化并确认已读。移动文件、无痕窗口、禁用本地存储或清除浏览数据可能丢失清单。离线页面不联网，不主动给用户发送通知。

在本机工作树的 ops/intelligence 目录，以下 PowerShell 命令可复核已安装实例。

```powershell
$base = (Resolve-Path ..\..\..).Path
$python = Join-Path $base '.venv-tools\Scripts\python.exe'
$data = Join-Path $base 'intelligence-data'
& $python -B audit.py $data
& $python -B run.py query --chain eip155:1 --address 0x87870bca3f3fd6335c3f4ce8392d69350b4fa4e2 --data $data
& .\schedule.ps1 -Action Status
```

首次全量及再次主动核验用 `run.py sync --refresh --data <目录>`。普通 `sync` 按来源检查时间处理。发布结果有缺口时退出 2，查看 `latest.json` 中的 steps 和 sources。进程崩溃或锁冲突等非预期错误退出 1。仅重新生成离线页使用 `export`。活动数据与历史时间线在 `intelligence.sqlite3`，回执缓存在 `receipts.sqlite3`，审计摘要在 `audit.json`，按轮次的脱敏结果在 `runs.jsonl`。多个进程使用文件锁互斥。写入按来源或已验证区块段独立提交，单个文件采用同目录临时文件替换。重跑可重建派生视图。

Windows 任务名为 `FidesOrigin-Intelligence-Local`。登录时和每 30 分钟尝试同步。仅以当前用户普通权限运行，单次限时 22 分钟。需要本机开机、用户已登录、网络可用，保留工作树、Python 环境及数据目录。不会唤醒计算机。要迁移时，将脚本和数据复制到新位置，执行 `schedule.ps1 -Action Remove` 停用原任务，再在新位置执行 `schedule.ps1 -Action Install -Python $python -Data $data`。移除任务会保留数据。

## 采集与判断边界

- 官方与参考来源默认每天检查。相同版本避免重复事实，支持新增、撤销和重新出现。异常保留上次证据并标明失败。同一版本变更、来源时间倒退、计数下降一半或更多时拒绝切换，需独立核实上游。每日检查时间、原始发布日期和实际事件时间分别展示。
- [OFAC](https://ofac.treasury.gov/sanctions-list-service) 以官方 XML 摘要核对唯一 ZIP 条目。按主体和原字段记录 BTC、TRON、明确网络的 EVM 及链未定的 EVM 标识。地址校验和只说明编码有效。USDT 字段无法仅凭 0x 格式确定网络。[英国名单](https://www.gov.uk/government/publications/the-uk-sanctions-list) 的备注引用一律待复核。无法解析的字段按来源单列，不自动推断所有权。
- [Aave 地址簿](https://github.com/aave-dao/aave-address-book) 引用按清单和模块核验，保留 MIT 通知。[ERC-7730](https://github.com/ethereum/clear-signing-erc7730-registry) 两个索引固定同一提交，对照 Git 树和 CC0 许可。身份、项目和调用描述均不能替代审计，也不构成安全白名单。
- [TrustSniffer](https://trustsniffer.com/usdt-freeze-tracker) 提供 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) 历史线索，已筛选、去重并整理字段。先核验发布清单、数量、时间和地址，异常计数见来源元数据。非以太坊线索不标为主网回执已核实。以太坊主网交易按发行合约、事件 ABI、区块、时间、地址、动作和哈希比对。按交易补充历史只能说明单笔证据，连续扫描另计。查询不会上传观察清单或本地地址。
- 主网 [USDT](https://tether.to/en/supported-protocols/) 和 [USDC](https://developers.circle.com/stablecoins/usdc-contract-addresses) 以两个公开 RPC 的终局读数为锚点，增量读取发行合约事件并比对回执。暂停后优先从最近 8,500 块追上，再优先补齐停机缺口和更早区间。每轮最多额外扫 12 段，每段最多 2,000 块。历史节点裁剪时缩小区间。失败只保留已验证的进度。部署前的保守下界为 4,600,000，只有连续覆盖到此界才标完整。公共节点没有可用性保证。
- 仅针对来自公开主网发行方日志的地址与对应资产，使用 [Multicall3](https://github.com/mds1/multicall3) 在固定区块只读查询，每批最多 96 项，两个节点执行相同调用并核对整批结果和锚点。新事件、覆盖断点和约一天的区块间隔会触发回读。状态只适用于标示的区块与资产。销毁单列，未见事件、过期或无证据不代表安全。限制与政府制裁分开，不据此认定犯罪或授权交易。

## 验证

```powershell
& $python -B -m unittest discover -s .
node --test --test-concurrency=1 test_viewer.cjs
node verify_watch.cjs $data
```

两项浏览器检查使用项目 apps/web 的 Playwright 和本地 Chromium。若依赖安装在另一份工作树，可在该命令的进程内指定 NODE_PATH 指向其 apps/web/node_modules。真实回放固定使用两笔历史 USDC 限制和解除回执，不会改变运行库。独立审计重算条目指纹、版本集合、HTML 摘要及缓存回执。审计证明本地材料一致性，不能据此保证上游无遗漏、持续实时或符合任何具体监管要求。

The read-only `renewal_check` rehearsal pins Sepolia block 12428335 and its
historical transaction. If PublicNode cannot serve archive data, it must
still confirm finality and the pinned block hash, time and transaction at
index 112. Tenderly must complete the entire archive check. The summary
reports the actual archive count. A disagreement fails the check. This
path never writes acceptance and live renewals always require two full readers.
