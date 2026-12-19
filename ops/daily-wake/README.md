# 独立日更唤醒器

GitHub 的 `schedule` 触发器实测会比名义时间晚数小时创建运行（2026-12-18 的三次唤醒晚了约 6.6 小时），
而日更证据的有效期是 26 小时。晚到的唤醒会让证据在下一轮之前过期。

本目录是外部调度器：Cloudflare Worker `fidesorigin-daily-wake` 在三个名义唤醒的下一分钟触发，
向仓库发送 `repository_dispatch` 事件（`event_type: daily-wake`）。它不签名、不认领 UTC 日、
不碰链，也不读取任何仓库密钥。认领、签名与发布的全部约束仍然由
`.github/workflows/daily-sanctions-sync.yml` 与 `data-sync/scripts/daily-attempt.js` 负责。

## 文件

| 文件 | 用途 |
|---|---|
| `worker.mjs` | 部署到 Cloudflare 的模块，同时被本地运行器导入 |
| `run-wake.mjs` | 本地运行器，导入同一份模块，用于演练与人工补唤醒 |

## 调度

| Cloudflare 触发器 | 名义唤醒 | 载荷 cron |
|---|---|---|
| `18 7 * * *` | 07:17 | `17 7 * * *` |
| `42 7 * * *` | 07:41 | `41 7 * * *` |
| `24 8 * * *` | 08:23 | `23 8 * * *` |

触发器比名义分钟晚一分钟，保证它创建的运行不会早于名义分钟。工作流会拒绝早于名义分钟的运行，
因为提前发布会缩短次日的 26 小时证据窗口。GitHub 自带的 `schedule` 继续保留，
作为外部调度器不可用时的兜底。

## 绑定

| 名称 | 类型 | 说明 |
|---|---|---|
| `GITHUB_REPOSITORY` | 纯文本 | `FintechGuy71/FidesOrigin` |
| `GITHUB_TOKEN` | 密钥 | 具备该仓库 `repository_dispatch` 权限的令牌。**建议使用只限本仓库、只含 Actions 写权限的细粒度令牌。** |

## 人工补唤醒与演练

```bash
cd ops/daily-wake
GITHUB_REPOSITORY=FintechGuy71/FidesOrigin GITHUB_TOKEN=... node run-wake.mjs '17 7 * * *' true   # 演练
GITHUB_REPOSITORY=FintechGuy71/FidesOrigin GITHUB_TOKEN=... node run-wake.mjs '17 7 * * *'        # 正式
```

演练不认领、不签名、不写链，用于上线前验证外部唤醒链路。运行器导入的是部署到 Cloudflare 的同一份
模块，因此本地运行同时验证了线上代码。

## 安全性质

- 手动点击 “Run workflow” 仍然只能预演，不能发布。
- 外部唤醒创建的运行同样受“每个 UTC 日只认领一次”“失败不重签”约束。
- 运行创建时间早于名义唤醒时间的唤醒会被拒绝，因此外部调度器无法把日更提前，
  也就不会缩短次日的 26 小时证据窗口。
