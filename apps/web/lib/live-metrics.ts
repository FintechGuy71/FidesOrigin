"use client";

import { useEffect, useState } from "react";
import { siteMetrics } from "@/i18n/metrics.generated";
import { formatMetrics, METHODOLOGY, parseMetricsSnapshot, snapshotOrUnknown } from "./public-metrics.mjs";

export type MetricStatus = "snapshot" | "updating" | "live" | "cached";

type VerifiedMetrics = ReturnType<typeof formatMetrics>;

export type RuntimeMetricState = VerifiedMetrics & {
  status: MetricStatus;
  releaseStatus: "unverified" | "current" | "expired";
};

const snapshot = snapshotOrUnknown(siteMetrics);

const STATS_URL = process.env.NEXT_PUBLIC_METRICS_URL || "/api/v1/public/stats";
/* 链上档案数改走网关统一查询：官网是静态导出（next.config.js output: "export"），
   浏览器没有服务端；直连 Subgraph 会让每个访客各消耗一次上游配额，2026-12-12
   配额打满后全站指标静默退回缓存值，生产 UI 校验因此连续 10 次失败。 */
const ONCHAIN_PROFILES_URL =
  process.env.NEXT_PUBLIC_ONCHAIN_PROFILES_URL || "/api/v1/public/onchain-profiles";

async function fetchJson(url: string, signal: AbortSignal, init: RequestInit = {}) {
  const response = await fetch(url, { ...init, signal, cache: "no-store" });
  if (!response.ok) throw new Error(`Metrics HTTP ${response.status}`);
  return response.json();
}

export async function fetchOnchainProfileCount(signal: AbortSignal): Promise<number> {
  const payload = await fetchJson(ONCHAIN_PROFILES_URL, signal, { headers: { Accept: "application/json" } });
  const total = payload?.onchain_profiles_total;
  if (!Number.isSafeInteger(total) || total < 0) throw new Error("Unexpected on-chain profile count");
  return total;
}

// 与公开统计接口的 60s CDN 窗口一致；只复用成功结果，失败仍走明确的缓存状态。
const VERIFIED_CACHE_MS = 60000;
let verifiedCache: { createdAt: number; value: VerifiedMetrics } | null = null;
let metricsInFlight: Promise<VerifiedMetrics> | null = null;
const VERIFIED_CACHE_KEY = `fidesorigin:verified-metrics:${METHODOLOGY}`;

function requireCurrentObservation(value: VerifiedMetrics): VerifiedMetrics {
  if (snapshot.generatedAt && Date.parse(value.generatedAt) < Date.parse(snapshot.generatedAt)) {
    throw new Error("Statistics predate the verified build snapshot");
  }
  return value;
}

function readVerifiedCache(): VerifiedMetrics | null {
  if (verifiedCache) {
    const age = Date.now() - verifiedCache.createdAt;
    if (age >= 0 && age < VERIFIED_CACHE_MS) return verifiedCache.value;
  }
  if (typeof window === "undefined") return null;
  try {
    // 只保存聚合计数与时间；不保存地址、身份信息或任何可识别个体的数据。
    const saved = JSON.parse(window.sessionStorage.getItem(VERIFIED_CACHE_KEY) || "null");
    const createdAt = saved?.createdAt;
    const validTime = Number.isFinite(createdAt) && Date.now() - createdAt >= 0 && Date.now() - createdAt < VERIFIED_CACHE_MS;
    if (!validTime) return null;
    const value = requireCurrentObservation(parseMetricsSnapshot(saved.value));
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

async function getVerifiedMetrics(): Promise<VerifiedMetrics> {
  const cached = readVerifiedCache();
  if (cached) return cached;
  if (metricsInFlight) return metricsInFlight;

  const controller = new AbortController();
  // 网关统计请求的两次尝试及等待合计最多 51 秒。
  const timeout = setTimeout(() => controller.abort(), 60000);
  const request = Promise.all([
    fetchJson(STATS_URL, controller.signal),
    fetchOnchainProfileCount(controller.signal),
  ]).then(([stats, onchainCount]) => requireCurrentObservation(formatMetrics(stats, onchainCount)));
  metricsInFlight = request;
  try {
    const value = await request;
    writeVerifiedCache(value);
    return value;
  } finally {
    clearTimeout(timeout);
    if (metricsInFlight === request) metricsInFlight = null;
  }
}

// Transport freshness is separate from the validity of the last release.
function releaseStatus(metrics: VerifiedMetrics): RuntimeMetricState["releaseStatus"] {
  const now = Date.now();
  if (!(Date.parse(metrics.evidenceAt) <= now)) return "unverified";
  return now < Date.parse(metrics.expiresAt) ? "current" : "expired";
}

export function useLiveMetrics(): RuntimeMetricState {
  const [state, setState] = useState<RuntimeMetricState>({
    ...snapshot,
    status: "snapshot",
    releaseStatus: "unverified",
  });

  useEffect(() => {
    let active = true;
    setState(current => ({ ...current, status: "updating", releaseStatus: releaseStatus(current) }));

    getVerifiedMetrics().then(value => {
      if (!active) return;
      setState({
        ...value,
        status: "live",
        releaseStatus: releaseStatus(value),
      });
    }).catch(() => {
      if (active) setState(current => ({ ...current, status: "cached" }));
    });

    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (state.releaseStatus !== "current") return;
    const wait = Math.max(0, Date.parse(state.expiresAt) - Date.now());
    const timer = setTimeout(() => {
      setState(current => ({ ...current, releaseStatus: releaseStatus(current) }));
    }, wait);
    return () => clearTimeout(timer);
  }, [state.expiresAt, state.releaseStatus]);

  return state;
}
