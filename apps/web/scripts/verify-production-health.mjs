#!/usr/bin/env node
/* Current public-region measurements, not historical uptime. No private targets or headers. */
import fs from "node:fs";
import path from "node:path";

const base = new URL(process.env.MONITOR_BASE_URL || "https://fidesorigin.com");
if (base.protocol !== "https:" || !["fidesorigin.com", "www.fidesorigin.com"].includes(base.hostname)) throw new Error("Only the public FidesOrigin HTTPS origin may be measured");
const globalping = process.env.GLOBALPING === "true";
const report = { schema: "fidesorigin-production-health-v1", generatedAt: new Date().toISOString(), historicalUptime: null, local: [], regions: [] };
for (const route of ["/", "/docs", "/verification", "/api/v1/public/stats"]) {
  const url = new URL(route, base);
  const started = performance.now();
  try {
    // 网关只读代理允许 25s 冷启动 + 1s 间隔 + 25s 重试；监控必须覆盖同一窗口。
    const response = await fetch(url, { headers: { Accept: "application/json, text/html" }, redirect: "error", signal: AbortSignal.timeout(65_000) });
    const body = await response.text();
    const payload = route.startsWith("/api/") ? JSON.parse(body) : null;
    const ok = response.ok && (!payload || (Number.isFinite(payload.risk_addresses_total) && Number.isFinite(Date.parse(payload.generated_at))));
    report.local.push({ route, status: response.status, totalMs: Math.round(performance.now() - started), ok });
  } catch (error) {
    report.local.push({ route, status: null, totalMs: Math.round(performance.now() - started), ok: false, error: error.message });
  }
}
if (globalping) {
  const headers = { "Content-Type": "application/json", "User-Agent": "FidesOrigin-Production-Monitor/1.0", "Accept-Encoding": "gzip" };
  if (process.env.GLOBALPING_API_KEY) headers.Authorization = `Bearer ${process.env.GLOBALPING_API_KEY}`;
  const created = await fetch("https://api.globalping.io/v1/measurements", {
    method: "POST", headers, signal: AbortSignal.timeout(20_000),
    body: JSON.stringify({
      target: base.hostname, type: "http", limit: 3, timeout: 20,
      locations: [{ magic: "North America+datacenter-network" }, { magic: "Europe+datacenter-network" }, { magic: "Asia+datacenter-network" }],
      measurementOptions: { request: { path: "/", method: "GET" }, protocol: "HTTPS" },
    }),
  });
  const createBody = await created.text();
  if (!created.ok) throw new Error(`Globalping create ${created.status}: ${createBody.slice(0, 300)}`);
  const measurement = JSON.parse(createBody);
  const deadline = Date.now() + 45_000;
  let measurementReport;
  while (Date.now() < deadline) {
    const response = await fetch(`https://api.globalping.io/v1/measurements/${encodeURIComponent(measurement.id)}`, { headers, signal: AbortSignal.timeout(20_000) });
    if (!response.ok) throw new Error(`Globalping read ${response.status}`);
    measurementReport = await response.json();
    if (measurementReport.status !== "in-progress") break;
    await new Promise(resolve => setTimeout(resolve, 600));
  }
  if (!measurementReport || measurementReport.status === "in-progress") throw new Error("Globalping result timed out");
  for (const item of measurementReport.results || []) {
    const result = item.result || {};
    report.regions.push({
      continent: item.probe?.continent, country: item.probe?.country, city: item.probe?.city,
      status: result.status, httpStatus: result.statusCode, totalMs: result.timings?.total,
      firstByteMs: result.timings?.firstByte, tlsAuthorized: result.tls?.authorized,
      ok: result.status === "finished" && result.statusCode === 200 && result.tls?.authorized !== false,
    });
  }
  report.measurementId = measurement.id;
}
report.pass = report.local.every(item => item.ok) && (!globalping || (report.regions.length === 3 && report.regions.every(item => item.ok)));
const output = path.resolve(process.env.MONITOR_OUTPUT || "test-results/release/production-health.json");
fs.mkdirSync(path.dirname(output), { recursive: true });
fs.writeFileSync(output, JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
if (!report.pass) {
  if (process.env.MONITOR_ALERT_WEBHOOK) await fetch(process.env.MONITOR_ALERT_WEBHOOK, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ text: "FidesOrigin production verification failed; inspect the GitHub Actions artifact." }), signal: AbortSignal.timeout(10_000) }).catch(() => {});
  process.exit(1);
}
