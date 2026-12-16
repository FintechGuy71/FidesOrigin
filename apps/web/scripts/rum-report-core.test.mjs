import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { percentileRank, summarizeRum } from "./rum-report-core.mjs";

test("nearest-rank p75 weights rows by whole event counts", () => {
  assert.deepEqual(percentileRank([{ value: 100, count: 3 }, { value: 400, count: 1 }]), { sampleSize: 4, p75: 100 });
  assert.deepEqual(percentileRank([{ value: 100, count: 3 }, { value: 400, count: 2 }]), { sampleSize: 5, p75: 400 });
  assert.deepEqual(percentileRank([]), { sampleSize: 0, p75: null });
  assert.throws(() => percentileRank([{ value: 1, count: 0.5 }]));
});

test("a fast Desktop majority cannot hide poor Mobile p75 on the same page", () => {
  const rows = summarizeRum([
    { metric: "LCP", path: "/", device: "Desktop", value: 1100, count: 80 },
    { metric: "LCP", path: "/", device: "Mobile", value: 4900, count: 20 },
  ]);
  assert.deepEqual(rows.map(({ device, sampleSize, p75, rating }) => [device, sampleSize, p75, rating]), [
    ["Desktop", 80, 1100, "good"],
    ["Mobile", 20, 4900, "poor"],
  ]);
});

test("ratings use the metric thresholds and minimum sample count", () => {
  assert.equal(summarizeRum([{ metric: "LCP", path: "/", value: 100, count: 20 }])[0].rating, "good");
  assert.equal(summarizeRum([{ metric: "LCP", path: "/", value: 100, count: 19 }])[0].rating, "insufficient_data");
  assert.equal(summarizeRum([{ metric: "INP", path: "/", value: 201, count: 20 }])[0].rating, "needs-improvement");
  assert.equal(summarizeRum([{ metric: "CLS", path: "/", value: 0.3, count: 20 }])[0].rating, "poor");
  assert.throws(() => summarizeRum([{ metric: "OTHER", path: "/", value: 1, count: 20 }]));
});

function runReport(args, env = {}) {
  const script = fileURLToPath(new URL("./rum-report.mjs", import.meta.url));
  const run = spawnSync(process.execPath, [script, ...args], { env, encoding: "utf8" });
  assert.ifError(run.error);
  return run;
}

test("missing credentials are reported in both modes and fail strict checks only", () => {
  const normal = runReport([]);
  const strict = runReport(["--strict"]);
  assert.equal(JSON.parse(normal.stdout).status, "blocked");
  assert.equal(JSON.parse(strict.stdout).status, "blocked");
  assert.equal(normal.status, 0);
  assert.equal(strict.status, 1);
});

// Intercept the entire fetch boundary in the child, including the outgoing query.
const offlinePlausible = `
  import assert from "node:assert/strict";
  globalThis.fetch = async (_, { body }) => {
    assert.deepEqual(JSON.parse(body).dimensions,
      ["event:props:metric", "event:page", "event:props:value", "visit:device"]);
    return new Response(process.env.PLAUSIBLE_FIXTURE);
  };
`;
function strictReport(results) {
  return runReport(["--strict"], {
    PLAUSIBLE_API_KEY: "offline-fixture",
    PLAUSIBLE_API_URL: "data:,offline",
    PLAUSIBLE_FIXTURE: JSON.stringify({ results, meta: { total_rows: results.length } }),
    NODE_OPTIONS: "--import=data:text/javascript," + encodeURIComponent(offlinePlausible),
  });
}

test("an empty Plausible response fails strict checks with insufficient data", () => {
  const run = strictReport([]);
  assert.equal(JSON.parse(run.stdout).status, "insufficient_data");
  assert.equal(run.status, 1);
});

const event = (metric, value, count = 20, path = "/", device = "Desktop") => ({
  dimensions: [metric, path, value, device],
  metrics: [count],
});
const lcp = event("LCP", "2500");
const inp = event("INP", "200");
const cls = event("CLS", "0");
const desktop = [lcp, inp, cls];
const mobile = [
  event("LCP", "1500", 20, "/", "Mobile"),
  event("INP", "75", 20, "/", "Mobile"),
  event("CLS", "0.01", 20, "/", "Mobile"),
];
const complete = [...desktop, ...mobile];

