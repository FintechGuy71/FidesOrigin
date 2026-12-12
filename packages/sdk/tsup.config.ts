import { defineConfig } from 'tsup';
import pkg from './package.json';

/* [D2 Fix] 公共 npm 发布改用 tsup 打包。
   @fidesorigin/shared 原为 workspace 内部包（workspace:* 在公共 npm 无法解析），
   SDK 所需的少量类型与常量已 vendor 进 src/_shared.ts —— 源码零 shared 引用，
   发布产物完全自包含、零内部依赖（故无需 noExternal 内联 shared）。
   react/peer 依赖保持 external（由消费方提供）。 */
export default defineConfig({
  entry: {
    index: 'src/index.ts',
    // [P0-1] "./react" 子路径导出必须构建自 src/react/index.ts：
    // 文档化的 useRiskCheck(address, options) 在 src/react/useRiskCheck.ts，
    // 而 src/react.ts 是另一族（选项式）hook，二者名称会冲突。
    'react/index': 'src/react/index.ts',
  },
  format: ['cjs', 'esm'],
  dts: true,
  sourcemap: true,
  clean: true,
  splitting: false,
  // [P3-1] 版本号在构建时从 package.json 注入，避免源码里的字面量漂移。
  define: {
    __SDK_VERSION__: JSON.stringify(pkg.version),
  },
  external: ['react', 'react-dom', 'ethers', 'isomorphic-ws'],
  outExtension({ format }) {
    return { js: format === 'esm' ? '.mjs' : '.js' };
  },
});
