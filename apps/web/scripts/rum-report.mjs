#!/usr/bin/env node
/* Plausible v2 aggregate query -> event-weighted nearest-rank p75.
   This reports event samples, not a CrUX population or an uptime guarantee. */
import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { missingCoreVitalsByPath, REQUIRED_DEVICES, summarizeRum } from "./rum-report-core.mjs";

const legacyDimensions = ["event:props:metric", "event:page", "event:props:value"];
const dimensions = [...legacyDimensions, "visit:device"];
const args = process.argv.slice(2);
const strict = args.includes("--strict");
const option = (name, fallback) => args.includes(name) ? args[args.indexOf(name) + 1] : fallback;
const input = option("--input", process.env.RUM_QUERY_RESPONSE);
const range = option("--range", "28d");
const minimumSamples = Number(option("--min-samples", "20"));
if (!Number.isSafeInteger(minimumSamples) || minimumSamples < 1) throw new Error("--min-samples must be a positive integer");
const apiKey = input ? undefined : process.env.PLAUSIBLE_API_KEY?.trim();
if (!input && !apiKey) {
  console.log(JSON.stringify({ status: "blocked", reason: "PLAUSIBLE_API_KEY is not configured; no real p75 result was produced.", required: "A Stats API key and a configured Web Vitals custom-event goal." }, null, 2));
  process.exit(strict ? 1 : 0);
}
let source;
if (input) {
  source = JSON.parse(fs.readFileSync(path.resolve(input), "utf8"));
} else {
  const query = {
    site_id: process.env.PLAUSIBLE_SITE_ID || "fidesorigin.com",
    metrics: ["events"],
    date_range: range,
    dimensions,
    filters: [["is", "event:goal", ["Web Vitals"]]],
    include: { imports: false, total_rows: true },
    pagination: { limit: 10000, offset: 0 },
  };
  const fetchPage = async offset => {
    query.pagination.offset = offset;
    const response = await fetch(process.env.PLAUSIBLE_API_URL || "https://plausible.io/api/v2/query", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify(query),
      signal: AbortSignal.timeout(30_000),
    });
    const body = await response.text();
    if (!response.ok) throw new Error(`Plausible Stats API ${response.status}: ${body.slice(0, 200)}`);
    return JSON.parse(body);
  };
  source = await fetchPage(0);
  const totalRows = source.meta?.total_rows;
  if (!Number.isSafeInteger(totalRows)) throw new Error("Plausible did not return a valid total_rows value");
  if (totalRows > 600000) throw new Error("RUM result exceeds the 600000-row safety limit; use a shorter date range");
  for (let offset = 10000; offset < totalRows; offset += 10000) {
    const page = await fetchPage(offset);
    if (!Array.isArray(page.results)) throw new Error("Unexpected Plausible pagination response");
    source.results.push(...page.results);
  }
}
if (!Array.isArray(source?.results)) throw new Error("Plausible response must contain a results array");
if (source.meta?.total_rows !== undefined && source.results.length !== source.meta.total_rows) {
  throw new Error("Incomplete Plausible pagination; refusing to report a partial p75");
}
// Older offline exports have no device dimension. Never infer one or mix layouts.
const declared = source.query?.dimensions;
const legacyInput = input && (declared ?? source.results[0]?.dimensions)?.length === legacyDimensions.length;
const layout = legacyInput ? legacyDimensions : dimensions;
if (declared !== undefined && !isDeepStrictEqual(declared, layout)) throw new Error("Unexpected Plausible dimensions");
const rows = source.results.map(row => {
  if (!Array.isArray(row?.dimensions) || row.dimensions.length !== layout.length ||
      !Array.isArray(row.metrics) || row.metrics.length !== 1) {
    throw new Error("Unexpected Plausible result shape");
  }
  const [metric, path, value, device] = row.dimensions;
  return { metric, path, value, device, count: row.metrics[0] };
});
const metrics = summarizeRum(rows, minimumSamples);
const missingCoreVitals = missingCoreVitalsByPath(metrics);
const insufficient = metrics.length === 0 || missingCoreVitals.length > 0 || metrics.some(row => row.rating === "insufficient_data");
const poor = metrics.some(row => row.rating === "poor");
const report = {
  schema: "fidesorigin-rum-p75-v2",
  generatedAt: new Date().toISOString(),
  range,
  sampleDefinition: "Plausible custom-event count, weighted nearest-rank p75",
  requiredDevices: REQUIRED_DEVICES,
  deviceDimension: legacyInput ? null : "visit:device",
  minimumSamples,
  status: poor ? "alert" : insufficient ? "insufficient_data" : "pass",
  missingCoreVitals,
  metrics,
};
if (option("--output")) {
  fs.mkdirSync(path.dirname(path.resolve(option("--output"))), { recursive: true });
  fs.writeFileSync(path.resolve(option("--output")), JSON.stringify(report, null, 2));
}
console.log(JSON.stringify(report, null, 2));
if (strict && report.status !== "pass") process.exitCode = 1;
