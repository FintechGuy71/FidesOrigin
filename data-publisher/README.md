# FidesOrigin Data Publisher

完全自建的链上数据推送服务，**零依赖 Chainlink Functions**，形成完全闭环的数据 → 处理 → 上链能力。

## 架构

```
┌─────────────────────────────────────────────────────────────────────────────┐
│                        FidesOrigin Data Publisher                            │
│                                                                              │
│   ┌─────────────┐   ┌─────────────┐   ┌─────────────┐   ┌─────────────────┐ │
│   │  Data       │   │  Data       │   │  Blockchain │   │   Monitor       │ │
│   │  Collector  │──▶│  Processor  │──▶│  Publisher  │──▶│   & Alerts      │ │
│   └─────────────┘   └─────────────┘   └─────────────┘   └─────────────────┘ │
│         │                  │                 │                                │
│   OFAC SDN List      Deduplicate        Sign & Send                    /metrics
│   Chainalysis API    Score Merge        RiskRegistry                   /health
│   OpenSanctions      Tier Assignment    (on-chain)                          │
│   Etherscan Labels   Tag Normalization                                      │
│                                                                              │
└─────────────────────────────────────────────────────────────────────────────┘
```

## 核心能力

| 能力         | 实现方式                                                  |
| ------------ | --------------------------------------------------------- |
| **数据拉取** | 多源并行：OFAC、Chainalysis、OpenSanctions、Etherscan     |
| **数据处理** | 去重、加权评分、多源合并、标签标准化                      |
| **链上推送** | Ethers.js 直连，调用 `RiskRegistry.updateRiskProfile()`   |
| **密钥管理** | AWS KMS、HashiCorp Vault、明文私钥（仅 development/test） |
| **定时调度** | Cron 表达式，支持全量同步 + 增量同步                      |
| **监控告警** | Prometheus 指标、健康检查、Webhook 告警                   |
| **故障恢复** | 指数退避重试、gas 限制、熔断保护                          |

## 快速开始

### 1. 配置环境变量

```bash
cp .env.example .env
# 编辑 .env，填入 RPC_URL、私钥、合约地址等
```

### 2. 安装依赖

```bash
npm install
```

### 3. 编译

```bash
npm run build
```

### 4. 运行

```bash
npm start
```

或开发模式：

```bash
npm run dev
```

### 5. Docker 部署

```bash
# 构建镜像
docker build -t fidesorigin/data-publisher .

# 运行（生产镜像的 NODE_ENV=production，必须使用 KMS/Vault）
docker run -d --env-file .env -p 127.0.0.1:9090:9090 fidesorigin/data-publisher

# 或 Docker Compose（先创建 docker secrets，见 docker-compose.yml 顶部注释）
docker compose up -d

# 带监控
docker compose --profile monitoring up -d
```

## 密钥与配置安全默认值

| 规则           | 说明                                                                                                                                                 |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| 明文私钥       | 仅允许 `NODE_ENV=development                                                                                                                         | test`**且**`ALLOW_LOCAL_SIGNER=true`。未设置 NODE_ENV 一律按生产处理，生产环境下发现明文私钥会直接拒绝启动。 |
| KMS 失败关闭   | 指定了 `KMS_PROVIDER` 却缺少 `KMS_KEY_ID` / `VAULT_ADDR` 时直接报错，不会静默降级到明文私钥。                                                        |
| Docker secrets | 支持 `PUBLISHER_PRIVATE_KEY_FILE` / `ORACLE_PRIVATE_KEY_FILE` / `FATF_ORACLE_PRIVATE_KEY_FILE`；文件引用优先于环境变量，文件不可读或为空即拒绝启动。 |
| DRY_RUN        | `start.sh` 默认 `export DRY_RUN=true`，横幅与服务实际行为一致；真实写链必须显式 `DRY_RUN=false`。                                                    |
| 干运行基准     | `scripts/benchmark.ts` 默认只查询不写链，写链需要显式 `--live`。                                                                                     |
| 监控端口       | 默认只监听 127.0.0.1；容器内通过 `MONITOR_HOST=0.0.0.0` 放开，并建议同时设置 `MONITOR_AUTH_TOKEN`。                                                  |

