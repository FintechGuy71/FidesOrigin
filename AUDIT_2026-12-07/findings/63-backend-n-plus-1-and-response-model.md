# findings/63 — backend 补充复审：N+1 查询与 response_model 端点

**日期**：2026-12-10（UTC）

**在审范围**：`backend/app/` 全部 39 个 `.py` 文件。本轮只做机械检查，不改动任何产品代码。

**本轮改动**：无。未执行任何链上写操作，未执行任何删除操作。

## 63.0 结论摘要

| 项 | 实测值 |
| --- | --- |
| 扫描的 `.py` 文件 | 39 |
| 循环内 await 数据库调用候选 | 5 |
| 其中无界（随请求输入增长） | 0 |
| `response_model` 端点 | 19 |
| 其中引用的 schema 无法解析 | 0 |
| 新增 P3 | 1 |

## 63.1 背景

findings/61 的 47.4 节把两项列为未覆盖范围 —— 未检查 N+1 查询；19 个 `response_model` 端点只抽查了分页类。本轮补上这两项。

## 63.2 N+1 查询：5 处候选全部有界

判据：在 `backend/app/` 的每个 `.py` 里找出 `for ...:` 块，块内若出现 `await` 且同行含 `.execute(` / `.get(` / `.scalar` / `.first(` / `.all(` / `session.` / `repo`，记为候选。命中 5 处：

- `backend/app/controllers/monitor.py:181` 的 `addr_repo.get_by_address` 在订阅地址循环内
- `backend/app/controllers/transactions.py:70` 的 `addr_repo.get_by_address` 在指标循环内
- `backend/app/database.py:194` 的 `session.execute` 在默认规则播种循环内
- `backend/app/database.py:205` 的 `session.execute` 只在竞态回滚分支重跑
- `backend/app/services/risk_engine.py:409` 的 `self._check_reported_address` 在活跃规则循环内

逐个读上下文后，5 处全部有界。

1. **WebSocket 初始快照** —— 上界是订阅地址上限：

- `backend/app/controllers/monitor.py:25` 定义 `_MAX_SUBSCRIPTION_ADDRESSES` 为 100
- `backend/app/controllers/monitor.py:88` 以 `_MAX_SUBSCRIPTION_ADDRESSES` 在握手入口强制该上限
- `backend/app/controllers/monitor.py:252` 以 `_MAX_SUBSCRIPTION_ADDRESSES` 在订阅更新入口再次强制

2. **交易风险** —— 循环只筛 `high_risk_sender` 与 `high_risk_receiver` 两种指标，指标本身由固定数量的 append 点产生：

- `backend/app/services/risk_engine_service.py:665` 是其中一个 `indicators.append` 点

单笔交易的发送方与接收方各至多一条，实际最多 2 次查询。

3. **默认规则播种** —— `rules` 是固定种子表，只在启动时跑一次；第二遍只在 `IntegrityError` 竞态分支重跑。

4. **活跃规则循环** —— 上界是数据库里的活跃规则数，不随单次请求的输入增长。该文件本身不在生产路径上，见 63.3。

**结论：没有任何一处 N+1 随请求输入无界增长。**

## 63.3 [P3-1] risk_engine.py 是生产死代码且自带同名 AlertService（未修）

`backend/app/services/risk_engine.py` 在 `app/` 下零生产引用。生产用的是 `risk_engine_service.py` 的 `RiskEngineService`：

- `backend/app/core/di.py:178` 的 `get_risk_engine` 返回 `RiskEngineService`
- `backend/app/controllers/transactions.py:48` 的依赖注解是 `RiskEngineService`
- `backend/app/controllers/addresses.py:90` 的依赖注解同样是 `RiskEngineService`
- `backend/app/services/risk_engine.py:8` 的 docstring 自述 `唯一真实导入方是` 测试

唯一真实导入方是测试与一次性核验脚本 —— `backend/tests/test_risk_engine.py`、`backend/tests/test_audit2026_f11_services.py`（以 `legacy` 别名导入）与 `backend/_r5_verify.py`。

该文件还自带一个同名 `AlertService`，与生产实现重名：

- `backend/app/services/risk_engine.py:48` 定义 `class AlertService`
- `backend/app/services/risk_engine.py:17` 的注释承认 `本文件内定义的` 会遮蔽 `app.services.alert_service`
- `backend/app/services/__init__.py:5` 的惰性导入映射指向 `alert_service`

