# 复核公开筛查的每日观测窗口

[只读巡检](../.github/workflows/screening-freshness.yml)每天在 UTC 07:53 和 08:47 各检查一次官网和独立 API。两条路径各测一次名单查询及一次原生资产转账前筛查。每轮还会检查后台健康状态，以及缺少资产上下文时是否拒绝转账筛查。

这里统计的是固定样本的探测结果。它不能证明全量用户请求的可用率、各地区延迟、通知已送达或日更已完成签名和发布。实际发布要另核对[认领与结算](DAILY_FRESHNESS.md)，上线验收见[筛查发布与验收](SCREENING_OPERATIONS.md)。

## 两个截止检查与连续 30 天记录

[独立调度器](../ops/daily-wake/README.md)按上述两个时点发送 `screening-watch`。接收端验证主分支、首次尝试、事件类型、来源、UTC 时间及各自时段。GitHub 原生定时入口继续保留。两种来源的有效回执均写入 `receipts`。同一时段只取最早结束的一份计入覆盖。迟到的另一份仍保留，不能挤占后续时段。同源重复、结果不符、两端或两来源版本冲突和缺档都须复核。样本只保留公开版本、块号、块哈希、名单根和证据起止时间组成的摘要，不导出被查地址或决策内容。

[验收作业](../.github/workflows/screening-acceptance.yml)使用 Actions 及仓库读取权限，不持有签名凭据、数据库连接或发布权限。08:47 的第二次唤醒还检查首窗，09:17 的 `screening-window-close` 检查两窗。两个时点都有原生计划兜底。检查按原始时间边界计算，晚到的检查不能把迟到样本变成按时。首窗要求已有带版本摘要的有效样本。收窗再把两窗摘要与当日唯一成功的自然日更逐项比对，核对认领、同步、终局、激活及结算。已覆盖时，尚在运行的备份单列，次日必须查清。任何一路失败都不能当作未发生。

- 取样与截止检查分别计时。首窗检查须在 08:47（含）至 09:17（不含）完成，双窗检查须在 09:17（含）至 10:17（不含）完成。用原始运行的创建、取证和完成时间核对，迟到的原生备份可以诊断故障，不能替代准时回执。若首窗已经覆盖，暂未结束的备份单列。次日核实两次截止检查、首尝试工件及各自的发布摘要。前日告警保留在对应日期，不能把覆盖完整的后一天连续判错。
- 对重跑记录只读取同一运行的首次尝试。原始证据无法核实时，相关日期须复核。外部手工演练须有明确来源、成功的 dry-run 日志，并且认领和实发步骤全部跳过。手工实发不能算作自然激活。
- 每次运行保存 `screening-acceptance-<run_id>-1`，保留 35 天。首窗看 `first-window.json`，两窗看 `current.json`。档案按 Actions 运行、工作流路径、提交、工件名及 SHA-256 核对。失败时检查日志注解和已有报告。若无可用清单，`incomplete.json` 仅标记缺测。
- 从 2026-12-21 UTC 开始，次日收窗生成上一完整 UTC 日的 `closed.json`。每日必须有且只有一次自然激活，后续确认为跳过，并有一次成功的定时完整性审计。只采纳定时审计首次执行的 `screening-integrity-<runId>-1` 回执。运行号、提交、检查时间、版本、区块高度及包含区块哈希、根和有效期的发布指纹必须与日更记录相符。当天可等待尚未发生的审计，封存时缺档、只核到旧版或指纹冲突均不通过。周一还要有当周唯一的自动 FATF 检查点，零增量与有增量分列。有增量时逐批核对回执、签名核验结果、索引高度和数量，并要求两个独立归档读取端都无剩余差异。预演与检查点要能核对同一期来源、签发范围和时间。区块时间戳以秒计，必须落在本次预演至任务结束的区间内，两端使用生产校验相同的 240 秒时钟容差。用 Node 24 内置 Keccak-256 重算有序批次摘要，测试则用 data-sync 已锁定的 ethers 独立计算期望值。检查点的 plan 另含原始快照，公开验收不声称能从摘要重建快照。推送预演、手工演练和重新执行不作自然运行证据。外部来源字段是请求方声明，审查时另与 Cloudflare 执行日志核对。
- `ledger.json` 独立读取每天的收窗工件，重新计算最近 30 个已结束的 UTC 日。当天 `observing` 不计入连续数，缺日为 `unobserved`，问题日为 `review`。两份有效收窗结论冲突时保留双方运行及摘要。只有 30 个日期连续为 `accepted` 才会出现 `passed=true`。第一段最早覆盖 2026-12-21 至 2027-01-19，在 2027-01-20 收窗后判断。可选 Chainalysis 核验缺口独立显示，缺失不代表零命中。
- 原生截止检查核对本次 GitHub 运行的创建日期和计划分钟。同日迟到允许诊断。运行跨 UTC 日排队时只记录缺测，不能替另一天封存。
- 两个收窗任务并发时各自保存 `closed.json`，互不等待。已有合格报告但另一任务仍在运行时，台账把该日列为 `pending`，暂不计入连续天数。已知另一任务结束却无法核验首次工件时，该日列为 `review`，原因是 `unverified-close`。整日无可核报告时仍为 `unobserved`。后续收窗只按可核验的原始报告复算。两份报告一致并满足全部条件后才可计入，早期问题会单独告警。
- GitHub 失败检查和注解是平台告警记录。通知送达个人邮箱或其他渠道须另有回执。两路调度均依赖 GitHub 执行，平台整体停摆时恢复后必须核对 `unobserved`，不能以补跑填补。

