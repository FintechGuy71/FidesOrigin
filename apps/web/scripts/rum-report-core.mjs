export const RUM_THRESHOLDS = {
  LCP: { good: 2500, poor: 4000, unit: "ms" },
  INP: { good: 200, poor: 500, unit: "ms" },
  CLS: { good: 0.1, poor: 0.25, unit: "" },
  FCP: { good: 1800, poor: 3000, unit: "ms" },
  TTFB: { good: 800, poor: 1800, unit: "ms" },
};

export function percentileRank(rows, percentile = 0.75) {
  const values = rows.map(row => {
    const value = Number(row.value);
    const count = Number(row.count);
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
    const key = `${row.metric}\u0000${row.path}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  return [...groups].map(([key, values]) => {
    const [metric, path] = key.split("\u0000");
    if (!RUM_THRESHOLDS[metric]) throw new Error(`Unknown RUM metric: ${metric}`);
    const { sampleSize, p75 } = percentileRank(values);
    const threshold = RUM_THRESHOLDS[metric];
    const rating = sampleSize < minimumSamples ? "insufficient_data" : p75 <= threshold.good ? "good" : p75 <= threshold.poor ? "needs-improvement" : "poor";
    return { metric, path, sampleSize, minimumSamples, p75, unit: threshold.unit, rating };
  }).sort((a, b) => a.metric.localeCompare(b.metric) || a.path.localeCompare(b.path));
}
