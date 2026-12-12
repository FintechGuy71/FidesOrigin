# 审查单元 09 收口：data-publisher 配置、密钥与运维

> 归档批次：`findings/46-unit09-data-publisher-config-secrets-ops.md`
> 日期：2026-12-10
> 范围：`data-publisher/`（`src/`、`scripts/`、`tests/`、`start.sh`、`deploy.sh`、`Dockerfile`、`docker-compose.yml`、`README.md`、`.env.example`）
> 上一批：`findings/45-network-unlock-batch.md`（网络约束更正 + 基础镜像 digest 固定）

---

## 零、方法与口径

本批只做两件事：

1. 对 `findings/09-data-publisher-config-secrets-ops.md` 的 **24 条**（1 P0 + 7 P1 + 8 P2 + 8 P3）逐条取证，给出定性。
2. 记录取证过程中**新发现**的 4 条缺陷，当场修复并实测。

取证手段（全部实测，不采信自述）：

| 手段 | 用途 |
|---|---|
| `tools.read` 逐行读取 | 取行号与代码原文 |
| `tsc` 把真实 `src/logger.ts` 编译到 scratch 后 `require` | 避免只凭复刻代码下结论 |
| 自建 `winston-transport` 探针 transport | 精确观测记录是否送达 `log()` |
| `tsc` / `jest` / `eslint` 全量 | 回归验证 |
| `.audit-backup-20261207` 快照比对 | 区分既有缺陷与本轮引入的回归 |

---

## 一、findings/09 原有 24 条逐条取证

结论：**23 条取证时已 FIXED，1 条（#22）为 PARTIAL 且本批补齐为 FIXED**。无 STILL_PRESENT，无 INVALID。

