# findings/68 — data-publisher FATF 管线两处缺陷、测试隔离缺陷与 Sepolia 真实写链验证

（2026-12-12，主会话串行；承接 findings/67 的单机 compose 部署）

## 68.1 背景

findings/67 完成了 data-publisher 的单机 Docker Compose 部署与 DRY RUN 冒烟。本轮按用户定义
（管理员私钥兼做 publisher 与 oracle 签名、本版本不追求安全、目标是在 Sepolia 测试网完整跑起来）
把姿态切到真实写链，并在跑通过程中定位到两处 FATF 管线缺陷与一处测试隔离缺陷。

## 68.2 缺陷一：FTM 抓取被 safe-http 的默认响应上限掐断（已修）

**现象**：启动期 FATF 管线每次都以 skipped 结束，日志报 `maxContentLength size of 33554432 exceeded`，
随后回退到 CSV，而 `targets.simple.csv` 不含加密地址，于是收集到 0 条。

**根因**：FTM 抓取原先没有传 `maxContentLength`，落到
`data-publisher/src/safe-http.ts:224` 的 `maxContentLength: MAX_RESPONSE_BYTES`
默认上限（32 MiB）；而 FTM 导出实测 53.7 MB，请求必然在中途被 axios 掐断。
上限常量 `data-publisher/src/opensanctions-collector.ts:36` 的 `const MAX_FTM_BYTES`
本来就是为此准备的 256 MiB，只是从未传给请求。

**修法**：在 FTM 抓取上显式传 `data-publisher/src/opensanctions-collector.ts:136` 的 `maxContentLength: MAX_FTM_BYTES`；流式 byteCount 仍然逐行把关。

**验证**：容器内实测 `FTM JSON streamed` 的 sizeMB 为 53.7，完整下载不再中断。

## 68.3 缺陷二：CryptoWallet 实体未被识别（已修）

**现象**：上限修好后 FTM 能完整流式下载，但 `entriesParsed` 仍是 0。

**根因**：`us_ofac_sdn` 的 FTM 导出里 `properties.cryptoAddress` 出现 0 次；加密地址是独立的
CryptoWallet 实体，挂在 `properties.publicKey` 加 `properties.currency` 加 `properties.holder` 上。
现有提取函数 `data-publisher/src/opensanctions-collector.ts:333` 的 `private extractCryptoFromFTM`
只认 `cryptoAddress` 与 `cryptoWallet` 两个属性，因此永远拿不到。

**修法**：在流式循环里新增 `data-publisher/src/opensanctions-collector.ts:170` 的 `entity.schema === 'CryptoWallet'` 分支收集钱包与 holder，流结束后再解析成 entry。
地址仍然过 `data-publisher/src/address-utils.ts:12` 的 `const ETH_ADDRESS_LOWERCASE_REGEX`
（只收 EVM，非 EVM 钱包按既有约定丢弃）。

**验证**：对真实 53.7 MB 文件实测 `totalCryptoEntries` 为 137；整条 FATF 管线在新镜像里
dry-run 跑通，127 条全部 would publish，`status` 为 success。

## 68.4 缺陷三：data-publisher 测试不 hermetic（已修）

**现象**：全量 jest 有 6 个断言真实写链路径的用例失败，单独跑也失败。

**根因**：`data-publisher/src/config.ts:41` 的 `dotenv.config({ path: envPath })`
会读取部署用的 `.env`（其中 `DRY_RUN` 为 true），把测试顶部刚 `delete` 掉的变量又设回去，
于是 `publishSingle` 全部短路。

**修法**：改为显式赋值 `data-publisher/tests/audit2026-queue-sanction-patch.test.js:7` 的 `process.env.DRY_RUN = 'false';`；dotenv 默认不覆盖已存在的变量。

**验证**：data-publisher 全量 21 套件 195 用例全部通过。

## 68.5 单机 compose 的两处部署缺陷（已修）

- healthcheck 用 `localhost`，在 alpine 里先解析成 IPv6，而监控只绑 IPv4，容器永远 unhealthy。
  已把地址改成回环字面量，见 `data-publisher/docker-compose.yml:61` 的 `--spider` 所在行。
- 单机 compose 没有 Redis，而消息队列与分布式锁是硬依赖
  （`data-publisher/src/publisher.ts:399` 的 `await this.setupMessageQueueSubscriber();`
  无条件等待），publisher 会卡在 initialize，监控端口永不监听。
  已在出厂 compose 增加 redis 服务，并给 publisher 设
  `data-publisher/docker-compose.yml:44` 的 `REDIS_URL` 默认值与 depends_on 门控。

## 68.6 关掉 DRY_RUN 后启动期不再自动同步

`data-publisher/src/index.ts:159` 的 `if (config.publisher.dryRun && config.scheduler.enabled) {`
以 dryRun 为条件，FATF 初始管线同理。真实写链姿态下启动期不会自动跑，只能等 cron。
本轮在容器内用同一套 JobScheduler 与 FATFScheduler 手动触发。

## 68.7 上线后验证（Sepolia 真实写链）

- 全量同步：`addressesProcessed` 137、`addressesUpdated` 127、`errors` 为空、`status` 为 completed；
  链上部署者钱包 nonce 由 3350 增至 3477，正好 127 笔。
- 链上读回：抽样 3 个地址均为 score 100、tier 4、tags 2、sanctioned true。
- FATF 管线：真实写链触发后大部分地址因合约频率窗口被 skipped（刚被全量同步写过），属预期行为。

## 68.8 镜像发布与 P0-B

镜像已推送到 Docker Hub（`wesley1996/data-publisher`）。由于本机到 registry 无直连路由，
`docker push` 由引擎执行且引擎未配代理，本轮改用注册表 HTTP API 经本地代理直接上传 blob 与 manifest。
P0-B 的占位符摘要已用仓库自带脚本固定，`k8s/deployment.yaml:55` 的 `wesley1996/data-publisher` 现在指向真实摘要，`--check` 退出码为 0。
