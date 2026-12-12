# 单元 26 —— 主会话串行修复轮（2026-12-09）

> 本单元由主会话独立完成。背景：子代理通道两批共 12 个全部 lost 且零输出，
> 主会话改为**自己串行修复**，不再派发。所有结论均以「快照 MD5 差异 + 实际跑测试」验证。

---

## 一、P0-F —— PolicyEngine 规则集评估被一行变异测试残留语句禁用

### 位置

`apps/contracts/contracts/PolicyEngine.sol:620`

### 修复前代码

```solidity
uint256 maxScore = fromScore_ > toScore_ ? fromScore_ : toScore_;
ActionType ruleAction = ActionType.ALLOW; string memory ruleReason = ""; // TEMP-MUTATION: simulate pre-fix behaviour
if (ruleAction == ActionType.BLOCK) {
    return (ActionType.BLOCK, ruleReason);
}
```

### 根因

`_evaluateTransfer` 是仓库里唯一的执行路径（`evaluateTransaction` → `_evaluateTransfer`，
再由 `ComplianceViews.evaluateTransfer` 调用）。该路径上的规则判定被替换成一句
**变异测试（mutation testing）残留语句**：`ruleAction` 被硬编码为 `ALLOW`，
`_evaluateRuleSet` 因此**没有任何调用点**。

同一提交里 `_collectMatchingRules`（`:447`）、`_actionSeverity`（`:490`）、
`_evaluateRuleSet`（`:501`）三个函数被真实实现出来，docstring 明确写着
「现在同一份扫描逻辑被 `_evaluateTransfer`（唯一的执行路径）复用」——
但接线那一步被变异语句覆盖掉了。

### 证据链（四条独立证据）

1. **源码标记**：`TEMP-MUTATION` 在全仓源码中**只出现 1 次**，就是这一行。
2. **调用点清点**：`_evaluateRuleSet` 全仓只出现 1 次（其定义本身），零调用点；
   `_collectMatchingRules` 只被 `evaluatePolicy`（`:436`，view，无调用方）与
   `_evaluateRuleSet`（`:504`，本身是死代码）调用。
3. **编译器告警**：`solc 0.8.26` 报 `Warning: Unused local variable.` ——
   正是 `maxScore`，因为它唯一的消费者 `_evaluateRuleSet(from, maxScore)` 被删掉了。
4. **变异前源码留档**：`artifacts/build-info/` 下两个快照
   （`solc-0_8_26-319fd53c…`、`solc-0_8_26-f81daef9…`）保留了变异前的源码，
   原始语句为：
   ```solidity
   (ActionType ruleAction, string memory ruleReason) = _evaluateRuleSet(from, maxScore);
   ```
   第三个快照（`solc-0_8_26-f9671cc2…`）`MUTATION=true`，只剩定义、无调用点。

### 影响

`RULE_MANAGER_ROLE`（或 `ADMIN_ROLE` 经 `grantRoleWithReason`）创建并激活的
**`BLOCK` 规则永远不会阻断任何转账**；`QUARANTINE` / `REQUIRE_KYC` / `REQUIRE_AML` /
`FLAG_FOR_REVIEW` 同样全部失效。`createPolicyVersion(rulesHash, …)` 记录的哈希
背书的是一份**没有任何执行效果的配置** —— 一个看起来已启用、实际完全不生效的合规控制。

这正是 `findings/01-contracts-core.md:62-80`（P1）所描述的缺陷。
**定性升级为 P0**：该缺陷不仅存在于审计时点，而且**修复动作本身被变异语句抵消**，
导致「已修复」的结论是假的。

### 对先前结论的更正

本会话早期曾记录「PolicyEngine 规则评估确认为真实新增实现（871→940 行，+71/−2）」。
**该结论不完整**：新增的 71 行实现是真实的，但**接线被禁用**，
规则集在执行路径上依然 100% 失效。行数变化不能作为「已修复」的证据。

### 修复

```solidity
(ActionType ruleAction, string memory ruleReason) = _evaluateRuleSet(from, maxScore);
```

即**逐字还原**变异前的语句（依据 build-info 快照），不新增、不改写任何产品语义。

### 验证

| 验证项 | 结果 |
|---|---|
| `hardhat test test/PolicyEngine.rules.test.js`（隔离） | **23 passing / 0 failing**，exit 0（修复前 9 passing / 14 failing） |
| `hardhat test`（全量） | **511 passing / 0 failing**，TEST_EXIT=0 |
| `scripts/check-bytecode-size.js` | `Verified 34 deployable artifacts: all within 24576 bytes.` |
| `TEMP-MUTATION` 全仓复查 | 0 处 |

