# 日更、公开筛查与多链情报的独立唤醒器

Cloudflare Worker `fidesorigin-daily-wake` 按 UTC 定时向 `FintechGuy71/FidesOrigin` 发送
`repository_dispatch`。GitHub 自带的日更计划仍可兜底。Worker 不接触发布数据库、签名器或链，
也不提供 HTTP 入口。`wrangler.jsonc` 关闭了 `workers.dev` 与预览地址，未绑定公开路由。

## 五个定时触发器

| Cloudflare cron      | 事件类型                 | UTC 用途与有效窗口                                                      |
| -------------------- | ------------------------ | ----------------------------------------------------------------------- |
| `18 7-14 * * *`      | `daily-wake`             | 每小时一次，从 07:18 至 14:18。各次有效 60 分钟                         |
| `53 7 * * *`         | `screening-watch`        | 第一次只读巡检，07:53 至 08:47                                          |
| `47 8 * * *`         | `screening-watch`        | 第二次只读巡检，08:47 至 09:17                                          |
| `17 9 * * *`         | `screening-window-close` | 只读核对当天观测记录，09:17 至 10:17                                    |
| `6,21,36,51 * * * *` | `intelligence-wake`      | 每 15 分钟检查多链情报，当前时段有效 15 分钟，最迟于 UTC 日期切换时截止 |

所有窗口均含起点、不含终点。Worker 先核对 `scheduledTime` 的原始 UTC 日期、时分和当前时间。
同一分钟内的秒和毫秒会向下归零，例如 `07:18:57.123Z` 记为 `07:18:00.000Z`。
控制器的有限数值时间戳按毫秒精度解析。同一分钟内若本地时钟落后最多一秒，最多等待一次再检查。仍早于计划时刻时拒绝发送。
迟到不会改变所属时段或延长截止时间。未来、跨日、错时段和过期事件都会被拒绝。

保持原有观测设置。核对定时调用状态、子请求数量和 GitHub 运行回执。若当时没有保留异常明细，不能只凭平台计数推断失败原因。令牌在内存中只去掉两端的 HTTP 空白，任何内部空白和控制字符都会阻断请求，已保存的绑定不变。

日更载荷的 `cron` 保留 GitHub 对应的名义计划，`scheduled_at` 则保留 Worker 实际的计划分钟。
例如 07:18 的事件如下。

```json
{
  "event_type": "daily-wake",
  "client_payload": {
    "cron": "17 7 * * *",
    "scheduled_at": "2026-12-21T07:18:00.000Z",
    "source": "cloudflare-worker",
    "rehearsal": false
  }
}
```

两次巡检、收窗和多链情报的载荷只有 `cron`、`scheduled_at`、`source` 三个字段。
`cron` 直接使用表中的触发表达式，`source` 固定为 `cloudflare-worker`。

多链情报独立检查[公开清单](https://api.fidesorigin.com/v1/public/intelligence)。请求不携带身份信息或地址，
不跟随重定向，限时 8 秒，最多接受 128 KiB。清单有效、未过期且生成时间距今不足 40 分钟时立即结束。
清单已满 40 分钟、无效或不可用时，先再次核对时段，再向 GitHub 单独派发 `intelligence-wake`。
该事件由[公开情报工作流](../../.github/workflows/intelligence.yml)接收，不认领日更名额，也不启动筛查。
原有日更和巡检无需访问情报清单。
即使收窗与第三次 GitHub 日更同在 09:17，两类事件也由各自的工作流接收。
巡检和收窗不参加日更认领。

## 日更认领与核验

[日更工作流](../../.github/workflows/daily-sanctions-sync.yml) 只接收主分支的首次计划或外部唤醒运行。
依赖安装后，`validate-wake.mjs` 在 GitHub 运行器上核对原始 JSON 事件、仓库、触发类型、
四个载荷字段、布尔类型、GitHub 运行创建时间和当前 UTC 时段。外部事件在排队后也必须仍有效。
GitHub 原生计划允许同日迟到。[数据库认领](../../data-sync/scripts/daily-attempt.js) 继续控制
每天最多一次实发。认领失败、结算不明或已认领后失败时，按[日更处置手册](../../docs/DAILY_FRESHNESS.md)
核对原始记录，禁止重新签名。

当前兼容日期固定为 2025-01-01。[Cloudflare 的重定向兼容说明](https://developers.cloudflare.com/workers/configuration/compatibility-flags/#reject-redirects-in-fetch)指出，该日期默认不支持 `redirect: 'error'`。所有触发共用的发送函数使用 `manual`，拒绝所有 3xx，不跟随跳转，不重复派发。

GitHub 返回 HTTP 204 只确认接收事件。核实自然触发时，逐一比对 Cloudflare 定时调用记录、GitHub 运行号和
`daily-wake.json` 中的 `source`、`scheduled_at`、`created_at`。如有发送日志，一并核对。
外部 `source` 由调用者填写，持有派发权限的其他客户端同样可以填写该值。单看载荷、工作流成功状态或
人工演练都无法证明 Cloudflare 自然触发或当天完成发布。

## 绑定与权限

| 名称                | 类型     | 要求                                                               |
| ------------------- | -------- | ------------------------------------------------------------------ |
| `GITHUB_REPOSITORY` | 纯文本   | 仅接受 `FintechGuy71/FidesOrigin`，大小写也须一致                  |
| `GITHUB_TOKEN`      | 加密绑定 | 允许对该仓库创建 `repository_dispatch`，不得写入仓库、命令行或日志 |

细粒度令牌需要目标仓库的 **Contents 写权限**。经典 PAT 需要 `repo`。
按[现有决定](../../docs/decisions/2026-12-19-signing-key-and-wake-token.md)，当前经典 PAT
拥有 `gist`、`repo`、`workflow`，同时用于发布机的 Git 和 GitHub API，权限大于派发所需。
令牌沿用原绑定，未作轮换。程序只派发上述事件，令牌自身的授权范围更广。

## 手工命令

在已安全注入两个绑定的环境中，显式指定当前 UTC 的名义时段。以下演练命令对应
07:17 至 08:17，向 GitHub 发送真实的演练事件。工作流会验证上下文并预演，不认领、不签名、不写链。

```bash
cd ops/daily-wake
node run-wake.mjs '17 7 * * *'
```

手工命令的 `source` 固定为 `manual`，`scheduled_at` 使用当天名义分钟 `HH:17:00.000Z`。
只有末尾显式追加 `--live` 才会申请实发，获准后会占用当天唯一名额。缺少时段、不在对应的一小时内、
额外参数和旧式 `true` 或 `false` 参数都会报错退出。GitHub 界面的 `Run workflow` 仍只允许预演。

## 离线测试

在仓库根目录执行 `node --test ops/daily-wake/worker.test.mjs`。
安装好 `data-sync` 的依赖后，再执行 `node --test data-sync/test/daily-external-wake.test.js`。
两组测试使用模拟请求，不需要真实令牌。
