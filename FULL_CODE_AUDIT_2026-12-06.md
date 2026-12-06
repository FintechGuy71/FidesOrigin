# FidesOrigin 全仓深度代码审计报告

- 审计日期：2026-12-06
- 范围：`apps/`、`packages/`、`backend/`、`data-publisher/`、`data-sync/`、`forta-agents/`、根构建脚本、锁文件、容器/Kubernetes 配置及 CI/CD 工作流。
- 维度：认证授权、输入边界、SSRF/注入/密钥、状态一致性、并发与重试、资源上限、错误传播、部署真实性与可维护性。
- 定位约定：以下行号均指**修复后的当前工作区**，用于定位修复或遗留实现；原始缺陷可通过 Git diff 对照。
- 边界：未把 `node_modules`、构建缓存和第三方压缩静态库重复计作自研源码。自动化测试不能替代第三方形式化验证、生产渗透测试或多签操作审计。

## 结论

原报告登记 **62 项**：严重 2、高 22、中 30、低 8。当前 **61 项已修复并通过回归验证，1 项历史 Lite 合约已明确禁用**；合约 EIP-170 超限和 elliptic 依赖路径两项剩余问题均已解决。修复过程中新增的解码偏移、部署兼容性与干净环境测试问题也已补充回归。
代码修复已通过 PR #182、#183 合并并完成本地、完整工作区及云端检查，主网站、备用网站和 API 的生产部署均绑定代码提交 `a8c40dbc` 且已验收。**真实链上、Python 后端的提交级发布、Kubernetes 和 SDK 签名发布并未完成**，线上证据和具体阻塞条件见文末，不能以本地模拟链、上游健康检查或 Vercel READY 替代这些发布边界。

## 逐项发现（按严重程度排序）

