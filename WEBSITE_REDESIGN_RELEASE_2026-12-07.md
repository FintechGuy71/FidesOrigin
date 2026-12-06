# FidesOrigin 官网重构生产发布记录（2026-12-07）

## 发布对象

- 站点：`apps/web`（Next.js 15.5.29，`output: export`，4 语种 en / cn / tw / jp）
- PR：[#187](https://github.com/FintechGuy71/FidesOrigin/pull/187)（squash 合并）
- 发布时 main HEAD：`54a6bc3b0a36e674d0418e25d690a73794aa034a`
- 合并前分支 HEAD：`d627bcbdd2fc017b41f05afb0837d21708fb2941`

## 生产部署

| 步骤 | 部署 ID | 来源 | 说明 |
|---|---|---|---|
| 首发 | `dpl_72NETs53R4XzTYrmbXYdg6sGwwhU` | 预览部署 `dpl_3R3RXk7NL87ocES64fwKjQaUvCsJ`（`d627bcbd`） | Vercel 控制台 Promote to Production |
| 对齐 main | `dpl_E99k54ZgBFSv5CQuShcvCGBn4Es4` | `main @ 54a6bc3b` | 让生产与 main 的 SHA 对齐 |

生产别名：`fidesorigin.com`、`www.fidesorigin.com`、`fidesorigin-website.vercel.app`

背景：PR 合并后 Vercel 因 Hobby 每日部署上限（`api-deployments-free-per-day`）拒绝了 main 的生产部署，因此改用 Promote 首发；随后从 `main @ 54a6bc3b` 重新部署一次以对齐 SHA 与 GitHub 部署记录。`ccf7acb → 54a6bc3b` 的差异为 22 个文件且全部位于 `apps/web/`，因此 `repo` 与 `fidesorigin-api` 两个项目的构建输入不变。

## 变更摘要

- 设计系统：8pt 间距阶梯、圆角 / 阴影 / 动效尺度、ink / paper 双语义表面令牌（`apps/web/css/fio-design-system.css`）
- 统一组件层：`apps/web/css/fio-editorial-system.css` 重写为全站唯一组件真源，置于 `@layer refinement`，不触碰 64 个 legacy 页面文件
- 信息架构：页头改为「产品 / 开发者 / 公司」三组下拉（WAI-ARIA Disclosure），页脚改为品牌区 + 四栏
- 国际化：新增 `apps/web/i18n/route-availability.ts`，非英文站不再渲染仅英文存在的 `/case-studies` 与 `/contact`
- 字体链路：`next/font` 变量类从 `<body>` 移到 `<html>`（4 个 layout），修复 Inter 从未被应用的问题
- 响应式：修复 WebKit 320px 下 `/security` 整页横向溢出 7px
- 品牌资产：官网 logo 为设计师单独交付资产，本次未做任何改动（`components/BrandMark.tsx`、`public/brand/*` 共 15 个资产 SHA-256 校验通过）

## 线上验证结果

对 `https://fidesorigin.com`：

| 项目 | 结果 |
|---|---|
| 页面（16 路由 × 桌面 / 移动） | 32 |
| 站内链接抓取 | 68（0 个 4xx） |
| `vercel.json` 重定向 | 8 条通过 |
| 失败 / 警告 | 0 / 0 |

`apps/web/scripts/verify-release-ui.mjs`（`UI_BASE_URL=https://fidesorigin.com`）：`pass: true`，console / page / HTTP 错误与请求失败均为 0；其中包含实时查询（`/api/v1/public/risk-check` 返回 `risk_score = 75`、tags 含 `SCAM_SNIFFER`）与联系表单提交（`POST /api/v1/contact` 返回 `success = true`，单次 POST 无重试）。

> 联系表单验收向生产写入了一条记录：`FidesOrigin Automated Release Acceptance` / `release-acceptance@fidesorigin.com` / 消息 `Automated production release acceptance 2026-12-06T19:15:32.331Z`。回执落库校验需要 `UI_ADMIN_TOKEN`，本次未执行。

## 遗留观察（未修，非本次引入）

1. 首页 hero 右侧视觉面板内的英文文案烘焙在设计师插图资产内，不在本次范围。
2. `fio-design-system.css` 中三条 Noto Serif SC / TC / JP 的 `@font-face` 无任何 `font-family` 引用（`--font-serif: var(--font-sans)`），对应字体文件随部署产出但从不加载。
3. `/admin` 后台页有 14 个无 `href` 的 `data-action` 锚点（既有实现）。

## 关于 GitHub 上的部署状态

`54a6bc3b` 上的三条 `Vercel – *` status 失败（`Deployment rate limited — retry in 24 hours.`，2026-12-06T17:38:45Z）是合并当时的限流记录。通过 API 创建的部署不会回写 commit status，只有 push webhook 触发的部署才会；本记录所在提交合并后触发的部署即为刷新该状态。
