# 地址筛查与内部复核

## 发布与兼容

启动时沿用 `init_db` 的建表锁和 SQLAlchemy `create_all`。Alembic 009 增加日更版本表和 outbox，010 增加复核日志，011 增加采集尝试表 `daily_sync_attempts`。这些升级兼容已经自动建好的对应表。对使用迁移管理的数据库，先核对环境、备份、当前修订和建表权限，再按现有流程升级到 011。应用启动不执行降级。已有记录时降级脚本会拒绝删表，回滚应用可保留新表和日志。

旧库没有版本表、没有已激活版本、链未覆盖、处于日更中、来源不完整、证据过期、同一区块的链上读取失败或证据冲突时，名单结果为 `unknown`。保留历史风险分及其兼容字段。单次请求中的 `screening` 对象给出本次实际证据及结论。生产启用明确结果需要已确认的 Sepolia 日更版本、完整来源、有效策略，以及能按区块哈希读取注册表并校验规范链的 RPC。不可用时查看 `reason_codes`，不能用零分推定通过。

## 查询

自动核验使用已认证的 `GET /api/v1/address/{address}/risk-observation`，必须显式指定一次 `read_only=true`。旧版后台在进入评估前就会拒绝这条独立路径。该路径保留完整策略评估、交易上下文和鉴权，跳过风险记录写入及分数缓存填充。成功响应应同时包含 `X-FidesOrigin-Read-Only: true` 和 `Cache-Control: no-store`。原有 `/risk` 接口兼容该标记，参数缺省时保留正常查询行为。核验请求不接受伪值、重复参数或 `force_refresh` 组合。部署时先确认后台版本，再让网关转发并核实响应头。旧后台可能忽略额外参数。

公开 Scam Sniffer 地址文件自 2024 年 2 月停更。`community_scope` 为 `historical_only`。在有效版本中，`community_listed` 表示档案成员资格。命中只产生 `scam_sniffer_historical` 复核提示，不加分、不单独阻断。缺失、无效或过期时该字段为 null，不能放行。完整的旧证据仍可提供历史提示。独立风险和制裁证据按各自状态处理。

Sepolia 注册表 RPC 返回后，查询在 PostgreSQL 的 READ COMMITTED 事务中获取每链共享事务锁，并重新核对活动版本、行修订和待发布状态。日更写入方在同一数据库用 `pg_advisory_xact_lock(hashtext('fidesorigin.daily.release'), hashtext(chain))` 保护准备、投影、切换和 outbox 写入。两端应配套部署。未取得共享锁或版本已变化时，单查返回 HTTP 409，批量对应项返回 `evaluation_failed` 和 `release_changed`，不写回旧分数。调用方可在发布完成后重新请求。

- `GET /api/v1/address/{address}/risk?chain=sepolia&operation=screen`。旧请求省略链时沿用 ethereum。
- `POST /api/v1/address/batch-check` 的请求体使用 `addresses`、`chainId`、`operation`、`asset`。旧请求省略链时沿用 11155111。每批最多 100 项，同一批共用链、资产、用途和快照。默认后端预算 8 秒。超时项保留输入顺序和从 0 开始的 `index`，其 `error_code` 为 `timeout`。
- 批量结果逐项检查 `evaluation_status`。完成评估为 `completed`，仍需核对证据质量和时效。地址无效时返回 `invalid` 和 `error_code=invalid_address`。超时和评估失败时返回 `unavailable`，对应 `timeout` 或 `evaluation_failed`。这三种错误的 `record_scope` 均为 `unavailable`，即使兼容评分字段为 0 也不能作为未命中或放行依据。
- 使用 `operation=transfer` 时，必须同时显式提供链和 `asset`。资产可为合约地址或 `native`。该用途只返回 `block` 或 `review`。
- `list_status` 为 `match`、`no_match` 或 `unknown`。检查 `quality`、`degraded`、`sources`、`covered_sources`、`evidence_at`、`expires_at`、`registry_read_at`、`block_hash`、`policy_version` 和 `data_version`。版本限于所述快照，不证明其后发生的变化。即使 `action=allow` 也只代表本次只读筛查通过，`transaction_authorized` 永远为 false。
- 单查没有可展示的记录时返回 `status=NOT_STORED`。完成筛查且未命中可以返回 `record_scope=live`。查询本身不建立空白风险记录，也不刷新遗留空行的时间。已核实的撤回仍可清除失效分数和因子。
- `screening.v1` 的 `decision_digest` 是移除该字段后，保留 null、递归按键排序、无多余空格、UTF-8 JSON 的 SHA-256 小写十六进制。摘要可用于复算和核对内容，不证明签发人身份。复核需要保留原始响应、规则定义和日更版本。