| # | 原条目 | 定性 | 证据 |
|---|---|---|---|
| 1 | P0 `start.sh` 宣告 DRY RUN 却从未 export `DRY_RUN` | FIXED | `start.sh` 现有 `export DRY_RUN="${DRY_RUN:-true}"`，横幅与实际行为一致 |
| 2 | P1 NODE_ENV 守卫失效 | FIXED | `config.ts` 的 `env` 默认 `production`；`isProductionLikeEnv()`；compose 与 Dockerfile 均设 `NODE_ENV=production` |
| 3 | P1 KMS 配置错误静默降级为明文 | FIXED | `config.ts` startup preflight 覆盖 aws / vault / azure / 未支持 provider |
| 4 | P1 Docker secrets 装饰性 | FIXED | `getSecret()` / `readSecretFile()`：文件优先，读不到或为空即硬错 |
| 5 | P1 三处部署路径 exec 不存在的 `dist/index.js` | FIXED | `start.sh` `ENTRYPOINT="dist/src/index.js"`；`deploy.sh` 的 systemd 与 PM2 两条路径均已改 |
| 6 | P1 `start.sh` 私钥拼进 `node -e` 程序串 | FIXED | 改走 stdin，并加 `^0x[0-9a-fA-F]{64}$` 校验 |
| 7 | P1 `start.sh --file` 先 shred 后校验 | FIXED | 改为服务成功启动后才销毁，且需显式 `--shred-key-file` |
| 8 | P1 `benchmark.ts` 默认 live 写链 | FIXED | `dryRun: true`；硬编码合约地址删除（改 `process.env.RISK_REGISTRY_ADDRESS \|\| ''`）；需 `--contract`；`getCode` 校验；`--live` 显式开关；`randomSanctions: false` |
| 9 | P2 空串环境变量静默禁用数据源 | FIXED | `rawEnv()` 把空/空白当未设 + `missingRequiredEnv` + preflight 一次性汇总 |
| 10 | P2 Prometheus basic auth 与 scrape 冲突 | FIXED | `prometheus-web-config.yml` 现为 `{}` 并附说明 |
| 11 | P2 `/metrics` `/health` 全接口裸奔 | FIXED | `config.monitor.host` 默认 `127.0.0.1`；`app.listen(port, host)`；`requireAuth` 中间件；compose 映射 `127.0.0.1:${MONITOR_PORT:-9090}:9090` |
| 12 | P2 Azure Key Vault 文档称支持却抛错 | FIXED | config preflight + `kms-key-manager.ts:562` + `key-manager.ts:72` 显式拒绝；`.env.example` Option D 标 NOT IMPLEMENTED |
| 13 | P2 KMS EIP-155 恢复分支不可达 | FIXED | `kms-key-manager.ts:377` 的 `for (let v = 27; v <= 28; v++)` 循环保留，但**循环体内已不含** `chainId * 2 + 35 + recId` 分支；`:373-376` 的 `[FIX 2026-12-08 P0]` 注释说明扁平签名只携带 parity、长度恒为 65 字节，EIP-155 的 chain 绑定由 ethers 在交易序列化阶段依 `tx.chainId` 重算 |
| 14 | P2 数值配置无范围校验 | FIXED | chainId > 0、gasLimit ≥ 21000、batchSize 1–1000、txInterval ≥ 0、MAX_FEE_PER_GAS > 0 |
| 15 | P2 `deploy.sh` 用 `export $(… \| xargs)` 破坏值 | FIXED | 改为 `set -a; . "$SCRIPT_DIR/.env"; set +a` |
| 16 | P2 基础镜像未固定 digest | FIXED | `data-publisher/Dockerfile` 已固定（前一批次），本批未再改动 |
| 17 | P3 `LOG_INCLUDE_STACKS` 是空开关 | FIXED | `shouldIncludeStacks()` 在 `deepRedact` 与 `redactFormat` 两处生效（本批 P1-B 修复后顶层 Error 的 stack 由 `redactFormat` 处理，仍调用同一函数） |
| 18 | P3 日志脱敏漏 KMS key id / Vault path | FIXED | `sensitiveKeys` 补入 `keyid`、`vaultpath` |
| 19 | P3 `deploy.sh` 仍要求 Node 18 | FIXED | 改为 `-lt 20` |
| 20 | P3 `npm run lint` 只覆盖 `src/` | FIXED | `eslint src/**/*.ts scripts/**/*.ts`；`eslint.config.mjs` 的 `files` 同步扩到 `scripts/**/*.ts` |
| 21 | P3 `benchmark.ts` CLI 参数无校验 | FIXED | `positiveInt()`；`value()` 拒绝缺失值与 `--` 开头；`default: throw new Error('Unknown flag')`；`outputPath` 默认 `process.cwd()` |
| 22 | P3 配置键无文档 | **PARTIAL → 本批 FIXED** | `.env.example` 早已补「Additional environment variables」段，但原报告 root cause 明确指出 README 完全没有 env-var 参考段，该半条**未做**。本批补齐，见 §三 |
| 23 | P3 `./logs` bind-mount 属主为 root | FIXED | compose 改命名卷 `publisher-logs:/app/logs`；`deploy.sh` 加 `mkdir -p logs; sudo chown 1001:1001 logs` |
| 24 | P3 `batch-sync.ts` 只看 `failedCount` | FIXED | 新增 `otherCount`，判定改为 `failedCount > 0 \|\| otherCount > 0 \|\| results.length === 0` → exit 1 |

---

## 二、本轮新发现

### [P1-A] `deepRedact` 丢弃 winston 的级别符号，data-publisher 的 282 处日志调用全部被 transport 静默丢弃

- **Location**：`data-publisher/src/logger.ts:7-50`（`redactFormat`）与 `:66-102`（`deepRedact`）
- **发现方式**：逐条核验 findings/09 的 #17 / #18 两条 P3 时，发现 `redactFormat` 返回的是 `deepRedact({ ...info })` —— 一个**重建**的对象，而 `deepRedact` 用 `Object.keys(obj)` 遍历，只复制字符串键。

#### 机制（三处 winston 源码实测）

| 位置 | 代码 | 作用 |
|---|---|---|
| `winston/lib/winston/logger.js:311-313` | `if (!info[LEVEL]) { info[LEVEL] = info.level; }` | 在 `format.transform` **之前**补齐级别符号 |
| `winston/lib/winston/logger.js:337` | `this.push(this.format.transform(info, this.format.options));` | push 的是 format 的**返回值** |
| `winston-transport/modern.js:80` | `if (!level \|\| this.levels[level] >= this.levels[info[LEVEL]])` | transport 用 `info[LEVEL]` 做级别过滤 |

重建后的对象没有级别符号 → `this.levels[undefined]` 为 `undefined` → `2 >= undefined` 为 `false` → **记录被丢弃**。

#### 实测一（复刻链，隔离变量）

自建 `winston-transport` 探针 transport，同时统计「到达 `_write`」与「到达 `log()`」：

