/**
 * FidesOrigin SDK - React Hooks Entry Point
 *
 * [P0-1] package.json 把 "./react" 映射到 dist/react/index.*，tsup 必须从本文件构建。
 * 本文件导出两族 hook，名称互不冲突：
 *  - 文档化的 `useRiskCheck(address, options)`（src/react/useRiskCheck.ts）
 *  - 选项式 hook（src/react.ts），以 `*ByOptions` 命名
 */

// ─── 文档化实现：useRiskCheck(address, { client, pollInterval, enabled }) ───
export {
  useRiskCheck,
  useBatchRiskCheck,
  useRiskDisplay,
} from './useRiskCheck';

export type {
  UseRiskCheckOptions,
  UseRiskCheckReturn,
} from '../types';

// ─── 选项式实现（src/react.ts）：内部构造 client，由调用方触发 check() ──────
export {
  useRiskCheckByOptions,
  useBatchRiskCheckByOptions,
  useComplianceCheckByOptions,
} from '../react';

export type {
  UseRiskCheckByOptionsResult,
  UseBatchRiskCheckByOptionsResult,
  UseComplianceCheckByOptionsResult,
} from '../react';