### 登录后检索已存记录

后端 `GET /api/v1/address/search` 需要认证，默认 `record_scope=live`。单独查询历史档案请传 `record_scope=historical_only`。这两个范围分别计数、筛选和分页。搜索按链和地址区分记录，同一地址的两条链记录不能相互提供证据。搜索总数不能代替某个版本的去重名单数。

旧的零分 `LOW` 或 `UNKNOWN` 空行没有独立依据时不返回。当前名单、待复核和待移除条目按 Sepolia 版本核对。仅来自停更档案的记录，包括已清零的旧行和旧导入器写入的 75 分，统一展示为 `historical_only`、0 分和 `UNKNOWN`。同链举报或风险事件、早期未标链的风险事件可以保留记录，但不能恢复旧导入分数。独立风险标签和因子仍按各自证据处理。交易关联和 WebSocket 初始快照也遵循这一规则。

检索展示已存记录，单查和批量请求则按本次 `screening` 判断结果来源。保留一条有举报的记录不代表举报已经核实，也不会把一次只命中历史档案的筛查升级为实时风险。

旧导入器同时写入 `scam` 与 `SCAM_SNIFFER` 或 `SCAM_SNIFFER_STATIC` 来源标记。只有成对出现时才移除旧导入的 `scam` 标签。即使地址命中档案，单独的 `scam` 标签仍是独立证据。

同一条链上仅大小写不同的多条记录存在身份冲突。检索保留每条可见记录的 ID 和各自证据，分数筛选和分页前将展示状态标为 `UNDER_REVIEW`。单查和涉及冲突地址的交易分析返回 HTTP 409，批量中对应项返回 `evaluation_failed` 和 `address_record_conflict`。旧版 WebSocket 初始快照通过系统错误帧返回 `reason=address_record_conflict`，`index` 从连接回执中 `monitored_addresses` 的第 0 项开始，其他地址继续发送。筛查不会自动合并或改写冲突记录。

### 历史区块的成员复查

活动版本绑定终局区块。查询默认先要求 PublicNode 在该区块上执行 `isSanctioned`，并传入 `requireCanonical: true`。有的节点能提供区块头，却已裁剪该高度的合约状态。仅当默认 Sepolia 配置遇到明确的历史状态缺失、且已验证的活动版本满足复查条件时，后台才会向项目现有的 Tenderly 公共读节点查询链标识和同一规范区块上的 `getSanctionedAddresses()`。第二个节点只收到公共合约、查询方法和区块哈希，不接收用户查询地址、租户或资产。个人查询在后台与已核实的完整集合比对。

复查要求链标识为 11155111，返回的数组必须能按 ABI 完整解码，长度在 1 到 4,096 之间，没有零地址或重复项，成员必须与该版清单中的注册表成员完全一致。整个链读过程沿用单次查询的 6 秒总上限。同次批查的不同地址仍分别走逐址读取路径，仅对同一版本、相同刷新方式共用这次集合核验。同一地址再次强制刷新会重新读，集合结果不跨请求复用。校验成功后使用真实回读时间，日志事件 `chain_registry_confirmed_set_verified` 不含名单或用户地址。该路径依赖当前注册表维护的列表与逐址标记保持一致。升级注册表前须重新核对这一约束。直接回读有明确结果时不会启动集合复查。备查前后均会检测当前工作进程中保留的同址同块直接读数。本地记录仅在当前工作进程内有效。[跨进程冲突检查](REGISTRY_CONFLICTS.md)通过既有 Redis 在共享同一密钥、注册表及缓存库的实例之间传播冲突。结果冲突、数据无效、超时或没有可验证读数时，保留冲突或降级状态。禁止改查最新区块、放宽名单条件或把旧时间标成当前读数。