因此 `app.services.AlertService` 拿到的是正确实现，但任何未来从 `risk_engine` 直接导入 `AlertService` 的代码都会拿到另一套实现。63.2 第 4 条的 N+1 候选因此也不在生产路径上。

动态导入路径也已排除。`app/services` 有惰性导出表，但表内没有指向 `risk_engine` 的条目：

- `backend/app/services/__init__.py:8` 的映射项是 `risk_engine_service`
- `backend/app/services/__init__.py:17` 对不在表内的名字 `raise AttributeError`
- `backend/app/services/__init__.py:18` 的 `import_module` 只按表内模块名加载

全仓 `backend/app` 对 `risk_engine` 的非注释命中只有 `get_risk_engine` 与 `RiskEngineService` 类型注解，没有字符串形式的动态模块名。

未修：删除被本机安全策略拒绝；该文件仍被 `tests/test_risk_engine.py` 的 44 处引用覆盖，删除需先迁移测试。

## 63.4 response_model 端点：19 个全部可解析

findings/61 只抽查了分页类。本轮把 19 个 `response_model` 声明全部列出并核验其引用的 schema 类确实存在。声明分布为交易 3 个、规则 5 个、认证 3 个、地址 8 个。

11 个被引用的 schema 名全部解析成功：

- `backend/app/schemas.py:26` 定义 `class PaginatedResponse`
- `backend/app/schemas.py:101` 定义 `class AddressRiskDetailResponse`
- `backend/app/schemas.py:133` 定义 `class BatchRiskCheckResponseModel`
- `backend/app/schemas.py:192` 定义 `class AddressRiskReportResponse`
- `backend/app/schemas.py:250` 定义 `class AddressReportReviewResponse`
- `backend/app/schemas.py:273` 定义 `class TransactionResponse`
- `backend/app/schemas.py:299` 定义 `class TransactionRiskResponse`
- `backend/app/schemas.py:404` 定义 `class RiskRuleResponse`
- `backend/app/schemas.py:440` 定义 `class RiskEventResponse`
- `backend/app/core/security.py:49` 定义 `class Token`
- `backend/app/controllers/auth.py:364` 定义 `class UserInfo`

**判据限制（2026-12-10 已解除）**：字段级比对已在后续轮次补做完成，结论与由此暴露的新缺陷见 63.7。

## 63.5 未覆盖范围

1. ~~未做 `response_model` 与返回值的语义比对~~ —— 已在 2026-12-10 轮次补做，见 63.7。
2. 未验证运行时与并发行为（本机无运行中的 backend 实例）。
3. N+1 判据是文本启发式，可能漏掉通过辅助函数间接发起查询的循环。
4. 未检查 ORM lazy loading 触发的隐式查询。

## 63.6 待决策

1. **P3-1 是否删除 `backend/app/services/risk_engine.py`** —— 删除前需先迁移 `tests/test_risk_engine.py` 的 44 处引用与 `test_audit2026_f11_services.py` 的 legacy 导入；本机禁止删除。

## 63.7 2026-12-10 补充：response_model 字段级比对已完成（63.4 判据限制解除）

用 AST 解析 `backend/app` 下全部 Python 文件，提取 19 个带 `response_model` 声明的端点、其全部 `return` 语句的形状，以及被引用 schema 的必填与可选字段，逐个比对。

**17 个端点直接构造所声明的模型**（`return SomeModel(...)` 或 `model_validate(...)`），字段由构造函数保证，无形状风险。

**另 2 个端点单独确认，均无缺陷 ——**

- `backend/app/controllers/addresses.py:352` 的 `return [RiskEventResponse.model_validate(e) for e in events]` 返回模型实例列表，与声明的列表类型一致；`BaseResponse` 已设 `from_attributes`，可从 ORM 对象校验
- `backend/app/controllers/rules.py:120` 的 `return await repo.get_categories()` 对应声明的字符串列表，仓储层返回 `[row[0] for row in result.all() if row[0]]`，空值已过滤

另有一处观察而非缺陷 —— `PaginatedResponse.items` 的类型是任意对象列表，因此 `response_model=PaginatedResponse` 本身不提供条目级校验；当前各分页端点都在内部显式构造 `TransactionResponse` 等模型，所以实际仍受校验。

**比对过程暴露了一个此前未记录的 P2 缺陷** —— Blockscout 回退分支把 pending 交易的空值字段喂给必填字段导致 500，且服务层会把空状态永久写入可空列。完整证据链、修复与回退验证见 findings/65 的 65.3 节。

**结论**：63.4 的判据限制已解除，19 个端点的声明与返回形状全部核对完毕。