> **基线口径更正**：合约基线 488 passing 是在 `PolicyEngine.rules.test.js` 存在之前测得的。
> 全量运行确实会收集该文件（`RULES_SUITE_PRESENT=True`），当前总数 511 = 488 + 23。
> 先前记录的「测试数 488→488 未变」是基于过期基线的错误比较。

---

## 二、P0-G —— data-sync 数据库写入 100% 失败（真实 Prisma 实测）

### 位置

`data-sync/src/scheduler.js` 的 `syncToDatabase` / `fetchFromInternalDB`

### 根因

`scheduler.js` 写入的 `tag` / `source` / `description` / `status` 四个字段
**在 Prisma 的 `RiskAddress` 模型上都不存在**。真实列（取自 Prisma DMMF）为：
`id` / `address` / `chain` / `category` / `label` / `riskScore` / `tags` / `sources` /
`metadata` / `syncedToChain` / `syncedAt` + 关系 + 时间戳。

### 实测证据

| 场景 | 结果 |
|---|---|
| 修复前 `syncToDatabase` 的 upsert | **THROW `PrismaClientValidationError`** |
| 修复前 `fetchFromInternalDB` 的 findMany | **THROW `PrismaClientValidationError`**（`status` 不在 `RiskAddressWhereInput`） |
| 用真实列名的 upsert | SUCCEEDED |

### 影响

每轮同步**所有地址写入全部失败进 DLQ，实际落库 0 行**；
内部库读取必然抛错并被吞成 `sourceStats.INTERNAL = 0`。
**188 个测试全绿是因为它们全部 mock 掉了 prisma。**

### 修法（不是简单改列名）

管道粗粒度 `tag`（`SANCTIONS` / `PHISHING` / `MIXER`…）与
`riskGrading.TAG_VOCABULARY`（`sanctioned` / `scam` / `OFAC_SDN`…）**不是同一套词表**；
直接写入会把词表外的值推进 `tags`，而 `blockchainService.resolveDbTags` 会把它推上链变成
bytes32 标签。且 `'COMMUNITY'` 不在词表内（词表只有 `'Community'`），
`categoryOfSource` 对未知来源一律按 sanction 处理 → **社区风险情报会被误标成制裁**。

因此：

- 粗粒度 `tag` **不再入库**（仅保留为管道内部字段）；
- 入库标签改由 `riskGrading.tagsForEntry({sources:[vocabSource]})` 从来源推导；
- `label` 用 `grade(score).riskLevel`；
- 来源归一化（`COMMUNITY`→`Community`、`OFAC_SDN`、`INTERNAL`）；
- 更新时**合并** `tags` / `sources` / `metadata` 而非覆盖；
- `P2002` 回退为重读 + 合并更新；
- **全部写入失败时抛错**而非静默返回 0；
- `fetchFromInternalDB` 改查真实列并映射回管道形状（`tag: 'UNKNOWN'`，因粗粒度 tag 不入库）。

### 验证

- 新增 `data-sync/test/audit2026-scheduler-prisma-columns.test.js`（含**负向对照**证明断言有牙齿）：**5/5 通过**。
- **真实 Prisma 客户端**跑通写入与读取：
  - OFAC → `tags: ["OFAC_SDN","sanctioned"]`、`sources: ["OFAC_SDN"]`、`label: CRITICAL`
  - 社区 → `tags: ["Community","scam"]`、`sources: ["Community"]`、`label: MEDIUM`
    （**无 `sanctioned` marker**，未误标为制裁）
- 修复后全量回归：**193 tests / 192 pass / 0 fail / 1 skipped，exit code 0**（188 基线 + 新增 5 条）。

---

## 三、P1 —— backend 举报闭环缺失（举报永远停在 pending）

### 根因

`POST /api/v1/address/{address}/report`（`controllers/addresses.py:246`）经
`create_report`（`repositories/address_repository.py:261-286`）硬编码 `status="pending"`；
而 `controllers/` 全目录 grep `review|approve|reject` **无任何管理员审核路由**。
于是 `ReportedAddressStrategy`（`services/risk_engine_service.py:91`）的
`AddressReport.status == "confirmed"` **永远为 0** —— 无论多少用户举报，
举报规则永不触发，社区风险情报对风险分零贡献。

### 修复内容

| 文件 | 改动 |
|---|---|
| `backend/app/models.py` | `AddressReport` 新增 `reviewed_by` / `reviewed_at` / `review_note`；新增状态常量 `REPORT_STATUS_PENDING` / `REPORT_STATUS_CONFIRMED` / `REPORT_STATUS_REJECTED` / `REPORT_STATUSES` / `REVIEW_DECISIONS` |
| `backend/alembic/versions/008_address_report_review.py` | 新增迁移（`down_revision = "007"`），加三列（均可空，历史记录无需回填） |
| `backend/app/repositories/address_repository.py` | 新增 `get_report_by_id` / `list_reports` / `review_report`；`review_report` 用 `WHERE status = 'pending'` 的**条件 UPDATE 原子强制状态机**（拒绝 TOCTOU 与并发覆盖） |
| `backend/app/schemas.py` | 新增 `AddressReportReviewRequest` / `AddressReportAdminItem` / `AddressReportReviewResponse` |
| `backend/app/controllers/addresses.py` | 新增 `GET /api/v1/address/reports`（列表）与 `POST /api/v1/address/reports/{report_id}/review`（审核），均走 `get_current_admin_user` |
| `backend/tests/test_audit2026_report_review.py` | 新增 13 条回归 |

