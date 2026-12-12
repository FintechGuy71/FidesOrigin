# findings/64 — backend lint 债 1201 条与 CI Python lint 闸门缺口

**日期**：2026-12-10（UTC）

**在审范围**：`backend/`（含 `app/`、`tests/`、`alembic/`、`_r5_verify.py`）。本轮只做检查，未改动任何产品代码。

**本轮改动**：无。未执行任何链上写操作，未执行任何删除操作。

## 64.0 结论摘要

| 项 | 实测值 |
| --- | --- |
| ruff 错误总数 | 1201 |
| 其中安全自动修复 | 954 |
| 涉及规则种类 | 33 |
| CI 中的 Python lint 作业 | 0 |
| 逐条判定后确认为真实缺陷 | 0 |
| 新增 P3 | 1 |

## 64.1 背景与配置事实

本轮执行构建扫描后补跑 lint。backend 有完整的 ruff 配置：

- `backend/pyproject.toml:1` 声明 `[tool.ruff]`
- `backend/pyproject.toml:6` 的 `select = [` 启用 12 组规则
- `backend/pyproject.toml:17` 包含 `flake8-unused-arguments`

但 CI 从不执行它：

- `.github/workflows/ci.yml:37` 的 lint 作业只跑 `pnpm turbo run lint`
- `.github/workflows/backend-test.yml:18` 的 Python 作业只跑 `pytest`

`backend/pyproject.toml` 的 3 个引用只有人工证据：核验器的扩展名白名单不含 `.toml`（与 findings/62 里 `.gitignore` 的情况相同），因此它们不会被自动核验，本文件的自动引用数是 6 而不是 9。

## 64.2 错误分布

| 数量 | 规则 | 含义 | 可自动修复 |
| --- | --- | --- | --- |
| 610 | W293 | 空白行含空格 | 是 |
| 175 | UP045 | Optional 注解未用 PEP 604 | 是 |
| 113 | UP006 | 注解未用 PEP 585 | 是 |
| 48 | ARG002 | 未使用的方法参数 | 否 |
| 46 | I001 | 导入未排序 | 是 |
| 39 | UP017 | 未用 datetime.UTC | 是 |
| 34 | F401 | 未使用的导入 | 是 |
| 31 | UP035 | 已弃用的导入 | 否 |
| 28 | ARG001 | 未使用的函数参数 | 否 |
| 14 | E402 | 模块级导入不在顶部 | 否 |
| 10 | ARG005 | 未使用的 lambda 参数 | 否 |
| 8 | W291 | 行尾空白 | 否 |
| 6 | E712 | 与 True 或 False 比较 | 否 |
| 6 | E741 | 变量名歧义 | 否 |
| 4 | F841 | 未使用的变量 | 否 |

其余 25 条分布在 19 个规则上，单条不超过 3 处。

目录分布为 `app/services` 304、`app/core` 162、`app/repositories` 142、`app/controllers` 120、`app/schemas.py` 91、`app/models.py` 64、`tests/` 约 167、`alembic/versions` 26、`_r5_verify.py` 28。

## 64.3 逐条判定：已读的 6 类非自动修复项里没有真实缺陷

本轮读了 6 类非自动修复项的生产代码命中 —— E712、SIM103、E741、ARG001、ARG002、E402，结论是零缺陷。UP035（31 条，全是 typing 弃用导入）与 F811、F841（全部落在测试文件里）未逐条读，但都不改变运行时行为。

**E712 是 SQLAlchemy 表达式，不是 Python 布尔比较**：

- `backend/app/repositories/rule_repository.py:220` 的 `RiskRule.is_active == True` 构造 SQL 条件
- `backend/app/repositories/rule_repository.py:258` 的 `RiskRule.is_active == True` 出现在另一条查询里

改成布尔取值会改变生成的 SQL 语义。ruff 正确地把 E712 标为不可自动修复，因此机械清理不会碰到它。

**ARG001 与 ARG002 是接口约定，按 lint 建议删参数会直接破坏功能**：

- `backend/app/controllers/addresses.py:91` 的 `Depends(get_current_user)` 参数只为触发鉴权依赖
- `backend/app/core/logging.py:93` 的 `logger: Any` 是 structlog processor 协议要求的签名
- `backend/app/services/risk_engine_service.py:83` 的 `blockscout: BlockscoutService` 是统一分发签名的一部分

