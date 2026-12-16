# Chainalysis 逐址筛查缓存

每日同步只读取 `data-sync/cache/chainalysis-sanctions.json`。缺少文件时，`sourceHealth.chainalysis` 为 `false`，日志会记录覆盖不足。其他制裁源照常运行。设置 `CHAINALYSIS_API_KEY` 不会生成这个文件。

[Chainalysis 的免费工具公告](https://www.chainalysis.com/blog/sanctions-screening-tools/)介绍的是按地址查询的 API 和预言机。[原申请页面](https://www.chainalysis.com/free-cryptocurrency-sanctions-screening-tools/)现转到 [Address Screening](https://www.chainalysis.com/product/address-screening/)。截至 2026-12-16，未从这些官方资料确认可匿名下载且持续更新的全量地址清单。

[每日工作流](../.github/workflows/daily-sanctions-sync.yml)只负责恢复和保存缓存。[独立筛查脚本](scripts/fetchChainalysisData.js)查询一组固定样本后写入 Prisma，不提供每日缓存。不要用 OFAC、其他供应商的结果或测试地址填补缺口。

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

## 每日同步如何使用

[每日同步](scripts/daily-sync.js)仅对同轮合格的官方或聚合制裁源已确认、且本批 `isSanctioned` 为 `true` 的地址附加 `Chainalysis` 来源标签和筛查时间。静态兜底、低置信度记录、风险情报和历史合并库无法建立交叉确认。该缓存不会单独新增制裁地址、提分或解除制裁。

从静态 JSON 导入的 OFAC 地址标记为 `STATIC_CACHE`，明确仅来自其他来源的记录会被排除。下载失败后使用的本地 XML 标记为 `OFAC_SDN_ADVANCED_STATIC`，并暂停下架检查。昨日合并库的实时来源也会转为对应的后备标签。这些记录不能单独保留链上的 FATF 周标签。

`summary.chainalysisCache` 区分本批筛查数 `screened`、阳性数 `positive` 和去重后交叉确认数 `matched`。`stats.chainalysis` 等于 `matched`。没有可交叉确认的地址时，状态为 `no-match`，健康位保持 `false`。有效批次只要存在交叉确认即会置为 `true`，不能据此推断完整覆盖。
