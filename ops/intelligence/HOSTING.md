# 公开参考数据的定时构建与下载

2026-12-23 核对。建议在公开仓库构建并测试 FidesOrigin 使用的版本化参考数据包。生产端只读取通过校验的快照，个人电脑关机不影响云端任务。以下为选型依据，实际启用情况以工作流运行记录及匿名下载复验为准。

## 构建与调度

- [GitHub 计费规则](https://docs.github.com/en/billing/concepts/product-billing/github-actions)对公开仓库的标准托管运行器免收计算费。选标准 Ubuntu，避免大型运行器及额外付费存储。按 [Actions 使用条款](https://docs.github.com/en/site-policy/github-terms/github-terms-for-additional-products-and-features#actions)，任务应直接服务本仓库软件的开发、测试和发布。限制每轮工作量，避免将运行器用作常驻采集器、在线查询服务或 CDN。过量使用可能受限。
- [原生定时任务](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#schedule)只在默认分支运行，默认 UTC。避开整点仍可能延迟或漏跑，公开仓库连续 60 天无活动会停用定时任务。消费端应检查各来源的核验时间与覆盖区间，失败时保留上次通过的版本，明确显示过期或缺口。需要第二个触发源时，可参照[现有唤醒器](../daily-wake/README.md)接入 [repository_dispatch](https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#repository_dispatch)，两路触发须去重。

## 版本下载

- [Actions 构件](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/download-workflow-artifacts)下载需登录，默认保存 90 天。面向公众的版本包可选 [GitHub Releases](https://docs.github.com/en/repositories/releasing-projects-on-github/about-releases#storage-and-bandwidth-quotas)，每版最多 1,000 个附件，单文件须小于 2 GiB，官方未设每版总大小及下载带宽配额。
- [最新版本下载链接](https://docs.github.com/en/repositories/releasing-projects-on-github/linking-to-releases#linking-to-the-latest-release)中的 `/releases/latest/download/` 指向全仓库的最新发布。与 SDK 共用仓库时，建议数据包用独立标签，调用[发布 API](https://docs.github.com/en/rest/releases/releases#create-a-release) 时设置 `"make_latest": "false"`。维护一份指向已核验版本的清单，记录标签、文件名、字节数及 SHA-256。仅发布许可允许分发的字段及必要署名，排除本机数据库、观察清单与凭据。
- 可匿名[按标签取公开版本](https://docs.github.com/en/rest/releases/releases#get-a-release-by-tag-name)，从中取得 `browser_download_url`。[附件 API](https://docs.github.com/en/rest/releases/assets#get-a-release-asset) 下载需处理 200 或 302。保存版本链接，避免持久化重定向目标。匿名 [REST API](https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api) 通常每个来源 IP 每小时限 60 次，建议服务端按版本缓存，下载验证成功后再切换。

## 可选的 Cloudflare 静态分发

[Workers Static Assets](https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/) 直接命中静态文件的请求免费且不限次数，存储无附加费。[Free 限额](https://developers.cloudflare.com/workers/platform/limits/)为每版本 20,000 个文件、单文件最大 25 MiB。超限前按来源分片。若改用 Worker 动态代理下载，免费账户共用每天 100,000 次请求，每次仅 10 ms CPU。避免让静态路径强制先执行 Worker。

[Pages 静态请求](https://developers.cloudflare.com/pages/functions/pricing/)同样免费，[Free 计划](https://developers.cloudflare.com/pages/platform/limits/)每月 500 次构建。若每 30 分钟执行一次 Pages 构建，30 天需 1,440 次，会超额。上述免费方案均需复核实际用量及[平台限制](https://www.cloudflare.com/service-specific-terms-developer-platform/)，不能保证每轮准时或下载持续可用。