这三处若按 lint 建议删除参数，鉴权会静默失效、structlog 会因签名不符而崩溃、规则分发会 TypeError。**这是本轮不执行机械清理的最强理由。**

**SIM103 是等价写法**：

- `backend/app/core/security.py:761` 的 `if count > effective_limit:` 后直接返回布尔值

行为与直接返回比较表达式完全一致，无缺陷。

**E741 是生成器表达式里的短变量名**：

- `backend/app/repositories/address_repository.py:265` 的 `l.value for l in RiskLevel`

可读性可议，不影响正确性。

**E402 是导入位置，无行为影响**：

- `backend/app/core/logging.py:15` 的 `import structlog` 排在模块级 ContextVar 声明之后
- `backend/app/controllers/addresses.py:47` 的 `get_current_admin_user` 导入排在 router 创建之后

两处被插入的语句都是常量或对象赋值，不影响后续导入的解析结果。

**F811 与 F841 全部落在测试文件里**，是重复导入与未使用的中间变量，不影响被测代码。

## 64.4 [P3-1] CI 无 Python lint 闸门（未修）

根因不是开发者不守规矩，而是没有任何机制会失败。`backend/pyproject.toml` 的 12 组规则从未在 CI 中执行过，所以 1201 条错误可以无声积累到今天。

本轮未修的两个理由：

1. **先清理再加闸门** —— 直接加阻塞式作业会让 CI 立刻红；只加非阻塞作业是装饰，不解决任何问题。
2. **部分债是误报** —— E712 在 SQLAlchemy 表达式上是误报，必须逐条判断或显式 `noqa`，不能机械清理。

同时本轮未对 backend 源码做任何修改：954 条安全自动修复跨 44 个文件，全部是风格而非缺陷，且当前没有任何闸门要求 lint 干净 —— 改动收益低于「最小必要改进」的门槛。精确代价见 64.7.2。

## 64.5 建议处置顺序

1. 先给 SQLAlchemy 的 E712 加 `noqa` 或把 E712 移出 select，使剩余债变成纯风格。
2. 再执行安全自动修复清理 954 条。
3. 清理后跑 backend pytest 确认无回归。
4. 最后在 backend 的 CI 作业里加阻塞式 ruff 步骤。

## 64.6 待决策

1. **是否执行 64.5 的四步清理** —— 本机无 git，但快照 `.audit-backup-20261207` 覆盖 `backend/app`（12 项对当前 13 项），存在回滚路径；代价是 44 个文件的风格改动、一次全量 pytest 复跑，以及修复 353 条归档引用（其中 235 条要改写被引用的代码原文，见 64.7.2）。

## 64.7 2026-12-10 补充实测：执行 954 条自动修复的归档代价（结论为不执行，但与用户范围存在冲突）

用户指令要求「修复范围全部含 P3」并由主会话自行完成。本轮据此对 64.6 第 1 项做了实测评估。结论是**本轮不执行**，但这是主会话的判断而非已决事项 —— 用户可推翻，代价如下。

### 64.7.1 前置风险已排除

三项原本可能阻碍执行的风险经核实均不成立 ——

- **版本兼容** —— CI 与 mypy 目标是 Python 3.12，生产镜像固定 `python:3.11-slim`（摘要锁定）。UP017 的 `datetime.UTC` 需 3.11，UP006 与 UP045 需 3.10，均满足。
- **注解求值** —— `backend/tests/test_full_audit_regressions.py:1` 的 `from __future__ import annotations` 是全仓唯一一处，产品代码的 Pydantic 注解仍是即时求值，把可选注解改写成联合类型在 3.11 上安全。
- **唯一一条生产代码 F401** —— `backend/app/core/security.py:21` 的 `from app.core.exceptions import AuthenticationException, RateLimitException, error_envelope` 中该名字在文件内确实未被使用；真正使用它的是 `app/controllers/addresses.py`，其自行导入。

### 64.7.2 实测的归档代价（在真实副本上落盘后逐条判定）

本轮不再用 diff hunk 估算，而是把 `backend` 完整复制到 `.verify/ruff-dryrun-<时间戳>/backend`（93 个文件，排除 `.venv` 与缓存目录），在副本上真跑 `ruff check backend --fix`，再用 `difflib.SequenceMatcher` 建立「旧行号到新行号」映射，最后用**核验器自身的引用提取与 needle 匹配规则**逐条判定 65 份 findings 与 `SUMMARY.md` 的全部引用。

