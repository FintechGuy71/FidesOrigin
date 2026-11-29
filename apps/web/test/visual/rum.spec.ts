import { test, expect } from "@playwright/test";
import type { Metric } from "web-vitals";
import { buildRumPayload, isRumHost } from "../../lib/rum";

function metric(overrides: Partial<Metric> = {}): Metric {
  return {
    name: "LCP", value: 1234.56, delta: 1234.56, rating: "good", id: "private-instance-id",
    entries: [], navigationType: "navigate", navigationId: 42, ...overrides,
  } as Metric;
}

test("RUM payload strips query, hash, instance IDs and performance entries", () => {
  const payload = buildRumPayload(metric(), new URL("https://fidesorigin.com/docs?address=private#section"));
  expect(payload).toEqual({
    domain: "fidesorigin.com", name: "Web Vitals", url: "https://fidesorigin.com/docs", interactive: false,
    props: { metric: "LCP", value: 1235, rating: "good", navigation: "navigate", path: "/docs" },
  });
  expect(JSON.stringify(payload)).not.toContain("private");
  expect(JSON.stringify(payload)).not.toContain("entries");
  expect(JSON.stringify(payload)).not.toContain("navigationId");
});

test("RUM normalizes CLS separately and rejects invalid values", () => {
  expect(buildRumPayload(metric({ name: "CLS", value: 0.123456 }), new URL("https://fidesorigin.com/"))?.props.value).toBe(0.1235);
  expect(buildRumPayload(metric({ value: -1 }), new URL("https://fidesorigin.com/"))).toBeNull();
  expect(buildRumPayload(metric({ value: Number.NaN }), new URL("https://fidesorigin.com/"))).toBeNull();
});

test("RUM only enables production hosts without an explicit override", () => {
  expect(isRumHost("fidesorigin.com")).toBe(true);
  expect(isRumHost("www.fidesorigin.com")).toBe(true);
  expect(isRumHost("fidesorigin-website.vercel.app")).toBe(false);
  expect(isRumHost("127.0.0.1")).toBe(false);
});
