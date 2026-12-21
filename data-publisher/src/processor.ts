import { ChainSnapshot, RawRiskData, RiskProfile, RiskTier } from './types';
import { MAX_SYNC_TAGS, mergeSyncTags } from './profile-tags';
// [FIX 2026-10-02] 分级阈值单一事实源（别名导入，避免与本类同名方法混淆）
import { scoreToTier as chainScoreToTier, tierToScoreFloor } from './riskTier';
// [Audit 2026-12-07 #08 P3] tags 最终要写进 bytes32（ethers.encodeBytes32String
// 上限 31 字节），这里按字节而不是按数量裁剪。
import { truncateUtf8, BYTES32_MAX_BYTES } from './address-utils';
import logger from './logger';

/**
 * Data Processor - deduplicates, scores, and validates raw risk data
 */
export class DataProcessor {
  /**
   * Process raw data into normalized risk profiles
   */
  process(rawData: RawRiskData[]): RiskProfile[] {
    // Deduplicate by address + source
    const deduped = this.deduplicate(rawData);

    // Merge multiple sources for the same address
    const merged = this.mergeByAddress(deduped);

    // Validate and normalize
    const validated = merged.map(item => this.validateAndNormalize(item)).filter((item): item is RiskProfile => item !== null);

    logger.info(`Processed ${rawData.length} raw records into ${validated.length} unique risk profiles`, {
      rawCount: rawData.length,
      processedCount: validated.length,
      sanctionedCount: validated.filter(r => r.isSanctioned).length,
      criticalCount: validated.filter(r => r.tier === RiskTier.CRITICAL).length,
    });

    return validated;
  }

  /**
   * Deduplicate records by address + source
   */
  private deduplicate(data: RawRiskData[]): RawRiskData[] {
    const seen = new Map<string, RawRiskData>();

    for (const item of data) {
      const key = `${item.address.toLowerCase()}-${item.source}`;
      const existing = seen.get(key);

      if (!existing) {
        seen.set(key, item);
      } else if ((item.confidence || 0) > (existing.confidence || 0)) {
        // Keep the one with higher confidence
        seen.set(key, item);
      }
    }

    return Array.from(seen.values());
  }

  /**
   * Merge records from multiple sources for the same address
   */
  private mergeByAddress(data: RawRiskData[]): RawRiskData[] {
    const grouped = new Map<string, RawRiskData[]>();

    for (const item of data) {
      const addr = item.address.toLowerCase();
      const group = grouped.get(addr) || [];
      group.push(item);
      grouped.set(addr, group);
    }

    const merged: RawRiskData[] = [];

    for (const [address, records] of grouped) {
      if (records.length === 1) {
        merged.push(records[0]);
        continue;
      }

      // Weighted average score
      let totalScore = 0;
      let totalWeight = 0;
      let maxTier = RiskTier.UNKNOWN;
      let isSanctioned = false;
      const allTags = new Set<string>();
      const sources: string[] = [];
      let maxConfidence = 0;

      for (const r of records) {
        const weight = r.confidence ?? 0.5;
        totalScore += (r.riskScore || 0) * weight;
        totalWeight += weight;

        if ((r.tier || 0) > maxTier) maxTier = r.tier || RiskTier.UNKNOWN;
        if (r.isSanctioned) isSanctioned = true;

        (r.tags || []).forEach(t => allTags.add(t));
        sources.push(r.source);
        if ((r.confidence || 0) > maxConfidence) maxConfidence = r.confidence || 0;
      }

      const avgScore = totalWeight > 0 ? Math.round(totalScore / totalWeight) : 0;

      // [Audit 2026-12-07 #08 P2] 之前合并记录是「加权平均分 + 各来源 tier 的最大值」，
      // 两者可以互相矛盾（例如平均分 40、tier 取到 CRITICAL）。这样的记录写上链之后，
      // 按 score 分级的下游读出 MEDIUM、按 tier 分级的下游读出 CRITICAL，
      // 同一个地址在两条链路上得到相反的结论。
      // 现在把分数抬到与 tier 一致的下界：score 永远不会低于自己 tier 的阈值，
      // tier 仍然是所有来源里最严重的那个（不降低风险）。
      const mergedTier = isSanctioned ? RiskTier.CRITICAL : maxTier;
      const consistentScore = Math.max(avgScore, tierToScoreFloor(mergedTier));

      merged.push({
        address,
        source: sources.join('+'),
        riskScore: consistentScore,
        tier: mergedTier,
        tags: Array.from(allTags),
        isSanctioned,
        reason: `Merged from ${records.length} sources: ${sources.join(', ')}`,
        confidence: maxConfidence,
      });
    }

    return merged;
  }