默认 Sepolia 注册表的直读结果与有效活动版本不一致时，服务保留实际读数供本次判定，并在当前进程内单独记录该区块和地址的冲突指纹，直到证据到期。后续即使直读与名单重新吻合，或普通缓存清空、强制刷新、并发读迟到，服务仍将冲突交给策略层处理，不允许据此放行。新版本换到不同区块后独立核验。进程重启会丢失本地记录。

每个进程最多跟踪 4 个仍有效的冲突区块，每个区块最多保留 4,096 个冲突指纹。超过单块容量时，该块所有地址均不能据匹配读数放行，日志记录 `chain_registry_conflict_address_limit`。区块数量超限时，默认注册表全部活动版本暂停据匹配读数放行，直到超额冲突所对应的证据到期，日志记录 `chain_registry_conflict_block_limit`。两项告警均不含查询地址。重复遇到已知冲突不会触发全局 RPC 熔断。

显式配置 `SEPOLIA_RPC_URLS` 时只使用该列表，部署方应提供支持历史状态的节点。关闭链读或自定义注册表不会自动启用公共备用读者。排查时按时间比对 `chain_registry_rpc_failed`、`chain_registry_historical_state_unavailable`、`chain_registry_archive_failed`、`chain_registry_direct_conflict`、集合复查成功事件、筛查质量和活动区块。不要将单条节点警告当作公开接口失败。

## 规则

有已验证版本时，先完成注册表查询，再在共享事务锁内读取最新策略。规则发布与筛查冲突时，单查返回 HTTP 409，批量返回 `evaluation_failed` 和 `policy_changed`，可在规则发布完成后重试。

激活时检查可执行条件和最多 50 条的容量。只读筛查也检测历史超限、必备规则缺失或无法执行的条件。新发布的必备规则 `sanctioned_list`、`scam_list` 的条件均为空对象。`reported_address`、`high_frequency_transactions`、`new_address`、`large_amount_transfer` 分别接受单个正阈值 `min_reports`、`max_transactions_per_hour`、`min_days`、`threshold_eth`，也可用空对象沿用各自默认值。`registry_risk_signal` 和 `database_risk_signal` 是独立风险信号的保留名，不得用作启用的规则名称。其他自定义名称仅支持 `{"always_apply":true}`。启用时权重范围为 (0,1]，影响分范围为 (0,100]，最多两位小数。

只读筛查兼容存量 `sanctioned_list` 的精确条件 `{"source":"OFAC SDN"}`，保留原条件参与策略摘要。只有在同一有效版本覆盖 OFAC、该地址命中 `ofac` 且注册表确认标记时，才计入这条规则的 ID。其他注册表风险标记、链上不可用时的数据库风险标签分别列为 `registry_risk_signal` 和 `database_risk_signal`。两者保留风险评分和对应的阻断或复核要求，不证明 OFAC 列名，也不计为规则命中。缺少 OFAC 覆盖时不能以未命中放行。该兼容逻辑不会改写已有规则或扩大新规则允许的条件。

创建停用草稿走管理员认证的 `POST /api/v1/rules/drafts`，必须显式传 `is_active=false`。旧部署未提供该端点时应停止，禁止自动改投旧创建端点。

## 日更健康和签发前检查

这两个内部接口只读检查已记录的数据。值班人员用 GET 观察日更，签发服务用 POST 核对本次请求。两者都不接受持有人、钱包或租户标识，不返回名单成员或租户复核记录。`/ready` 继续仅反映现有服务就绪条件，不能用于判断签发条件。

