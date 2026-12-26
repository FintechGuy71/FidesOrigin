/** @type {import('next').NextConfig} */
const path = require('path');

const nextConfig = {
  output: 'export',
  outputFileTracingRoot: path.resolve(__dirname, '../../'),
  // [Deploy Fix] 移除 distDir: 'dist'——export 构建不在 distDir 生成
  // routes-manifest.json，Vercel Next builder 会报缺文件；恢复默认 .next，
  // 静态站点产物固定输出到 out/，由 Vercel 零配置自动识别。
  images: {
    /* `output: 'export'` 下没有 Next 服务端，默认 loader 无法工作 ——
       任何被渲染的 <next/image> 都会让导出直接报错：
       "Image Optimization using the default loader is not compatible
        with 'output: export'"。
       此前这里是空对象 {}（注释声称"启用图片优化"），只是因为 next/image
       恰好不在渲染树上才没炸。显式声明 unoptimized 把这个约束固化下来。 */
    unoptimized: true,
  },
  typescript: {
    // [H-5 Fix] Strict: never ignore TypeScript errors during builds
    // Only CI can temporarily override via NEXT_TS_IGNORE_BUILD_ERRORS env var
    ignoreBuildErrors: process.env.NEXT_TS_IGNORE_BUILD_ERRORS === 'true',
  },
  webpack: (config, { isServer, dev, webpack }) => {
    // The HTML and its initial metrics are one observation. Only the server
    // reads the generated file. Keeping it out of client chunks prevents
    // timestamp-only builds from retiring a shared script during navigation.
    if (!isServer) {
      config.plugins.push(
        new webpack.NormalModuleReplacementPlugin(
          /(?:^|\/)metrics\.generated$/,
          path.resolve(__dirname, 'i18n/metrics.browser.ts')
        )
      );
      // The layout and the page both validate the same public snapshot. Keep
      // their browser implementation in one content-hashed production chunk.
      const groups = config.optimization?.splitChunks?.cacheGroups;
      if (!dev && groups) {
        groups.publicMetrics = {
          test: /[\\/](?:lib[\\/]public-metrics\.mjs|i18n[\\/]metrics\.browser\.ts)$/,
          chunks: 'all',
          minChunks: 2,
          priority: 40,
          enforce: true,
          reuseExistingChunk: true,
          name: 'public-metrics',
        };
      }
    }
    config.resolve.alias = {
      ...config.resolve.alias,
      '@': path.resolve(__dirname, './'),
    };
    return config;
  },
  /* [AUDIT FIX R2-028] 移除 env.NEXT_PUBLIC_APP_VERSION：
     全站零消费（grep 实测 0 处），且回退值 '0.1.1' 与 package.json 版本不符，
     是「看似有用、实则空头支票」的死配置。版本号如需暴露应直接读 package.json。 */
};

module.exports = nextConfig;