  /**
   * Validate and normalize a single record
   */
  private validateAndNormalize(item: RawRiskData): RiskProfile | null {
    // Validate address
    if (!item.address || typeof item.address !== 'string') {
      logger.warn(`Invalid address format skipped: ${item.address}`);
      return null;
    }
    const address = item.address.toLowerCase().trim();
    if (!address.match(/^0x[0-9a-f]{40}$/)) {
      logger.warn(`Invalid address format skipped: ${address}`);
      return null;
    }
    // [Fix] Reject zero address
    if (address === '0x0000000000000000000000000000000000000000') {
      logger.warn(`Zero address skipped`);
      return null;
    }

    // Validate score
    let score = Math.min(100, Math.max(0, item.riskScore || 0));

    // Determine tier from score if not provided
    let tier = item.tier || this.scoreToTier(score);

    // If sanctioned, force tier to CRITICAL and score to 100
    if (item.isSanctioned) {
      tier = RiskTier.CRITICAL;
      score = 100;
    }

    // Normalize tags
    const tags = (item.tags || []).map(t => t.toLowerCase().trim());
    if (item.isSanctioned && !tags.includes('sanctioned')) {
      tags.push('sanctioned');
    }
    // [Audit 2026-12-07 #08 P3] 之前只限制了 tag 的【个数】（10 个），没有限制
    // 【字节长度】。下游 publisher / fatf-publisher 用 encodeBytes32String 写链，
    // 超过 31 字节会直接抛错 → 该地址被记为 failed 并静默丢弃。
    // 现在每个 tag 按 UTF-8 字节截到 31 字节（与 bytes32 上限一致）。
    const truncatedTags = new Set<string>();
    for (const tag of tags) {
      const bounded = truncateUtf8(tag, BYTES32_MAX_BYTES).trim();
      if (!bounded) continue;
      if (bounded !== tag) {
        logger.warn(`Tag truncated for ${address}: ${tag} → ${bounded}`);
      }
      truncatedTags.add(bounded);
      // Keep one excess label so the publisher can fail just this address
      // instead of silently submitting the first ten or aborting its peers.
      if (truncatedTags.size > MAX_SYNC_TAGS) break;
    }

    return {
      address,
      riskScore: score,
      tier,
      tags: [...truncatedTags],
      isSanctioned: item.isSanctioned || false,
      source: item.source || 'unknown',
      confidence: Math.min(1, Math.max(0, item.confidence ?? 0.5)),
      timestamp: Date.now(),
    };
  }

  /**
   * Calculate tier from score
   */
  private scoreToTier(score: number): RiskTier {
    // [FIX 2026-10-02] 委托 src/riskTier.ts 的单一实现。原本地拷贝用阈值
    // 20/40/60/80，与合约 RiskRegistry.RiskTier 的 30/50/80/95 不符
    // （collector.ts / collectors-extended.ts / processor.ts 三份拷贝各写一套导致漂移）。
    // 本包写链，tier 被 PolicyEngine.sol:588 的阻断逻辑消费。
    return chainScoreToTier(score);
  }

  /**
   * Filter out profiles that don't need updating (already up to date on chain)
   */
  filterForUpdate(
    profiles: RiskProfile[],
    onChainData: Map<string, ChainSnapshot>,
    mode: 'incremental' | 'one-shot' = 'incremental'
  ): RiskProfile[] {
    return profiles.flatMap(p => {
      const onChain = onChainData.get(p.address);
      if (!onChain) return [p];

      const scoreChanged = mode === 'one-shot'
        ? p.riskScore !== onChain.score
        : Math.abs(p.riskScore - onChain.score) > 5;
      const tierChanged = p.tier !== onChain.tier;
      const sanctionChanged = p.isSanctioned !== onChain.sanctioned;

      const projectedTagCount = mergeSyncTags(onChain.tagsBytes32, p.tags).length;
      if (scoreChanged || tierChanged || sanctionChanged) return [{ ...p, projectedTagCount }];
      if (projectedTagCount === onChain.tagsBytes32.length) return [];
      // Smaller score changes must not hitch a ride on a tag addition.
      return [{ ...p, projectedTagCount, riskScore: onChain.score, tagsOnly: true as const }];
    });
  }
}

export default DataProcessor;
