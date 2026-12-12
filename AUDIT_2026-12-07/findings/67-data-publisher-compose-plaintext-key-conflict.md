# findings/67 — data-publisher 部署路径的三个缺陷与上线后验证

**日期**：2026-12-10（UTC）

**范围**：`data-publisher/` 的容器化部署路径。本轮在打通 Docker 工具链后实测发现。

**本轮改动**：出厂 `data-publisher/docker-compose.yml` 移除全部明文私钥路径；新增 `data-publisher/docker-compose.bringup.yml` 承载验证用的明文路径。

## 67.0 结论

出厂 compose **原本无法启动**：它在 `environment:` 块里硬编码生产姿态，同时又强制注入三个明文私钥 secret，而配置层在生产姿态下禁止任何明文私钥。两者互斥，`DRY_RUN` 与 KMS 都绕不开。

本轮已把明文私钥路径整体移出出厂 compose——生产姿态现在**不提供任何明文私钥路径**，必须走 KMS。明文路径只保留在 bring-up overlay 里，用于 `DRY_RUN` 验证。

## 67.1 缺陷一：生产姿态与明文私钥 secret 互斥（已修）

### 67.1.1 冲突双方

- `data-publisher/docker-compose.yml:30` 的 `- NODE_ENV=production` 位于 `environment:` 块，优先于 `env_file` 的 `.env`
- `data-publisher/src/config.ts:505` 的 `if (isProductionLikeEnv())` 判定生产姿态
- `data-publisher/src/config.ts:512` 的 `SECURITY VIOLATION` 错误串，其注释明确写着即使同时配置了 KMS 也禁止
- `data-publisher/src/kms-key-manager.ts:581` 的 `assertPlaintextSignerAllowed` 是第二道，独立抛错

### 67.1.2 修法

出厂 compose 移除顶层 `secrets:` 块、服务的 `secrets:` 列表与三个 `_FILE` 环境变量。明文路径改由 bring-up overlay 提供：

- `data-publisher/docker-compose.bringup.yml:45` 的 `PUBLISHER_PRIVATE_KEY_FILE: /run/secrets/publisher_private_key`
- `data-publisher/docker-compose.bringup.yml:16` 的 `publisher_private_key:` 声明

overlay 同时把姿态切到 development、显式 `ALLOW_LOCAL_SIGNER=true`。[2026-12-12 用户定义] 本版本不在乎安全：管理员私钥兼做 publisher/oracle，`DRY_RUN` / `FATF_DRY_RUN` 现为 `false`，会在 Sepolia 测试网真实写链。**不用于主网。**

## 67.2 缺陷二：生产姿态下 FATF 流水线无法签名（未修）

- `data-publisher/src/config.ts:362` 的 `oraclePrivateKey: getSecret('FATF_ORACLE_PRIVATE_KEY')` 是 FATF oracle 的唯一密钥来源
- `data-publisher/src/kms-key-manager.ts` 全文没有 FATF 分支（grep `FATF` 零命中），即 KMS 不覆盖 FATF
- `data-publisher/src/config.ts:508` 在生产姿态下会把 `FATF_ORACLE_PRIVATE_KEY` 列为违规源

因此即使 publisher 走 KMS，FATF 仍无签名路径。生产必须设 `FATF_ENABLED=false`，或补一条 KMS 签名路径（属产品改动，待决策）。

## 67.3 缺陷三：external secret 在单机 compose 下不可用（已修）

- 原顶层 secret 声明为 `external: true`，要求 secret 存在于 Swarm 存储
- 但 `docker compose up` 建的是独立容器而非 Swarm service，Compose 直接报 `unsupported external secret publisher_private_key`
- 本文件又含 `build:`、`container_name:`、`profiles:`，都不被 `docker stack deploy` 支持，因此 Swarm 路线也走不通

已把源改为 `environment`：

- `data-publisher/docker-compose.bringup.yml:17` 的 `environment: PUBLISHER_PRIVATE_KEY`

Compose v5.8.1 接受该写法，密钥不落盘、也不依赖 Swarm。

## 67.4 上线后验证（bring-up 实测）

用一次性测试密钥启动，`DRY_RUN=true`。实测结果：

| 项 | 结果 |
| --- | --- |
| 镜像构建 | 527 MB，`npm ci` 595 包，0 漏洞 |
| 容器启动 | 成功，`fidesorigin-publisher` Up |
| 配置预检 | 通过，无缺失变量报错 |
| secret 注入 | 通过，`LocalKeyManager` 初始化成功 |
| DRY_RUN 横幅 | 打印 `No transactions will be sent to the blockchain` |
| `/health` | 200，`{"status":"healthy","checks":{"publisher":"ok"}}` |
| `/metrics` | 200，返回 Prometheus 指标 |
| RPC 与合约 | **连通** —— 角色检查成功读到链上状态 |

**唯一失败项是预期的**：一次性密钥的地址没有链上 `ORACLE_ROLE`，`data-publisher/src/publisher.ts:391` 的 `hasRole(this.oracleRole, this.address)` 读到 false 后抛错，报 `does not have ORACLE_ROLE on RiskRegistry`。这是**只读**链上调用，未发送任何交易。

这反过来说明 RPC、`RISK_REGISTRY_ADDRESS`、合约 ABI 与角色校验逻辑全部工作正常。

## 67.5 未验证

- 未授予 `ORACLE_ROLE`（链上写操作，需用户授权）
- 未验证真实密钥下的完整发布链路（当前 `DRY_RUN=true`，不广播交易）
- 未验证生产姿态的 KMS 路径（需 AWS 凭据或 Vault）
- 未验证 monitoring profile（`GRAFANA_PASSWORD` 未设置）