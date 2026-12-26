#!/usr/bin/env node
/* ================================================================
   fetch-metrics.mjs — 构建期拉取已发布的筛查指标与 Sepolia 链上档案数。

   - 数据库指标：公开统计 API；优先自定义域名，失败后直连同一 Render 后端。
   - 链上档案数：Subgraph riskProfiles 的 keyset 分页全集。
   - 任一来源失败时保留上次完整快照；首次克隆仅使用明确的未知值。
   ================================================================ */
import { writeFileSync, readFileSync } from "node:fs";
import { formatMetrics, parseMetricsSnapshot, parsePublicStats, unavailableMetrics } from "../lib/public-metrics.mjs";
import { fileURLToPath } from "node:url";
import path from "node:path";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const OUT = path.resolve(__dirname, "../i18n/metrics.generated.ts");
const STATS_ENDPOINTS = process.env.FIO_METRICS_URL
  ? [process.env.FIO_METRICS_URL]
  : [
      "https://fidesorigin.com/api/v1/public/stats",
      "https://fidesorigin-backend.onrender.com/api/v1/public/stats?methodology=sepolia-attributed-v2",
    ];
const SUBGRAPH_ENDPOINT =
  process.env.FIO_SUBGRAPH_URL ??
  "https://api.studio.thegraph.com/query/1749664/fidesorigin-sepolia/version/latest";
// 与公开只读网关的 25s 冷启动 + 单次重试窗口对齐，避免过早重复请求。
const TIMEOUT_MS = 65000;
const MAX_ONCHAIN_PROFILES = 100000;

async function fetchJson(url, options = {}) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      ...options,
      headers: { Accept: "application/json", ...(options.headers ?? {}) },
      signal: controller.signal,
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return await response.json();
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchStats() {
  let lastError;
  for (const endpoint of STATS_ENDPOINTS) {
    try {
      return parsePublicStats(await fetchJson(endpoint));
    } catch (error) {
      lastError = error;
      console.warn(`[fetch-metrics] statistics route failed: ${error.message}`);
    }
  }
  throw lastError;
}

async function fetchOnchainProfileCount() {
  let lastId = "";
  let total = 0;
  const seenCursors = new Set();
  while (true) {
    const query = `query($lastId:ID!){
      riskProfiles(first:1000,orderBy:id,orderDirection:asc,where:{id_gt:$lastId}){id}
    }`;
    const payload = await fetchJson(SUBGRAPH_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query, variables: { lastId } }),
    });
    if (payload.errors) throw new Error("Subgraph returned query errors");
    const rows = payload.data?.riskProfiles;
    if (!Array.isArray(rows)) throw new Error("Unexpected Subgraph payload");
    total += rows.length;
    if (total > MAX_ONCHAIN_PROFILES) throw new Error("On-chain profile count exceeds safety bound");
    if (rows.length < 1000) return total;
    const nextId = rows[rows.length - 1]?.id;
    if (typeof nextId !== "string" || !nextId || seenCursors.has(nextId)) {
      throw new Error("Subgraph pagination did not advance with a valid unique cursor");
    }
    seenCursors.add(nextId);
    lastId = nextId;
  }
}

function render(metrics) {
  // Static documents can outlive root rotation and removals. Only current
  // observations and their short session cache should carry the issuer union.
  const daily = { ...metrics, riskUnion: null };
  return `/* ⚠ 由 scripts/fetch-metrics.mjs 生成。Sepolia 筛查地址及链上档案快照，历史地址另列。 */
export const siteMetrics = ${JSON.stringify(daily, null, 2)} as const;
`;
}

function previousSnapshot() {
  try {
    const source = readFileSync(OUT, "utf8");
    const match = source.match(/export const siteMetrics = (\{[\s\S]*\}) as const;\s*$/);
    if (match) return parseMetricsSnapshot(JSON.parse(match[1]));
  } catch {
    // Unsupported, corrupt and pre-methodology snapshots are never used as evidence.
  }
  return null;
}

async function main() {
  const previous = previousSnapshot();
  let snapshot;
  try {
    const [data, onchainCount] = await Promise.all([fetchStats(), fetchOnchainProfileCount()]);
    snapshot = formatMetrics(data, onchainCount);
    if (previous && Date.parse(previous.generatedAt) > Date.parse(snapshot.generatedAt)) {
      throw new Error("Statistics endpoint returned an older observation");
    }
    console.log(`[fetch-metrics] updated: attributed=${snapshot.riskAddresses} onchain=${snapshot.onchainProfiles} asOf=${snapshot.generatedAt}`);
  } catch (error) {
    if (previous) {
      console.warn(`[fetch-metrics] ${error.message} — keeping validated snapshot from ${previous.generatedAt}`);
    } else {
      console.warn(`[fetch-metrics] ${error.message} — no verified snapshot available`);
    }
    snapshot = previous ?? unavailableMetrics;
  }
  writeFileSync(OUT, render(snapshot), "utf8");
}

await main();
