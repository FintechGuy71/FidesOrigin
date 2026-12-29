'use client';

import { useEffect, useState } from 'react';
import { siteMetrics } from '@/i18n/metrics.generated';
import { useScreeningExpiry } from './useScreeningExpiry';
import {
  formatMetrics,
  formatScreeningMetrics,
  METHODOLOGY,
  parseMetricsSnapshot,
  snapshotOrUnknown,
} from './public-metrics.mjs';

export type MetricStatus = 'snapshot' | 'updating' | 'live' | 'cached';

type VerifiedMetrics = ReturnType<typeof formatMetrics>;
type Screening = ReturnType<typeof formatScreeningMetrics>;
type Observations = { screening: Promise<Screening>; profiles: Promise<string> };

export type RuntimeMetricState = VerifiedMetrics & {
  status: MetricStatus;
  profilesStatus: MetricStatus;
  releaseStatus: 'unverified' | 'current' | 'expired';
};

const snapshot = snapshotOrUnknown(siteMetrics);

const STATS_URL = process.env.NEXT_PUBLIC_METRICS_URL || '/api/v1/public/stats';
/* 链上档案数改走网关统一查询：官网是静态导出（next.config.js output: "export"），
   浏览器没有服务端；直连 Subgraph 会让每个访客各消耗一次上游配额，2026-12-12
   配额打满后全站指标静默退回缓存值，生产 UI 校验因此连续 10 次失败。 */
const ONCHAIN_PROFILES_URL =
  process.env.NEXT_PUBLIC_ONCHAIN_PROFILES_URL || '/api/v1/public/onchain-profiles';

async function fetchJson(url: string, signal: AbortSignal, init: RequestInit = {}) {
  const response = await fetch(url, { ...init, signal, cache: 'no-store' });
  if (!response.ok) throw new Error(`Metrics HTTP ${response.status}`);
  return response.json();
}

export async function fetchOnchainProfileCount(signal: AbortSignal): Promise<number> {
  const payload = await fetchJson(ONCHAIN_PROFILES_URL, signal, {
    headers: { Accept: 'application/json' },
  });
  const total = payload?.onchain_profiles_total;
  if (!Number.isSafeInteger(total) || total < 0)
    throw new Error('Unexpected on-chain profile count');
  return total;
}

// 与公开统计接口的 60s CDN 窗口一致；只复用成功结果，失败仍走明确的缓存状态。
const VERIFIED_CACHE_MS = 60000;
const REFRESH_MS = 10 * 60_000;
let verifiedCache: { createdAt: number; value: VerifiedMetrics } | null = null;
let metricsInFlight: Observations | null = null;
let latestScreening: Screening | undefined;
let latestUnion = snapshot.riskUnion;
let latestProfiles: string | undefined;
const VERIFIED_CACHE_KEY = `fidesorigin:verified-metrics:${METHODOLOGY}`;

class MissingUnion extends Error {}

function needsUnion(value: Screening) {
  return value.release && releaseStatus(value) === 'current' &&
    (!value.riskUnion || Date.parse(value.riskUnion.expires_at) <= Date.now());
}

