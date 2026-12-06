import { isAddress } from 'ethers';
import { MempoolWatcher } from './watcher';
import { DetectionEngine } from './detector';
import { RiskPusher, startPusher } from './pusher';

function requiredEnvironment(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required`);
  return value;
}

export async function startFromEnvironment(): Promise<void> {
  const rpcUrls = requiredEnvironment('MEMPOOL_WS_URLS')
    .split(',')
    .map((url) => url.trim())
    .filter(Boolean);
  if (rpcUrls.length === 0 || rpcUrls.some((url) => !/^wss?:\/\//.test(url))) {
    throw new Error('MEMPOOL_WS_URLS must contain WebSocket URLs');
  }
  const guardAddress = requiredEnvironment('GUARD_ADDRESS');
  const riskRegistryAddress = requiredEnvironment('RISK_REGISTRY_ADDRESS');
  if (!isAddress(guardAddress) || !isAddress(riskRegistryAddress)) {
    throw new Error('GUARD_ADDRESS and RISK_REGISTRY_ADDRESS must be EVM addresses');
  }
  const threshold = Number(process.env.HIGH_CONFIDENCE_THRESHOLD ?? '80');
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 100) {
    throw new Error('HIGH_CONFIDENCE_THRESHOLD must be between 0 and 100');
  }

  const watcher = new MempoolWatcher(rpcUrls);
  const pusher = new RiskPusher({
    rpcUrl: requiredEnvironment('RPC_URL'),
    privateKey: requiredEnvironment('MEMPOOL_PRIVATE_KEY'),
    guardAddress,
    riskRegistryAddress,
    highConfidenceThreshold: threshold,
  });
  watcher.on('error', (event) => {
    console.error('Mempool provider error', event);
  });
  await startPusher(watcher, new DetectionEngine(), pusher);
  await watcher.start();

  let stopping = false;
  const shutdown = async () => {
    if (stopping) return;
    stopping = true;
    watcher.stop();
    await pusher.drain();
  };
  process.once('SIGINT', () => {
    void shutdown();
  });
  process.once('SIGTERM', () => {
    void shutdown();
  });
}

if (process.env.NODE_ENV !== 'test') {
  startFromEnvironment().catch((error) => {
    console.error('Mempool watcher failed to start', error);
    process.exitCode = 1;
  });
}

export { MempoolWatcher } from './watcher';
export { DetectionEngine } from './detector';
export { RiskPusher, startPusher } from './pusher';
