# 隔离资格证明试点

本地运行 Node 22.14+ 和 pnpm 11，依赖锁与生产软件包分离。测试仅使用启动时生成的密钥和合成输入，没有外部网络、密钥存储或上链入口。

```sh
pnpm --dir scripts/credential-pilot --ignore-workspace install --frozen-lockfile --ignore-scripts
node --test --test-concurrency=2 scripts/credential-pilot/*.test.mjs
```

[离线签发和双人委托联测](../../docs/credential-pilot-rehearsal.md) 涵盖监控回执、断源停签、跨租户重放和撤回。外层联测读取已构建的候选 SDK。使用 `node scripts/rehearse-credential-pilot.mjs --lifecycle` 复验双方独立同意、在途换钥、单笔撤回和到期清理。目录内的测试可单独运行。

登记与轮换使用锁定的 BBS 依赖所提供的 G2 公钥校验器。暂停或撤资格时必须提供当前账户的句柄。单方 v1 挑战保持兼容，委托 v2 挑战额外绑定双方各自核对的名单根和区块哈希。

## 信任边界

1. 发行方离线核实钱包控制权和当前资格，按产品签发有效期一小时的证明材料。传入随机的 32 字节主体标识，每个租户、产品和用途分别生成。不得传入个人信息、可推测的证件摘要或资金密钥。签发材料留在持有者侧。
2. 受信操作方先在验证器实例上调用 `pinIssuer(product)` 显式登记发行方公钥。仅受信操作方可调用 `rotateIssuer`、`retireIssuer` 和 `update`。状态修订号严格递增，最近一次核对距当前须不足 300 秒。状态过期、暂停或撤销时拒绝。换钥后须重新签发并上调修订号，已退役的公钥与句柄不能重新启用。
3. 验证器用当前数据版、策略版及 PilotAsset 的完整签名意图摘要构造一次性挑战。持有者核对请求后在本地生成 BBS 派生证明和独立的持有密钥签名。检查端须从受信的当前策略和预期意图重新构造请求，切勿回显客户端提交的范围。验证后在同一 SQLite 写操作中核对状态并消费最长 60 秒有效的挑战。单个签发域使用同一个持久数据库。演练默认用内存库，`--temporary-file` 模式会关闭并重开本次独立的临时数据库。
4. 返回值 `eligible` 只对该请求及修订有效，`transactionAuthorized` 恒为 false。资格查询与链上消费之间仍需检查撤权。试点不自动开通资格、签交易许可或变更余额。身份方失联时保持待复核。

本实现采用 [Digital Bazaar BBS](https://github.com/digitalbazaar/bbs-signatures) 的 BLS12-381 SHA-256 套件，固定五个披露字段和一个隐藏字段。BBS 派生证明隐藏主体标识。相同资格的句柄、公开持有密钥和时限允许同一验证方关联多次出示，禁止跨产品复用。状态服务仍知道钱包关联。本试点使用自有固定字段编码，未实现 [W3C BBS Data Integrity](https://www.w3.org/TR/vc-di-bbs/) 的 JSON-LD 处理或钱包互操作认证。接入真实用户前须另验身份供应商信任、隐私与数据保留、密码学审查、吊销传播、持有者界面及密钥托管。
