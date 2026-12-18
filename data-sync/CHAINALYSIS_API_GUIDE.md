# Chainalysis 逐址筛查缓存

每日同步只接受经过独立摘要校验的授权批次。缺少文件时，`sourceHealth.chainalysis` 为 `false`，日志会记录覆盖不足。其他制裁源照常运行。设置 `CHAINALYSIS_API_KEY` 不会生成这个文件。

[Chainalysis 的免费工具公告](https://www.chainalysis.com/blog/sanctions-screening-tools/)介绍的是按地址查询的 API 和预言机。[原申请页面](https://www.chainalysis.com/free-cryptocurrency-sanctions-screening-tools/)现转到 [Address Screening](https://www.chainalysis.com/product/address-screening/)。截至 2026-12-16，未从这些官方资料确认可匿名下载且持续更新的全量地址清单。

[每日工作流](../.github/workflows/daily-sanctions-sync.yml)通过独立的受控交接步骤处理可选批次。[独立筛查脚本](scripts/fetchChainalysisData.js)查询一组固定样本后写入 Prisma，不提供每日缓存。不要用 OFAC、其他供应商的结果或测试地址填补缺口。

## 数据来源与授权

[Chainalysis 使用政策](https://www.chainalysis.com/acceptable-use-policy/)第 2、3 节对批量导出、公开披露、API 集成和缓存设有限制。接入前需核实项目获许使用的接口、存储与公开发布范围。单有 API 密钥无法证明这些权限。缺少依据时，保留覆盖缺口。

2026-12-16 核查时，2022 年公告中的[预言机文档](https://go.chainalysis.com/chainalysis-oracle-docs.html)已跳转到官网首页。以太坊主网旧合约的[最近一次可见名单更新](https://eth.blockscout.com/tx/0x5446ac44bc6aa4558911d71b95627a7dedf97d7ebc248bdd9644a617e15cd72f)在 2026-03-18 UTC。读取最新区块无法证明旧名单仍在维护。

[历史导入](scripts/importHistoricalData.js)和[综合导入](scripts/importComprehensive.js)在没有密钥时跳过可选的 Chainalysis 筛查。单独指定该来源时缺少密钥会失败。旧接口的当前访问资格和返回格式需向供应商核实。导入拒绝 404、异常响应和不完整批次。只有格式符合预期的明确空数组才代表该地址本次未命中。

## 离线检查

在 `data-sync` 目录下执行以下命令。第一条检查默认文件，第二条检查指定文件。

```sh
node src/chainalysisCache.js
node src/chainalysisCache.js /path/to/authorized-snapshot.json
```

检查只读本地文件，无需密钥或网络。输出仅含状态、有效时间和计数，不打印地址。退出码 0 表示文件通过结构和时效校验。退出码 1 表示文件不可用。

| 状态 | 含义 |
| --- | --- |
| `missing` | 文件不存在 |
| `unreadable` | 文件无法读取或 JSON 无法解析 |
| `invalid` | 批次不完整、字段不合法、时间格式不对、地址重复或无效 |
| `future` / `stale` | 原始筛查时间晚于当前时间或距今超过 48 小时 |
| `ok` | 离线检查通过。实际归因还需与当次有效制裁名单比对 |

## 暂存已授权的批次

若可信系统已交付下述格式的文件，并通过独立可信渠道提供文件原始字节的 SHA-256，可在离线环境中暂存。最后一个参数是尚不存在的新目录。

```sh
node src/chainalysisCache.js --stage /path/to/authorized-snapshot.json "$TRUSTED_SHA256" /path/to/new-staging-dir
```

成功时输出 `staged`、原始时间和计数。新目录下的 `chainalysis-sanctions.json` 与输入逐字节一致。命令不联网，不自动安装到每日任务，也不覆盖已有目录。摘要不符时返回 `digest-mismatch`，参数错误、目录已存在或写入失败时分别返回 `invalid-arguments`、`destination-exists` 或 `stage-failed`。所有失败均以非零退出。

摘要只校验文件与交付凭证的一致性。用待验文件自己计算的摘要无法证明出处。暂存成功后仍须在获准的运行环境核实原始筛查时间、批次范围和独立命中。

## 缓存格式

以下是项目内部的 JSON 示例，地址和日期均为测试值。仅在获得相应数据使用、缓存和发布授权后，才可由可信系统提供真实筛查结果。读取器能验证格式与时效，无法证明文件来自供应商。

```json
{
  "source": "Chainalysis",
  "complete": true,
  "fetchedAt": "2026-12-01T00:00:00.000Z",
  "results": [
    { "address": "0x1111111111111111111111111111111111111111", "isSanctioned": true },
    { "address": "0x2222222222222222222222222222222222222222", "isSanctioned": false }
  ]
}
```

- `complete` 仅表示该批次内每个地址均已成功筛查，不代表覆盖全量。接口错误、超时或未完成的批次不可标为完成。上游失败时应撤下无效文件，禁止刷新旧文件时间冒充新结果。
- `fetchedAt` 使用该批结果最早的原始筛查时间，格式为带毫秒的 UTC 时间，等同 JavaScript 的 `Date.toISOString()`。复制或恢复文件不会延长有效期。
- `results` 至少包含一条记录。地址必须为非零、带 `0x` 前缀的有效 EVM 地址，忽略大小写后不得重复。只有明确命中制裁的结果才可写 `true`。无法确定的状态不得写成 `false`。
- 任意一条记录不合格都会使整批失效。旧版地址数组、按链分组的对象、附加字段和外部风险分值均不接受。

## 受控交付与正式核验

[日更工作流](../.github/workflows/daily-sanctions-sync.yml)仅在已认领的首次自然运行中允许交付。两个输入各有独立用途。

| 输入 | 用途 |
|---|---|
| `CHAINALYSIS_BATCH_BASE64` | 可选的 Actions 机密。授权交付方提供原始 UTF-8 JSON 的标准 Base64，保留所需填充，不插入空白。此处限制为 48,000 个 ASCII 字节，解码后最多 36,000 字节。超出限制必须换用另行审查的受控交付方式，不要裁剪名单。 |
| `CHAINALYSIS_CACHE_SHA256` | 独立可信渠道核实的原始 JSON 字节 SHA-256，由已有 Actions 变量入口提供。核对的是解码后的原始文件。 |

[GitHub 机密大小限制](https://docs.github.com/en/actions/reference/security/secrets)适用于编码后的内容。只有具备授权的数据交付方和复核方才应配置这两个值。两个字段本身无法证明角色分离或数据来源。若使用授权不涵盖在托管运行器暂存结果，不得配置交付。不要把真实批次提交到版本库、工件、命令行或共享缓存。

交接步骤仅将校验通过的字节以独占方式落在本次运行的私有临时目录。读取时再验摘要、原始时点、结构和本轮范围。工作流不会从共享缓存恢复这一批次。手工预演没有交付权限，预演显示 `missing` 不能用于证明正式配置缺失。离线核验可指定 `CHAINALYSIS_BATCH_FILE` 及独立的 `CHAINALYSIS_CACHE_SHA256`，未指定文件才使用本地默认路径。离线文件读取上限为 16 MiB。

## 每日同步如何使用

[每日同步](scripts/daily-sync.js)先确定本轮三源名单，排除仍待复核的新增地址，再与辅助批次逐一比对。只有独立的实时来源才可纳入范围。低置信、降级及静态记录不能证明本轮覆盖。历史合并库不保留原 Chainalysis 归因。辅助结果不参与成员判定、风险分、链上标签、Merkle 根、交易决策或制裁解除。

| 结果 | 解读 |
|---|---|
| `missing`、`unverified`、`digest-mismatch` | 未交付、无独立摘要或原文不符。缺证据不推断为阴性。 |
| `no-eligible` | 缺少可交叉核验的当前名单。空集不能证明覆盖。 |
| `partial-coverage`、`scope-mismatch` | 缺地址、含额外地址或范围不可确认。即使两个集合大小相同，成员不同时也拒绝整批。 |
| `no-match` | 完整范围均有明确阴性，保留 `coverageComplete=true` 及 `gap=true`，不放行或清除名单。 |
| `ok` | 运行中的批次只有在逐一覆盖本轮所有适用地址、身份与时点检查通过且有正交集时，才可以清除缺口。离线 CLI 的同名状态只证明结构和时效。 |

统计见 `summary.chainalysisCache`。本轮应查、实际筛查、明确覆盖、漏查和范围外数量分别为 `eligible`、`screened`、`covered`、`missing`、`extra`。未核验的计数保留为空。阳性为 `positive`，可用于交叉确认的数量为 `matched`。与三源完整性、社区健康、撤销完成和签发条件分别核对。

当本轮覆盖完整时，私有清单的 `corroboration` 绑定原始文件、应查集合和正交集的摘要以及最早筛查时点。集合由小写去重地址按 ASCII 升序排列，再取 JSON 数组 UTF-8 的 SHA-256。公开核验报告仅保留状态、时间和计数，不导出这些辅助摘要或明细。该记录描述发布时的检查，不会使历史证据自动变为新鲜。