本地开发使用明文私钥时：

```bash
export NODE_ENV=development
export ALLOW_LOCAL_SIGNER=true
export PUBLISHER_PRIVATE_KEY=0x...
```

## 权限配置

推送服务需要 `ORACLE_ROLE` 才能调用 `RiskRegistry.updateRiskProfile()`。

**部署后执行（仅一次）：**

```solidity
// 在 RiskRegistry 合约上执行
grantRole(ORACLE_ROLE, <PUBLISHER_ADDRESS>);
```

## 数据来源配置

| 源               | 默认 | 说明               |
| ---------------- | ---- | ------------------ |
| OFAC SDN         | ✅   | 美国财政部制裁名单 |
| Chainalysis      | ❌   | 需 API Key         |
| OpenSanctions    | ✅   | 全球制裁数据库     |
| Etherscan Labels | ❌   | 需 API Key         |

## 监控端点

| 端点           | 说明            |
| -------------- | --------------- |
| `GET /health`  | 健康检查        |
| `GET /metrics` | Prometheus 指标 |
| `GET /status`  | 服务状态        |

## 环境变量参考

代码实际读取的全部环境变量（`src/config.ts`、`src/index.ts`、`src/logger.ts`、`src/plaintext-signer-guard.ts`、`src/collectors-extended.ts`、`src/batch-collector.ts`、`scripts/benchmark.ts`）。完整默认值与逐条注释见 `.env.example`。

> 空字符串等同未设置：`rawEnv()` 会 trim 后判空，此时使用内置默认值；无默认值的必填项会在启动 preflight 中一次性列出全部缺失项，而不是逐个 CrashLoopBackOff。

### 运行环境与日志

| 变量                 | 说明                                                                |
| -------------------- | ------------------------------------------------------------------- |
| `NODE_ENV`           | `development` / `test` / `production`。**未设置按 production 处理** |
| `ALLOW_LOCAL_SIGNER` | 明文私钥的第二个显式开关，必须 `=true`                              |
| `LOG_LEVEL`          | winston 级别，默认 `info`                                           |
| `LOG_INCLUDE_STACKS` | `=true` 保留真实堆栈；默认所有堆栈替换为 `[STACK REDACTED]`         |

### 链与合约

| 变量                         | 说明                                      |
| ---------------------------- | ----------------------------------------- |
| `RPC_URL`                    | 主 RPC 端点                               |
| `RPC_URLS`                   | 逗号分隔的备用 RPC 列表                   |
| `CHAIN_ID`                   | 必须为正整数，默认 `11155111`             |
| `RISK_REGISTRY_ADDRESS`      | **必填**，必须是合法 EVM 地址             |
| `FATF_RISK_REGISTRY_ADDRESS` | **必填**，FATF oracle 使用的 RiskRegistry |
| `RISK_ORACLE_ADDRESS`        | 可选，延迟计数监控用的 RiskOracle         |

### 密钥管理

| 变量                                                       | 说明                                                               |
| ---------------------------------------------------------- | ------------------------------------------------------------------ |
| `PUBLISHER_PRIVATE_KEY` / `PUBLISHER_PRIVATE_KEY_FILE`     | 推送账户私钥。`_FILE` 优先，文件不可读或为空即硬错，不回落内联明文 |
| `ORACLE_PRIVATE_KEY` / `ORACLE_PRIVATE_KEY_FILE`           | oracle 账户私钥，规则同上                                          |
| `FATF_ORACLE_PRIVATE_KEY` / `FATF_ORACLE_PRIVATE_KEY_FILE` | FATF oracle 私钥，规则同上                                         |
| `KMS_PROVIDER`                                             | `aws` / `vault`。`azure` 在启动 preflight 阶段即被拒绝（未实现）   |
| `KMS_KEY_ID`                                               | `KMS_PROVIDER=aws` 时必填，缺失即硬错                              |
| `AWS_KMS_KEY_ID`                                           | `KMS_KEY_ID` 的 data-sync 命名别名                                 |
| `AWS_REGION`                                               | AWS 区域                                                           |
| `AZURE_KEY_VAULT_NAME`                                     | 仅用于识别 azure 意图；该 provider 未实现                          |
| `VAULT_ADDR`                                               | `KMS_PROVIDER=vault` 时必填                                        |
| `VAULT_SECRET_PATH` / `VAULT_KEY_PATH`                     | Vault 密钥路径，`VAULT_KEY_PATH` 为别名                            |
| `VAULT_KEY_NAME`                                           | Vault 内的密钥名，默认 `privateKey`                                |
| `VAULT_TOKEN`                                              | Vault 令牌                                                         |
| `ALLOW_LEGACY_PRIVATE_KEY_ALIASES`                         | `=true` 才读取 `PRIVATE_KEY` / `SYNC_PRIVATE_KEY`，默认关闭        |
| `PRIVATE_KEY` / `SYNC_PRIVATE_KEY`                         | 通用别名，默认不读取；即使开启也只接受 `0x` + 64 位十六进制        |

