import { ProtocolStats } from '../../../generated/schema';
import { BigInt } from '@graphprotocol/graph-ts';

/**
 * ProtocolStats（id = 'stats'）的唯一构造入口。
 *
 * [P2-6 FIX] 此前 complianceEngine.ts 与 riskRegistry.ts 各自实现了一份同名
 * getOrCreateStats()，两份实现可以各自漂移；现收敛为单一实现。
 *
 * 关于「两个数据源写同一行」：审查报告判断「后写者覆盖先写者 → 计数剧烈抖动」。
 * 该判断与 graph-node 的 Store 语义不符：同一区块内各 handler 顺序执行，
 * `store.set` 立即写入 block_state，后续 `store.get` 能读到前一个 handler 的写入；
 * 因此「load → 只改自己负责的字段 → save」不会丢掉对方维护的字段
 * （新建分支会先全量置零，但新建只发生在该行尚不存在时）。
 * 两个数据源各自维护不同字段（ComplianceEngine：检查/拦截/隔离资金；
 * RiskRegistry：totalSanctioned），故保留双写入方，并把 ProtocolStats
 * 同时声明进两个数据源的 entities 清单。
 *
 * 注意：上述判断为静态推理，未在真实 graph-node 上实机验证。
 */
export function getOrCreateProtocolStats(): ProtocolStats {
  let stats = ProtocolStats.load('stats');
  if (!stats) {
    stats = new ProtocolStats('stats');
    stats.totalComplianceChecks = BigInt.zero();
    stats.totalBlocked = BigInt.zero();
    stats.totalFlagged = BigInt.zero();
    stats.totalHeld = BigInt.zero();
    stats.totalAllowed = BigInt.zero();
    stats.totalSanctioned = 0;
    stats.totalFundsHeld = BigInt.zero();
    stats.lastUpdated = BigInt.zero();
  }
  return stats;
}