| 配置 | 到达 `_write` | 到达 `log()` |
|---|---|---|
| 含 `redactFormat` | 4 | **0** |
| 去掉 `redactFormat` | 4 | 4 |

带 `redactFormat` 时 `info` 上残留的符号键只有 `Symbol(message)`（由 `json()` 在 `redactFormat` 之后补上），`Symbol(level)` 与 `Symbol(splat)` 均已丢失。

#### 实测二（真实模块，非复刻）

用 `tsc` 把 `data-publisher/src/logger.ts` 编译到 scratch，在 `NODE_ENV=production` + `KMS_PROVIDER=aws` + 占位 `KMS_KEY_ID` + 两个合法合约地址下跑通 config preflight，然后 `require` 真实 logger 并各打一条 info / warn / error：

```
stdout                = （零输出）
logs/combined.log     = 0 B
logs/error.log        = 0 B
logs/exceptions.log   = 0 B
logs/rejections.log   = 0 B
```

#### 异常路径是唯一幸存者

`winston-transport/modern.js:189-191` 的 `info.exception === true ||` 短路绕过了级别过滤。两条进程级通道实测均幸存：

| 触发方式 | 落盘 |
|---|---|
| `process.emit('uncaughtException', err)` | `logs/exceptions.log` = 2182 B |
| `Promise.reject(new Error(...))` | `logs/rejections.log` = 2146 B |
| 普通 `logger.info` / `warn` / `error` | `logs/combined.log` = 0 B、`logs/error.log` = 0 B |

即：**只有未捕获异常与未处理拒绝能被记录，业务日志 100% 丢失**。

#### 影响面

统计 `logger.(info|warn|error|debug|verbose|http)(` 与 `logger.log(`：**19 个文件、282 处调用**。生产环境的 `logs/error.log` 与 `logs/combined.log` 从未写入过任何字节。

这使 findings/09 的 #23（`./logs` bind-mount 属主）在修复前**实际不可观测** —— 属主问题被「一条日志都写不出来」完全掩盖。

#### 是否为本轮回归

**不是。** 快照 `.audit-backup-20261207/data-publisher/src/logger.ts` 的 `redactFormat` 与 `deepRedact` 与修复前完全一致。这是既有缺陷。

#### 修复

`data-publisher/src/logger.ts:43-47`，在 `return redacted` 之前重新挂回级别符号：

```ts
const levelSymbol = Symbol.for('level');
const levelValue = info[levelSymbol] ?? redacted.level;
if (levelValue !== undefined) {
  redacted[levelSymbol] = levelValue;
}
```

级别符号**刻意只挂这一个**：`Symbol.for('splat')` 携带未脱敏的原始 splat 参数，不复制。

#### 修复后实测（真实模块）

| 指标 | 修复前 | 修复后 |
|---|---|---|
| 4 条记录到达 `log()` | 0 | **4** |
| `logs/combined.log` | 0 B | **835 B** |
| `logs/error.log` | 0 B | **600 B** |
| `apiKey` / `keyId` / `vaultPath` | （无输出） | 全部 `***REDACTED***` |
| 明文泄漏探针值 | — | **无** |

#### 修复不引入新回归（实测）

| 场景 | 结果 |
|---|---|
| `logger.info('splat %s and %s', 'AAA', 'BBB')` | 记录正常送达；`info[Symbol.for('splat')]` 为 `undefined`（刻意不复制）；`%s` **未被插值** —— format 链里没有 `splat()`，这与本修复无关，属既有配置 |
| `logger.info('meta only', { a: 1 })` | 正常送达，`a: 1` 保留 |
| 敏感字段 | 仍全部 `***REDACTED***` |

> 安全注记：若日后有人在本 format 链的 `redactFormat()` **之后**加入 `splat()`，被刻意丢弃的原始 splat 参数会被重新展开且**未经脱敏**。这正是当前不复制 `Symbol.for('splat')` 的原因。

#### 横向排查（同类缺陷）

`deepRedact` / `redactFormat` / `sensitiveKeys` 全仓只出现在 `data-publisher`。`data-sync/src/utils/logger.js` 虽然也用 winston，但架构不同、不受本缺陷影响，实测确认：

- 它**没有** logger-level `format`（`winston.createLogger({ defaultMeta, transports, exitOnError })`），脱敏在调用点完成：`wrap(level)` 把 message 转成字符串、把 meta 交给 `redactObject`，再 `logger.log(level, safeMessage, safeMeta)`；
- `redactObject` 只作用于 **meta**，从不重建 winston 的 info 对象；
- transport-level format（`timestamp` / `printf` / `json` / `colorize`）都是原地修改并返回同一对象。