### 谁可以调用

两条路径都沿用 `get_current_user`。由可信服务在请求头发送有效的 `Authorization: Bearer <JWT>` 或 `X-API-Key`，只选一种。启用 `HMAC_ENABLED` 时，POST 还需提供 `X-Request-Timestamp` 和 `X-Request-Signature`。沿用现有签名器，签名覆盖实际方法、路径和查询串、Unix 秒级时间戳以及原始 UTF-8 请求体。已有中间件检查时间差不超过 300 秒。

新接入应为每次请求生成独立的 `X-Request-Nonce`，并将它纳入签名。中间件为了兼容旧客户端仍接受不带 nonce 的旧签名格式，只有传入 nonce 才执行该项去重。HTTP 请求的 nonce 与下文的业务挑战用途不同。不得把后台共享签名密钥分发给浏览器、持有人或外部客户。

### 011 上线与手动发布

`daily_sync_attempts` 以 `(chain, run_id)` 为主键，`started_at` 记录采集开始，`finished_at` 记录结束，`version` 关联本次发布。当前获准的定时或外部唤醒会按 UTC 日期填写 `schedule_day`，每链每天唯一。旧式手工发布记录的日期为空。GitHub 手工按钮只做演练，外部命令显式选择 `--live` 后也受唯一认领约束。数据库日期单独不能证明是谁唤醒了任务。判定自然日更还须对照 `daily-wake.json` 的来源、计划时间和平台执行记录。011 不从旧活动版反推采集成功，也不会为过去的计划任务补记录。

判断时同时检查最近应完成的自然任务与按 `started_at` 排序的最新尝试。两者可以是不同的运行。下表假设其他证据、版本和策略均有效。

| 检查时刻或状态                                 | 对新增签发的影响                                                                                                                    |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| 初次建表后只有手动发布成功                     | 拒发。缺少应完成的自然任务，返回 `daily_release_overdue`                                                                            |
| 当日 07:17 UTC 之前                            | 必须已有前一 UTC 日的成功自然任务。若存在此前版本留下的更新手工任务，其状态也必须为 `published`，版本和运行号须对应当前活动清单     |
| 到达当日 07:17 UTC 的瞬间                      | 切换到当日自然任务。同日 08:17 至 14:17 UTC 的补充唤醒不会推迟这一时点。GitHub 手工按钮只预演，旧清单仍有余量也须等当日自然任务成功 |
| 历史记录中当日自然任务失败，随后手动发布成功   | 仍拒发。手动发布无法代替当日的成功自然记录                                                                                          |
| 历史记录中当日自然任务已成功，随后手动发布成功 | 可以继续核对最新手动版。之后若又有尝试开始或失败，立即停止新增签发                                                                  |

### 回执字段

两类正常回执都返回 `Cache-Control: no-store`。检查通过时为 HTTP 200 和 `status=current`，证据或请求条件不满足时为 HTTP 503 和 `status=stop`。即使数据源完整，策略或请求时限也可能使结果为 `stop`。下列字段在两种回执中都存在，无法确认的版本、链上承诺、尝试和证据时间可为 null。

| 字段                                                   | 核对方法                                                                                              |
| ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------- |
| `schema_version`、`chain`、`status`                    | GET 使用 `evidence-health.v1`，POST 使用 `issuance-check.v1`，当前只支持 `sepolia`                    |
| `checked_at`、`next_sync_at`                           | 服务端完成数据库核对时的 UTC 时间及其之后第一次 07:17 UTC                                             |
| `evidence_at`、`expires_at`                            | 当前清单的证据时间及到期时间，须满足 `evidence_at ≤ checked_at < expires_at`                          |
| `data_version`、`policy_version`、`root`、`block_hash` | 分别核对清单版本、策略版本、名单树根和活动区块哈希。签发方应从可信的原始决策固定这四个值              |
| `attempt_id`、`attempt_status`、`attempt_finished_at`  | 最近尝试的运行号摘要、状态和完成时间。只有 `published` 才满足条件，`started`、`failed` 或缺失都应停止 |
| `source_complete`、`reason_codes`                      | 同时要求布尔值 true 和空数组。不能用单个来源的 `recorded` 推断整体通过                                |
| `transaction_authorized`、`receipt_digest`             | 前者恒为 false，后者用于复算回执内容，不证明签发人身份                                                |

