export const RUM_THRESHOLDS = {
  LCP: { good: 2500, poor: 4000, unit: "ms" },
  INP: { good: 200, poor: 500, unit: "ms" },
  CLS: { good: 0.1, poor: 0.25, unit: "" },
  FCP: { good: 1800, poor: 3000, unit: "ms" },
  TTFB: { good: 800, poor: 1800, unit: "ms" },
};

// https://plausible.io/docs/stats-api#visit-dimensions
// Keep all four device types separate. Only Desktop and Mobile are mandatory.
export const REQUIRED_DEVICES = ["Desktop", "Mobile"];
const DEVICES = new Set([...REQUIRED_DEVICES, "Laptop", "Tablet"]);
const CORE_VITALS = ["LCP", "INP", "CLS"];

// Plausible custom properties can be decimal strings. A missing value must stay missing.
function readNumber(raw) {
  if (typeof raw === "number") return raw;
  if (typeof raw !== "string" || !/^(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?$/i.test(raw.trim())) return NaN;
  return Number(raw);
}

export function percentileRank(rows, percentile = 0.75) {
  const values = rows.map(row => {
    const value = readNumber(row.value);
    const count = readNumber(row.count);
    if (!Number.isFinite(value) || value < 0 || !Number.isSafeInteger(count) || count < 0) {
      throw new Error("RUM rows require a finite non-negative value and an integer event count");
    }
    return { value, count };
  }).sort((a, b) => a.value - b.value);
  const sampleSize = values.reduce((sum, row) => sum + row.count, 0);
  if (!Number.isSafeInteger(sampleSize)) throw new Error("RUM event count exceeds the safe integer range");
  if (!sampleSize) return { sampleSize, p75: null };
  let remaining = Math.ceil(percentile * sampleSize);
  for (const row of values) {
    remaining -= row.count;
    if (remaining <= 0) return { sampleSize, p75: row.value };
  }
  throw new Error("RUM percentile aggregation failed");
}

export function summarizeRum(rows, minimumSamples = 20) {
  const groups = new Map();
  for (const row of rows) {
    if (typeof row.metric !== "string" || !Object.hasOwn(RUM_THRESHOLDS, row.metric)) throw new Error("Unknown RUM metric");
    if (typeof row.path !== "string" || !row.path.trim() || row.path.includes("\u0000")) throw new Error("Invalid RUM page path");
    if (row.device !== undefined && !DEVICES.has(row.device)) throw new Error("Invalid RUM device");
    const key = `${row.metric}\u0000${row.path}\u0000${row.device ?? ""}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return [...groups.values()].map(values => {
    const { metric, path, device = null } = values[0];
    const { sampleSize, p75 } = percentileRank(values);
    const threshold = RUM_THRESHOLDS[metric];
    const rating = sampleSize < minimumSamples ? "insufficient_data" : p75 <= threshold.good ? "good" : p75 <= threshold.poor ? "needs-improvement" : "poor";
    return { metric, path, device, sampleSize, minimumSamples, p75, unit: threshold.unit, rating };
  }).sort((a, b) => a.metric.localeCompare(b.metric) || a.path.localeCompare(b.path)
    || (a.device ?? "").localeCompare(b.device ?? ""));
}

export function missingCoreVitalsByPath(metrics) {
  const byPath = new Map();
  for (const { metric, path, device, sampleSize } of metrics) {
    if (!byPath.has(path)) {
      byPath.set(path, new Map(REQUIRED_DEVICES.map(name => [name, new Set(CORE_VITALS)])));
    }
    if (sampleSize > 0) byPath.get(path).get(device)?.delete(metric);
  }
  const missing = [];
  for (const [path, devices] of byPath) {
    for (const [device, names] of devices) {
      if (names.size) missing.push({ path, device, metrics: [...names] });
    }
  }
  return missing;
}