### Gas 与批处理

| 变量                                           | 说明                                                                                                                                |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `GAS_LIMIT`                                    | 必须 ≥ 21000，默认 `300000`                                                                                                         |
| `FATF_GAS_LIMIT`                               | 必须是 ≥ 21000 的整数，未配置时取 `300000` 和 `GAS_LIMIT` 的较小值。常规模式还受全局 `GAS_LIMIT` 约束，专用模式允许显式设置独立上限 |
| `MAX_FEE_PER_GAS` / `MAX_PRIORITY_FEE_PER_GAS` | 设置时必须为正数                                                                                                                    |
| `BATCH_SIZE`                                   | 1–1000，默认 `50`                                                                                                                   |
| `TX_INTERVAL_MS`                               | 必须 ≥ 0，默认 `2000`                                                                                                               |
| `DRY_RUN`                                      | `=true` 时不广播任何交易；`start.sh` 默认导出 `true`                                                                                |

### 数据源

`OFAC`、`CHAINALYSIS`、`OPENSANCTIONS`、`ETHERSCAN`、`ELLIPTIC`、`TRM_LABS` 六个数据源支持 `<SRC>_ENABLED` / `_ENDPOINT` / `_API_KEY` / `_WEIGHT` / `_TIMEOUT` / `_RETRY` / `_CRON`。`CSV` 是例外：只有 `CSV_ENABLED` / `CSV_PATH` / `CSV_WEIGHT` / `CSV_CRON`，`timeout` 与 `retryCount` 在 `config.ts:236-237` 硬编码为 60000 与 1，**不存在** `CSV_ENDPOINT` / `CSV_API_KEY` / `CSV_TIMEOUT` / `CSV_RETRY`。

| 变量                          | 说明                                                                                                                                                                |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `<SRC>_WEIGHT`                | **当前无消费方**：读入 `DataSourceConfig.weight` 后无人读取，`DataProcessor` 按 `RiskRecord.confidence` 加权（各 collector 硬编码）。按整数解析，`0.5` 会截断为 `0` |
| `CSV_PATH`                    | 导入文件名                                                                                                                                                          |
| `CSV_IMPORT_DIR` / `DATA_DIR` | 导入目录 / 状态目录；导入文件路径必须落在目录内                                                                                                                     |
| `OFAC_FETCH_TIMEOUT`          | FATF 流程拉取 OFAC 的超时，默认 `120000`                                                                                                                            |

### 调度

| 变量                                       | 说明                   |
| ------------------------------------------ | ---------------------- |
| `PUBLISHER_SCHEDULER_ENABLED`              | 默认 `true`            |
| `FULL_SYNC_CRON` / `INCREMENTAL_SYNC_CRON` | 全量 / 增量 cron       |
| `BATCH_SYNC_ENABLED`                       | 默认 `true`            |
| `BATCH_SYNC_CRON`                          | 默认 `30 3 * * *`      |
| `BATCH_SYNC_INCREMENTAL`                   | `=true` 走增量         |
| `BATCH_SYNC_DAYS`                          | 增量窗口天数，默认 `7` |
| `BATCH_SYNC_DRY_RUN`                       | `=true` 走干运行       |

#### 批处理来源

