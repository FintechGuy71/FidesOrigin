# 独立日更唤醒器

GitHub 的 `schedule` 触发器实测会比名义时间晚数小时创建运行（2026-12-18 的三次唤醒晚了约 6.6 小时），
而日更证据的有效期是 26 小时。晚到的唤醒会让证据在下一轮之前过期。

本目录是一个极小的外部调度器：它只在与工作流相同的三个名义分钟运行，向仓库发送一个
`repository_dispatch` 事件（`event_type: daily-wake`）。它不签名、不认领 UTC 日、不碰链、
也不读取任何仓库密钥。认领、签名与发布的全部约束仍然由
`.github/workflows/daily-sanctions-sync.yml` 与 `data-sync/scripts/daily-attempt.js` 负责。

## 环境变量

| 名称 | 必填 | 说明 |
|---|---|---|
| `GITHUB_TOKEN` | 是 | 具备该仓库 `repository_dispatch` 权限的令牌。**建议使用只限本仓库、只含 Actions 写权限的细粒度令牌。** |
| `GITHUB_REPOSITORY` | 是 | 形如 `FintechGuy71/FidesOrigin` |
| `WAKE_CRON` | 是 | 只能是 `17 7 * * *`、`41 7 * * *`、`23 8 * * *` 之一 |
| `WAKE_REHEARSAL` | 否 | `true` 时只做演练：不认领、不签名、不写链，用于上线前验证 |

## 调度

三个名义唤醒各部署一个外部定时任务，分钟数与工作流保持一致。GitHub 自带的 `schedule`
继续保留，作为外部调度器不可用时的兜底。

## 安全性质

- 手动点击 “Run workflow” 仍然只能预演，不能发布。
- 外部唤醒创建的运行同样受“每个 UTC 日只认领一次”“失败不重签”约束。
- 运行创建时间早于名义唤醒时间的唤醒会被拒绝，因此外部调度器无法把日更提前，
  也就不会缩短次日的 26 小时证据窗口。
