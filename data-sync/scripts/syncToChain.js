#!/usr/bin/env node

/**
 * 链上同步脚本
 * 用法: node scripts/syncToChain.js [--check]
 *
 * [FIX 2026-12-09 P1] 原实现在四个独立维度上都是坏的：
 *   1. `--check` 调用的 service.checkChainStatus() 根本不存在（服务暴露的是 getStatus()）→ TypeError；
 *   2. syncToChain() 不接受参数，传的 20 被静默丢弃；
 *   3. 服务从不返回 success / synced / error 字段（只有 successCount / failedCount / retryQueueLength，
 *      早退路径直接 return undefined），所以原脚本永远走 else 分支，打印「同步失败: undefined」
 *      并 exit 1 —— 在一次**成功**写入之后。运维据此重跑会提交重复交易；
 *   4. 构造函数只认 RISK_REGISTRY_CONTRACT，而部署环境给的是 RISK_REGISTRY_ADDRESS。
 */

const { BlockchainSyncService } = require('../src/services/blockchainService');

async function main() {
  const args = process.argv.slice(2);
  const checkOnly = args.includes('--check');

  const service = new BlockchainSyncService();

  if (checkOnly) {
    // 只检查状态
    const status = service.getStatus();
    console.log('FidesOrigin - 链上同步状态');
    console.log(JSON.stringify(status, null, 2));
    return;
  }

  console.log('FidesOrigin - 链上数据同步\n');
  const result = await service.syncToChain();

  // [FIX 2026-12-09 P2-20] syncToChain() 现在所有分支都返回同构对象，
  // 早退用 skipped / reason 表达（此前是 undefined，脚本只能靠 `=== undefined` 猜）。
  if (!result || result.skipped) {
    const reason = (result && result.reason) || 'unknown';
    const reasonText = {
      shutting_down: '服务停机中',
      already_syncing: '已有同步任务在运行',
      nothing_to_sync: '没有需要同步到链上的地址',
    }[reason] || reason;
    console.log(`\nℹ️  本次未执行同步（${reasonText}）。`);
    return;
  }

  const { successCount = 0, failedCount = 0, retryQueueLength = 0 } = result;
  console.log(`\n📊 成功 ${successCount} 条，失败 ${failedCount} 条，重试队列 ${retryQueueLength} 条`);

  if (failedCount > 0 || retryQueueLength > 0) {
    console.error('\n❌ 同步存在失败或待重试条目 —— 详见上方批次日志。');
    process.exit(1);
  }

  console.log('\n✅ 同步完成！');
}

main().catch((e) => {
  console.error('\n❌ 同步脚本异常:', e && e.message ? e.message : e);
  process.exit(1);
});