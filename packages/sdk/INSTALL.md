# 安装 @fintechguy71/fidesorigin-sdk

本包通过 GitHub Packages 分发。使用有读取权限的账号和 Node.js 22。将下面的作用域映射放入包管理器配置，并用包管理器完成 GitHub Packages 身份验证。凭据保存在本机或 CI 的安全存储中。

```ini
@fintechguy71:registry=https://npm.pkg.github.com
```

在已有 React 18 或 19 的项目中安装固定版本。

```sh
pnpm add @fintechguy71/fidesorigin-sdk@0.6.1 --save-exact
```

服务端接入、按链筛查、批量错误和摘要复算见 [README](./README.md)。浏览器使用同源代理，API 密钥与 HMAC 密钥只保留在服务端。`@fintechguy71/fidesorigin-sdk/react` 提供 `useRiskCheck` 和 `useBatchRiskCheck`。

从仓库根目录运行 `pnpm --filter @fintechguy71/fidesorigin-sdk run check:package` 可在发布前独立安装并验证本地压缩包。
