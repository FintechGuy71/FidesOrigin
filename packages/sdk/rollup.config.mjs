// ============================================================================
// DEPRECATED — 废弃的第二套构建定义，不参与任何 npm script。
// ----------------------------------------------------------------------------
// [Audit 2026-12-07 #18 P3] 真正的构建是 tsup（package.json scripts.build = "tsup"），
// 它产出 dist/index.js（CJS）、dist/index.mjs（ESM）、dist/react/index.*。
// 本文件声明的 dist/esm / dist/cjs / dist/umd 输出布局根本不存在 ——
// examples/node.js 与 examples/react.tsx 正是从这里继承了错误的 dist 路径。
// 而且它 import 的 5 个 rollup 插件都不在 devDependencies 里，也无法构建。
// 正确做法是删除本文件。本机的删除命令被策略拒绝，因此按要求标注 DEPRECATED：
// 不要运行它，也不要参考它描述的输出布局。
// ============================================================================

import resolve from '@rollup/plugin-node-resolve';
import commonjs from '@rollup/plugin-commonjs';
import typescript from '@rollup/plugin-typescript';
import dts from 'rollup-plugin-dts';
import terser from '@rollup/plugin-terser';
import { readFileSync } from 'fs';

const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));

const banner = `/*!
 * ${pkg.name} v${pkg.version}
 * ${pkg.homepage}
 * 
 * Copyright (c) ${new Date().getFullYear()} FidesOrigin
 * Licensed under the ${pkg.license} License
 */`;

export default [
  // ESM build
  {
    input: 'src/index.ts',
    output: {
      file: 'dist/esm/index.js',
      format: 'esm',
      banner,
      sourcemap: true
    },
    plugins: [
      resolve({ browser: false, preferBuiltins: true }),
      commonjs(),
      typescript({
        tsconfig: './tsconfig.json',
        outDir: 'dist/esm',
        declaration: false
      })
    ],
    external: ['isomorphic-ws', 'react']
  },
  
  // CommonJS build
  {
    input: 'src/index.ts',
    output: {
      file: 'dist/cjs/index.js',
      format: 'cjs',
      banner,
      sourcemap: true,
      exports: 'named'
    },
    plugins: [
      resolve({ browser: false, preferBuiltins: true }),
      commonjs(),
      typescript({
        tsconfig: './tsconfig.json',
        outDir: 'dist/cjs',
        declaration: false
      })
    ],
    external: ['isomorphic-ws', 'react']
  },
  
  // UMD build for browsers
  {
    input: 'src/index.ts',
    output: {
      file: 'dist/umd/fidesorigin.js',
      format: 'umd',
      name: 'FidesOrigin',
      banner,
      sourcemap: true,
      exports: 'named',
      globals: {
        'isomorphic-ws': 'WebSocket',
        'react': 'React'
      }
    },
    plugins: [
      resolve({ browser: true, preferBuiltins: false }),
      commonjs(),
      typescript({
        tsconfig: './tsconfig.json',
        outDir: 'dist/umd',
        declaration: false
      })
    ],
    external: ['react']
  },
  
  // UMD minified build
  {
    input: 'src/index.ts',
    output: {
      file: 'dist/umd/fidesorigin.min.js',
      format: 'umd',
      name: 'FidesOrigin',
      banner,
      sourcemap: true,
      exports: 'named',
      globals: {
        'isomorphic-ws': 'WebSocket',
        'react': 'React'
      }
    },
    plugins: [
      resolve({ browser: true, preferBuiltins: false }),
      commonjs(),
      typescript({
        tsconfig: './tsconfig.json',
        outDir: 'dist/umd',
        declaration: false
      }),
      terser({
        format: {
          comments: /^!/
        }
      })
    ],
    external: ['react']
  },
  
  // Type declarations
  {
    input: 'src/index.ts',
    output: {
      file: 'dist/types/index.d.ts',
      format: 'esm'
    },
    plugins: [
      dts()
    ],
    external: ['isomorphic-ws', 'react']
  }
];
