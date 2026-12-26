# FidesOrigin 公开链下情报

## 生产服务

官网四种语言的地址检查页均可进入[链上情报台](https://fidesorigin.com/intelligence)。页面在下载后核对 SHA-256，搜索、加入观察、变更比较和已读均在浏览器内执行。列表按站点和浏览器隔离。超过三小时的快照提示过期。独立的 [GET 接口](https://api.fidesorigin.com/v1/public/intelligence) 返回版本清单，指定 chain 和 address 可作只读查询，详见 [OpenAPI](../../apps/api/openapi.yaml)。直接查询会把这两个参数发送至网关。证据和状态不提供交易授权，不写入现有风险评分。

[生产工作流](../../.github/workflows/intelligence.yml) 在公开主仓库的标准 Linux 运行器中构建，使用单次任务令牌。每小时 UTC 第 11 和 41 分钟尝试增量发布。默认按 24 小时核查五个外部来源，失败一小时后重试。变更采集逻辑合入主线时会全量复核，也可通过 workflow_dispatch 的 refresh 输入触发。每轮从[专用数据预发布](https://github.com/FintechGuy71/FidesOrigin/releases/tag/intelligence-data-v1)恢复公开字段和回执，重建临时库，验证状态及回执后发布新版本。关闭本机任务不会影响它。参见[费用和调度限制](HOSTING.md)。

[备用唤醒器](../daily-wake/README.md)每小时第 6、21、36、51 分钟检查公开清单。版本超过 40 分钟或检查失败时发送独立的 `intelligence-wake` 事件。工作流只按事件类型触发，忽略外部载荷。两路自动任务共用生产并发锁，恢复检查点后按上一版生成时间判断。间隔不足 20 分钟时记录跳过，避免重复构建和发布。实际执行的自动任务在发布前回读官网和 API 上一版，日检还验证下载摘要及 Aave 示例。手工运行和主分支变更发布不受 20 分钟限制。

生产只接受压缩后不超过 3,950,000 字节、解压后不超过 32 MiB 的快照。新包和续采文件按摘要命名，先校验 GitHub 返回的字节数和摘要，再备份旧清单为 standby.json，最后替换并读回 current.json。每种文件至少保留最近六代或全部已生成版本中较少的一方。避免使用仓库的 latest 软件发布入口。来源失败保留已验证旧记录，清单标记不可用。主网追块、回执或合约回查未通过时保留上一版。分批回执尚有积压时按未核实线索展示，保存已验证进度供下一轮续采。积压、其他来源降级或历史回填失败在运行记录中标红。

回退时可在 Actions 暂停 Public intelligence，保留线上最近的核验结果。数据回退先核验 standby.json 对应的两个摘要和实际文件，保留备用清单，使用 distribution.switch 在独立数据预发布中恢复旧清单。应用可单独回滚官网和网关至上一生产部署，随后通过 PR 恢复代码。没有数据库迁移、签名操作或付费资源需要撤销。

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
- 仅针对来自公开主网发行方日志的地址与对应资产，使用 [Multicall3](https://github.com/mds1/multicall3) 在固定区块只读查询，每批最多 96 项，由另一个节点直接抽查首项并核对锚点。新事件、覆盖断点和约一天的区块间隔会触发回读。状态只适用于标示的区块与资产。销毁单列，未见事件、过期或无证据不代表安全。限制与政府制裁分开，不据此认定犯罪或授权交易。

## 验证

```powershell
& $python -B -m unittest discover -s .
node --test --test-concurrency=1 test_viewer.cjs
node verify_watch.cjs $data
```

两项浏览器检查使用项目 apps/web 的 Playwright 和本地 Chromium。若依赖安装在另一份工作树，可在该命令的进程内指定 NODE_PATH 指向其 apps/web/node_modules。真实回放固定使用两笔历史 USDC 限制和解除回执，不会改变运行库。独立审计重算条目指纹、版本集合、HTML 摘要及缓存回执。审计证明本地材料一致性，不能据此保证上游无遗漏、持续实时或符合任何具体监管要求。