实测 4 条记录（info / warn / error / `error(new Error)`）全部送达 transport，`apiKey` 脱敏为 `[REDACTED]`。

> 附带观察（不在本单元范围）：`data-sync` 的 `wrap()` 对 `logger.error(err)` 只取 `err.message`，**stack 被丢弃**。这是该包自己的设计选择，与本缺陷无关。

---

### [P1-B] `logger.error(err)` 的 `message` 与 `stack` 被展开运算符丢弃（Error 自有属性不可枚举）

- **Location**：`data-publisher/src/logger.ts:15-23`（修复后）
- **发现方式**：P1-A 修复后复测时暴露 —— 记录**送达**了，但内容为空。

#### 机制

`winston/lib/winston/create-logger.js:76-82`：

```js
if (args.length === 1) {
  const [msg] = args;
  const info = msg && msg.message && msg || { message: msg };
  info.level = info[LEVEL] = level;
  // ...
}
```

单参数快路径下 `info` **就是 Error 实例本身**。而 Error 的 `message` 与 `stack` 是**自有不可枚举**属性，`Object.keys(err)` 与展开运算符都拿不到。

实测（已修 P1-A、尚未修 P1-B 时）第 4 条记录：

```json
{
  "level": "error",
  "LEVELsymbol": "error",
  "messageType": "undefined",
  "MESSAGEjson": "{\"env\":\"production\",\"level\":\"error\",\"service\":\"...\",\"timestamp\":\"...\",\"version\":\"1.0.0\"}"
}
```

既没有 `message` 也没有 `stack` —— 错误内容 100% 丢失。

#### 影响

`logger.error(err)` 是记录错误最自然的写法。当前仓库内**没有**单参数 Error 调用点（已 grep 确认），因此**今天没有行为影响**。但 `deepRedact` 专门写了 `obj instanceof Error` 分支，说明设计意图就是要处理 Error，而该分支对顶层 `info` **永远不可达** —— 展开运算符在进入 `deepRedact` 之前就已把 Error 拍平。任何新增的单参数 Error 调用点都会静默产出空记录。

#### 修复

`data-publisher/src/logger.ts:15-23`：

```ts
const source = info instanceof Error
  ? { ...info, message: info.message, name: info.name }
  : { ...info };
const redacted = deepRedact(source);
if (info instanceof Error) {
  redacted.stack = info.stack
    ? (shouldIncludeStacks() ? info.stack : '[STACK REDACTED]')
    : undefined;
}
```

顶层 stack 显式走 `shouldIncludeStacks()`，与 `deepRedact` 内 Error 分支的默认脱敏保持一致。

#### 修复后实测（真实模块，双配置）

| 场景 | `LOG_INCLUDE_STACKS` 未设 | `=true` |
|---|---|---|
| `logger.error(new Error(...))` | `message` + `name` + `stack: [STACK REDACTED]` | `message` + `name` + 真实 stack |
| `logger.error('ctx', { error: new Error(...) })` | `error.stack: [STACK REDACTED]` | 真实 stack |
| 明文泄漏探针值 | 无 | 无 |
| `logs/combined.log` | 835 B | 2034 B |
| `logs/error.log` | 600 B | 1799 B |

修复**没有**为了放行日志而放宽脱敏：`apiKey` / `keyId` / `vaultPath` 在两种配置下都仍是 `***REDACTED***`。

---

### [P3-A] 7 个 `*_WEIGHT` 环境变量无消费方，`config.ts` 注释与实现不符

- **Location**：`data-publisher/src/types.ts:54`（声明）；`data-publisher/src/config.ts:167 / 181 / 192 / 203 / 214 / 225 / 235`（赋值）；`data-publisher/src/config.ts:168-170`（不实注释）
- **取证**：`DataSourceConfig.weight` 全仓只有「声明」与「赋值」，**没有读取方**。`processor.ts:91` 的加权是 `const weight = r.confidence ?? 0.5;` —— 那是 `RiskRecord.confidence`，与数据源 weight 无关。`confidence` 由各 collector 硬编码：

| collector | confidence | 位置 |
|---|---|---|
| OFAC | 0.99 | `collector.ts:194` |
| Chainalysis | 0.9 | `collector.ts:235` |
| OpenSanctions | 0.85 | `collector.ts:309` |
| Elliptic | 0.92 | `collectors-extended.ts:143` |
| CSV / JSON 导入 | 0.8 | `collectors-extended.ts:217`、`:274` |

