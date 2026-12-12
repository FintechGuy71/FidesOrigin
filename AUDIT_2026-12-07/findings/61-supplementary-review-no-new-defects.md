# findings/61 —— 补充复审（机械不变量检查）：零新增缺陷

生成时间：2026-12-10

范围：`backend/app/`（单元 07 的 14 个文件及其依赖的 `core/` 与 `services/`）与 `data-sync/src/services/`（单元 20 的 6 个文件）

范围外：`apps/web`、`packages/ui`（既定排除，本轮未读未改）

---

## 61.1 触发与范围界定

`SUMMARY.md` 此前记录「残余风险是『补充复审这一遍没跑』」。本轮执行的是**有界版本**，不是逐行重读：单元 07 与单元 20 的首轮都是主会话逐行通读、收口又逐条复核，重复通读的边际收益低。

因此本轮改为机械化的跨文件不变量检查 —— 这类问题在逐行阅读时容易在汇总阶段被漏掉。

**本轮未修改任何源码。**

## 61.2 检查项与结果

| # | 不变量 | 范围 | 结果 |
|---|---|---|---|
| 1 | SQL 注入向量 | backend | 无 |
| 2 | 硬编码密钥 | backend 与 data-sync 服务层 | 无 |
| 3 | 未鉴权的写端点 | backend 控制器 | 无 |
| 4 | 管理员登录锁定是否生效 | auth 控制器 | 已生效（见 61.3） |
| 5 | refresh token 存储降级是否 fail-open | security 模块 | fail-closed |
| 6 | 安全模块中的裸 except | security 与 di 模块 | 4 处全部安全 |
| 7 | 裸 SQL | data-sync 服务层 | 无 |
| 8 | 分页参数边界 | backend 控制器 | 全部有界 |
| 9 | 空 catch | data-sync 服务层 | 2 处，均为尽力而为的 Redis 断开 |

### 61.2.1 SQL 注入

对 backend 扫描字符串拼接进查询的写法，唯一命中是 `backend/app/core/logging.py:154` 的 `format="%(message)s"` —— 那是日志格式串，不是 SQL。

### 61.2.2 硬编码密钥

对两个范围扫描形如「密钥变量名后接 12 位以上字面量」的写法，两个范围均零命中。

### 61.2.3 未鉴权的写端点

backend 控制器下共 11 个写端点装饰器，逐个核对签名中的依赖注入：

- rules 的 4 个写端点全部挂管理员依赖。
- addresses 的 3 个写端点分别挂普通用户与管理员依赖。
- contact 与 auth 的写端点为设计上免鉴权（联系表单、登录、刷新、登出）。

### 61.2.4 refresh token 降级

`backend/app/core/security.py:105` 的 `_require_refresh_store()` 在存储不可用时于 `backend/app/core/security.py:110` 抛 `AuthenticationException`，不是放行。

`backend/app/core/security.py:118` 的 `async def create_refresh_token` 同样保证存储失败不返回令牌。

### 61.2.5 裸 except

`backend/app/core/di.py:254` 的 `await session.rollback()` 之后重新抛出，不吞异常。

`backend/app/core/security.py:589` 的 `body = ""` 是签名中间件读 body 失败后的降级，签名校验仍会执行。

`backend/app/core/security.py:851` 的 `return self.requests_per_minute` 只影响限流响应头，不参与限流判定。

### 61.2.6 分页边界

`backend/app/controllers/transactions.py:219` 的 `page: int = Query(default=1, ge=1, le=10000` 与 `backend/app/controllers/transactions.py:220` 的 `page_size: int = Query(default=20, ge=1, le=100` 均有上下界。

`backend/app/controllers/addresses.py:335` 的 `limit: int = Query(default=20, ge=1, le=100` 同样有界。

## 61.3 一条被独立核实推翻的假设

`backend/app/controllers/auth.py:69` 的注释写着 `DEAD CODE`，而登录端点的响应表声明了 423。

据此我假设**管理员登录锁定未生效**。独立核实后该假设被推翻：

`backend/app/controllers/auth.py:414` 的 `attempt_allowed, retry_after = await _consume_login_attempt` 是原子的先查后增实现，锁定时于 `backend/app/controllers/auth.py:419` 抛 `status_code=status.HTTP_423_LOCKED`。

被标注为死代码的是 `backend/app/controllers/auth.py:62` 的 `async def _check_account_lockout` 旧实现，它被更强的原子实现取代；`backend/tests/test_audit2026_unit07.py:106` 的 `auth._check_account_lockout` 断言印证了这一点。

**结论：不是缺陷。** 这条记录的价值在于它是独立核实的结果，而不是采信注释。

## 61.4 明确未覆盖的范围

1. 未对单元 07 的 14 个文件与单元 20 的 6 个文件做逐行重读（首轮已逐行通读）。

2. 未验证运行时与并发行为。

3. 19 个 `response_model` 端点中只抽查了分页类，未逐一比对返回形状。

4. 未检查 N+1 查询模式。

## 61.5 结论

**本轮机械不变量检查未发现任何新缺陷。**

残余风险从「补充复审完全没跑」降为「跑过有界版本，未覆盖范围见 61.4」。