| ID | 文件与行号 | 影响范围 | 根因 | 修复方案与状态 |
|---|---|---|---|---|
| C-01 | `backend/app/core/security.py:190` | 刷新令牌重放可维持管理会话。 | 旧 JTI 检查、删除和替换分离，且存储异常可能形成可重试的已签名令牌。 | Redis Lua 原子消费旧 JTI，签发前持久化；存储不可用和重放均失败关闭。 **已修复**。 |
| C-02 | `apps/contracts/contracts/RiskOracleConsensus.sol:248` | 被撤销预言机仍可左右风险分和制裁状态。 | 累计票数未按当前授权集合重算。 | 共识统计仅遍历当前授权预言机，并保留有效最低阈值；补充撤权回归。 **已修复**。 |
| H-01 | `backend/app/controllers/auth.py:204` | 并发密码猜测可绕过预检锁定上限。 | 先查锁再校验再递增存在 TOCTOU。 | 在昂贵密码校验前原子预留次数；Redis Lua 与内存路径均有并发测试。 **已修复**。 |
| H-02 | `backend/app/core/security.py:159` | 令牌旋转与撤销并发时可能遗留新 JTI。 | 先 SMEMBERS 再分批 DEL 不是串行化撤销。 | 在单个 Redis 脚本中删除族成员和族集合，补充旋转/撤销竞态测试。 **已修复**。 |
| H-03 | `backend/app/core/security.py:909` | 攻击者可更换随机 API key 重置登录限流桶。 | 外层限流使用可伪造凭据而不是稳定客户端边界。 | 认证入口按客户端 IP 限流，受信代理再解析转发地址。 **已修复**。 |
| H-04 | `backend/app/core/security.py:869` | 伪造转发头或代理网段可污染限流来源。 | 仅支持精确 IP，未严格验证地址与 CIDR。 | 使用 ipaddress 校验网络和转发 IP，非法值回退到直连对端。 **已修复**。 |
| H-05 | `backend/app/services/blockscout_service.py:134` | 白名单主机重定向可把授权请求带向内网或非信任域。 | 只验证初始 URL，未约束重定向。 | 关闭自动重定向，保留拼接后的主机白名单检查。 **已修复**。 |
| H-06 | `backend/app/services/cache_service.py:324` | 锁过期后，旧持有者可删除新持有者的锁。 | 释放操作不校验所有权。 | 随机所有权令牌加 Lua 比较后删除。 **已修复**。 |
| H-07 | `apps/api/api/_middleware/rateLimit.js:142` | 计数永不过期或实例间限流失效。 | INCR 与 EXPIRE 非原子，且可能只处理首次计数。 | Lua 中原子递增并设置窗口 TTL。 **已修复**。 |
| H-08 | `apps/api/api/_lib/utils.js:485` | 多个 serverless 实例写规则时可出现丢失更新。 | 无跨实例互斥，锁释放也缺少所有权校验。 | NX/EX 获取锁、随机令牌和原子释放；锁失败向上传播。 **已修复**。 |
| H-09 | `apps/contracts/contracts/FidesOriginTimelock.sol:140` | 退出紧急状态后旧紧急操作仍可执行。 | 模式切换没有清理专用紧急时间戳。 | 退出时逐项取消已排程紧急操作，保留正常状态机并加测试。 **已修复**。 |
| H-10 | `.github/workflows/visual-regression.yml:74` | 分支名可插入 shell 并篡改 CI。 | GitHub 表达式直接插值进 run 脚本。 | 经环境变量传递分支名并使用 shell 引号。 **已修复**。 |
| H-11 | `.github/workflows/publish-sdk.yml:44` | 未签名或伪造标签可触发供应链发布。 | 仅判断 annotated tag，且安装未锁定依赖。 | 导入受控公钥并真实验签，使用 frozen lockfile 和发布前测试。 **已修复**。 |
| H-12 | `k8s/deployment.yaml:57` | Pod 环境泄漏可直接暴露链上签名私钥。 | 以 Secret env 注入长期明文私钥。 | 移除私钥注入，要求 KMS/Vault 签名和最小权限凭据。 **已修复**。 |
| H-13 | `packages/sdk/src/client.ts:280` | 写请求超时或 5xx 后重放可重复创建、更新或删除。 | 网络错误统一重试，未按 HTTP 幂等性区分。 | 默认只重试 GET/HEAD/OPTIONS；服务端响应和写操作不盲目重放。 **已修复**。 |
| H-14 | `packages/sdk/src/websocket.ts:100` | 调用方在认证/订阅尚未建立时就发送数据。 | 底层 socket open 即 resolve connected。 | 等待服务端 connected 事件完成握手，并清理过期回调。 **已修复**。 |
| H-15 | `packages/sdk/on-chain/src/compliance.ts:158` | HOLD 交易可能被当成成功放行。 | 仅排除 BLOCK，未覆盖 HOLD。 | 只有 ALLOW/FLAG 视为成功，HOLD 与未知枚举均不当作成功。 **已修复**。 |
| H-16 | `data-sync/src/utils/nonceManager.js:41` | 首次获取 nonce 或批量分配可永久自等待。 | 持锁后调用会再次获取同一把锁的 initialize。 | 锁外初始化，锁内只分配；增加首次及并发唯一性测试。 **已修复**。 |
| H-17 | `data-publisher/src/publisher.ts:281` | 重复初始化可导致重复订阅、重复链上写入。 | 异步初始化没有单航班。 | 复用初始化 Promise，成功后才保留 initialized 状态。 **已修复**。 |
| H-18 | `data-publisher/src/publisher.ts:529` | RPC 读失败时会把旧档案误判为不存在并覆写。 | 读取异常被当作数据差异。 | 读取失败中止写入；重试保留原始消息参数。 **已修复**。 |
| H-19 | `apps/web/components/legacy/AddressCheck.tsx:8` | UNKNOWN/查询失败显示绿色安全，可能误导放行。 | 未把未知状态与低风险状态分离。 | 共享风险展示模型对未知、错误和服务降级使用非安全语义。 **已修复**。 |
| H-20 | `backend/app/services/risk_engine_service.py:205` | 跨链交易历史可错误抬高或稀释风险评分。 | 频率与大额策略漏掉 chain 过滤。 | 策略查询限定链；阈值转 Decimal 并校验。 **已修复**。 |
| H-21 | `packages/sdk/src/utils.ts:258` | 不可信配置合并可触发原型污染。 | 深合并未过滤危险对象键。 | 拒绝 __proto__/constructor/prototype，并补充嵌套对象回归测试。 **已修复**。 |
| U-01 | `apps/contracts/contracts/ComplianceEngine.sol:217`、`RiskOracle.sol:259`、`scripts/check-bytecode-size.js:6` | 原 ComplianceEngine=27162、RiskOracle=27506 字节，超过 EIP-170，真实网络部署会失败。 | 继承与函数集中在单一 runtime，本地允许超大合约掩盖了限制。 | 拆分为无状态链接库并保留原代理存储槽、权限和返回语义。最终 CE=23804、RO=24500 字节；34 个部署产物均 ≤24576，构建强制门禁和升级回归通过。 **已修复**。 |
| M-01 | `backend/app/services/cache_service.py:39` | 长期运行内存增长、NX 失败污染缓存。 | L1 无容量限制，失败写入也更新本地值。 | 有界 LRU、TTL 清理，只有 Redis NX 成功才更新本地。 **已修复**。 |
| M-02 | `backend/app/repositories/address_repository.py:259` | 匿名或跨链举报被错误去重，多结果查询还可能报错。 | 查询缺链和匿名身份边界。 | 按地址、链、举报人（含 NULL）去重并 limit 1。 **已修复**。 |
| M-03 | `backend/app/repositories/transaction_repository.py:85` | 非法、负数、NaN 或小数额被当成零或错误入账。 | 金额异常统一吞掉并归零。 | 要求有限、非负、整数 wei，验证失败保留异常链。 **已修复**。 |
| M-04 | `backend/app/repositories/rule_repository.py:83` | 同名规则并发写入返回数据库 500。 | 唯一约束冲突未转换为业务异常。 | 回滚失败事务并映射 ConflictException。 **已修复**。 |
| M-05 | `backend/app/services/risk_sync_service.py:345` | 链上确认回写会清空风险证据和复核状态。 | 同步确认错误地构造空分析结果。 | 确认时保留已有 factors、tags 和 review 状态。 **已修复**。 |
| M-06 | `backend/app/services/risk_engine_service.py:400` | 策略溢出、NaN 或权重可导致评分越过 0–100。 | 统一入口未执行有限性与边界检查。 | 拒绝非有限值并钳制结果；合法的零值不再被默认阈值覆盖。 **已修复**。 |
| M-07 | `backend/app/schemas.py:231` | 零值、负数、非数值阈值可导致除零或永久误报。 | 数据库枚举和策略参数未在入口验证。 | 统一规则枚举，按策略验证有限正数阈值。 **已修复**。 |
| M-08 | `backend/app/controllers/transactions.py:58` | 非法链名进入查询与风险分析，产生不可解释结果。 | 控制器依赖未覆盖的隐式约束。 | 对查询、详情、列表统一使用链白名单。 **已修复**。 |
| M-09 | `backend/app/main.py:429` | Redis 未连接仍报告 ready，流量进入 degraded 实例。 | 软缓存 miss 被误当成健康检查成功。 | readiness 检查真实连接和 PING 往返。 **已修复**。 |
| M-10 | `backend/app/config.py:40` | 显式 DATABASE_URL 被忽略，TLS 配置可能连接到错误数据库。 | 主机/密码拼接覆盖了部署 URL。 | 优先使用显式 URL；内置 PostgreSQL 与托管 TLS 配置分离。 **已修复**。 |
| M-11 | `backend/app/validators.py:134` | 布尔、NaN、Infinity 被当作合法风险分。 | 只检查 Python 数值类型与上下界。 | 显式拒绝布尔和非有限数。 **已修复**。 |
| M-12 | `apps/api/api/_lib/utils.js:729` | 非法 JSON 被静默改为空对象，导致错误业务写入。 | 解析失败被宽泛异常兜底吞掉。 | 非法 JSON 返回 400；合法空 body 才使用空对象。 **已修复**。 |
| M-13 | `apps/api/api/_lib/utils.js:212` | 一次上游超时会触发两套重试并放大流量。 | timeout 回调和 error 回调都安排重试。 | 统一由 error 路径重试。 **已修复**。 |
| M-14 | `apps/api/api/risk-sync.js:233` | 多个实例同时刷新缓存，导致不必要上游调用与写竞争。 | 刷新路径无互斥。 | 添加刷新锁并在不可用时保留旧缓存。 **已修复**。 |
| M-15 | `apps/api/openapi.yaml:1` | 生成的客户端与真实规则、链、指标接口不一致。 | 规范保留旧模型。 | 按当前实现更新结构和枚举，并用 YAML 解析器验证。 **已修复**。 |
| M-16 | `packages/sdk/src/error.ts:83` | 调用方无法基于真实 HTTP 状态做降级或重试决策。 | 错误对象丢失 status。 | 保留 HTTP status 并在消息中安全截断、脱敏响应。 **已修复**。 |
| M-17 | `packages/sdk/src/client.ts:613` | SDK 规则类型与后端数据库枚举不一致。 | 客户端原样透传旧类型。 | 兼容别名并归一化为后端枚举，未知类型提前拒绝。 **已修复**。 |
| M-19 | `data-sync/src/services/resilientDownload.js:11` | 超大响应、并发写入及跨域重定向可破坏缓存或泄漏凭据。 | 下载无硬上限、目标锁和完整 origin 检查。 | 流式大小限制、独占目标锁、摘要验证；scheme/host/port 变化均剥离凭据。 **已修复**。 |
| M-20 | `data-sync/scripts/daily-sync.js:108` | 每日同步调用不存在的 Merkle 更新入口，或在无签名能力时假报成功。 | ABI 未使用现役 oracle 方法，初始化未强制校验签名能力。 | 接入 KMS signer 并修正共享模块路径，使用 updateMerkleRootFromOracle；非 dry-run 缺签名时失败关闭。 **已修复**。 |
| M-21 | `data-publisher/src/kms-key-manager.ts:30` | KMS 签名可能缺少 EIP-155 链域或生成错误交易。 | 签名/序列化未统一携带 chainId。 | 使用链 ID 构建标准 EIP-155 签名并校验恢复地址。 **已修复**。 |
| M-22 | `apps/web/lib/authed-fetch.ts:1` | 并发 401 触发多次刷新，互相使会话失效。 | 各请求独立刷新令牌。 | 共享单航班刷新，失败统一清理并重试一次。 **已修复**。 |
| M-23 | `apps/web/public/admin/admin.js:1646` | 慢请求叠加轮询造成乱序更新和资源浪费。 | 固定间隔不看在途请求。 | 请求完成后调度下一轮，停止后不再排队。 **已修复**。 |
| M-24 | `apps/mempool-watcher/src/watcher.ts:28` | 重连无法取消、回调上下文错误或异步异常遗漏。 | 定时器生命周期和 Promise 错误未管理。 | 按 provider 管理可取消定时器，保留原回调 this 并显式处理异常。 **已修复**。 |
| M-25 | `apps/mempool-watcher/tsconfig.json:10` | 包声明的 dist/index.js 不存在，无法作为服务启动。 | noEmit 阻止产物，且缺启动入口。 | 补显式环境校验入口、优雅停止和真实 CommonJS 构建产物。 **已修复**。 |
| M-26 | `apps/subgraph/src/mappings/quarantineVault.ts:10` | 链上冻结事件不会形成可查询实体。 | schema 与事件映射不完整。 | 补充冻结字段、实体保存及事件映射。 **已修复**。 |
| M-27 | `forta-agents/fidesorigin-monitor/src/agent.ts:74` | bytes32 被显示为十六进制，告警文本不可读。 | 未执行 ABI bytes32 字符串解码。 | 使用 ethers decodeBytes32String，并保留非法输入兜底。 **已修复**。 |
| M-28 | `backend/nginx.conf:167` | WebSocket 路由被代理到不存在的路径。 | Nginx location 与实际 stream 路由不一致。 | 对齐 /api/v1/monitor/stream。 **已修复**。 |
| M-29 | `data-sync/Dockerfile:12` | 镜像缺启动命令或 Prisma client，健康检查永远成功假象。 | 生产安装跳过 CLI，健康检查只打印文本。 | 锁定安装后生成 client，再裁剪开发依赖；使用真实 HTTP 健康检查。 **已修复**。 |
| M-30 | `Dockerfile:4` | 旧运行时或漂移基础镜像引入供应链和兼容性风险。 | 默认基础镜像未要求 digest，且注释声称已固定。 | 统一 Node 22，要求发布流程提供已验证 digest；本地默认值不再宣称不可变。 **已修复**。 |
| R-01 | `apps/contracts/contracts/RiskOracleLite.sol:279` | RISK_SCORING/TRANSACTION_CHECK 的结果只标记 fulfilled，没有更新档案。 | 历史 Lite 合约解码后未持久化结果，且请求类型不含目标地址。 | 该文件已标记 DEPRECATED，禁止作为新集成权威实现；若必须启用，应重新设计请求载荷与状态转换，不能沿用当前 Lite 接口。 **遗留限制：不用于新部署**。 |
| L-01 | `apps/contracts/contracts/QuarantineVault.sol:375` | 零金额记录制造无意义链上状态。 | 隔离输入缺少金额边界。 | 零金额、零地址均明确 revert。 **已修复**。 |
| L-02 | `apps/contracts/contracts/layer3/PolicyEngineV2.sol:47` | 非法分数区间导致规则永不命中或越界命中。 | 输入范围未约束。 | 要求 min≤max≤100。 **已修复**。 |
| L-03 | `apps/contracts/contracts/layer3/RiskRegistryV3.sol:46` | 非法 tier 污染下游枚举解码。 | 只验证分数，未验证 tier。 | 限制 tier 到已知枚举，并限制热档案容量。 **已修复**。 |
| L-04 | `apps/guard-sdk/src/index.ts:44` | 链上返回类型不明确，解析错误可延迟到运行时。 | 显式 any 掩盖 ABI 边界。 | 定义数值和 tags 结构类型，保留未知枚举兜底。 **已修复**。 |
| L-05 | `backend/requirements-dev.txt:2` | CI 测试环境缺 pytest 等工具，生产与开发依赖职责混杂。 | 测试依赖未独立声明。 | 开发依赖显式继承生产依赖，CI 安装 requirements-dev。 **已修复**。 |
| L-06 | `apps/subgraph/src/mappings/complianceEngine.ts:46` | 静态检查失效使索引逻辑缺少基础质量门禁。 | 缺 ESLint 配置及可维护性问题。 | 补 lint 配置、清理无效赋值并保留 graph 编译验证。 **已修复**。 |
| L-07 | `apps/web/i18n/metrics.generated.ts:3` | 页面生成数据时间戳陈旧。 | 生成文件未随当前数据刷新。 | 通过项目指标脚本重新生成，数值沿用实际公开统计返回。 **已修复**。 |
| U-02 | `apps/contracts/package.json:18`、`pnpm-workspace.yaml:27` | 旧开发工具链经传递依赖引入 elliptic 低危公告。 | Hardhat 2 及冗余 toolbox、旧覆盖率和 TypeChain 插件扩大了依赖面。 | 升级并最小化为 Hardhat 3 工具链，移除不兼容的旧插件与重复锁文件，CI 统一根 pnpm 冻结锁。elliptic 已无依赖路径，生产及全量开发依赖审计均无已知漏洞。 **已修复**。 |

