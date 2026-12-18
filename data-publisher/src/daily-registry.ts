import { getAddress } from 'ethers';
import type { PublisherConfig, RiskProfile } from './types';
import logger from './logger';

// The scheduled daily publisher owns this deployment's sanctions feed.
// The weekly oracle, manual operations and live queue have separate callers.
const SEPOLIA_DAILY_REGISTRY = '0x953f985f38f94d6159c0600d1f15D543895cE896';

export function usesDailyRegistry(
  publisher: PublisherConfig,
  dryRun = publisher.dryRun,
): boolean {
  return !dryRun && publisher.chainId === 11155111 &&
    getAddress(publisher.riskRegistryAddress) === SEPOLIA_DAILY_REGISTRY;
}

// DataProcessor joins sources with '+'. Keep a merged address intact: dropping
// only one source could turn a prior restriction into a weaker on-chain write.
export function scheduledProfiles(publisher: PublisherConfig, profiles: RiskProfile[]): RiskProfile[] {
  if (!usesDailyRegistry(publisher) || !profiles.length) return profiles;
  const allowed = profiles.filter(profile => !profile.source.split('+').some(
    source => source === 'OFAC-SDN' || source === 'OpenSanctions'
  ));
  if (!allowed.length) throw new Error('Scheduled sanctions writes belong to the Sepolia daily workflow');
  if (allowed.length < profiles.length) {
    logger.warn('Excluded profiles reserved for the Sepolia daily workflow', {
      excluded: profiles.length - allowed.length,
    });
  }
  return allowed;
}
