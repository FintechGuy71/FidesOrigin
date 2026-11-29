import assert from "node:assert/strict";
import { percentileRank, summarizeRum } from "./rum-report-core.mjs";

assert.deepEqual(percentileRank([{ value: 100, count: 3 }, { value: 400, count: 1 }]), { sampleSize: 4, p75: 100 });
assert.deepEqual(percentileRank([{ value: 100, count: 3 }, { value: 400, count: 2 }]), { sampleSize: 5, p75: 400 });
assert.deepEqual(percentileRank([]), { sampleSize: 0, p75: null });
assert.equal(summarizeRum([{ metric: "LCP", path: "/", value: 100, count: 20 }])[0].rating, "good");
assert.equal(summarizeRum([{ metric: "LCP", path: "/", value: 100, count: 19 }])[0].rating, "insufficient_data");
assert.equal(summarizeRum([{ metric: "INP", path: "/", value: 201, count: 20 }])[0].rating, "needs-improvement");
assert.equal(summarizeRum([{ metric: "CLS", path: "/", value: 0.3, count: 20 }])[0].rating, "poor");
assert.throws(() => percentileRank([{ value: 1, count: 0.5 }]));
assert.throws(() => summarizeRum([{ metric: "OTHER", path: "/", value: 1, count: 20 }]));
console.log("RUM report unit checks passed (9 assertions)");