## 最终复核中补充的修复

| 文件与行号 | 影响与根因 | 修复与验证 |
|---|---|---|
| `apps/contracts/contracts/RiskOracleResponse.sol:218-236` | 地址数组首项读取了数组长度，可能把 `0x…02` 当作真实账户进入制裁更新队列；这是拆分响应解码时引入的偏移错误。 | 首个元素偏移修正为 `0x60`；精确地址、空响应、截断、非法偏移、超长数组和非规范高位地址测试全部通过。 |
| `apps/contracts/contracts/ComplianceViews.sol:374-403` | 体积拆分时低风险返回原因的条件写反，可能破坏历史记录与调用方语义。 | 恢复低风险 `Low risk` 和原始高风险原因；计数、事件、历史记录及 UUPS 升级回归通过。 |
| `apps/contracts/contracts/RiskOracleResponse.sol:177-216` | 辅助库外部函数直接使用命名枚举时，ethers 无法可靠解析 ABI。 | `process`、`defaultSource` 对外采用明确的 uint8 表示，内部显式转换；响应解码、上限及未知类型测试通过。 |
| `apps/contracts/contracts/RiskOracleQueue.sol:9` | 队列库别名误从动态数组长度槽开始，导致 `maxSize=0`，任何入队都可能 `QueueFull`，队列无法处理。 | 别名改为实际 `queueHead` 槽，保持存储布局不变；公开字段与库字段同值断言、入队和逐条消费测试通过。 |
| `apps/contracts/contracts/RiskOracle.sol:141`、`RiskOracleConsensus.sol:265`、`RiskOracleLite.sol:256` | 预言机提交、队列及回调入口存在外部调用后的状态写入与潜在重入边界。 | 复用已有重入状态变量补齐入口，时间戳在外部调用前更新；恶意 Registry 回调测试确认只执行一次。批量释放已有 `nonReentrant`，恶意接收方测试确认不存在重复释放。 |
| `apps/contracts/contracts/RiskOracleStorage.sol:107` | 云端 Slither 首轮检出 1 个 High：`queueCount` 未显式初始化。 | 显式初始化为零，语义不变；云端 Slither 已确认 Critical=0、High=0。其余 Medium 项逐项复核，未将已有保护、无用返回值或预期哨兵比较误报为漏洞。 |
| `apps/contracts/scripts/lib/hardhat-runtime.cjs:1`、`deploy-full.js:44`、`scripts/lib/proxy.cjs:1` | Hardhat 2 全局对象、错误绑定构造函数及旧哈希 Buffer 接口会阻断部署或误报成功。 | 显式网络连接和升级工厂，保留 Wallet 静态方法；用 ethers 原生 ERC-1967 槽位读取验证代理实现。本地完整部署与角色、代码、facet 冒烟断言通过。 |
| `apps/contracts/scripts/deploy-riskoracle-lite-sepolia.js:14`、其余标记 DEPRECATED 的旧脚本 | 废弃脚本仍可误操作旧地址；历史 Lite 的不支持请求可能形成虚假成功。 | 不支持的请求类型直接 `InvalidRequestType`；旧部署、升级入口启动即失败。现役预言机脚本要求真实非零订阅 ID、链 ID 和合约代码检查。 |
| `data-sync/package.json:16` | `--ignore-scripts` 干净安装后直接测试会因 Prisma client 未生成而失败。 | 增加 `pretest=prisma generate`，从零依赖安装后 116 项测试通过。 |
| `apps/api/api/_lib/utils.js:46` | 备用生产域名的统计请求经重写到 API 后被 CORS 白名单拒绝，页面只能显示缓存快照。 | 仅加入已确认的 `https://repo-opal-mu.vercel.app`，不放开任意预览或伪造域名；增加允许、预览拒绝和伪造域名拒绝回归。 |