function inputReport(source, args = ["--strict"]) {
  const input = join(tmpdir(), `rum-${randomUUID()}.json`);
  writeFileSync(input, JSON.stringify(source), { flag: "wx" });
  try {
    return runReport(["--input", input, ...args]);
  } finally {
    unlinkSync(input);
  }
}

const legacy = desktop.map(({ dimensions, metrics }) => ({ dimensions: dimensions.slice(0, 3), metrics }));

test("legacy offline samples keep their aggregate p75 but cannot certify either device", () => {
  for (const args of [[], ["--strict"]]) {
    const run = inputReport({ results: legacy }, args);
    assert.equal(run.stderr, "");
    const report = JSON.parse(run.stdout);
    assert.equal(run.status, args.length ? 1 : 0);
    assert.equal(report.status, "insufficient_data");
    assert.equal(report.deviceDimension, null);
    assert.equal(report.metrics.find(row => row.metric === "LCP").p75, 2500);
    assert.ok(report.metrics.every(row => row.device === null));
    assert.deepEqual(report.missingCoreVitals, [
      { path: "/", device: "Desktop", metrics: ["LCP", "INP", "CLS"] },
      { path: "/", device: "Mobile", metrics: ["LCP", "INP", "CLS"] },
    ]);
  }
});

test("live responses cannot omit visit:device and offline files cannot mix layouts", () => {
  for (const run of [strictReport(legacy), inputReport({ results: [...legacy, ...mobile] })]) {
    assert.equal(run.status, 1);
    assert.match(run.stderr, /Plausible result shape/);
  }
});

test("offline reports honor the declared row count before certifying device coverage", () => {
  const pass = inputReport({ results: complete, meta: { total_rows: 6 } });
  assert.equal(pass.status, 0);
  assert.equal(JSON.parse(pass.stdout).status, "pass");
  const partial = inputReport({ results: complete, meta: { total_rows: 7 } });
  assert.equal(partial.status, 1);
  assert.match(partial.stderr, /Incomplete Plausible pagination/);
});

test("an exported custom property cannot stand in for Plausible's visit:device dimension", () => {
  const run = inputReport({
    results: complete,
    query: { dimensions: ["event:props:metric", "event:page", "event:props:value", "event:props:device"] },
  });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /Plausible dimensions/);
});

test("Laptop and Tablet are independent devices and cannot fill Desktop or Mobile gaps", () => {
  const run = strictReport([
    event("LCP", "900", 20, "/", "Laptop"),
    event("LCP", "2200", 20, "/", "Tablet"),
  ]);
  const report = JSON.parse(run.stdout);
  assert.equal(run.status, 1);
  assert.equal(report.status, "insufficient_data");
  assert.deepEqual(report.metrics.map(row => [row.device, row.p75]), [["Laptop", 900], ["Tablet", 2200]]);
  assert.deepEqual(report.missingCoreVitals, [
    { path: "/", device: "Desktop", metrics: ["LCP", "INP", "CLS"] },
    { path: "/", device: "Mobile", metrics: ["LCP", "INP", "CLS"] },
  ]);
});

test("malformed devices cannot become a valid segment through string coercion", () => {
  for (const device of [null, false, "", "desktop", "Mobile ", ["Mobile"], "Desktop\u0000Mobile"]) {
    assert.throws(() => summarizeRum([{ metric: "CLS", device, path: "/", value: 0, count: 20 }]), /device/);
  }
  const run = strictReport([...complete, event("INP", 100, 20, "/", null)]);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /device/);
});

test("strict reports query visit:device and alert separately on poor Mobile performance", () => {
  const run = strictReport([
    event("LCP", "1100", 80), inp, cls,
    event("LCP", "4900", 20, "/", "Mobile"), mobile[1], mobile[2],
  ]);
  assert.equal(run.stderr, "");
  const report = JSON.parse(run.stdout);
  assert.equal(run.status, 1);
  assert.equal(report.status, "alert");
  assert.deepEqual(report.metrics.filter(row => row.metric === "LCP").map(row => [row.device, row.p75]), [
    ["Desktop", 1100], ["Mobile", 4900],
  ]);
});

