#!/usr/bin/env node
/* Current public-region measurements, not historical uptime. No private targets or headers. */
import { parsePublicStats } from "../lib/public-metrics.mjs";
import fs from "node:fs";
import { isIP } from "node:net";
import path from "node:path";

const base = new URL(process.env.MONITOR_BASE_URL || "https://fidesorigin.com");
if (base.protocol !== "https:" || !["fidesorigin.com", "www.fidesorigin.com"].includes(base.hostname)) throw new Error("Only the public FidesOrigin HTTPS origin may be measured");
const globalping = process.env.GLOBALPING === "true";
const report = { schema: "fidesorigin-production-health-v1", generatedAt: new Date().toISOString(), historicalUptime: null, local: [], regions: [] };
for (const route of ["/", "/docs", "/verification", "/api/v1/public/stats"]) {
  const url = new URL(route, base);
  const started = performance.now();
  let status = null;
  try {
    // 网关只读代理允许 25s 冷启动 + 1s 间隔 + 25s 重试；监控必须覆盖同一窗口。
    const response = await fetch(url, { headers: { Accept: "application/json, text/html" }, redirect: "error", signal: AbortSignal.timeout(65_000) });
    status = response.status;
    const body = await response.text();
    if (route.startsWith("/api/")) parsePublicStats(JSON.parse(body));
    const ok = response.ok;
    report.local.push({ route, status, totalMs: Math.round(performance.now() - started), ok });
  } catch {
    report.local.push({ route, status, totalMs: Math.round(performance.now() - started), ok: false,
      error: status === null ? "request_failed" : "invalid_response" });
  }
}
async function measureRegions() {
  const continents = { NA: "North America", EU: "Europe", AS: "Asia" };
  const locations = Object.values(continents).map(name => ({ magic: name + "+datacenter-network" }));
  const headers = { "Content-Type": "application/json", "User-Agent": "FidesOrigin-Production-Monitor/1.0", "Accept-Encoding": "gzip" };
  if (process.env.GLOBALPING_API_KEY) headers.Authorization = `Bearer ${process.env.GLOBALPING_API_KEY}`;
  const created = await fetch("https://api.globalping.io/v1/measurements", {
    method: "POST", headers, redirect: "error", signal: AbortSignal.timeout(20_000),
    body: JSON.stringify({
      target: base.hostname, type: "http", limit: locations.length, timeout: 20, locations,
      measurementOptions: { request: { path: "/", method: "GET" }, protocol: "HTTPS" },
    }),
  }).catch(() => null);
  if (!created) return { status: "failed", stage: "create", reason: "request_failed" };
  if (!created.ok) {
    // This is a refusal to create a measurement from an anonymous runner.
    // Never downgrade a rejection of an authenticated request or a site 403.
    const { error } = await created.json().catch(() => null) ?? {};
    const refused = typeof error?.message === "string" &&
      /^Access from ([\da-fA-F.:]+) has been forbidden for security reasons\.$/.exec(error.message);
    if (!headers.Authorization && created.status === 403 && error?.type === "access_forbidden" && refused && isIP(refused[1])) {
      return { status: "unavailable", stage: "create", httpStatus: 403, reason: "access_forbidden" };
    }
    return { status: "failed", stage: "create", httpStatus: created.status };
  }
  const measurement = await created.json().catch(() => null);
  if (typeof measurement?.id !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(measurement.id)) {
    return { status: "failed", stage: "create", reason: "invalid_response" };
  }
  report.measurementId = measurement.id;
  const deadline = Date.now() + 45_000;
  let measurementReport;
  while (Date.now() < deadline) {
    const response = await fetch(`https://api.globalping.io/v1/measurements/${encodeURIComponent(measurement.id)}`, {
      headers, redirect: "error", signal: AbortSignal.timeout(20_000),
    }).catch(() => null);
    if (!response) return { status: "failed", stage: "read", reason: "request_failed" };
    if (!response.ok) return { status: "failed", stage: "read", httpStatus: response.status };
    measurementReport = await response.json().catch(() => null);
    if (!measurementReport) return { status: "failed", stage: "read", reason: "invalid_response" };
    if (measurementReport.status !== "in-progress") break;
    await new Promise(resolve => setTimeout(resolve, 600));
  }
  if (!measurementReport || measurementReport.status === "in-progress") {
    return { status: "failed", stage: "read", reason: "timeout" };
  }
  if (!Array.isArray(measurementReport.results)) return { status: "failed", stage: "read", reason: "invalid_response" };
  for (const item of measurementReport.results) {
    const result = item?.result || {};
    report.regions.push({
      continent: item?.probe?.continent, country: item?.probe?.country, city: item?.probe?.city,
      status: result.status, httpStatus: result.statusCode, totalMs: result.timings?.total,
      firstByteMs: result.timings?.firstByte, tlsAuthorized: result.tls?.authorized,
      ok: result.status === "finished" && result.statusCode === 200 && result.tls?.authorized === true,
    });
  }
  const covered = new Set(report.regions.filter(item => item.ok).map(item => item.continent));
  const passed = measurementReport.status === "finished" && report.regions.length === locations.length &&
    Object.keys(continents).every(continent => covered.has(continent));
  return { status: passed ? "passed" : "failed" };
}
report.regional = globalping ? await measureRegions() : { status: "not_requested" };
const localPass = report.local.every(item => item.ok);
report.pass = localPass && (!globalping || report.regional.status === "passed");
report.status = report.pass ? "passed" : localPass && report.regional.status === "unavailable" ? "degraded" : "failed";
const output = path.resolve(process.env.MONITOR_OUTPUT || "test-results/release/production-health.json");
fs.mkdirSync(path.dirname(output), { recursive: true });
fs.writeFileSync(output, JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
if (report.regional.status === "unavailable") {
  const warning = "Globalping refused this anonymous runner (HTTP 403, access_forbidden). Regional health is unknown. Check GLOBALPING_API_KEY and the production health artifact.";
  console.warn(`::warning::${warning}`);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `**Regional measurements unavailable**\n\n${warning}\n`);
}
if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `health_status=${report.status}\n`);
if (report.status === "failed") {
  if (process.env.MONITOR_ALERT_WEBHOOK) await fetch(process.env.MONITOR_ALERT_WEBHOOK, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: "FidesOrigin production verification failed; inspect the GitHub Actions artifact." }), signal: AbortSignal.timeout(10_000) }).catch(() => {});
  process.exit(1);
}