## 新增或扩充的回归验证

- `backend/tests/test_full_audit_regressions.py`：限流、CIDR、缓存锁、L1/NX、登录并发、规则阈值、非法金额、同步证据保留、显式数据库 URL、刷新令牌撤销/旋转竞态。
- `apps/contracts/test/FidesOriginTimelock.test.js`、`RiskOracle.test.js`：退出紧急模式取消操作、撤权票与零阈值防护。
- `apps/contracts/test/DeploymentRefactor.test.js`、`DeploymentScriptSafety.test.js`、`RiskOracleLite.test.js`：链接库存储与语义、响应边界、ERC-1967 实现读取、真实订阅边界、废弃脚本退出及隔离链完整部署。
- `apps/contracts/test/ReentrancyBoundaries.test.js`：恶意接收方与 Registry 回调，验证批量释放只执行一次、预言机响应与队列只消费一次。
- `apps/api/test/remediation.test.js`：备用生产域名允许、预览域名和伪造域名拒绝。
- `data-sync/test/nonce-manager.test.js`、`resilientDownload.security.test.js`：首次/并发 nonce、超大下载、目标互斥、跨域凭据。
- `packages/sdk/src/client.test.ts`、`websocket.test.ts`、`utils.test.ts`：幂等重试、握手、危险参数。
- `apps/web/lib/authed-fetch.test.ts`、`risk-presentation.test.ts`：401 单航班、未知风险非安全展示。
- `apps/mempool-watcher/src/watcher.test.ts`：关闭后重连、保留原回调、停止时取消定时器。
- `apps/contracts/scripts/check-bytecode-size.js`：每次合约构建均检查所有部署 runtime artifact 的 EIP-170 上限，不再只验证本地功能测试。