function requireCurrentObservation<T extends Screening>(value: T): T {
  if (
    Date.parse(value.generatedAt) < Date.parse(snapshot.generatedAt) ||
    Date.parse(value.evidenceAt) < Date.parse(snapshot.evidenceAt)
  ) {
    throw new Error('Statistics predate the verified build snapshot');
  }
  if (
    latestScreening &&
    (Date.parse(value.generatedAt) < Date.parse(latestScreening.generatedAt) ||
      Date.parse(value.evidenceAt) < Date.parse(latestScreening.evidenceAt))
  ) {
    throw new Error('Statistics predate the last verified observation');
  }
  const union = value.riskUnion;
  if (union && Date.parse(union.expires_at) > Date.now()) {
    if (latestUnion && (union.issuer_block < latestUnion.issuer_block ||
        Date.parse(union.issuer_generated_at) < Date.parse(latestUnion.issuer_generated_at))) {
      value = { ...value, riskUnion: null };
    } else {
      latestUnion = union;
    }
  }
  // Retain the entire earlier observation under the cached label. Never mix a
  // previous intersection with another base release or renew its deadline.
  const prior = latestScreening;
  if (needsUnion(value) && value.release && prior?.riskUnion && prior.release &&
      releaseStatus(prior) === 'current' && Date.parse(prior.riskUnion.expires_at) > Date.now() &&
      prior.release.version === value.release.version && prior.release.root === value.release.root &&
      prior.release.blockNumber === value.release.blockNumber && prior.riskAddresses === value.riskAddresses &&
      prior.evidenceAt === value.evidenceAt && prior.expiresAt === value.expiresAt) {
    throw new MissingUnion();
  }
  latestScreening = value;
  return value;
}

function readVerifiedCache(): VerifiedMetrics | null {
  if (verifiedCache) {
    const age = Date.now() - verifiedCache.createdAt;
    if (age >= 0 && age < VERIFIED_CACHE_MS && !needsUnion(verifiedCache.value)) return verifiedCache.value;
  }
  if (typeof window === 'undefined') return null;
  try {
    // 只保存聚合计数与时间；不保存地址、身份信息或任何可识别个体的数据。
    const saved = JSON.parse(window.sessionStorage.getItem(VERIFIED_CACHE_KEY) || 'null');
    const createdAt = saved?.createdAt;
    const validTime =
      Number.isFinite(createdAt) &&
      Date.now() - createdAt >= 0 &&
      Date.now() - createdAt < VERIFIED_CACHE_MS;
    if (!validTime) return null;
    const value = requireCurrentObservation(parseMetricsSnapshot(saved.value));
    if (needsUnion(value)) return null;
    verifiedCache = { createdAt, value };
    return value;
  } catch {
    return null;
  }
}

function writeVerifiedCache(value: VerifiedMetrics) {
  verifiedCache = { createdAt: Date.now(), value };
  try {
    window.sessionStorage.setItem(VERIFIED_CACHE_KEY, JSON.stringify(verifiedCache));
  } catch {
    // 隐私模式或存储配额限制不影响正常实时验证。
  }
}

let screeningInFlight: Promise<Screening> | null = null;

function readScreening() {
  if (screeningInFlight) return screeningInFlight;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 60000);
  screeningInFlight = fetchJson(STATS_URL, controller.signal)
    .then(formatScreeningMetrics)
    .then(requireCurrentObservation)
    .finally(() => {
      clearTimeout(timeout);
      screeningInFlight = null;
    });
  return screeningInFlight;
}

// The hero and source panel can fire their retry timers in separate tasks.
// Share one retry per missing observation even if the first fetch already settled.
const unionRetries = new WeakMap<Promise<Screening>, Promise<Screening>>();

function retryScreening(previous: Promise<Screening>) {
  const shared = unionRetries.get(previous);
  if (shared) return shared;
  const next = readScreening();
  unionRetries.set(previous, next);
  // Reconnects must reuse the retry while the independent profile request is pending.
  if (metricsInFlight?.screening === previous) metricsInFlight.screening = next;
  return next;
}

function getVerifiedMetrics(): Observations {
  const cached = readVerifiedCache();
  if (cached) {
    const { onchainProfiles, ...screening } = cached;
    latestProfiles = onchainProfiles;
    return { screening: Promise.resolve(screening), profiles: Promise.resolve(onchainProfiles) };
  }
  if (metricsInFlight) return metricsInFlight;

  const controller = new AbortController();
  // 网关统计请求的两次尝试及等待合计最多 51 秒。
  const timeout = setTimeout(() => controller.abort(), 60000);
  const screening = readScreening();
  const profiles = fetchOnchainProfileCount(controller.signal).then((count) => {
    latestProfiles = count.toLocaleString('en-US');
    return latestProfiles;
  });
  // Deliver each response immediately. Only a complete pair may enter the session cache.
  metricsInFlight = { screening, profiles };
  void Promise.allSettled([screening, profiles]).then(([stats, chain]) => {
    clearTimeout(timeout);
    metricsInFlight = null;
    if (stats.status === 'fulfilled' && chain.status === 'fulfilled' && !needsUnion(stats.value)) {
      writeVerifiedCache({ ...stats.value, onchainProfiles: chain.value });
    }
  });
  return metricsInFlight;
}