- **`config.ts:168-170` 原注释**声称 `Weight is used by DataProcessor for source prioritization` —— **不成立**。
- **附带问题**：`getEnvInt` 解析，`.env.example` 原值 `ETHERSCAN_WEIGHT=0.5` 会被 `parseInt` 截断为 `0`。
- **本批处置**：只更正三处不实注释（`data-publisher/src/config.ts:168-170`、`.env.example`、README 表格行），并把 `.env.example` 的 7 个 weight 值统一改为整数。**未接线、未删除** —— 是否让 `weight` 真正参与加权属产品决策，见 §六。

### [P3-B] `.env.example` 记录了代码并不读取的 `CSV_TIMEOUT` / `CSV_RETRY`

- **Location**：`data-publisher/.env.example`（CSV 段）；`data-publisher/src/config.ts:236-237`
- **取证**：csv-import 源是 `timeout: 60000, retryCount: 1` —— **硬编码**，没有对应的 `getEnvInt`。
- **本批处置**：在 `.env.example` 把两行注释掉并写明 `NOT READ by the code`。未改 `config.ts`（接线属产品决策）。

---

## 三、findings/09 #22：README 补 env-var 参考表（PARTIAL → FIXED）

原报告 #22 的 root cause 明确写道 `the README (which has no env-var reference section at all)`，修复建议是 `add an env-var reference table to README.md/.env.example`。此前批次只补了 `.env.example`（新增「Additional environment variables」段），README 半条**未做** → 判 PARTIAL。

本批补齐：`data-publisher/README.md` 由 **144 行 / 5,599 B** 扩到 **256 行 / 10,900 B**，新增「## 环境变量参考」共 **10 个分组表**（运行环境与日志、链与合约、密钥管理、Gas 与批处理、数据源、调度、FATF、监控、集群、脚本）。

变量清单**从代码反查**而非从 `.env.example` 反推：grep `process.env.X` / `getEnv(` / `getEnvBool(` / `getEnvInt(` / `getSecret(` / `rawEnv(`，覆盖 `src/` 与 `scripts/`，去重得 **106 个**；再补 3 类 grep 漏掉的：

| 漏掉的原因 | 补入 |
|---|---|
| 调用跨行（`getEnv(` 换行后才是 `'FATF_BLACKLIST_URL'`） | `FATF_BLACKLIST_URL`、`FATF_GREYLIST_URL` |
| 经常量间接读取（`process.env[ALLOW_LOCAL_SIGNER_ENV]`） | `ALLOW_LOCAL_SIGNER` |
| 模板串拼接后缀（`rawEnv(`${envName}_FILE`)`） | `PUBLISHER_PRIVATE_KEY_FILE`、`ORACLE_PRIVATE_KEY_FILE`、`FATF_ORACLE_PRIVATE_KEY_FILE` |

合计 **112 个**代码实际读取的变量。

---

## 四、验证

### 4.1 工具链

| 命令 | 结果 |
|---|---|
| `tsc -p data-publisher/tsconfig.json` | **exit 0**，无输出 |
| `jest --rootDir data-publisher --ci` | **Test Suites: 17 passed, 17 total；Tests: 141 passed, 141 total** |
| `eslint src/**/*.ts scripts/**/*.ts` | **exit 0**，无输出 |
| 行尾 / BOM 核验（4 文件） | 全部 `crlf: 0` / `loneCr: 0` / `bom: false` |

`jest` 由 16 个 suite 增至 17 个（新增 `tests/audit2026-logger-record-delivery.test.js`，5 个用例）。

### 4.2 新增回归测试

`data-publisher/tests/audit2026-logger-record-delivery.test.js`（95 行 / 3,257 B），用自建 `winston-transport` 探针覆盖 5 条：

1. info 记录必须送达 transport；
2. warn / error 记录的级别符号必须保留；
3. 敏感元数据（`apiKey` / `keyId` / `vaultPath`）必须脱敏且不泄漏原值；
4. `logger.error(err)` 必须保留 `message` 且 stack 脱敏；
5. 元数据里的 Error stack 必须脱敏。

### 4.3 探针脚本（`.verify/scratch/`，可复跑）