### 观察日更

用 `GET /api/v1/monitor/evidence-health?chain=sepolia` 检查最近一次**持久化**的采集、发布和策略证据。`attempt_id` 为运行号原始 UTF-8 字节的 SHA-256，供对账使用。运行号本身不随响应返回。GET 回执在公共字段外增加以下四项，共 22 个字段。

| 观测字段                    | 含义                                                                                                                                           |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `evidence_age_seconds`      | 检查时间减清单证据时间，无法核实时为 null                                                                                                      |
| `publication_delay_seconds` | 同版激活时间减证据时间，无法核实时为 null                                                                                                      |
| `source_status`             | 历史地址档案通过完整性核验时标为 `historical_only`。其余记录可用时分列 `ofac`、`hmt`、`openSanctions` 和 `community`，无法核对清单时可为空对象 |
| `alert_level`               | 可用时为 `normal`，距数据到期或下次自然任务不足或等于 1 小时时为 `warning`，未通过检查时为 `critical`                                          |

检查按请求运行。告警或临期时写入 `daily_evidence_alert`，只含级别和固定原因码。值班系统需另行轮询和配置通知。应将超时、非成功响应、没有数据或连续收不到检查结果视为不可用。该接口不会主动联系来源网站或重新执行链上查询。

### 暂停条件

- 每日 07:17 UTC 起要求当天自然任务已发布。此时点前检查前一天的自然任务。计划任务迟到时返回 `daily_release_overdue`，即使旧数据尚未到期也要停签。变更日程时须同时更新工作流和后端的判定。
- 新尝试在采集前登记，完成时间和版本在本轮发布后写入。缺表或无记录为 `attempt_unavailable`，最新开始时间并列为 `attempt_ambiguous`，仍在采集或失败为 `attempt_started` 或 `attempt_failed`，时间、运行号或版本矛盾为 `attempt_mismatch`。
- 写入尝试和发布时均使用 `pg_advisory_xact_lock(hashtext('fidesorigin.daily.release'),hashtext(chain))`。检查在共享事务锁内复核活动行、尝试、同版 outbox 和可执行策略，不在锁内等待外部服务。并发切换冲突返回 `publication_busy`。恢复时先核查日更记录，不补造或回填虚假的成功状态。
- 拒绝未决发布或撤销、证据过期、来源不完整、策略缺失或截断。对四路来源分别要求 `started_at ≤ observed_at ≤ evidence_at ≤ activated_at ≤ finished_at ≤ checked_at`，数据到期不超过各自观察时点后 26 小时。时间比较没有额外容差。采集机与数据库时钟不一致时先校时。
- 三路名单的 `document_sha256` 是采集器对下载字节计算的摘要。后端检查其形态、清单版本以及成员摘要，并核对可选的 `integrity` 记录与同源摘要和观察时间是否一致。原始字节与发布方校验值的比对由采集器负责。后端不持有原文，无法仅凭本地摘要证明来源签名、原文真实性或持续在线。社区数据另查成员、摘要、健康和时效。

### 外部签发方的调用边界

每次拟签发时通过可信服务重新提交 `POST /api/v1/monitor/issuance-check`。JSON 请求只接受以下五个字段。示例使用离线合成值，仅用于说明格式，不可重放。

```json
{
  "chain": "sepolia",
  "data_version": "8dc84250324d0e989ddcc7bd7952ff92725ce42c75abc63b3283df4991c81b80",
  "policy_version": "c89731f03ff91df0b6b01caf2c4c2d6c3e07434e685ea081ef8facf39032b18e",
  "challenge_digest": "a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1",
  "expires_at": "2026-12-18T07:17:00.000Z"
}
```

