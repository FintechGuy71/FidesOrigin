"use client";

import { useEffect, useState } from "react";
import { siteMetrics } from "@/i18n/metrics.generated";

export type MetricStatus = "snapshot" | "updating" | "live" | "cached";

export interface RuntimeMetricState {
  riskAddresses: string;
  onchainProfiles: string;
  status: MetricStatus;
  updatedAt: string;
}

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

type VerifiedMetrics = {
  riskAddresses: number;
  onchainProfiles: number;
  updatedAt: string;
};

// 与公开统计接口的 60s CDN 窗口一致；只复用成功结果，失败仍走明确的缓存状态。
const VERIFIED_CACHE_MS = 60000;
let verifiedCache: { createdAt: number; value: VerifiedMetrics } | null = null;
let metricsInFlight: Promise<VerifiedMetrics> | null = null;
const VERIFIED_CACHE_KEY = "fidesorigin:verified-metrics:v1";

function readVerifiedCache(): VerifiedMetrics | null {
  if (verifiedCache) {
    const age = Date.now() - verifiedCache.createdAt;
    if (age >= 0 && age < VERIFIED_CACHE_MS) return verifiedCache.value;
  }
  if (typeof window === "undefined") return null;
  try {
    // 只保存聚合计数与时间；不保存地址、身份信息或任何可识别个体的数据。
    const saved = JSON.parse(window.sessionStorage.getItem(VERIFIED_CACHE_KEY) || "null");
    const value = saved?.value;
    const createdAt = saved?.createdAt;
    const validTime = Number.isFinite(createdAt) && Date.now() - createdAt >= 0 && Date.now() - createdAt < VERIFIED_CACHE_MS;
    const validCounts = Number.isSafeInteger(value?.riskAddresses) && value.riskAddresses >= 0 && Number.isSafeInteger(value?.onchainProfiles) && value.onchainProfiles >= 0;
    if (!validTime || !validCounts || typeof value?.updatedAt !== "string" || !Number.isFinite(Date.parse(value.updatedAt))) return null;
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
  // 网关只读请求允许 25s × 2 的冷启动窗口；前端不能更早放弃。
  const timeout = setTimeout(() => controller.abort(), 60000);
  const request = Promise.all([
    fetchJson(STATS_URL, controller.signal),
    fetchOnchainProfileCount(controller.signal),
  ]).then(([stats, onchainCount]): VerifiedMetrics => {
    const values = [stats.risk_addresses_total, onchainCount];
    if (!values.every(value => typeof value === "number" && Number.isFinite(value) && value >= 0)) {
      throw new Error("Invalid runtime metrics");
    }
    return {
      riskAddresses: stats.risk_addresses_total,
      onchainProfiles: onchainCount,
      updatedAt: typeof stats.generated_at === "string" && Number.isFinite(Date.parse(stats.generated_at))
        ? stats.generated_at
        : new Date().toISOString(),
    };
  });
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

export function useLiveMetrics(): RuntimeMetricState {
  const [state, setState] = useState<RuntimeMetricState>({
    riskAddresses: siteMetrics.riskAddresses,
    onchainProfiles: siteMetrics.onchainProfiles,
    status: "snapshot",
    updatedAt: siteMetrics.generatedAt,
  });

  useEffect(() => {
    let active = true;
    setState(current => ({ ...current, status: "updating" }));

    getVerifiedMetrics().then(value => {
      if (!active) return;
      setState({
        riskAddresses: value.riskAddresses.toLocaleString("en-US"),
        onchainProfiles: value.onchainProfiles.toLocaleString("en-US"),
        status: "live",
        updatedAt: value.updatedAt,
      });
    }).catch(() => {
      if (active) setState(current => ({ ...current, status: "cached" }));
    });

    return () => { active = false; };
  }, []);

  return state;
}
