# 单元 32 — Vercel 部署阻塞定位与校验脚本加固

- 日期：2026-12-09
- 范围：`apps/api` 部署链路；`.verify/scratch/check-vercel-token.cjs`
- 结论：此前「本机无代理配置 / api.vercel.com 不可达」的结论**错误**，本机存在可用系统代理；校验脚本已加固并通过端到端验证

## 1. 现象

用户在终端卡片中运行「校验 Vercel Token」，回传输出只有两行：

```text
SCRIPT_START
TOKEN_PRESENT=yes
```

## 2. 根因

### 2.1 输出为何只到第二行

`.verify/scratch/vercel-auth-result.txt` 的 mtime 仍是 `04:34:48`，内容为脚本自身的 `--selftest` 输出；`Get-Process -Name vercel` 返回 0 个进程。旧版脚本只在各退出分支调用 `flushToFile()`，因此可以断定：用户那次运行**没有走到任何落盘点**即被终止，即卡在 `vercel whoami` 上。

### 2.2 为何卡住

本机直连 `api.vercel.com:443` TCP 超时：

| 目标 | 结果 | 耗时 |
|---|---|---|
| api.vercel.com:443 | TCP_FAIL | 8023 ms |
| vercel.com:443 | TCP_OK | 88 ms |
| api.github.com:443 | TCP_OK | 132 ms |

### 2.3 此前结论错在哪里

此前判定「无代理配置」只检查了 `HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY` 环境变量（三者均为空），漏掉了系统 WinINET 代理：

```text
ProxyEnable = 1
ProxyServer = 127.0.0.1:7897
监听进程    = verge-mihomo (pid 18984)
```

经该代理访问 `api.vercel.com/v2/user`：

| 方式 | HTTP 状态 | 耗时 |
|---|---|---|
| HTTP 代理 | 403 | 0.99 s |
| SOCKS5 | 403 | 0.49 s |
| 直连 | 000（超时） | 12.0 s |

403 是未带凭据时的正常响应，说明**代理链路完全可达**。Vercel CLI 同样识别代理环境变量：用假令牌经代理运行 `vercel whoami`，2.7 秒返回明确的令牌无效错误，而非挂死。

## 3. 修复

`.verify/scratch/check-vercel-token.cjs` 三处加固：

1. **每行落盘** —— `emit()` 内即写 `vercel-auth-result.txt`，进程被终止也留下部分证据。
2. **代理自动探测** —— 未预设代理环境变量时读取 WinINET 注册表（`ProxyEnable` / `ProxyServer`），兼容 `host:port` 与 `http=a:1;https=b:2` 两种形式；先对代理做 4 秒 TCP 探测，可达才注入子进程环境（`HTTP_PROXY` / `HTTPS_PROXY` / `ALL_PROXY`），不可达则回落直连。代理只作用于 spawn 出的子进程，不污染当前进程。
3. **脱敏收窄** —— 通用正则从 `[A-Za-z0-9_\-]{20,}` 收窄为 `[A-Za-z0-9]{28,}`，精确令牌值仍优先整体替换。原先的正则会连带把 `team_xxx` 形式的团队 ID 与正常 CLI 输出涂黑。

## 4. 验证

| 检查 | 结果 |
|---|---|
| `--selftest` | `SELFTEST_LEAK=no` / `SELFTEST_OK` / exit 0 |
| 假令牌端到端 | `PROXY_APPLIED=http://127.0.0.1:7897` / `WHOAMI_EXIT=1` / `RESULT=TOKEN_REJECTED` / 2199 ms |
| 落盘 | 每行同步写入 `vercel-auth-result.txt` |

## 5. 待用户动作

1. 在 https://vercel.com/account/tokens 签发**不含连字符**的令牌（Vercel CLI 68.9.0 在本地预检阶段拒绝含 `-` 的值，且不发起任何网络请求）。
2. 运行新卡片 `verify-vercel-token-3`，在私密字段填入该令牌。
3. **不要运行此前发出的 `deploy-contracts-sepolia` 卡片** —— 合约上线形态尚未确认。

## 6. 仍未解决

`apps/api/openapi.yaml` 中 `servers` 的路径正确性无法本机核实：`fidesorigin.com/api` + `/v1/...` 与 `vercel.json` 的 `/api/v1/*` 函数路径是否同源，需要确认 `apps/api` 的实际部署域名。

