# 浏览器与视觉回归测试

## 运行

```bash
npm run build
npx playwright test
npx playwright test --config playwright.cross-browser.config.ts --grep-invert "visual:"
```

测试自动启动 `test/visual/static-server.mjs`，托管最新 `out/`。默认配置使用 Chromium；跨浏览器配置使用 Firefox 与 WebKit，不共用截图基线。

## 图片与播放兼容性

`studio-compat.spec.ts` 验证浏览器无法选用 AVIF 且禁用脚本时的首屏海报和功能插图，并逐个解码 JPEG。`art-precision.spec.ts` 检查播放、暂停、继续和重播时的可见画面。全站验证脚本会在截图后解码页面上的 3D 图片。

更新 `public/studio` 的 AVIF 后，从 `apps/web` 运行 `node scripts/prepare-studio-jpegs.mjs`，将对应 JPEG 一并提交。脚本仅转码现有的 3D 渲染，保留原有尺寸，首屏后备图使用 840 像素版本。构建后运行 `node scripts/perf-budget.mjs`，按最大的首屏候选图复核预算。

## 发布证据包

`public-evidence.spec.ts` 会在阻断 GitHub 的条件下，从四种语言的核验页实际下载官网脱敏版。生产验收还会独立检查 GitHub 原包。两份文件各自的摘要和链接见 [verification-release.mjs](../../lib/verification-release.mjs)。当前筛查发布摘要另行核验。

在 `apps/web` 运行 `python scripts/prepare-public-evidence.py --check` 核对清单、每份文件的摘要和截图路径。传入已审核的原包路径替代 `--check` 可离线复建。更新归档版本时，先复核可公开的内容、截图和文件名，再更新路径与校验值。保留原始发布记录。`python _crosscheck.py` 会检查实际导出的 ZIP。

## 基线更新（重要）

截图基线按操作系统分别保存为 `*-win32.png` 与 `*-linux.png`，不可互相复用。有意的视觉变更后，分别在实际 Windows 和 Linux 环境更新：

```bash
npx playwright test --grep "^visual:" --update-snapshots=all
```

Linux 基线由 CI 或真实 Linux 环境生成。2% 像素阈值只用于容忍少量亚像素差异，不应被用来忽略布局变化。

## 覆盖面

- `visual.spec.ts`：四语种首页、核心页面与移动页面的 Chromium 截图基线。
- `mobile-audit.spec.ts`、`responsive-matrix.spec.ts`：320／375／768／1024／1440、横屏、200% 文字放大与强制颜色模式。
- `accessibility.spec.ts`、`keyboard-a11y.spec.ts`：全路由 Axe、动态状态、真实键盘顺序、焦点恢复、可访问性树。
- `core-flows.spec.ts`、`interaction.spec.ts`、`hero.spec.ts`、`admin.spec.ts`：导航、菜单、复制、表单、地址检查、管理入口与画布。
- `resilience.spec.ts`：API／Subgraph 中断、超时、离线、限流、无效响应、重复提交及过期缓存。
- `rum.spec.ts`：Web Vitals 载荷隐私、数值归一化、无效指标拒绝及非生产主机隔离；`npm run verify:rum` 用于生产事件验收。

系统剪贴板、实体手机、NVDA 与 VoiceOver 不能由这些模拟测试替代；跨浏览器复制测试验证真实页面调用和载荷，并保留权限拒绝时的降级验证。