三个摘要均为非零的 64 位小写十六进制。请求体上限 2048 字节，禁止重复字段。请求的 `expires_at` 使用带 `Z` 或 `+00:00` 的 UTC 时间，精确到秒或最多六位小数。POST 回执在公共字段外只增加 `challenge_digest` 和 `requested_expires_at`，分别回显挑战摘要与申请的到期时刻。回执自身的 `expires_at` 仍指数据到期时间。

1. 由调用方生成带随机数的一次性挑战，绑定租户、用途及完整意图。只提交挑战摘要。数据和策略版本应来自要核对的原始决策，不能在收到不匹配错误后直接替换成新版本。
2. 只接受可信连接上收到的 HTTP 200、`schema_version=issuance-check.v1`、`status=current`、`source_complete=true`、`attempt_status=published`、空原因列表且 `transaction_authorized=false` 的全字段回执。复核挑战、两个版本、链、根和区块，并确认 `checked_at < requested_expires_at ≤ min(expires_at, next_sync_at)`，其中 `requested_expires_at` 必须等于请求的到期时刻。签发方还要按自己的更短时限检查当前时间，原子记录挑战消费，拒绝重用。
3. 两种回执都按 `screening.v1` 的 JSON 规则复算 SHA-256，仅排除 `receipt_digest` 字段。用收到的时间字符串原样计算，保留微秒及 null。任何校验失败、过期、超时、旧部署 404、拒绝访问或 HTTP 503 / `status=stop` 都必须停止新增许可。不得缓存先前通过的回执。

回执只核对检查时刻的已记录证据。它没有签名，没有独立的持有人身份或交易授权效力，也不会撤销在途许可。外部签发方仍须独立处理身份、逐址筛查、业务审批、版本切换与执行时校验。提供接口不代表外部签发方已接入。

### 离线试点与异常处理

仓库中的 `scripts/credential-pilot/issuance.mjs` 通过受信适配器接收 POST 的结果。它不负责部署网络连接或获取后台凭据。`checkIssuance` 每次生成 32 字节新随机数，将小写十六进制表示记为 `randomHex`。对 `JSON.stringify(["issuance-check.v1", scopeDigest, randomHex])` 的 UTF-8 字节计算 SHA-256 即得挑战摘要。服务端将收到的挑战摘要纳入回执摘要，不保存或消费该挑战。`matchesTranscript` 只用于离线核对已有报文。业务挑战、HTTP nonce 和持有人出示凭证时的挑战应分开管理。

- 试点只接受 POST 的 20 个精确字段，不接受 GET 回执或未协商的字段扩展。根和区块哈希需为 `0x` 加 64 位非零值的小写十六进制。请求到期时间使用毫秒对齐的 `Z` 格式。后端可返回六位小数，试点按微秒比较时刻，摘要复算时保留原字符串。
- 在线检查函数的本地耗时须小于配置上限，最长 5 秒。服务端 `checked_at` 必须落在本次发送与接收的本地毫秒时间范围内。接收时重新计算下一次 07:17 UTC，不能接受跨越计划时点的旧回执。试点的一小时资格签发如果超过数据或计划截止时间，本次会失败。后端不会自行缩短申请期限。
- 旧服务缺少新路由会返回 404 或 405，旧数据库没有尝试表会停止签发检查，旧清单缺少观察时点或文档摘要也会停止。普通筛查仍按原协议处理。不要在检查失败后改用 `/ready`、GET 健康状态、历史成功回执或地址的零分作为放行依据。
- 参数错误或字段重复时可收到 422，身份、签名或防重放失败可收到 401 或 403。限流、超时、服务故障和连接中断也应拒发。异常响应未必含回执。遇到 `data_version_mismatch`、`policy_version_mismatch` 或 `invalid_issuance_window` 时重新完成受影响的业务核查，再发起新的挑战。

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