## 用已下载的工件离线复算

在仓库根目录使用 Node.js 22 或更高版本。指定 UTC 首日、末日和本地证据目录，首尾日期均计入，最多 30 天。末日须已过 UTC 09:17。

```
node scripts/screening-window.cjs 2026-12-17 2026-12-17 ./watch-evidence
```

目录内只需一份 `runs.json` 和清单中每次首次运行的探测文件。以下编号仅作示例。

```
watch-evidence/
  runs.json
  screening-observation-123-1/screening-observation.json
  screening-observation-124-1/screening-observation.json
```

脚本全程离线，仅按已校验的运行号读取固定文件名，不遍历目录、不解压归档，也不采用工件内的路径。清单上限 256 KiB，单份观测上限 8 KiB。重复 JSON 键、无效 UTF-8、符号链接或多重硬链接文件不予采用。报告中的 `inventorySha256` 和各有效样本的 `sha256` 便于核对原始字节。需保存原始下载文件，并在受信任的只读 Actions 记录中另核运行号、提交和工件来源。文件摘要本身不能证明来源。

## 获取只读输入

若已下载清单和工件，跳过本节。下面的 PowerShell 7 示例使用已具备读取权限的 GitHub CLI，只读取既有运行记录。选择一个新的空目录。不要把完整 API 响应、日志、密钥或其他工件放入目录。

```powershell
$from = '2026-12-17'
$through = '2026-12-17'
$repo = 'FintechGuy71/FidesOrigin'
$directory = New-Item -ItemType Directory -Path './watch-evidence' -ErrorAction Stop
$endpoint = "repos/$repo/actions/workflows/screening-freshness.yml/runs?branch=main&created=$from..$through&per_page=100"
$fields = '{total_count:.[0].total_count,runs:[.[].workflow_runs[]|{id,run_attempt,event,path,head_branch,head_sha,created_at,updated_at,status,conclusion,repository:.repository.full_name}]}'
$inventory = gh api $endpoint --paginate --slurp --jq $fields
if ($LASTEXITCODE -ne 0) { throw '读取运行清单失败' }
$inventory | Set-Content -LiteralPath (Join-Path $directory.FullName 'runs.json') -Encoding utf8NoBOM
$listed = $inventory | ConvertFrom-Json
foreach ($run in $listed.runs) {
    if ($run.run_attempt -ne 1 -or $run.status -ne 'completed' -or
        $run.conclusion -notin @('success', 'failure') -or "$($run.id)" -notmatch '^[1-9][0-9]*$') { continue }
    $name = "screening-observation-$($run.id)-1"
    gh run download $run.id --repo $repo --name $name --dir (Join-Path $directory.FullName $name)
    if ($LASTEXITCODE -ne 0) { Write-Warning "请核对运行 $($run.id) 的工件" }
}
node scripts/screening-window.cjs $from $through $directory.FullName
```

