# 地址筛查与内部复核

## 发布与兼容

启动时沿用 `init_db` 的建表锁和 SQLAlchemy `create_all`。Alembic 009 增加日更版本表和 outbox，010 增加复核日志。两次升级都能兼容已经自动建好的对应表。对使用迁移管理的数据库，先核对环境、备份、当前修订和建表权限，再按现有流程升级到 010。应用启动不执行降级。已有记录时降级脚本会拒绝删表，回滚应用可保留新表和日志。

旧库没有版本表、没有已激活版本、链未覆盖、处于日更中、来源不完整、证据过期、同一区块的链上读取失败或证据冲突时，名单结果为 `unknown`。保留历史风险分及其兼容字段。单次请求中的 `screening` 对象给出本次实际证据及结论。生产启用明确结果需要已确认的 Sepolia 日更版本、完整来源、有效策略，以及能按区块哈希读取注册表并校验规范链的 RPC。不可用时查看 `reason_codes`，不能用零分推定通过。

## 查询

社区风险单独检查 `community` 来源健康、非零计数、排序地址摘要、观察时间和 26 小时时效。缺失、无效或已过期时 `community_listed` 为 null，`community_unavailable` 限制筛查通过，并保留同链数据库已有的社区风险标签。有效的官方名单证据仍按其自身状态返回。

Sepolia 注册表 RPC 返回后，查询在 PostgreSQL 的 READ COMMITTED 事务中获取每链共享事务锁，并重新核对活动版本、行修订和待发布状态。日更写入方在同一数据库用 `pg_advisory_xact_lock(hashtext('fidesorigin.daily.release'), hashtext(chain))` 保护准备、投影、切换和 outbox 写入。两端应配套部署。未取得共享锁或版本已变化时，单查返回 HTTP 409，批量对应项返回 `evaluation_failed` 和 `release_changed`，不写回旧分数。调用方可在发布完成后重新请求。

- `GET /api/v1/address/{address}/risk?chain=sepolia&operation=screen`。旧请求省略链时沿用 ethereum。
- `POST /api/v1/address/batch-check` 的请求体使用 `addresses`、`chainId`、`operation`、`asset`。旧请求省略链时沿用 11155111。每批最多 100 项，同一批共用链、资产、用途和快照。默认后端预算 8 秒。超时项保留输入顺序和从 0 开始的 `index`，其 `error_code` 为 `timeout`。
- 使用 `operation=transfer` 时，必须同时显式提供链和 `asset`。资产可为合约地址或 `native`。该用途只返回 `block` 或 `review`。
- `list_status` 为 `match`、`no_match` 或 `unknown`。检查 `quality`、`degraded`、`sources`、`covered_sources`、`evidence_at`、`expires_at`、`registry_read_at`、`block_hash`、`policy_version` 和 `data_version`。版本限于所述快照，不证明其后发生的变化。即使 `action=allow` 也只代表本次只读筛查通过，`transaction_authorized` 永远为 false。
- `screening.v1` 的 `decision_digest` 是移除该字段后，保留 null、递归按键排序、无多余空格、UTF-8 JSON 的 SHA-256 小写十六进制。摘要可用于复算和核对内容，不证明签发人身份。复核需要保留原始响应、规则定义和日更版本。

### 历史区块的成员复查

活动版本绑定终局区块。查询默认先要求 PublicNode 在该区块上执行 `isSanctioned`，并传入 `requireCanonical: true`。有的节点能提供区块头，却已裁剪该高度的合约状态。仅当默认 Sepolia 配置遇到明确的历史状态缺失、且已验证的活动版本满足复查条件时，后台才会向项目现有的 Tenderly 公共读节点查询链标识和同一规范区块上的 `getSanctionedAddresses()`。第二个节点只收到公共合约、查询方法和区块哈希，不接收用户查询地址、租户或资产。个人查询在后台与已核实的完整集合比对。

复查要求链标识为 11155111，返回的数组必须能按 ABI 完整解码，长度在 1 到 4,096 之间，没有零地址或重复项，成员必须与该版清单中的注册表成员完全一致。整个链读过程沿用单次查询的 6 秒总上限。同次批查的不同地址仍分别走逐址读取路径，仅对同一版本、相同刷新方式共用这次集合核验。同一地址再次强制刷新会重新读，集合结果不跨请求复用。校验成功后使用真实回读时间，日志事件 `chain_registry_confirmed_set_verified` 不含名单或用户地址。该路径依赖当前注册表维护的列表与逐址标记保持一致。升级注册表前须重新核对这一约束。直接回读有明确结果时不会启动集合复查。备查前后均会检测当前工作进程中保留的同址同块直接读数。该冲突保护不跨工作进程共享。结果冲突、数据无效、超时或没有可验证读数时，保留冲突或降级状态。禁止改查最新区块、放宽名单条件或把旧时间标成当前读数。

显式配置 `SEPOLIA_RPC_URLS` 时只使用该列表，部署方应提供支持历史状态的节点。关闭链读或自定义注册表不会自动启用公共备用读者。排查时按时间比对 `chain_registry_rpc_failed`、`chain_registry_historical_state_unavailable`、`chain_registry_archive_failed`、`chain_registry_direct_conflict`、集合复查成功事件、筛查质量和活动区块。不要将单条节点警告当作公开接口失败。

## 规则

有已验证版本时，先完成注册表查询，再在共享事务锁内读取最新策略。规则发布与筛查冲突时，单查返回 HTTP 409，批量返回 `evaluation_failed` 和 `policy_changed`，可在规则发布完成后重试。