`src/batch-collector.ts` 的定时、手动、增量和失败重试路径只同步 OFAC SDN。
Scam Sniffer 已[说明公开地址文件在 2024 年 2 月停更](https://github.com/scamsniffer/scam-database/blob/f97e2d52c4600d8fbf5a7c7bd06e2d073e8c719f/README.md#L16)。
旧读取函数仅供核对[最后一次地址快照](https://github.com/scamsniffer/scam-database/blob/6765d64f3f573ad45949d1c97046d7bf2302395c/blacklist/address.json)。
批处理保留原有历史状态，返回值 `sources.scamsniffer` 固定为 0，表示这次没有发布该来源。
手动重放携带该来源标签的批次会在第一笔写入前整批拒绝。已存在的链上数据保持原样。

#### Sepolia 自动名单发布的边界

仅在目标链为 `11155111`、登记地址经 ethers 规范化后为 `0x953f985f38f94d6159c0600d1f15D543895cE896` 且本次需要实发时，以下自动入口将重叠的名单更新留给[日更工作流](../.github/workflows/daily-sanctions-sync.yml)。

- `BatchScheduler` 的 OFAC 自动批处理触发时直接拒绝，记录错误，不启动批量发布。
- `JobScheduler` 的定时全量、增量任务和 Kubernetes 的 `scripts/batch-sync.ts` 会在发布前排除含 `OFAC-SDN` 或 `OpenSanctions` 的档案。同一地址有多个来源时，排除整条合并档案，保留其他地址的独立更新。全部待写档案被排除时，任务明确失败，不提交空批次，也不将被排除的档案送入重试队列。

Sepolia 自动名单的排他保护不适用于预演、实时队列、人工直接调用和独立 FATF 周任务。上文的历史来源限制仍适用于批处理。Kubernetes 模板固定镜像摘要，实际链和地址取决于部署配置。仓库改动不会替换已部署镜像，也无法限制此前运行的旧实例。

#### 常规同步的标签与队列

增量同步保留分数差超过 5 分的门槛，单次脚本仍检查任意分差。二者也会补齐缺失标签。比较时忽略顺序、大小写、两端空白和重复项，写入时保留现有标签的原始字节，包括 FATF 和无法解码的标签。链上快照显示合并后超过合约的 10 项上限时，该地址不进入延期队列。无快照的全量同步会记录容量待核验。每次实发都要持锁重读，超限则失败，不挤掉已有项。仅补标签的重试消息携带 `tagsOnly`，持锁后发现分数、等级或制裁状态变化就中止该地址的更新。

常规采集与 `publisher-retry` 只补标签，不能根据数据缺失撤销制裁。名单撤销沿用权威日更流程。后端明确发送的补丁仍按字段覆盖，省略的字段保留原值。

只有 Redis 确认入队才计为延期。明确拒绝时 `queueOutcome=refused`，回执不明时为 `unknown`，两种情况均记为失败。回执不明时先核对相应地址的队列记录和链上档案，避免重复提交。消费者无法确认重试次数时保留待处理消息，等待下次认领。指标 `fides_pending_updates` 表示本轮仍在处理或已确认延期的地址数，每轮重新统计。Redis 的历史积压应单独查看。

**同一队列的新旧普通消费者不可混部。** 旧版不会识别仅补标签的限制和已保留的重试次数。升级前先停止并确认所有旧版普通消费者已退出，保留 Redis 中的待处理、延期和计数记录。回滚前核对尚未处理的 `tagsOnly` 消息及重试记录。保持已有的 `DRY_RUN`、发布权限、限频和共享锁设置。

重试计数使用 Redis 7 的 `EVAL`、`GET`、`PEXPIRETIME`、`INCR`、`EXPIRE`、`SET` 和 `DEL`。脚本先校验写权限，通过 `EXPIRE NX` 为新键和遗留的无期限键设置 24 小时有效期，已有倒计时保持不变。与原计数键同时过期的 `:reserved` 键用于保留本次机会。回执丢失后再次认领会复用该计数。批量读取、进程重启和 `XAUTOCLAIM` 本身都不扣次。业务处理失败时，脚本核对 `XPENDING` 的归属和当前预留值，首次失败也会写入 `spent`，保留原有计数的到期时间。若这一步中断，同一消费者会记下本次处理前的计数，下次认领时核对预留值，防止重复扣次。锁竞争和合约限频引起的延期不消耗业务失败次数。延期重新入流时，`retry_count` 携带此前的业务失败次数，累计失败三次后转入死信。

业务成功但 `XACK` 未获确认时，消费者会核对 `XPENDING`。消息已确认时只清理计数，仍归自己时才补确认。若 Redis 拒绝 `XACK` 但允许写标记，消费者将 `:reserved` 设为 `completed`，有效期 24 小时。再次认领时看到该标记的消费者只补确认，同批后续消息可继续处理。

本地最多保留 10000 个未完成收尾的消息 ID 和状态，每条有效期 24 小时。Redis 完全不可用时，完成状态可能只留在进程内。消费者切换、重启或记录过期后，未持久化的完成或失败记录可能丢失。回收旧记录时，无失败凭证就不额外扣次，可能多给一次处理机会。队列仍按至少一次交付。遇到确认异常，先按流消息 ID 核对待处理记录、延期或死信记录和链上档案，避免手工重复投递。

队列分别跟踪认领、延期出队、计数、确认、失败记账、死信和延期转交。任一操作连续两次失败且间隔不超过三分钟时，健康和就绪检查会报告异常。该操作恢复成功或最近一次失败已超过三分钟后解除该项告警。正常空读和业务拒绝不会触发该告警。

启动时清理闲置消费者，只会在 Redis 脚本内再次确认空闲时间和待处理数为零后删除。无法检查权限或状态时保留原消费者。手工调用 `retryDLQMessage` 会核对唯一的原始记录，预检 `LREM` 与 `XADD` 权限，再一次性入流并移除原件。重试消息的 `original_message_id` 指向来源。丢失回执时仅读取最近 100 条查找同一新消息，返回 `null` 时需先对账。

消费者延期时通过一次 `EVAL` 核实 `XPENDING` 归属和命令权限，再执行 `ZADD` 与 `XACK`。回执不明时只查 `XPENDING` 与 `ZSCORE`。到期后通过另一次脚本执行 `ZRANGEBYSCORE`、`XADD` 和 `ZREM`。这些键需要位于同一个 Redis 实例，现有键名未指定相同哈希槽，原生 Redis Cluster 会拒绝跨槽操作。此时保留待处理和延期消息，核对相关权限和键所在实例后再恢复。

有效消息未注册处理器或重试耗尽时，Redis 7 脚本先用 `XPENDING` 核实流消息 ID 和当前消费者归属，再用 `GET` 读取 `:reserved`。标记为 `completed` 时，即使接手的消费者没有处理器，也只执行 `XACK`。标记读取失败时保留待处理消息，恢复权限后等待重新认领。

未发现完成标记时，脚本检查写权限，依次执行 `LPUSH`、`LTRIM` 和 `XACK`，在 `fides:mq:dlq` 中保留最近 1000 条死信。未注册处理器的消息保留原件，原因是 `No handler registered`。流、死信队列和预留键需支持同一次跨键脚本。回执丢失后只读核对待处理状态和完成标记，没有完成标记时再用 `LPOS` 查找完整死信记录。无法确认时按流消息 ID 核对，避免重复写入。手工调用 `sendToDLQ` 不确认流消息。格式损坏的消息仍按原有流程确认并跳过。

### 普通发布器的未决结果

以下约束适用于普通发布器。定时日更和 FATF 周任务仍使用各自的认领与检查点。本次交付保持现有预演配置。

- `publisher-retry` 在入队前分配 UUID。Redis 在同一脚本内检查交易占位并建立 `fides:mq:publishing:<链名>:<小写地址>`。调用 `XADD` 丢失回执时，仅读取最近 100 条流记录，要求唯一原文和有效流 ID。调用 `ZADD` 丢失回执时核对原始成员及到期时间。没有确证时保留占位，后续入队和直接发送都需等待核对。
- 实发前会查验未决入队和 `fides:publisher:pending:<链 ID>:<小写登记合约>:<小写地址>` 两项记录。需要真正提交时再次原子核对并占位，获得交易哈希后按原占位值更新。回执的哈希和终态必须可核实。确认超时、断连、交易被替换、回执缺失或不匹配时保留占位。消费者保留原待处理记录，不确认或扣除重试次数。
- 两种占位没有自动到期时间。所有普通写入实例应使用同一份持久 Redis 数据，禁止未决记录被淘汰。确认 Redis 的持久化、故障转移、内存限制和访问控制后再启用实发。丢失、过期备份恢复或被清空的记录不能提供跨重启保护。

如果出现未决结果，按以下顺序人工核对。

1. 暂停对应写入路径，记下任务 ID、流 ID、原请求、时间和已知交易哈希。只读检查两项占位、流记录、消费组待处理状态、延期与死信中的原件。相同地址的另一条请求不能当作本条回执。
2. 在原链核对合约、发送方、交易、收据、区块终局和当前档案。有替换交易时核对同一发送方与 nonce。尚无哈希时从原发布与签名日志追查，不能凭超时或当前值未变化判为失败。
3. 未核实前禁止盲重发、手工补签、删除占位或批量清空待处理记录。确认最终结果后由有权操作人依照既有变更流程核对原占位值和后续消息，再处理对应单项。归档核对依据。

### FATF

| 变量                                       | 说明                                                                                                                                                                                                                              |
| ------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `FATF_ENABLED` / `FATF_CRON`               | 默认 `true` / `17 3 * * 1`。Sepolia 常规模式仅允许 FATF 干运行，实发排程会跳过并告警，直接创建实发器也会失败                                                                                                                      |
| `FATF_BLACKLIST_URL` / `FATF_GREYLIST_URL` | 两者须相同，仅接受默认的 [FATF 官方汇总页](https://www.fatf-gafi.org/en/countries/black-and-grey-lists.html) 或其[官方内容地址](https://www.fatf-gafi.org/content/fatf-gafi/en/countries/black-and-grey-lists.html)。不跟随重定向 |
| `FATF_USE_FALLBACK`                        | 默认开启，允许用标明日期的本地快照诊断。独立预演容器固定为 `false`，无法核验时停止。实发始终要求两份名单通过在线核验                                                                                                              |
| `FATF_DRY_RUN`                             | FATF 流程干运行                                                                                                                                                                                                                   |
| `PUBLISHER_FATF_ONLY`                      | 默认关闭。开启后只启动 Sepolia 周任务，停用常规调度、批处理、队列消费及集群协调，两个干运行开关默认开启                                                                                                                           |
| `FATF_READ_ONLY`                           | 默认关闭。只允许在专用模式和两个干运行开关均开启时使用。核对 Sepolia 部署、合并档案、估算 gas 并只读模拟，拒绝签名配置                                                                                                            |
| `CHAIN_WRITE_REDIS_URL`                    | 专用周任务实发必填。用 `redis://` 或 `rediss://` 显式指定与每日同步相同的 Redis 实例和逻辑库。缺失或无效时拒绝启动。不会继承 `REDIS_URL`，专用演练不连接 Redis                                                                    |

#### 名单版本

本地快照依据 FATF 2026 年 10 月 30 日的[高风险公告](https://www.fatf-gafi.org/en/publications/High-risk-and-other-monitored-jurisdictions/call-for-action-october-2026.html)和[加强监测公告](https://www.fatf-gafi.org/en/publications/High-risk-and-other-monitored-jurisdictions/increased-monitoring-october-2026.html)，分别含 3 和 18 个司法辖区。每轮核对官网汇总页的两组名单与声明日期。仅在官网返回 HTTP 403 且 `cf-mitigated=challenge` 时，同时读取[英国财政部当期公告](https://www.gov.uk/government/publications/money-laundering-advisory-notice-high-risk-third-countries--2/money-laundering-advisory-notice-high-risk-third-countries--2)及[安圭拉金融情报机构转载的两份声明](https://www.fiu.gov.ai/notices/fatf-and-fsrbs-updates)。两家均须独立核准当期完整名单。任一日期或名单冲突都会导致核验失败。

在 `data-publisher` 目录编译后，运行 `node dist/scripts/verify-fatf-lists.js` 即可单独核验。该入口不加载发布器配置或钱包。成功时输出 `onlineVerified=true`、ISO2 名单和 `verification`，其中 `source` 区分官网和两家机构交叉核验，`documents` 保留来源、HTTP 日期和正文 SHA-256。失败时退出码为 1。普通诊断若回退到本地快照，日志注明 `onlineVerified=false`。

验证器要求 HTTP 响应不超过 15 分钟，最多允许服务器时间快 5 分钟。按 [FATF 会议日历](https://www.fatf-gafi.org/en/calendars/events.html)，本期核验自 2027 年 2 月 22 日 00:00 UTC 下次全会开始时停用。更新时须复核两组辖区、公告日期及链接、两家机构发布格式和下一次复核期限。

#### 独立无密钥预演

单独使用 `docker-compose.preview.yml`，项目名为 `fidesorigin-publisher-preview`，服务名为 `publisher-preview`。不要叠加其他 Compose 文件。设置 `COMPOSE_DISABLE_ENV_FILE=1` 可以阻止 Compose 自动加载本地环境文件。服务使用 `FIDES_PREVIEW_IMAGE` 指定的本地镜像，默认 `fidesorigin/publisher:sepolia-preview`，固定开启专用、只读和两个干运行开关，不挂载签名文件，不依赖 Redis。默认监听主机 `127.0.0.1:9090`，可通过 `FIDES_PREVIEW_PORT` 变更主机端口。名单下载与 ethers RPC 默认直连。Docker Desktop 如需使用宿主机 HTTPS 代理，可将 `FIDES_PREVIEW_HTTPS_PROXY` 设为 `http://host.docker.internal:7897`。预演容器通过 `NODE_USE_ENV_PROXY=1` 同时启用两条请求路径的代理，本地健康检查保持直连。

启动时只检查服务就绪。每周一 03:17 UTC 执行名单富化后，先验证 Sepolia 合约及实现，再按现有档案合并、检查频率和预算，以批准的公开地址作为 `eth_estimateGas` 与 `eth_call` 的 `from`。未变、已撤销和受更新间隔限制的条目分别计数。只读流程不创建签名器、交易或待处理记录。两个干运行开关均开启的专用模式是唯一允许无签名配置启动的模式。

只读预演默认每笔上限 1000000 gas，最高费率 0.1 Gwei，最高优先费 0.01 Gwei，单轮累计上限 0.05 Sepolia ETH。日志记录预计 gas、含 20% 余量的上限和最高费用。调整 `FIDES_PREVIEW_GAS_LIMIT` 只影响预演。专用实发保留每笔 300000 gas 和最高费率 1 Gwei 的默认上限，预演成功仍需单独核对实发预算及授权。

#### GitHub 周任务与本地专用模式

当前由 [GitHub Actions](../.github/workflows/weekly-fatf.yml) 执行 Sepolia 每周增量，费用与权限见[交付流程](../docs/DELIVERY_WORKFLOW.md#fatf-周核验与自动实发)。这里的采集程序只读，实发由 `data-sync` 在通过定时事件和增量核验后单独执行。请保留本地预演，避免同时开启下方容器的写入开关。

#### 本地 Sepolia 专用容器

只在一台主机运行一个实例。按顺序叠加 `docker-compose.yml`、`docker-compose.bringup.yml` 和 `docker-compose.verified.yml`，通过 `FIDES_PUBLISHER_IMAGE` 指定本地已核验镜像，启动时使用 `--no-build`。此组合沿用 bring-up 的开发密钥挂载，只适用于 Sepolia。默认每周一 03:17 UTC 排程，启动时不补跑。该组合未开启 `FATF_READ_ONLY`，任一干运行开关为真时只演练输入，不做链上读取、签名或广播。两个独立的覆盖变量 `FIDES_PUBLISHER_DRY_RUN` 和 `FIDES_FATF_DRY_RUN` 必须都显式为 `false` 才允许写入。

实发前确认每日同步也已开启共享锁。周任务读取每个地址的档案前申请 `fides:lock:chain:write`，持锁期间自动续期。每笔模拟通过后重新核对 Sepolia 链、代理代码、实现地址与代码，再在广播前用原令牌原子校验并续期。释放时等待在途续期完成。锁被占用、Redis 不可用、续期或释放未确认都会判定该轮失败，停止后续提交。不会自动重试争用的锁。

周任务只为链上仍标为制裁且有 `OFAC_SDN` 或 `OFAC_SDN_ADVANCED` 来源的当前 OFAC 条目更新 FATF、国家和实体标签。在线核验两份名单后，有效国家代码对应的黑名单或灰名单标签会替换旧分类。确认该国已退出两份名单时仅清除旧 FATF 分类，继续保留 OFAC 制裁状态。缺少有效国家代码时保留原国家和分类，缺少有效名称时保留原实体。其他来源、风险标签和无法解码的标签原样保留，风险分和等级只升不降。未变、已撤销或处于合约更新间隔内的地址跳过。超过 10 个标签、档案不完整或预演失败时该条失败且不发送。

每笔对合并后的参数估算 gas，向上取整预留 20%，再以同一参数预演。覆盖变量 `FIDES_FATF_GAS_LIMIT` 默认 `300000`，余量超过上限时停止该笔。每笔转账金额为 0，含优先费的费率上限为 1 Gwei，单轮按每笔最高费用累计不超过 0.05 Sepolia ETH。发现待处理 nonce 或预算不足即停止后续提交。

广播前在持久卷 `/app/logs/fatf-state/pending.jsonl` 独占记录本次提交，收到交易哈希后追加。只有回执成功、合约事件匹配、回执区块档案核对一致且原令牌释放成功才清除。创建记录后丢锁，即使尚未广播也保留记录，重启仍会阻止后续广播，健康检查报告待核对。先按账户、nonce 和已有哈希核对原交易及档案，经人工确认和授权后归档该文件。禁止直接重放、自动清理或通过切换卷绕过核对。

`published` 只统计 `tx.wait(1)` 返回成功回执、事件与档案读回一致且锁已释放的交易。逐笔记录保留 `txHash`、`receiptBlock` 和 `finalityVerified=false`。最终确认需另用独立节点核对原交易、规范区块哈希及 finalized 高度。核对时不重发交易。

### 监控

| 变量                                           | 说明                                                                                                                   |
| ---------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| `MONITOR_ENABLED` / `MONITOR_PORT`             | 默认 `true` / `9090`                                                                                                   |
| `MONITOR_HOST`                                 | 默认 `127.0.0.1`；容器外抓取需设 `0.0.0.0` 并同时配 `MONITOR_AUTH_TOKEN`                                               |
| `MONITOR_METRICS_PATH` / `MONITOR_HEALTH_PATH` | 默认 `/metrics` / `/health`                                                                                            |
| `MONITOR_AUTH_TOKEN`                           | 设置后 `/metrics` 与 `/status` 要求 `Authorization: Bearer <token>`；`/health` 与 `/ready` 保持开放供 kubelet 探针使用 |
| `ALERT_WEBHOOK_URL`                            | 支持 Slack、Discord、钉钉与通用 webhook                                                                                |

### 集群

| 变量                                                                      | 说明                                    |
| ------------------------------------------------------------------------- | --------------------------------------- |
| `CLUSTER_ENABLED` / `REDIS_URL`                                           | 默认 `false` / `redis://localhost:6379` |
| `CLUSTER_LOCK_PREFIX` / `CLUSTER_LOCK_TTL` / `CLUSTER_HEARTBEAT_INTERVAL` | 分布式锁与心跳                          |
| `INSTANCE_ID`                                                             | 默认 `instance-<hostname>-<pid>`        |

### 脚本

| 变量                 | 说明                                  |
| -------------------- | ------------------------------------- |
| `BENCHMARK_MNEMONIC` | 仅 `scripts/benchmark.ts --live` 使用 |

## 与 Chainlink Functions 对比

| 维度     | Chainlink Functions | 自建 Publisher        |
| -------- | ------------------- | --------------------- |
| 去中心化 | ✅ DON 共识         | ❌ 单点部署（可集群） |
| 可控性   | 受限于 CL 功能      | 完全自主              |
| 成本     | LINK + gas          | 仅 gas                |
| 延迟     | ~2-5 min            | ~15-30s               |
| 数据源   | 自定义 JS           | 任意 Node.js 库       |
| 维护     | Chainlink 团队      | 自建运维              |

**取舍：** 牺牲去中心化换取完全可控、更低成本、更快响应。适合对产品节奏要求高的场景。
