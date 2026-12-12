# findings/65 — 测试补跑与 Blockscout pending 交易 500 修复

## 65.0 范围与方法

本轮针对审计目标中「完成修改后，请执行相关测试」这一项做补跑。此前多轮归档只跑了审计期新增的 10 个测试文件（98 用例，见 §49），从未以全量套件形式跑过任何一个包。

清点方法：用 `.verify/scratch/count-tests.cjs` 递归枚举全仓测试文件（跳过 `node_modules`、`.audit-backup-20261207`、`.verify`、`.tools` 等目录）并按顶层目录分桶；用 `.verify/scratch/test-inventory.cjs` 读取 19 个 `package.json` 的 test 脚本确定每个包的运行器。

在审范围（排除 `apps/web` 与 `packages/ui`）共 127 个测试文件，分布在 11 个包。其中 3 个属于 `apps/subgraph` 的 matchstick 套件，因本机无 matchstick 运行时而无法执行（沿用既有阻塞，见 §65.5）。实际执行 124 个文件。

## 65.1 补跑前的覆盖缺口

上一轮归档明确记录「本轮未运行 backend pytest」与「未运行合约全量套件（只跑了 2 个新增文件）」。本轮清点后确认缺口远大于此 —— 10 个运行器此前均未以全量套件形式跑过。

## 65.2 补跑结果

全部 10 个运行器 exit 0。合计 124 个文件、1522 个用例通过、0 失败、2 跳过。

| 包 | 运行器 | 文件数 | 通过 | 失败 | 跳过 |
| --- | --- | --- | --- | --- | --- |
| apps/contracts | hardhat | 35 | 542 | 0 | 0 |
| backend | pytest | 20 | 258 | 0 | 0 |
| data-publisher | jest | 20 | 193 | 0 | 0 |
| data-sync | node --test 逐文件 | 26 | 288 | 0 | 2 |
| packages/sdk | vitest | 10 | 102 | 0 | 0 |
| packages/shared | vitest | 2 | 41 | 0 | 0 |
| packages/on-chain-sdk | vitest | 1 | 27 | 0 | 0 |
| apps/mempool-watcher | vitest | 5 | 40 | 0 | 0 |
| apps/guard-sdk | vitest | 1 | 15 | 0 | 0 |
| apps/api | node --test | 4 | 16 | 0 | 0 |

两处跳过都在文件内以显式标记声明并给出理由 —— `audit2026-utils-backup.test.js` 因 POSIX 权限位在 Windows 上不生效，`provenance.test.js` 因 `data-sync/cache/risk-database.json` 不存在且已注明常驻覆盖在 synthetic-sanctions fixture 用例；两者都不是静默降级。

`data-sync` 的 `npm test`（即裸 `node --test`）已知会永久挂起，因此本轮按文件逐个执行，每个文件独立 300 秒超时；26 个文件全部在超时内结束，0 超时、0 非零退出。

## 65.3 新缺陷：Blockscout pending 交易导致 HTTP 500（P2）

### 65.3.1 触发链

`GET /api/v1/transaction/{tx_hash}` 在本地库查不到记录时回退到 Blockscout，该回退分支把上游 JSON 的若干字段直接喂给 `TransactionResponse` 的必填字段。

上游客户端不做任何归一化 —— `backend/app/services/blockscout_service.py:472` 的 `return await self._request("GET", f"/transactions/{tx_hash}")` 直接返回原始响应。

默认实例是 `backend/app/config.py:158` 的 `default="https://eth.blockscout.com/api/v2"`。

### 65.3.2 实测证据

2026-12-10 对该默认实例做只读探测（无凭据、无写操作）。取一个 pending 交易，详情接口返回的关键字段为 ——

- `status` 为 `null`
- `block_number` 为 `null`
- `timestamp` 为 `null`
- `gas_used` 为 `null`
- `value` 为字符串 `"5854653670830000"`
- `from.hash` 与 `to.hash` 均为非空字符串

schema 侧这两个字段都是必填且不可空。`backend/app/schemas.py:289` 的 `block_number: int` 不可空。

`backend/app/schemas.py:294` 的 `status: str` 同样不可空。

修复前的控制器写法是 `tx_data.get("block_number", 0)` 与 `tx_data.get("status", "pending")`。`.get(k, default)` 只在键缺失时返回默认值；键存在且值为 `null` 时返回 `None`。因此 pending 交易必然触发 `ValidationError` 并上抛为 HTTP 500。

同一函数内已有四处针对同一 payload 的空值兜底（`value`、`from`、`to`、`timestamp`，后者注释日期为 2026-12-08），说明维护者已实测确认该 payload 含空值键，但漏掉了 `block_number` 与 `status`。

服务层的同名字段早已加固 —— `backend/app/services/risk_engine_service.py:724` 的 `block_number=int(tx_data.get("block_number") or 0)`。

该加固还有专门的断言守护 —— `backend/_r5_verify.py:274` 的 `B17.int_block_number_cast`。**2026-12-11 已补上控制器回退分支的同源守卫**：`:278` 的 `B18.controller_block_number_cast` 与 `:279` 的 `B19.controller_status_fallback`，两者均实测 PASS。

### 65.3.3 第二条 500 路径（持久化污染）

