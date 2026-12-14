# FidesOrigin Monorepo

> ⚠️ **SECURITY WARNING: Never commit `.env` files to Git.**  
> Environment files contain sensitive secrets (private keys, API keys, tokens). Always use `.env.example` as a template and keep real `.env` files in `.gitignore`.


## 项目结构

开发、部署、验收和回退请从[全栈交付工作流](docs/DELIVERY_WORKFLOW.md)开始。每次发布可复制[验收记录模板](docs/DELIVERY_WORKFLOW.md#release-record)。

```
fidesorigin/
├── apps/
│   ├── api/              # API 服务
│   ├── contracts/        # 智能合约
│   ├── subgraph/         # The Graph 索引
│   └── web/              # Next.js 前端
├── backend/              # Python API 与 Alembic 迁移
├── data-sync/            # 制裁数据同步、双库兼容与运行核验
├── data-publisher/       # 独立数据发布器
├── deployment/windows/   # 本地服务监督器
├── k8s/                  # Kubernetes 清单
├── packages/
│   ├── config/           # 共享配置
│   └── sdk/              # 客户端 SDK
├── package.json          # pnpm workspace 根配置
├── turbo.json            # Turborepo 构建管道
└── pnpm-workspace.yaml   # pnpm workspace 定义
```

## 快速开始

```bash
# 安装依赖
pnpm install

# 开发模式
pnpm dev

# 构建所有包
pnpm build

# 运行测试
pnpm test

# 类型检查
pnpm typecheck
```

## 安全修复记录

### 2026-06-15: CVE-2025-55182 修复
- **漏洞**: React Server Components 远程代码执行 (CVSS 10.0)
- **修复**: 降级 react/react-dom 19.2.3 → 19.2.1, next 15.1.11 → 15.1.9
- **状态**: ✅ 已修复并验证构建

## CI/CD

合并到 `main` 后，Vercel 发布官网和网关。Render 根据后台目录变更发布服务。The Graph Studio 有独立的路径触发条件。合约部署、SDK 发布和定时同步各有独立入口，见[工作流与变更范围](docs/DELIVERY_WORKFLOW.md#delivery-map)。
