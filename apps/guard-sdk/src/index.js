/**
 * [P0-2 FIX] 已废弃的第二套实现（原手写 ABI 整体过时，现改为薄转发层）。
 *
 * 原问题：
 * - assessTransaction 只声明了 3 个 tuple 分量 (from,to,value)，选择器与链上签名
 *   assessTransaction((address,address,uint256,address,bytes,uint256)) 不符；
 *   链上无此函数且 PreTransactionGuard 没有 fallback → 每次调用都 revert。
 * - assessAddress 把 struct 声明成 4 个平铺值 → 按 struct 解码必然越界。
 * - assessBatch 声明成 (uint8[],uint256[])，链上实际返回 RiskAssessment[]。
 * - 缺少 currentMerkleRoot()。
 *
 * 现在本文件只是 src/index.ts 的转发层：ABI 与 RiskAssessment 结构与发布产物（dist/）完全一致，
 * 不可能再与链上或与 src/index.ts 发生漂移。
 *
 * 注意：本文件不纳入构建（tsconfig 的 include 只覆盖 src 目录下的 .ts 文件），仓库内也已无引用，
 * 待允许删除文件后应直接删除本文件。
 */
export * from './index.ts';
export { default } from './index.ts';

/** 标记：本模块即已废弃的旧 JS 入口（供回归测试确认加载的是本文件而非 src/index.ts）。 */
export const DEPRECATED_JS_ENTRY = true;