`GET /api/v1/transaction/{tx_hash}/risk` 走服务层，落库时修复前同样用 `tx_data.get("status", "pending")`，pending 交易写入 `status = NULL`。

`backend/app/models.py:312` 的 `status = Column(String(50), default="confirmed")` 是可空列，因此插入成功；但显式传入 `None` 会绕过列默认值，NULL 永久留存。

仓储层是纯 INSERT，无 upsert —— `backend/app/repositories/transaction_repository.py:114` 的 `self.db.add(tx)`；`update_risk` 也不触碰 `status`。

此后任何读取该行的路径都会 500。`backend/app/controllers/transactions.py:268` 的 `"status": tx.status,` 把 NULL 原样取出。

紧接着 `backend/app/controllers/transactions.py:280` 的 `items=[TransactionResponse.model_validate(item) for item in items]` 会因必填字段为 `None` 而抛错 —— 影响面是**包含该行的整个分页**，而不只是单条详情。

### 65.3.4 修复

三处就地替换，均保持行数不变（避免使既有归档的行号引用失效）：

- `backend/app/controllers/transactions.py:153` 改为 `block_number=int(tx_data.get("block_number") or 0)`，与服务层写法对齐
- `backend/app/controllers/transactions.py:163` 改为 `status=tx_data.get("status") or "pending"`
- `backend/app/services/risk_engine_service.py:728` 改为 `status=tx_data.get("status") or "pending"`

三处均以行尾注释标注，不新增行。修改后复核 findings 62/63/64 与 §48–§51 的全部引用，`MISMATCH` 仍为 0。

### 65.3.5 回归测试与回退验证

新增 `test_get_transaction_from_blockscout_pending_null_fields`，用实测 payload 的形状构造 mock（`block_number`、`timestamp`、`status`、`gas_used` 均为 `None`）。

关键断言在 `backend/tests/test_api_pending.py:230` 的 `assert resp.status_code == 200`。

回落值断言在 `backend/tests/test_api_pending.py:233` 的 `body["block_number"] == 0`。

**回退验证**（证明该测试确实能捕获缺陷）：把控制器两处改回原写法后重跑，测试失败，响应为 HTTP 500，错误体为 ——

`2 validation errors for TransactionResponse` / `block_number` / `Input should be a valid integer [type=int_type, input_value=None, input_type=NoneType]` / `status` / `Input should be a valid string [type=string_type, input_value=None, input_type=NoneType]`

随后恢复修复并复跑，测试通过；全量 pytest 复跑 258 通过、0 失败。

## 65.4 backend pytest 的环境依赖

`backend/tests/conftest.py:15` 的 `os.environ.setdefault("TEST_DATABASE_URL"` 默认指向本机 5432 端口上的库。该服务缺失时结果是 14 个通过、244 个在 session 级 fixture 上报 ERROR（`setup_test_database` 连接失败），而非失败 —— 极易被误读为代码回归。

本轮用仓库既有设施复现：`.verify/audit-pg/start_pg.py` 通过 venv 内的 `pgserver` 包拉起本地实例（数据目录 `.verify/audit-pg/data`），新建空库 `fidesorigin_test` 后以 `TEST_DATABASE_URL` 注入，conftest 自行 `create_all` 与 `drop_all`。

需要强调：修复前那次 244 ERROR 完全由环境缺失导致，与本轮三处源码修改无关 —— 同一批代码在注入数据库后 258 个用例全通过。

## 65.5 未执行项

- `apps/subgraph` 的 3 个 matchstick 测试（`graph test -v 0.6.0`）—— 本机无 matchstick 运行时，沿用既有阻塞。
- `apps/web` 的 25 个 Playwright 测试 —— 不在审查范围，按约定只读不跑。
- `packages/ui` 无测试脚本。

## 65.6 待决策

1. `Transaction.status` 允许 NULL 是否为有意设计 —— **2026-12-11 决定：本轮不做迁移**。本轮已堵住新写入（控制器与服务层均兜底为 `pending`），历史 NULL 行未触碰。加 `nullable=False` 并回填会改变既有数据，属产品与运维决策；且新迁移编号与待决策的「是否补 `009` 迁移创建 `api_keys` / `audit_logs`」冲突，需先定编号。
2. pending 交易的 `block_number` 用 `0` 表示「未出块」是否可接受 —— **2026-12-11 决定：保留 `0`**。理由：与 `backend/app/services/risk_engine_service.py:724` 的既有约定一致；`backend/app/schemas.py:289` 的 `block_number: int` 是必填字段，改成可选整型属产品行为变更。同一行同时带 `status="pending"`，语义不歧义。
3. `_r5_verify.py` 的 `B17` 断言只覆盖服务层 —— **已补（2026-12-11）**：新增 `B18.controller_block_number_cast` 与 `B19.controller_status_fallback`，均实测 PASS。顺带修复了该脚本的崩溃（`F1.public_sends_chain` 引用了不存在的路径）与 6 条过期断言，现 50/50 全部通过。
4. 本轮补跑只覆盖「当前工作区状态」。由于无 git，无法与审计前版本比对，因此不能断言「测试断言未被放宽」—— 这一判据限制与 §49 相同。