修复量实测：

- 修复前 `backend` 共 1201 条；`--fix` 一趟报告「1244 条（1025 已修 / 219 剩余）」，再跑 `--statistics` 剩 219 条
- 被改写的 `.py` 文件 **44 个**
- 剩余 219 条里，75 条 W293 与 1 条 W291 是 ruff 判定不可自动修复的实例，其余是 ARG / E402 / E712 / E741 等本就不可自动修复的规则

归档引用影响实测（backend 范围内共 755 条引用）：

| 分类 | 条数 | 含义 |
| --- | --- | --- |
| LOST | 235 | 归档引用的代码原文在修复后的文件里**任何位置都不再出现**，必须改写引用正文 |
| SHIFT | 118 | 原文仍在，但行号变了，必须改行号 |
| OK | 183 | 原文仍在映射后的区间内，无需改动 |
| 未落在被改文件上 | 219 | 所在文件未被 ruff 改写 |

**因此会断裂的归档引用是 353 条（235 + 118），分布在 33 个被改写的源文件上。** 其中 `backend/app/core/security.py` 一处占 74 条，`backend/app/services/risk_engine.py` 33 条，`backend/app/services/risk_engine_service.py` 29 条，`backend/app/schemas.py` 23 条。

前一次评估给出的「约 142 条需要改行号、另有一批未知」是**错的**：它用 diff hunk 头估算行号偏移，没有逐条验证 needle 是否仍然存活，因此既低估了断裂总数，也没能区分「改行号」与「改原文」两类。

### 64.7.3 冲突是结构性的，不是数量问题

归档要求每条发现给出「文件行号加代码原文」作为可核验依据，且当前全量核验结果为 mismatch 为零。而自动修复会改写被引用的原文本身。

最直接的例证就是本节 64.7.1 引用的那条证据 —— `backend/app/core/security.py:21` 正是修复会改写的那一行（移除未使用的 `RateLimitException`）。换言之，本轮为论证「该修复安全」而引用的证据，会被该修复本身删除。

### 64.7.4 若仍要求执行

可按 64.5 的四步执行，代价已精确测定：落盘后需要修复 **353 条**归档引用 —— 118 条改行号，**235 条必须改写被引用的代码原文本身**（可选注解变联合类型、容器注解变内置泛型、`timezone.utc` 变 `UTC`、导入块重排）。全程无 git，仅快照可回滚；`backend/app` 在快照内（12 项对当前 13 项），`backend/tests/test_api_pending.py` 也在快照内。

需要特别说明的是后一类：归档的价值在于「引用当时的代码原文作为可核验依据」。把 235 处原文改写成修复后的样子，等于让归档不再记录缺陷被发现时的代码状态。

### 64.7.5 结论

本轮**不执行**。理由不再是「收益低于门槛」，而是实测证明该修复会损坏归档的核心证据属性，且损坏面（235 条原文）远大于此前估计。这是主会话的判断，用户可推翻；推翻后请按 64.7.4 执行并接受上述代价。

## 64.8 2026-12-10 复核：归档数字漂移与自引入的 lint 回归

### 64.8.1 归档数字经复核全部成立

本轮重新执行 `ruff check backend --statistics` 并与 64.0 与 64.2 逐项比对：

- 总数 1201 条 —— 与 64.0 一致
- 954 条可 `--fix` —— 与 64.0 一致
- 33 个规则种类 —— 与 64.0 一致
- 64.2 的 15 行分布逐行比对 —— 全部一致

复核过程中曾出现总数 1202、`ARG002` 49 的读数。定位结果是**本轮自己引入的**：新增的回归测试里桩方法 `PendingBlockscout.get_transaction` 的形参 `h` 未被使用，构成第 49 条 `ARG002`。已把形参改名为 `_h`（位置传参，调用方不受影响），复测后总数回到 1201、`ARG002` 回到 48，新增测试仍通过。

### 64.8.2 仍需人工证据的项

`backend/pyproject.toml` 的 3 个引用仍只有人工证据：核验器的扩展名白名单不含 `.toml`。本轮未改变这一点。