## 本地与发布分支验证证据

| 范围 | 当前实测结果 |
|---|---|
| 后端（隔离的真实 PostgreSQL 19，测试后已停止） | 160 passed；生产代码 Ruff F/B/E9（排除 FastAPI `Depends` 惯用的 B008）通过；pip-audit 无已知漏洞。原工作区与远端整合分支均通过。 |
| 智能合约 | 468 passing（含恶意接收方与 Registry 重入攻击）；34 个部署产物全部 ≤24576 字节；CE=23804、RO=24500；Hardhat 3 编译、类型检查、升级和本地完整部署通过。 |
| data-sync | 116 passed；Prisma client 生成通过；JavaScript 直接运行，无独立编译脚本；npm 安装审计无已知漏洞。 |
| data-publisher | 77 passed；TypeScript/Jest 构建通过；发布分支独立安装后复验通过。 |
| API | 16 passed。 |
| SDK | 24 passed；tsup 与声明文件构建通过。 |
| shared / on-chain SDK | 各 24 / 4 passed。 |
| 管理台专项 | 4 passed（401 单航班、UNKNOWN 风险展示）。 |
| mempool-watcher | 4 passed；lint、typecheck、build、audit 通过。 |
| Subgraph | ESLint、codegen、graph build 通过。 |
| guard-sdk | lint、tsc 构建通过；仓库没有独立测试文件，未将其计作有测试覆盖。 |
| 根工作区（远端整合分支） | 9 个测试任务、8 个 lint 任务、8 个 typecheck 任务、10 个构建任务全部通过；冻结锁文件安装通过。 |
| 根依赖 | 生产及全量开发依赖扫描均无已知漏洞；elliptic 已无依赖路径。 |