| 脚本 | 用途 |
|---|---|
| `probe-logger-symbol.cjs` | 复刻链对照实验（含 / 去掉 `redactFormat`） |
| `probe-real-logger.cjs` | 真实模块：普通日志零输出 + 4 个日志文件 0 B |
| `probe-real-logger-exc.cjs` | 真实模块：异常路径幸存（`exceptions.log` 2182 B） |
| `probe-real-logger2.cjs` | P1-A 修复后复测 |
| `probe-real-logger3.cjs` | P1-A + P1-B 修复后双配置复测 |
| `eol-check2.cjs` | 行尾 / BOM 核验 |

### 4.4 本批改动文件

| 文件 | 改动 |
|---|---|
| `data-publisher/src/logger.ts` | 两处 P1 修复（160 行 / 6,180 B） |
| `data-publisher/src/config.ts` | 更正 `weight` 不实注释（524 行 / 22,086 B） |
| `data-publisher/README.md` | 新增 env-var 参考表（256 行 / 10,900 B） |
| `data-publisher/.env.example` | weight 改整数 + `CSV_TIMEOUT` / `CSV_RETRY` 标注（230 行 / 8,215 B） |
| `data-publisher/tests/audit2026-logger-record-delivery.test.js` | 新建回归测试（95 行 / 3,257 B） |

---

## 五、破坏性变更与需用户知悉

本批**没有**引入对外契约层面的破坏性变更：

- `logger.ts` 的两处修复只恢复「日志能写出来」与「错误内容不丢」，不改变脱敏策略的默认值，不放宽任何断言。
- `README.md` / `.env.example` / `config.ts` 的改动全部是文档与注释。
- `.env.example` 的 7 个 `*_WEIGHT` 值由小数改为整数 —— 由于 `weight` **无消费方**，运行时行为零变化。

**但有一条必须知悉**：修复前 `data-publisher` 在生产环境**不产生任何业务日志**。修复后它会开始真实写入 `logs/combined.log`（50 MB x 10）与 `logs/error.log`（10 MB x 5）。因此：

1. findings/09 的 #23 已把 compose 改为命名卷 `publisher-logs:/app/logs`，但**存量部署需确认卷已切换**；若仍在用 `./logs` bind-mount，容器内非 root 进程可能因属主问题写不进去。
2. 日志量会真实占用磁盘，需确认容量规划与轮转策略。
3. 修复前「日志为空」可能掩盖了其他依赖日志的运维假设（例如基于日志关键字的告警规则），需重新评估。

---

## 六、仍需用户决策

| # | 事项 | 选项 |
|---|---|---|
| 1 | `DataSourceConfig.weight`（7 个 `*_WEIGHT` env） | A 接线：让 `DataProcessor` 用数据源 weight 参与加权（会改变合并评分行为）；B 删除：移除类型字段与 7 个 env（清理死配置）；C 保持现状，只留更正后的注释 |
| 2 | `CSV_TIMEOUT` / `CSV_RETRY` | A 接线到 `config.ts:236-237`；B 保持硬编码 + 已标注的注释 |
| 3 | `logger.error(err)` 单参数形态 | 仓库当前零调用点。是否在 code review 规范里禁止该写法，或保留已修好的支持 |
| 4 | 生产日志容量 | 修复后 `combined.log` 上限 50 MB x 10、`error.log` 上限 10 MB x 5，需确认磁盘与轮转策略 |

---

## 七、全局计数更新

| 口径 | 本批前 | 本批后 |
|---|---|---|
| findings/09 的 24 条 | 23 FIXED / 1 PARTIAL（#22） | **24 FIXED / 0 PARTIAL** |
| findings/06-25 P2/P3 累计逐条核实 | 138 条 | **154 条**（138 + findings/09 的 16 条 P2/P3） |
| findings/06-25 P2/P3 剩余未逐条核实 | 181 条 | **165 条** |
| 本批新增缺陷 | 无 | **2 P1 + 2 P3**（全部已修或已标注） |

> **更正**：本批初稿曾写「138 条 -> 138 条，findings/09 的 16 条已在原计数内」。**该表述错误。** `SUMMARY.md:1760-1761` 的 138 条分解是 `19 的 6 + 20 的 35 + 21 的 9 + 24 的 14 + 25 的 18 + 13 的 23 + 22 的 15 + 14 的 18`，**不含 findings/09**。按 319 条总数重算：已核实 138 + 16 = **154**，剩余 319 - 154 = **165**。