// Transport freshness is separate from the validity of the last release.
function releaseStatus(metrics: Screening): RuntimeMetricState['releaseStatus'] {
  const now = Date.now();
  if (!(Date.parse(metrics.evidenceAt) <= now)) return 'unverified';
  return now < Date.parse(metrics.expiresAt) ? 'current' : 'expired';
}

export function useLiveMetrics(): RuntimeMetricState {
  const [state, setState] = useState<RuntimeMetricState>({
    ...snapshot,
    status: 'snapshot',
    profilesStatus: 'snapshot',
    releaseStatus: 'unverified',
  });

  useEffect(() => {
    let active = true;
    setState((current) => ({
      ...current,
      status: 'updating',
      profilesStatus: 'updating',
      releaseStatus: releaseStatus(current),
    }));

    let retry: number | undefined;
    const showScreening = (screening: Promise<Screening>, attempts: number) => {
      const retryUnion = () => {
        if (!active || !attempts) return;
        window.clearTimeout(retry);
        retry = window.setTimeout(() => {
          if (document.visibilityState === 'visible') showScreening(retryScreening(screening), attempts - 1);
        }, 6000);
      };
      void screening.then(
        (value) => {
          if (needsUnion(value)) retryUnion();
          if (active)
            setState((current) => ({
              ...current,
              ...value,
              status: 'live',
              releaseStatus: releaseStatus(value),
            }));
        },
        (error) => {
          if (error instanceof MissingUnion) retryUnion();
          const fallback = latestScreening ?? snapshot;
          if (active)
            setState((current) => ({
              ...current,
              ...fallback,
              onchainProfiles: current.onchainProfiles,
              status: 'cached',
              releaseStatus: releaseStatus(fallback),
            }));
        }
      );
    };
    const refresh = () => {
      window.clearTimeout(retry);
      const { screening, profiles } = getVerifiedMetrics();
      showScreening(screening, 2);
      void profiles.then(
        (onchainProfiles) => {
          if (active)
            setState((current) => ({ ...current, onchainProfiles, profilesStatus: 'live' }));
        },
        () => {
          const onchainProfiles = latestProfiles ?? snapshot.onchainProfiles;
          if (active)
            setState((current) => ({ ...current, onchainProfiles, profilesStatus: 'cached' }));
        }
      );
    };
    const refreshIfVisible = () => {
      if (document.visibilityState === 'visible') refresh();
    };
    const resume = (event: PageTransitionEvent) => {
      if (event.persisted) refreshIfVisible();
    };
    refresh();
    const timer = window.setInterval(refreshIfVisible, REFRESH_MS);
    document.addEventListener('visibilitychange', refreshIfVisible);
    window.addEventListener('online', refreshIfVisible);
    window.addEventListener('pageshow', resume);

    return () => {
      active = false;
      window.clearTimeout(retry);
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', refreshIfVisible);
      window.removeEventListener('online', refreshIfVisible);
      window.removeEventListener('pageshow', resume);
    };
  }, []);

  const expired = useScreeningExpiry(state.releaseStatus === 'current' ? state : undefined);
  const issuerExpired = useScreeningExpiry(state.riskUnion);
  return {
    ...state,
    releaseStatus: expired ? 'expired' : state.releaseStatus,
    riskUnion: !expired && !issuerExpired && state.releaseStatus === 'current' ? state.riskUnion : null,
  };
}