## 部署状态与真实阻塞条件

**主网站、备用网站和 API 已完成生产发布并验证；真实链上、Python 后端的提交级发布、Kubernetes 及 SDK 签名发布未完成。** 代码修复通过 PR [#182](https://github.com/FintechGuy71/FidesOrigin/pull/182)、[#183](https://github.com/FintechGuy71/FidesOrigin/pull/183) 合并，验证时的代码提交为 `a8c40dbcde80a4a0f250069f91b51c6b22e37dd1`；本报告后续文档合并不改变运行逻辑。

| 目标 | 已观测的生产结果 |
|---|---|
| 主网站 `https://fidesorigin.com` | Vercel 部署 `dpl_52kd4Aa7c5xHddNtR57BxgJwwSMi` 为 READY，绑定 `a8c40dbc`；`/`、`/docs`、`/verification` 均返回 200。真实浏览器同时获得 API、Subgraph 的 200 响应并显示 `Live verified`，无请求失败或 JavaScript 错误。 |
| 备用网站 `https://repo-opal-mu.vercel.app` | 部署 `dpl_6Ua1X1m54MPbYSiHjT1DtANjHydX` 为 READY，绑定 `a8c40dbc`；完成与主站相同的页面和实时数据验收。PR #183 仅补充此唯一备用生产域名的 CORS 许可，预览和伪造域名仍拒绝。 |
| API `https://fidesorigin-api.vercel.app` | 部署 `dpl_CKhGV14LjLtJPiHHp5phFqF5sUns` 为 READY，绑定 `a8c40dbc`；`/api/v1/public/stats` 返回 200 和实时 JSON。验收时风险地址总数 5348、高风险 264、监控交易和今日拦截均为 0；实时数值可能随后续数据变化。 |
| `www.fidesorigin.com` | 首页、文档可访问，使用主站规范地址。Cloudflare 根域名保持代理 A 记录 `76.76.21.21`，`www` 保持到根域名的代理 CNAME，未修改 DNS。 |
| 运行时可观测性 | 上线检查时三个 Vercel 项目最近 15 分钟的运行时错误扫描均未发现错误；未配置 log drains，长期日志留存与告警仍是可观测性缺口。 |
| Python 上游 | `https://fidesorigin-backend.onrender.com/health` 返回 `healthy`、`version=2.0.0`；GitHub 外部部署记录连续两次查询遇到网络失败，因此只能证明上游健康，**不能独立证明对应提交已在 Render 发布**。 |

仍未完成的发布及所需条件如下：

1. **真实链上未发布，未发送任何真实链上交易。** 本地 Hardhat 完整部署不等于 Sepolia 或主网上线。仍需受控 RPC、KMS/Vault 签名能力、签名角色与余额、有效 Chainlink 订阅及多签/时间锁治理审批；`subscriptionId=0` 已被禁止。当前环境没有 KMS/Vault 配置，明文密钥路径不得冒充生产签名方案；主网发布不在当前授权范围内。
2. **SDK 未做签名公开发布。** 需要配置 `RELEASE_GPG_PUBLIC_KEY` 和受控签名标签，不能用普通 annotated tag 替代密码学验签。
3. **Docker/Kubernetes 未上线。** 当前本机没有 Docker，也没有受控集群 context、镜像仓库权限和已验证镜像 digest，未宣称容器或集群已上线。
4. 受保护预览中的缓存快照来自来源访问控制；未为验证关闭 SSO。生产主站与备用站已独立验证实时 API 和 Subgraph 状态，不用受保护预览的快照代替生产验收。

## 验证边界与后续建议

- 云端 Slither 已通过，确认 Critical=0、High=0；本机未直接运行该工具。本机未安装 Docker，因此未执行本地容器构建或镜像扫描。
- 未执行真实 Redis Cluster、云 KMS、托管 PostgreSQL TLS、Kubernetes 或 Chainlink 的端到端演练。上述环境不能由 mock、本地 PostgreSQL 或模拟链结果替代。
- 历史 Python 测试文件风格债务未全仓机械重排；生产代码执行关键静态检查，未把 FastAPI `Depends` 的 B008 惯用法误报为业务漏洞。
- Solhint 为 0 errors；global import、gas/style、assembly/low-level/reentrancy 模式告警保留供后续审计，不机械等同于独立漏洞。
- Subgraph 编译提示可对适合的历史实体使用 immutable 优化；属于后续性能优化，不影响本次构建正确性。
- 保留用户原有未跟踪项 `apps/web/package-lock.json`、`apps/web/test-results/`，未将其纳入修复或发布提交。

## Sepolia 受控发布补充复核（2026-12-06）

### 结论与边界

本轮应要求继续尝试 KMS/Vault、Chainlink Functions 和多签治理前置条件核查及受控发布。实际仅完成**只读预检、验收入口修复和阻塞证据留存**；未发送任何链上交易，未修改链上合约，也未创建 KMS 密钥、Chainlink 订阅或 Safe 审批。以下属于部署运行态复核，不改写原 62 项代码问题的统计。

既有 Sepolia 部署的只读回读为 **22 passed / 0 failed**，覆盖链 ID、合约代码存在性、3 个 ERC-1967 实现地址、非零 Merkle 根及更新时间、角色接线、6 个 Diamond facet 和 79 个唯一选择器。**这些结果只证明既有部署与当前地址注册表一致，不证明本轮审计修复代码已经上链，也不代表受控发布完成。**

### 本轮确认并修复的验收问题

| 文件与行号 | 影响与根因 | 修复与验证 |
|---|---|---|
| `apps/contracts/scripts/verify-onchain-readonly.js:19-25、50-56` | 干净检出中，只读脚本在完成部分 RPC 请求后读取未纳入版本库的 `apps/contracts/deployments/sepolia-latest.json`，导致无法完成角色检查和生成报告。 | 改为显式接收公开的 `TESTNET_ADMIN_ADDRESS`，在发起网络请求前校验；不再依赖另一次部署留下的本地文件。 |
| `apps/contracts/test/DeploymentScriptSafety.test.js:19-35` | 缺少对上述干净环境依赖和非法管理员地址的回归覆盖。 | 新增缺参快速失败测试及禁止重新引入忽略文件依赖的检查；专项 4 passing，PR 全部 13 项检查和 3 个预览部署通过。 |

修复通过 PR [#185](https://github.com/FintechGuy71/FidesOrigin/pull/185) 合并，主分支提交为 `589a37ae79dacd33fad1a4b3851cda4e4dd0e903`；合并后的网站和 API 生产部署保持 READY。

### 运行态发现与真实阻塞条件

| 领域 | 已确认事实与影响 | 继续发布所需条件 |
|---|---|---|
| 受控签名 | 当前进程没有 AWS KMS、Vault 或部署签名角色配置。当前可调用的 Vercel KMS 创建接口算法枚举不含以太坊交易所需的 secp256k1，未创建不兼容密钥。每日同步曾成功不代表拥有部署权限；[最近一次失败运行](https://github.com/FintechGuy71/FidesOrigin/actions/runs/47650531160)在测试阶段终止，实际 KMS 同步步骤被跳过。 | 独立 AWS KMS `ECC_SECG_P256K1` 部署密钥，最小化 `GetPublicKey`/`Sign` 权限、公开部署地址及 Sepolia ETH。不得把每日预言机同步权限直接当作合约部署或治理授权。 |
| Chainlink Functions | 历史 `RiskOracle`（`0x33B843aEd03B2907236cD379e3B1ac2e4DE7E4dd`）的 `subscriptionId=0`，所有者为旧 EOA；当前注册表的 `RiskOracle` 仍为未部署。没有可复用的有效订阅。 | 真实非零 Functions 订阅 ID、订阅所有者授权及 LINK 余额。新合约部署后，还必须由订阅所有者将其添加为 consumer，不能只填写订阅 ID 就声称已激活。 |
| 多签与时间锁治理 | `0x5F6Ae278e7a62E64F9F467a91B693f372b84a374` 的链上代码长度为 0，属于 EOA；只读调用确认其仍持有 `RiskRegistry`、`MerkleRiskRegistry`、`PolicyEngine`、`ComplianceEngine` 和 `FidesOriginTimelock` 的 `DEFAULT_ADMIN_ROLE`。这是高优先级的运行态治理风险。 | 已验证 Safe 地址、至少 3 个独立所有者地址、阈值不低于 2，以及真实多签/时间锁审批与旧权限撤销。不得自行生成所有者并冒充独立审批。 |
| GitHub 部署保护 | 预检时 GitHub environments API 未列出 `sepolia` 环境；`.github/workflows/deploy-contracts.yml:46-52` 仍将明文 `DEPLOYER_PRIVATE_KEY` 映射为 `ADMIN_PRIVATE_KEY`，并只执行 `deploy-full.js`。该工作流没有成功运行记录，也不包含 RiskOracle consumer 激活。 | 在受控 `sepolia` 环境配置云凭据和审批，接入 secp256k1 KMS signer；补齐订阅验证、consumer 授权、治理提案、地址注册表更新及发布后回读。不得直接以现有明文密钥步骤冒充本次受控发布。 |

### 脱敏证据

- [既有 Sepolia 只读回读结果](docs/audit-evidence/2026-12-06/sepolia-readonly.json)：22 项通过，包含实际 RPC 读取结果和报告时间。
- [Sepolia 治理预检结果](docs/audit-evidence/2026-12-06/sepolia-governance-preflight.json)：明确 `status=blocked`、`transactionSubmitted=false`、Safe 缺失及旧 EOA 各角色未撤销情况。
- 证据只含公开链上地址、公开配置和只读结果，不含私钥、AWS 凭据、Vault token 或其他云秘密。

### 恢复执行的安全顺序

1. 云管理员在受控环境配置独立 secp256k1 部署密钥及最小权限，提供公开部署地址并准备 Sepolia ETH；不得在对话或仓库中粘贴私钥。
2. 提供 Safe 地址、所有者白名单、阈值及治理审批证据，同时提供真实 Functions 订阅 ID 和订阅所有者授权。
3. 先完成 KMS 部署工作流改造、隔离链测试和只读预检，再执行 Sepolia 签名部署；不得用本地模拟链结果替代真实签名发布。
4. 部署后完成 consumer 授权、治理提案/时间锁执行、旧 EOA 权限撤销和注册表更新，再运行只读回读并保存交易哈希、地址、角色及实现槽证据。
5. 主网仍不在当前授权范围内；上述步骤仅适用于 Sepolia。
