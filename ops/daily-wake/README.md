# 独立日更唤醒器

GitHub 的 `schedule` 触发器实测会比名义时间晚数小时创建运行，而日更证据的有效期是 26 小时。
晚到的唤醒会让证据在下一轮之前过期。

本目录是外部调度器：Cloudflare Worker `fidesorigin-daily-wake` 在八个名义唤醒的下一分钟触发，
向仓库发送 `repository_dispatch` 事件（`event_type: daily-wake`）。它不签名、不认领 UTC 日、
不碰链，也不读取任何仓库密钥。认领、签名与发布的全部约束仍然由
`.github/workflows/daily-sanctions-sync.yml` 与 `data-sync/scripts/daily-attempt.js` 负责。

## 文件

| 文件              | 用途                                                           |
| ----------------- | -------------------------------------------------------------- |
| `worker.mjs`      | 部署到 Cloudflare 的模块，同时被本地运行器导入                 |
| `run-wake.mjs`    | 本地运行器，导入同一份模块，用于演练与人工补唤醒               |
| `worker.test.mjs` | 核对八个唤醒、提前拒绝、绑定校验与 GitHub 响应                 |
| `wrangler.jsonc`  | Worker 名称、入口、纯文本绑定与覆盖八次唤醒的单个 Cron Trigger |

## 调度

| Worker 触发时间 UTC | 名义唤醒 | 载荷 cron     |
| ------------------- | -------- | ------------- |
| 07:18               | 07:17    | `17 7 * * *`  |
| 08:18               | 08:17    | `17 8 * * *`  |
| 09:18               | 09:17    | `17 9 * * *`  |
| 10:18               | 10:17    | `17 10 * * *` |
| 11:18               | 11:17    | `17 11 * * *` |
| 12:18               | 12:17    | `17 12 * * *` |
| 13:18               | 13:17    | `17 13 * * *` |
| 14:18               | 14:17    | `17 14 * * *` |

Cloudflare 使用一个范围触发器 `18 7-14 * * *`，在 07:18 至 14:18 UTC 每小时触发一次。
Worker 根据事件的 `scheduledTime` 选择对应的名义分钟。单个触发器也保持在 Workers Free
每账户五个 Cron Trigger 的额度内。

若平台延迟触发，Worker 会选择最近一个已经到点的名义唤醒，不会因为实际触发分钟变化而丢失该小时。

触发器比名义分钟晚一分钟，保证它创建的运行不会早于名义分钟。工作流会拒绝早于名义分钟的运行，
因为提前发布会缩短次日的 26 小时证据窗口。GitHub 自带的 `schedule` 继续保留，
作为外部调度器不可用时的兜底。

两类唤醒共用同一个 UTC 日认领。第一个成功认领的运行拥有当天唯一的发布权；后续唤醒只会验证
已有发布并跳过，不会再次取签名密钥、写链或激活发布。

## 绑定

| 名称                | 类型   | 说明                                                                                                              |
| ------------------- | ------ | ----------------------------------------------------------------------------------------------------------------- |
| `GITHUB_REPOSITORY` | 纯文本 | `FintechGuy71/FidesOrigin`                                                                                        |
| `GITHUB_TOKEN`      | 密钥   | 具备该仓库 `repository_dispatch` 权限的令牌。细粒度令牌需要本仓库的 Contents 写权限，经典 PAT 需要 `repo` scope。 |

密钥只保存在 Cloudflare Worker 的加密绑定中，不写入仓库或 `wrangler.jsonc`。

`repository_dispatch` 端点对细粒度令牌要求的是 Contents 写权限，不是 Actions 写权限
（见 GitHub REST 文档的 Create a repository dispatch event 一节）。

线上当前绑定的是经典 PAT（`repo` scope）。改用细粒度令牌需要重新签发并轮换现有凭据，
该变更已按决定暂缓，记录在 `docs/decisions/2026-12-19-signing-key-and-wake-token.md`。

## 人工补唤醒与演练

```bash
cd ops/daily-wake
GITHUB_REPOSITORY=FintechGuy71/FidesOrigin GITHUB_TOKEN=... node run-wake.mjs '17 7 * * *' true
GITHUB_REPOSITORY=FintechGuy71/FidesOrigin GITHUB_TOKEN=... node run-wake.mjs '17 7 * * *'
```

第一条命令只做演练，不认领、不签名、不写链。运行器导入的是部署到 Cloudflare 的同一份模块，
因此本地运行同时验证了线上代码的唤醒逻辑。

## 安全性质

- 手动点击 “Run workflow” 仍然只能预演，不能发布。
- 外部唤醒创建的运行同样受“每个 UTC 日只认领一次”“失败不重签”约束。
- 运行创建时间早于名义唤醒时间的唤醒会被拒绝，因此外部调度器无法把日更提前。
- 未知 Cron、未知唤醒分钟、缺失绑定和 GitHub 非 204 响应都会在发送或发布前失败。