test("every path requires Desktop and Mobile coverage even if one device is absent", () => {
  const run = strictReport([
    ...complete,
    event("LCP", "1100", 20, "/cn"),
    event("CLS", "0.01", 20, "/cn"),
    event("FCP", "700", 20, "/cn"),
    event("INP", "80", 20, "/cn", "Mobile"),
    event("INP", "40", 20, "/jp"),
  ]);
  const report = JSON.parse(run.stdout);
  assert.equal(report.status, "insufficient_data");
  assert.deepEqual(report.missingCoreVitals, [
    { path: "/cn", device: "Desktop", metrics: ["INP"] },
    { path: "/cn", device: "Mobile", metrics: ["LCP", "CLS"] },
    { path: "/jp", device: "Desktop", metrics: ["LCP", "CLS"] },
    { path: "/jp", device: "Mobile", metrics: ["LCP", "INP", "CLS"] },
  ]);
  assert.equal(run.status, 1);
});

test("invalid readings or event counts cannot be coerced into numbers", () => {
  for (const invalid of [null, "", " ", false, [], ["20"], "0x14", "NaN", "Infinity", -1]) {
    assert.throws(() => percentileRank([{ value: invalid, count: 20 }]), /RUM rows/);
    assert.throws(() => percentileRank([{ value: 1, count: invalid }]), /RUM rows/);
  }
  const run = strictReport([...complete, event("CLS", null)]);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /RUM rows/);
});

test("invalid page and metric dimensions cannot supply missing coverage", () => {
  for (const path of [null, "", "  ", []]) {
    assert.throws(() => summarizeRum([{ path, metric: "LCP", value: 500, count: 20 }]), /path/);
  }
  for (const metric of [["CLS"], "constructor", "CLS\u0000bad"]) {
    assert.throws(() => summarizeRum([{ path: "/", metric, value: 0, count: 20 }]), /metric/);
  }
});

test("the single events metric must contain exactly one count per row", () => {
  const run = strictReport([...complete, { dimensions: ["LCP", "/", "100", "Mobile"], metrics: [20, 0] }]);
  assert.equal(run.status, 1);
  assert.match(run.stderr, /Plausible result shape/);
});

test("a zero event count is missing evidence, while a measured CLS of zero is valid", () => {
  const run = strictReport([lcp, inp, event("CLS", "0", 0), ...mobile]);
  const report = JSON.parse(run.stdout);
  assert.equal(run.status, 1);
  assert.equal(report.status, "insufficient_data");
  assert.equal(report.metrics.find(row => row.metric === "CLS" && row.device === "Desktop").p75, null);
  assert.deepEqual(report.missingCoreVitals, [{ path: "/", device: "Desktop", metrics: ["CLS"] }]);
});

test("a single metric below the minimum prevents a strict pass", () => {
  const run = strictReport([event("LCP", "500", 19), inp, cls, ...mobile]);
  assert.equal(JSON.parse(run.stdout).status, "insufficient_data");
  assert.equal(run.status, 1);
});

test("all three Core Web Vitals at the minimum on both devices pass strict checks", () => {
  const run = strictReport(complete);
  const report = JSON.parse(run.stdout);
  assert.equal(run.status, 0);
  assert.equal(report.status, "pass");
  assert.equal(report.deviceDimension, "visit:device");
  assert.deepEqual(report.requiredDevices, ["Desktop", "Mobile"]);
  assert.deepEqual(report.missingCoreVitals, []);
  assert.equal(report.metrics.find(row => row.metric === "CLS").p75, 0);
});

test("poor p75 still triggers an alert with complete coverage", () => {
  const run = strictReport([lcp, event("INP", 501), cls, ...mobile]);
  assert.equal(JSON.parse(run.stdout).status, "alert");
  assert.equal(run.status, 1);
});