### 设计要点

- **状态机**：`pending → confirmed | rejected`，仅允许从 pending 转移；已审核再审 → 409。
- **鉴权**：`get_current_admin_user` 要求 JWT bearer 且 `role == "admin"`；非 admin → 401 `Admin role required`。
- **路由形状**：`/reports`（1 段）与 `/reports/{id}/review`（3 段）刻意避开
  现有 `/{address}/risk`、`/{address}/report`、`/{address}/events`、`/search`、`/batch-check`。
- **签名**：`security.request_signature_middleware` 的 `sensitive_paths` 含
  `/api/v1/address/report`，因此 `/reports` 下**所有方法**都要求请求签名（与 `/api/v1/rules` 一致）。
- **网关**：`apps/api` 只代理风险查询路径，**不代理本组端点**；运维需直连后端调用。
- **未改动**（按用户决策）：`risk_engine_service.py:91` 的 `status == "confirmed"` 判据不变；
  `AddressRisk.report_count` 语义不变（其文档含义是「被报告次数」= 提交次数，驳回不回退）。

### 验证

| 验证项 | 结果 |
|---|---|
| `pytest -q tests/test_audit2026_report_review.py` | **13 passed** |
| `pytest -q`（后端全量） | **224 passed / 0 failed**（211 基线 + 13 新增） |
| 迁移 008 双向（全新库） | upgrade 加三列 `reviewed_by varchar` / `reviewed_at timestamptz` / `review_note text`；downgrade 精确回退，其余 11 列不变 |
| `test_migration_chain_matches_orm_models` | 通过（迁移链与 ORM 逐列一致，无漂移） |

---

## 四、P2 —— 端到端用例用墙上时钟当 deadline，顺序相关失败

### 位置

`apps/contracts/test/PolicyEngine.rules.test.js:358`、`:376`

### 根因

`deployFidesOriginFixture`（`test/shared/fixtures.js:9`）**不使用 `loadFixture`**、
不重置 EVM 时间；套件里更早的用例会把 `block.timestamp` 向前推进数十天。
两个端到端用例用 `Math.floor(Date.now() / 1000) + 3600`（墙上时钟）作为 deadline，
与链上时间比较后恒已过期 → `checkTransferWithDeadline` 以
`DeadlineExpired(1796754920, 1800985159)` revert。

### 影响

两个端到端用例**单独跑绿、全量跑红**（顺序相关）。产物侧 `DeadlineExpired` 是
刻意的 MEV 保护，**不是缺陷**；缺陷在测试把墙上时钟当链上时钟。

### 修复

```js
const { timestamp: chainNow } = await ethers.provider.getBlock('latest');
const deadline = chainNow + 3600;
```

**断言不变**（仍要求 `BLOCK` / `ALLOW`），只把 deadline 的时间基准从墙上时钟改为链上时间。

### 验证

全量 `hardhat test` 由 **509 passing / 2 failing** 变为 **511 passing / 0 failing**。

---

## 五、本轮仍存在的阻塞

1. **backend 部署到 Vercel 在本机不可行**：`api.vercel.com`（76.76.21.21:443）
   TCP 连接超时，非凭据问题。需换网络 / 换机器 / 换平台。
2. **合约部署待用户点一次 Run**：`ADMIN_PRIVATE_KEY` 只能由用户在终端动作的
   私密字段注入。RPC 用仓库内置的 publicnode 兜底（`hardhat.config.ts:59`），
   Alchemy 需求作废。
3. **删除类 P2/P3 无法执行**：本机安全策略禁止删除命令。
4. **既存 P2**：`ComplianceViews` 库 ABI 把合约类型参数写成 `"type": "RiskRegistry"`
   而非 `"address"`，ethers 6.16.0 报 `Invalid Fragment`，这些库函数对链下调用方不可用。
5. ~~**`k8s/external-secrets.yaml:3`** 仍引用已改名的 `sealed-secret-template.yaml`~~ —— **本轮已修**：
   （现为 `.yaml.template`）。全仓共 2 处失效引用，均为注释：
   `k8s/external-secrets.yaml:3` 与 `k8s/secret.yaml.template:6`，已改为指向
   `k8s/sealed-secret-template.yaml.template`。`k8s/README.md:62` 原本已正确。