每次查询限定为同一日期范围和同一工作流，清单最多接收 256 条。保留失败和中断记录。30 天通常预期 60 个时段。若 `total_count` 大于清单实际条数，`unlistedRuns` 会显示差额，需分段查询后分别复核。只读巡检的工件保留期为 35 天。不要以同名部署工件、重跑、手工预演或后来补测填补缺失。

## 指标和故障处置

每天两个半开时段分别为 UTC [07:53, 08:47) 和 [08:47, 09:17)。前者在目标更新时点 07:17 后留出 30 分钟，后者用于在前一天准时观察的 26 小时快照到期前再检查一次。09:17 是本报告的统计边界，实际证据是否过期仍取决于公开响应的到期时间。按运行创建日及原始 cron 分配时段，按探测结束时间判断是否赶上。第一轮晚到不能占用第二轮。每个时段记录计划、创建、开始、结束时刻及从计划到开始的 `lagSeconds`。

| 结果 | 如何判读与复核 |
| --- | --- |
| `coveragePercent`、`complete` | 覆盖率按取得有效结果的时段数除以预期时段数。协议失败的真实样本也占分母。缺档、重复运行、重复探测编号、同一时段冲突、旧档、超时、未列完及结果矛盾都会使完整窗口指标 `metrics` 为空。即使覆盖率为 100%，也要检查额外异常。 |
| `metrics` | 仅在完整窗口中给出协议就绪、有效版本就绪和本期已更新的探测比例。上一周期仍有效的快照可能满足前两项，却不满足第三项。 |
| `observed.groups` | 按主机、动作、边缘缓存类别分别列出有效版本的样本数、最大证据年龄和最近秩 p95、p99 毫秒数。缓存未知单列。缺失或失败不补零。样本量很小时，高分位数可能等于最大值。 |
| `slots` 的 `unobserved`、`delayed` 或 `duplicate` | 对照工作流的创建和排队时间，检查当日是否未触发、错过时段或重复。再看 `exceptions` 区分未完成运行、缺档及格式错误。同源重复或跨来源冲突时排除整个时段。 |
| `protocol-failure`、`degraded`、`expired`、`overdue` | 先对比官网、独立 API 和后台健康状态，再核对活动清单、当日自然任务、终局与撤销状态。协议失败应退出 1，其余三种应退出 2，Actions 应显示失败。 |
| `expiring` 或 `expiryWarning=true` | 剩余有效时间不足两小时。仍有效的本期版本只发工作流警告，可能同时显示作业成功。检查原始警告注解及第二次观测，确认恢复时点。 |
| `outcome-mismatch` | 探测预期退出码与 Actions 成败矛盾。检查探测步骤、警告注解、归档步骤及作业结论，不能由作业状态推断通知送达。 |
| `legacy` | 旧档缺少可核实的原始 cron 和运行绑定，只汇总为历史观察。更多散样本可显式交给 `node scripts/screening-observations.cjs --summary INPUT...`，不能据此补齐时段。 |

离线汇总命令退出 0 表示本窗口完整且无待复核信号，退出 2 表示已有报告但需要复核，退出 1 表示日期或清单输入无法使用。故障恢复以之后独立观测和原始运行记录为准，保留历史缺口，不重放签名或交易。