激活时检查可执行条件和最多 50 条的容量。只读筛查也检测历史超限、必备规则缺失或无法执行的条件。新发布的必备规则 `sanctioned_list`、`scam_list` 的条件均为空对象。`reported_address`、`high_frequency_transactions`、`new_address`、`large_amount_transfer` 分别接受单个正阈值 `min_reports`、`max_transactions_per_hour`、`min_days`、`threshold_eth`，也可用空对象沿用各自默认值。`registry_risk_signal` 和 `database_risk_signal` 是独立风险信号的保留名，不得用作启用的规则名称。其他自定义名称仅支持 `{"always_apply":true}`。启用时权重范围为 (0,1]，影响分范围为 (0,100]，最多两位小数。

只读筛查兼容存量 `sanctioned_list` 的精确条件 `{"source":"OFAC SDN"}`，保留原条件参与策略摘要。只有在同一有效版本覆盖 OFAC、该地址命中 `ofac` 且注册表确认标记时，才计入这条规则的 ID。其他注册表风险标记、链上不可用时的数据库风险标签分别列为 `registry_risk_signal` 和 `database_risk_signal`。两者保留风险评分和对应的阻断或复核要求，不证明 OFAC 列名，也不计为规则命中。缺少 OFAC 覆盖时不能以未命中放行。该兼容逻辑不会改写已有规则或扩大新规则允许的条件。

创建停用草稿走管理员认证的 `POST /api/v1/rules/drafts`，必须显式传 `is_active=false`。旧部署未提供该端点时应停止，禁止自动改投旧创建端点。

## 内部复核命令

在 backend 目录运行 `python -m app.monitor_reviews`。通过进程私有环境注入有效的管理员 JWT `FIDES_MONITOR_ADMIN_TOKEN` 和租户 API 密钥 `FIDES_MONITOR_API_KEY`，以及与服务一致的安全配置和数据库连接。不要把凭证放进命令行、样本或日志。标准输入接收单个 JSON 对象，最多 16 KiB。成功返回一个 JSON 回执，失败在标准错误中写入固定错误代码并返回非零退出码。

以下是合成观察样本。使用时将 `<finalized_block_hash>` 替换为与区块高度对应的哈希，格式为 `0x` 加 64 位十六进制字符。接入方每次需提供当前已确认的持仓区块、最小单位整数余额，以及经可信凭证源核验的最新状态和时间。命令相信该人工或上游断言，不独立验证持仓终局性或凭证签发。

```json
{
  "request_id": "70eaa97e-6fb1-495f-a2cf-0632687dcdfd",
  "action": "observe",
  "chain": "sepolia",
  "asset": "native",
  "address": "0xcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcdcd",
  "purpose": "fund_a",
  "observation": {
    "finalized": true,
    "block_number": 200,
    "block_hash": "<finalized_block_hash>",
    "balance": "50",
    "credential_version": "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
    "credential_status": "valid",
    "credential_checked_at": "2026-12-16T12:00:00Z",
    "credential_valid_until": "2026-12-16T12:30:00Z",
    "review_due_at": "2026-12-16T16:00:00Z"
  }
}
```

- 观察需要该链的已激活版本和对应 outbox 记录。每个范围独立核对版本，不改动其他消费者的 `delivered_at`。外部接入方应在余额变化、名单或规则换版、凭证状态变化和定期复核时为相关持有人提交新的观察。系统按调用重评，不会后台遍历持有人或补发历史批次。
- 同一范围内，相同输入、操作人和请求 ID 返回原回执。新操作更换请求 ID。租户标识绑定已验证的 API 密钥记录 ID，范围还包括链、资产、用途和持有人地址。回执链用服务端密钥派生的 HMAC 核验，日志不保存明文地址、操作人或余额。轮换密钥或服务端密钥前需安排历史记录的访问与迁移。
- 将 `action` 改为 `history` 并去掉 `observation`，可取最近 100 条回执和到期标记。人审动作同样不传观察，另传最新的 `expected_event_id` 和外部依据的 `evidence_digest`（64 位小写十六进制摘要）。保留外部依据供复核。
- 支持 `review`、`escalate`、`appeal`、`request_correction`、`confirm_correction`、`acknowledge_notice` 和 `close`。申请更正后先提交新的观察，确认更正后需记录已通知的依据才能结案。人审通过、确认更正和结案前重新筛查并核对版本及凭证新鲜度。`MONITOR_CREDENTIAL_MAX_AGE_SECONDS` 默认 3600 秒，另受凭证自身有效期限制。
- 命令记录人工处置过程，不发通知、不放行交易、不冻结或转移资产。没有新的公开写接口。

## WebSocket 范围

`/api/v1/monitor/stream` 的原有认证帧可增加 `scope`，其中包含 `chain`、`asset`（小写）、`purpose`、`data_version` 和 `policy_version`。服务端仅从已核验的 API 密钥记录确定租户。切换范围需要重新认证。同地址只有在租户和全部范围字段匹配时才能接收对应的定向消息。原有无范围订阅仅接收无版本的 Ethereum 公共地址消息。连接统计仅显示同一密钥的连接。

这是进程内路由。调用方需为版本化消息显式提供 `MonitorStreamMessage` 的 `tenant_id`、`scope` 和 `data.address`。系统不在各进程间自动转发，也不自动广播内部复核回执。
