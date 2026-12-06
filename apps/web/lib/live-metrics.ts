"use client";

import { useEffect, useState } from "react";
import { siteMetrics } from "@/i18n/metrics.generated";
import { SUBGRAPH_URL } from "@/lib/deployment";

export type MetricStatus = "snapshot" | "updating" | "live" | "cached";

export interface RuntimeMetricState {
  riskAddresses: string;
  onchainProfiles: string;
  status: MetricStatus;
  updatedAt: string;
}

const STATS_URL = process.env.NEXT_PUBLIC_METRICS_URL || "/api/v1/public/stats";
const MAX_PROFILES = 100000;

async function fetchJson(url: string, signal: AbortSignal, init: RequestInit = {}) {
  const response = await fetch(url, { ...init, signal, cache: "no-store" });
  if (!response.ok) throw new Error(`Metrics HTTP ${response.status}`);
  return response.json();
}

export async function fetchOnchainProfileCount(signal: AbortSignal): Promise<number> {
  let lastId = "";
  let total = 0;
  const seenCursors = new Set<string>();
  while (true) {
    const query = `query($lastId:ID!){riskProfiles(first:1000,orderBy:id,orderDirection:asc,where:{id_gt:$lastId}){id}}`;
    const payload = await fetchJson(SUBGRAPH_URL, signal, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ query, variables: { lastId } }),
    });
    if (payload.errors) throw new Error("Subgraph metrics query failed");
    const rows = payload.data?.riskProfiles;
    if (!Array.isArray(rows)) throw new Error("Unexpected Subgraph metrics payload");
    total += rows.length;
    if (total > MAX_PROFILES) throw new Error("Metrics profile count exceeds safety bound");
    if (rows.length < 1000) return total;
    const nextId = rows[rows.length - 1]?.id;
    if (typeof nextId !== "string" || !nextId || seenCursors.has(nextId)) {
      throw new Error("Subgraph metrics pagination did not advance with a valid unique cursor");
    }
    seenCursors.add(nextId);
    lastId = nextId;
  }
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
